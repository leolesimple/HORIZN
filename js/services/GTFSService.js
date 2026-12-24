'use strict';

const path = require('path');
const fs   = require('fs');
const { parisParts } = require('../utils/parisTime');

const DB_PATH = process.env.DATABASE_PATH || path.join(__dirname, '..', '..', 'data', 'infostation.db');

class GTFSService {
  constructor() {
    this._db = null;
  }

  /** Ouvre la connexion SQLite (lazy init), rouverte si le fichier a été remplacé. */
  get db() {
    // setupGTFS remplace la base par rename : l'inode change, l'ancienne connexion lirait l'ancien fichier
    const ino = fs.statSync(DB_PATH, { throwIfNoEntry: false })?.ino;
    if (this._db && ino && ino !== this._ino) this.close();

    if (!this._db) {
      if (!fs.existsSync(DB_PATH)) {
        throw new Error(`Base SQLite introuvable : ${DB_PATH}. Lancez d'abord : npm run setup-gtfs`);
      }
      const Database = require('better-sqlite3');
      this._db = new Database(DB_PATH, { readonly: true });
      this._db.pragma('journal_mode = WAL');
      this._db.pragma('cache_size = -32000'); // 32 MB
      this._ino = ino;
      this._hasCalendarDates = !!this._db.prepare(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'calendar_dates'"
      ).get();
    }
    return this._db;
  }

  /** Vérifie si la base GTFS est disponible. */
  isAvailable() {
    try {
      void this.db;
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Indique si au moins un service du calendrier circule à la date donnée.
   * Faux quand la base est vide ou périmée.
   * @param {Date} date - Défaut : aujourd'hui
   */
  hasService(date = new Date()) {
    const dayCol  = _dayColumn(date);
    const dateStr = _formatDate(date);
    return !!this.db.prepare(`
      SELECT 1 FROM calendar
      WHERE ${dayCol} = 1 AND start_date <= ? AND end_date >= ?
      LIMIT 1
    `).get(dateStr, dateStr);
  }

  /**
   * Retourne les infos d'un arrêt + ses lignes.
   * @param {string} stopId
   */
  getStop(stopId) {
    const stop = this.db.prepare('SELECT * FROM stops WHERE stop_id = ?').get(stopId);
    if (!stop) return null;

    const routes = this.db.prepare(`
      SELECT DISTINCT r.route_id, r.route_short_name, r.route_type, r.route_color
      FROM stop_times st
      JOIN trips t ON st.trip_id = t.trip_id
      JOIN routes r ON t.route_id = r.route_id
      WHERE st.stop_id = ?
    `).all(stopId);

    return { ...stop, routes };
  }

  /**
   * Prochains départs GTFS statiques depuis un arrêt, dans une fenêtre horaire.
   * @param {string} stopId
   * @param {object} opts
   * @param {number} [opts.horizon=5]  - Fenêtre en heures (ex: 5 = H+5)
   * @param {number} [opts.limit=500]  - Garde-fou sur le nombre de résultats
   * @param {string[]} [opts.stopIds]  - stop_id GTFS exacts, à la place de la zone déduite de stopId
   * @returns {Array}
   */
  getScheduledDepartures(stopId, { horizon = 5, limit = 500, stopIds = null } = {}) {
    const { dayCol, nowStr, todayStr } = _todayParams();
    const endStr = _horizonStr(horizon);

    const areaId = _resolveAreaId(stopId);
    // Les exceptions de calendrier ne s'appliquent qu'avec stopIds : /next et /timetable restent inchangés
    const active = stopIds ? this._activeServices(new Date()) : null;

    const rows = this.db.prepare(`
      SELECT
        st.departure_time,
        st.arrival_time,
        st.stop_sequence,
        t.trip_id,
        t.trip_headsign,
        t.route_id,
        t.shape_id,
        r.route_short_name,
        r.route_type,
        r.route_color
      FROM stop_times st
      JOIN trips t     ON st.trip_id   = t.trip_id
      JOIN routes r    ON t.route_id   = r.route_id
      ${active ? '' : 'JOIN calendar c  ON t.service_id = c.service_id'}
      WHERE st.stop_id IN (
              ${stopIds
                ? 'SELECT value FROM json_each(?)'
                : 'SELECT stop_id FROM stops WHERE parent_station = ? OR stop_id = ?'}
            )
        AND st.departure_time >= ?
        AND st.departure_time <= ?
        ${active
          ? `AND t.service_id IN (${active.sql})`
          : `AND c.${dayCol}       = 1
        AND c.start_date      <= ?
        AND c.end_date        >= ?`}
      ORDER BY st.departure_time
      LIMIT ?
    `).all(
      ...(stopIds ? [JSON.stringify(stopIds)] : [areaId, areaId]),
      nowStr, endStr,
      ...(active ? active.params : [todayStr, todayStr]),
      limit,
    );

    return rows.map(r => ({
      tripId:        r.trip_id,
      routeId:       r.route_id,
      line:          r.route_short_name,
      direction:     r.trip_headsign,
      destination:   r.trip_headsign,
      departure:     r.departure_time,
      arrival:       r.arrival_time,
      routeType:     r.route_type,
      routeColor:    r.route_color,
      source:        'scheduled',
    }));
  }

  /**
   * Services circulant à une date, exceptions comprises. Sans la table (base importée
   * avant son ajout), seul le calendrier hebdomadaire est appliqué.
   * @param {Date} date
   * @returns {{ sql: string, params: string[] }}
   */
  _activeServices(date) {
    void this.db;
    const dayCol  = _dayColumn(date);
    const dateStr = _formatDate(date);
    const regular = `SELECT service_id FROM calendar WHERE ${dayCol} = 1 AND start_date <= ? AND end_date >= ?`;
    if (!this._hasCalendarDates) return { sql: regular, params: [dateStr, dateStr] };
    return {
      sql: `${regular}
        AND service_id NOT IN (SELECT service_id FROM calendar_dates WHERE date = ? AND exception_type = 2)
        UNION SELECT service_id FROM calendar_dates WHERE date = ? AND exception_type = 1`,
      params: [dateStr, dateStr, dateStr, dateStr],
    };
  }

  /**
   * Courses directes d'un jour de service : un arrêt de `fromIds` puis un arrêt de `toIds`.
   * Les heures dépassent 24:00:00 après minuit.
   * @param {string[]} fromIds - stop_id GTFS
   * @param {string[]} toIds   - stop_id GTFS
   * @param {Date}     date    - Un instant du jour de service
   */
  getDirectTrips(fromIds, toIds, date) {
    const active = this._activeServices(date);
    return this.db.prepare(`
      SELECT
        a.trip_id        AS tripId,
        t.route_id       AS routeId,
        t.trip_headsign  AS headsign,
        r.route_color    AS routeColor,
        a.departure_time AS departure,
        b.arrival_time   AS arrival,
        a.stop_sequence  AS fromSequence,
        b.stop_sequence  AS toSequence
      FROM json_each(?) ids
      CROSS JOIN stop_times a ON a.stop_id = ids.value
      CROSS JOIN trips t      ON t.trip_id = a.trip_id
      CROSS JOIN stop_times b ON b.trip_id = a.trip_id AND b.stop_sequence > a.stop_sequence
      JOIN routes r           ON r.route_id = t.route_id
      WHERE b.stop_id IN (SELECT value FROM json_each(?))
        AND t.service_id IN (${active.sql})
        AND a.departure_time IS NOT NULL
        AND b.arrival_time IS NOT NULL
    `).all(JSON.stringify(fromIds), JSON.stringify(toIds), ...active.params);
  }

  /** Première et dernière date couvertes par le calendrier (YYYYMMDD), ou null si la base est vide. */
  getCalendarRange() {
    const db = this.db;
    const added = this._hasCalendarDates
      ? 'UNION ALL SELECT date, date FROM calendar_dates WHERE exception_type = 1'
      : '';
    const range = db.prepare(`
      SELECT MIN(start_date) AS first, MAX(end_date) AS last
      FROM (SELECT start_date, end_date FROM calendar ${added})
    `).get();
    return range.first ? range : null;
  }

  /** Toutes les lignes (id, nom court, type, couleur). */
  getRoutes() {
    return this.db.prepare('SELECT route_id, route_short_name, route_type, route_color FROM routes').all();
  }

  /**
   * Identifiants des lignes desservant au moins un des arrêts donnés.
   * @param {string[]} stopIds - stop_id GTFS
   */
  getRouteIdsAt(stopIds) {
    return this.db.prepare(`
      SELECT DISTINCT t.route_id
      FROM json_each(?) ids
      CROSS JOIN stop_times st ON st.stop_id = ids.value
      JOIN trips t ON t.trip_id = st.trip_id
    `).all(JSON.stringify(stopIds)).map(r => r.route_id);
  }

  /**
   * Dernier arrêt de chaque course.
   * @param {string[]} tripIds
   * @returns {Map<string, { stopId: string, name: string|null }>}
   */
  getTermini(tripIds) {
    const rows = this.db.prepare(`
      SELECT st.trip_id, st.stop_id, s.stop_name, MAX(st.stop_sequence)
      FROM json_each(?) ids
      CROSS JOIN stop_times st ON st.trip_id = ids.value
      LEFT JOIN stops s ON s.stop_id = st.stop_id
      GROUP BY st.trip_id
    `).all(JSON.stringify(tripIds));
    return new Map(rows.map(r => [r.trip_id, { stopId: r.stop_id, name: r.stop_name }]));
  }

  /**
   * Tous les horaires d'un arrêt pour un jour donné.
   * @param {string} stopId
   * @param {Date}   date   - Défaut : aujourd'hui
   */
  getDayTimetable(stopId, date = new Date()) {
    const dayCol  = _dayColumn(date);
    const dateStr = _formatDate(date);
    const areaId  = _resolveAreaId(stopId);

    return this.db.prepare(`
      SELECT
        st.departure_time,
        st.arrival_time,
        t.trip_id,
        t.trip_headsign,
        r.route_short_name,
        r.route_type,
        r.route_color
      FROM stop_times st
      JOIN trips t    ON st.trip_id   = t.trip_id
      JOIN routes r   ON t.route_id   = r.route_id
      JOIN calendar c ON t.service_id = c.service_id
      WHERE st.stop_id IN (
              SELECT stop_id FROM stops
              WHERE parent_station = ? OR stop_id = ?
            )
        AND c.${dayCol}  = 1
        AND c.start_date <= ?
        AND c.end_date   >= ?
      ORDER BY st.departure_time
    `).all(areaId, areaId, dateStr, dateStr);
  }

  /**
   * Recherche d'arrêts par nom.
   * @param {string} query
   * @param {number} limit
   */
  searchStops(query, limit = 10) {
    return this.db.prepare(`
      SELECT stop_id, stop_name, stop_lat, stop_lon
      FROM stops
      WHERE stop_name LIKE ?
      LIMIT ?
    `).all(`%${query}%`, limit);
  }

  /**
   * Forme GeoJSON LineString d'un itinéraire.
   * @param {string} routeId
   */
  getRouteShape(routeId) {
    const trip = this.db.prepare(
      'SELECT shape_id FROM trips WHERE route_id = ? AND shape_id IS NOT NULL LIMIT 1'
    ).get(routeId);
    if (!trip) return null;

    const pts = this.db.prepare(`
      SELECT shape_pt_lon AS lng, shape_pt_lat AS lat
      FROM shapes
      WHERE shape_id = ?
      ORDER BY shape_pt_sequence
    `).all(trip.shape_id);

    if (!pts.length) return null;

    return {
      type: 'Feature',
      geometry: {
        type: 'LineString',
        coordinates: pts.map(p => [p.lng, p.lat]),
      },
      properties: { routeId },
    };
  }

  close() {
    if (this._db) {
      this._db.close();
      this._db = null;
    }
  }
}

// ---------- helpers ----------

function _todayParams() {
  const now    = new Date();
  const dayCol = _dayColumn(now);
  const paris  = parisParts(now);
  const h      = String(paris.hour).padStart(2, '0');
  const m      = String(paris.minute).padStart(2, '0');
  const s      = String(paris.second).padStart(2, '0');
  return {
    dayCol,
    nowStr:   `${h}:${m}:${s}`,
    todayStr: _formatDate(now),
  };
}

/**
 * Convertit un stopId PRIM (ex: "43082") en stop_id GTFS zone parente
 * (ex: "IDFM:monomodalStopPlace:43082").
 * Si l'ID contient déjà "IDFM:", on le retourne tel quel.
 */
function _resolveAreaId(stopId) {
  if (stopId.startsWith('IDFM:')) return stopId;
  return `IDFM:monomodalStopPlace:${stopId}`;
}

/** Calcule l'heure de fin GTFS (peut dépasser 24:00:00 pour services nuit). */
function _horizonStr(horizonHours) {
  const now          = parisParts();
  const totalSec     = now.hour * 3600 + now.minute * 60 + now.second;
  const horizonSec   = totalSec + horizonHours * 3600;
  const h            = Math.floor(horizonSec / 3600);
  const m            = Math.floor((horizonSec % 3600) / 60);
  const s            = horizonSec % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function _dayColumn(date) {
  const days = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
  return days[parisParts(date).weekday];
}

function _formatDate(date) {
  const { year, month, day } = parisParts(date);
  return `${year}${String(month).padStart(2, '0')}${String(day).padStart(2, '0')}`;
}

module.exports = new GTFSService();

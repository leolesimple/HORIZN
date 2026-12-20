'use strict';

const axios        = require('axios');
const cacheService = require('./CacheService');
const status       = require('./SystemStatusService');

const API_KEY        = process.env.PRIM_API_KEY;
const PRIM_BASE      = 'https://prim.iledefrance-mobilites.fr/marketplace';
const TIMEOUT_MS     = 15000;
const CACHE_TTL_SEC  = 90; // 1 minute 30
const CACHE_KEY      = 'disruptions_bulk';

const RAIL_LINE_IDS = {
  RER: { A: 'C01742', B: 'C01743', C: 'C01727', D: 'C01728', E: 'C01729' },
  TRAIN: {
    H: 'C01737', J: 'C01739', K: 'C01738', L: 'C01740', N: 'C01736',
    P: 'C01730', R: 'C01731', U: 'C01741', V: 'C02711',
  },
};

/**
 * Certaines perturbations (notamment celles produites par SVCO sur la ligne L)
 * arrivent avec impactedSections vide. On rattache alors la ligne via le titre
 * ("Ligne L : …", "RER A: …"), uniquement pour les lignes ferrées connues.
 */
function _inferLineId(d) {
  const title = (d.title || '').trim();
  const rer = /^RER\s*([A-E])\b/i.exec(title);
  if (rer) return RAIL_LINE_IDS.RER[rer[1].toUpperCase()] || null;
  const train = /^(?:ligne|train|transilien)\s+([A-Z])\s*[:\-]/i.exec(title);
  if (train) return RAIL_LINE_IDS.TRAIN[train[1].toUpperCase()] || null;
  return null;
}

function _lineIdsOf(d) {
  const ids = (d.impactedSections || []).map(s => s.lineId || '').filter(Boolean);
  if (ids.length > 0) return ids;
  const inferred = _inferLineId(d);
  return inferred ? [`line:IDFM:${inferred}`] : [];
}

/**
 * Récupère les perturbations trafic pour une ligne et/ou un arrêt.
 *
 * L'API disruptions_bulk couvre l'INTÉGRALITÉ des lignes
 * (RATP + SNCF/Transilien + Bus), contrairement à general-message
 * qui ne couvre que le RATP.
 *
 * @param {string}  [lineRef] – ID technique IDFM (ex: "C01371" / "C01739")
 * @param {string}  [stopId]  – ID d'arrêt IDFM (ex: "stop_area:IDFM:71135" ou "71135")
 * @param {object}  [opts]
 * @param {boolean} [opts.forceRefresh]  – Ignorer le cache
 * @returns {Promise<Array>}  Liste des perturbations formatées
 */
async function getLineTraffic(lineRef, stopId, opts = {}) {
  // Recharger si le cache est expiré ou forcé
  let matched = cacheService.get(CACHE_KEY, CACHE_TTL_SEC);
  if (!matched || opts.forceRefresh) {
    try {
      await _fetchAllDisruptions();
      status.reportSourceOk('traffic');
    } catch (err) {
      status.reportSourceDown('traffic', err);
    }
    matched = cacheService.get(CACHE_KEY, CACHE_TTL_SEC) || [];
  }

  // Filtre par ligne
  if (lineRef) {
    const targetId = `line:IDFM:${lineRef}`;
    matched = matched.filter(d => _lineIdsOf(d).includes(targetId));
  }

  // Filtre par arrêt (gare/station)
  if (stopId) {
    // Normaliser l'ID d'arrêt : accepter "71135" ou "stop_area:IDFM:71135"
    const normalized = stopId.includes(':')
      ? stopId
      : `stop_area:IDFM:${stopId}`;

    matched = matched.filter(d => {
      const sections = d.impactedSections || [];
      return sections.some(s => {
        const fromId = s.from?.id || '';
        const toId   = s.to?.id   || '';
        return fromId === normalized || toId === normalized;
      });
    });
  }

  return _normalize(matched);
}

/**
 * Récupère TOUTES les perturbations depuis PRIM.
 */
async function _fetchAllDisruptions() {
  const url = `${PRIM_BASE}/disruptions_bulk/disruptions/v2`;

  const resp = await axios.get(url, {
    headers: {
      accept: 'application/json',
      apikey: API_KEY,
    },
    timeout: TIMEOUT_MS,
  });

  const disruptions = resp.data?.disruptions || [];

  cacheService.set(CACHE_KEY, disruptions);

  return disruptions;
}

/**
 * Normalise les disruptions bulk en objets simples.
 */
function _normalize(rawList) {
  return rawList.map(d => {
    const sections = (d.impactedSections || []).map(s => ({
      lineId:   s.lineId     || null,
      fromId:   s.from?.id   || null,
      fromName: s.from?.name || null,
      toId:     s.to?.id     || null,
      toName:   s.to?.name   || null,
    }));

    // Périodes
    const periods = (d.applicationPeriods || []).map(p => ({
      begin: p.begin || null,
      end:   p.end   || null,
    }));

    return {
      id:              d.id || null,
      title:           d.title || null,
      message:         _stripHtml(d.message || ''),
      shortMessage:    d.shortMessage || null,
      cause:           d.cause || null,
      severity:        d.severity || null,
      lastUpdate:      d.lastUpdate || null,
      applicationPeriods: periods,
      impactedSections:   sections,
      tags:            d.tags || [],
    };
  });
}

/**
 * Nettoie les balises HTML brutes.
 */
function _stripHtml(html) {
  return html
    .replace(/<\/?[^>]+(>|$)/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#233;/g, 'é')
    .replace(/&#200;/g, 'È')
    .replace(/&#224;/g, 'à')
    .replace(/&#226;/g, 'â')
    .replace(/&#238;/g, 'î')
    .replace(/&#244;/g, 'ô')
    .replace(/&#251;/g, 'û')
    .replace(/&#231;/g, 'ç')
    .replace(/&#8221;/g, '"')
    .replace(/&#8217;/g, "'")
    .replace(/&#8211;/g, '-')
    .replace(/&#8230;/g, '...')
    .replace(/\s+/g, ' ')
    .trim();
}

module.exports = { getLineTraffic };

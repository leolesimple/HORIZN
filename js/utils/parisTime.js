'use strict';

/**
 * Heure de Paris, indépendante du fuseau du processus.
 * Les horaires GTFS IDFM sont exprimés en heure locale de Paris.
 */

const FORMAT = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Paris',
  hourCycle: 'h23',
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit',
});

/** Décompose un instant en champs de l'heure de Paris. */
function parisParts(date = new Date()) {
  const p = {};
  for (const { type, value } of FORMAT.formatToParts(date)) p[type] = Number(value);
  return {
    year: p.year, month: p.month, day: p.day,
    hour: p.hour, minute: p.minute, second: p.second,
    weekday: new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay(),
  };
}

/** Décalage Paris - UTC en ms à un instant donné. */
function _offsetMs(ms) {
  const p = parisParts(new Date(ms));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
}

/** Instant correspondant à une heure murale de Paris (les débordements d'heure sont acceptés). */
function parisWallToDate(year, month, day, hour = 0, minute = 0, second = 0) {
  const wall  = Date.UTC(year, month - 1, day, hour, minute, second);
  const guess = wall - _offsetMs(wall);
  return new Date(wall - _offsetMs(guess));
}

/** "HH:MM:SS" GTFS (au-delà de 24 h possible) → Date, pour le jour de service de `ref`. */
function gtfsTimeToDate(timeStr, ref = new Date()) {
  if (!timeStr) return null;
  const [h, m, s] = timeStr.split(':').map(Number);
  const { year, month, day } = parisParts(ref);
  return parisWallToDate(year, month, day, h, m, s || 0);
}

/** Date → ISO 8601 avec le décalage de Paris, ex. 2026-12-24T15:30:00+01:00. */
function toParisIso(date) {
  const ms     = date.getTime();
  const offset = _offsetMs(ms);
  const sign   = offset < 0 ? '-' : '+';
  const total  = Math.abs(offset) / 60000;
  const pad    = n => String(n).padStart(2, '0');
  return `${new Date(ms + offset).toISOString().slice(0, 19)}${sign}${pad(Math.floor(total / 60))}:${pad(total % 60)}`;
}

module.exports = { parisParts, parisWallToDate, gtfsTimeToDate, toParisIso };

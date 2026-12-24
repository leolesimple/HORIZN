import { mkdtempSync, readFileSync, renameSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');
const dir = mkdtempSync(join(tmpdir(), 'horizn-gtfs-'));
const path = join(dir, 'gtfs.db');
process.env.DATABASE_PATH = path;

// 25/12/2026 : un vendredi
const DAY = new Date('2026-12-25T11:00:00Z');

function build(file: string, { exceptions }: { exceptions: boolean }) {
  const db = new Database(file);
  db.exec(readFileSync(new URL('../db/schema.sql', import.meta.url), 'utf-8'));
  db.pragma('journal_mode = WAL'); // comme la base importée : GTFSService l'ouvre en lecture seule
  if (!exceptions) db.exec('DROP TABLE calendar_dates');
  db.exec(`
    INSERT INTO stops (stop_id) VALUES ('IDFM:a'), ('IDFM:b');
    INSERT INTO routes VALUES ('IDFM:C01740', 'L', 2, 'D282BE');
    INSERT INTO calendar VALUES
      ('semaine', 1,1,1,1,1,0,0, '20261201', '20261231'),
      ('supprime', 1,1,1,1,1,0,0, '20261201', '20261231'),
      ('ferie',    0,0,0,0,0,0,0, '20261201', '20261231');
  `);
  if (exceptions) db.exec(`
    INSERT INTO calendar_dates VALUES
      ('supprime', '20261225', 2), ('ferie', '20261225', 1), ('hors-calendar', '20261225', 1), ('semaine', '20261224', 2);
  `);
  const trip = db.prepare("INSERT INTO trips VALUES (?, 'IDFM:C01740', ?, NULL, 'POPU')");
  const time = db.prepare('INSERT INTO stop_times VALUES (?, ?, ?, ?, ?)');
  [['semaine', '10:00:00'], ['supprime', '11:00:00'], ['ferie', '12:00:00'], ['hors-calendar', '13:00:00']].forEach(([service, at]) => {
    trip.run(service, service);
    time.run(service, 'IDFM:a', at, at, 1);
    time.run(service, 'IDFM:b', at, at, 2);
  });
  db.close();
}

build(path, { exceptions: true });
const gtfs = require('../js/services/GTFSService.js');
const services = (rows: { tripId: string }[]) => rows.map(r => r.tripId).sort();
const scheduled = (opts: object) => services(gtfs.getScheduledDepartures('a', { horizon: 12, ...opts }));

beforeAll(() => vi.useFakeTimers({ now: new Date('2026-12-25T08:00:00Z'), toFake: ['Date'] }));
afterAll(() => vi.useRealTimers());

describe('exceptions de calendrier', () => {
  it('ajoute et retire les services du jour', () => {
    expect(services(gtfs.getDirectTrips(['IDFM:a'], ['IDFM:b'], DAY))).toEqual(['ferie', 'hors-calendar', 'semaine']);
    expect(scheduled({ stopIds: ['IDFM:a'] })).toEqual(['ferie', 'hors-calendar', 'semaine']);
    expect(gtfs.getDirectTrips(['IDFM:b'], ['IDFM:a'], DAY)).toEqual([]);
    expect(gtfs.getCalendarRange()).toEqual({ first: '20261201', last: '20261231' });
  });

  it('ne change rien sans stopIds, comme pour /next', () => {
    expect(services(gtfs.getScheduledDepartures('IDFM:a', { horizon: 12 }))).toEqual(['semaine', 'supprime']);
  });

  it('se limite au calendrier sur une base sans la table, rouverte après remplacement', () => {
    build(join(dir, 'ancienne.db'), { exceptions: false });
    renameSync(join(dir, 'ancienne.db'), path);
    expect(services(gtfs.getDirectTrips(['IDFM:a'], ['IDFM:b'], DAY))).toEqual(['semaine', 'supprime']);
    expect(scheduled({ stopIds: ['IDFM:a'] })).toEqual(['semaine', 'supprime']);
    expect(gtfs.getCalendarRange()).toEqual({ first: '20261201', last: '20261231' });
  });
});

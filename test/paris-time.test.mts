import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

const SCRIPT = `
const t = require('./js/utils/parisTime.js');
const winter = new Date('2026-12-24T22:30:00Z'), summer = new Date('2026-07-01T22:30:00Z');
console.log(JSON.stringify([
  t.gtfsTimeToDate('14:00:00', winter).toISOString(),
  t.gtfsTimeToDate('24:30:00', winter).toISOString(),
  t.gtfsTimeToDate('14:00:00', summer).toISOString(),
  t.gtfsTimeToDate('14:00:00', new Date('2026-10-25T10:00:00Z')).toISOString(),
  t.gtfsTimeToDate('14:00:00', new Date('2026-03-29T10:00:00Z')).toISOString(),
  t.parisParts(summer).weekday,
  t.toParisIso(summer),
]));`;

describe('parisTime', () => {
  it.each(['UTC', 'Europe/Paris', 'America/New_York'])('ne dépend pas du fuseau du processus (%s)', tz => {
    const out = execFileSync(process.execPath, ['-e', SCRIPT], { env: { ...process.env, TZ: tz }, encoding: 'utf-8' });
    expect(JSON.parse(out)).toEqual([
      '2026-12-24T13:00:00.000Z',
      '2026-12-24T23:30:00.000Z',
      '2026-07-02T12:00:00.000Z',
      '2026-10-25T13:00:00.000Z',
      '2026-03-29T12:00:00.000Z',
      4,
      '2026-07-02T00:30:00+02:00',
    ]);
  });
});

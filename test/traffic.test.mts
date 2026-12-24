import { mkdtempSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

process.env.CACHE_DB_PATH = join(mkdtempSync(join(tmpdir(), 'horizn-')), 'cache.db');
const require = createRequire(import.meta.url);
const axios = require('axios');
const traffic = require('../js/services/TrafficService.js');

it('distingue une panne, puis lit les lignes dans le bloc `lines` de PRIM', async () => {
  axios.defaults.adapter = async () => { throw new Error('PRIM coupé'); };
  expect(await traffic.getDisruptions()).toBeNull();

  axios.defaults.adapter = async (config: unknown) => ({
    status: 200, statusText: 'OK', headers: {}, config,
    data: {
      disruptions: [{ id: 'd1', title: 'Travaux', message: '<p>Fermé</p>' }, { id: 'd2', title: 'Orpheline' }],
      lines: [
        { id: 'line:IDFM:C01742', impactedObjects: [{ type: 'line', disruptionIds: ['d1'] }, { type: 'stop_point', disruptionIds: ['d1'] }] },
        { id: 'line:IDFM:C01727', impactedObjects: [{ type: 'line', disruptionIds: ['d1'] }] },
      ],
    },
  });
  const [first, second] = await traffic.getDisruptions();
  expect(first).toMatchObject({ message: 'Fermé', lineIds: ['line:IDFM:C01742', 'line:IDFM:C01727'] });
  expect(second.lineIds).toEqual([]);
});

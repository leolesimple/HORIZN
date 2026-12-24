import { afterEach, describe, expect, it } from 'vitest';
import { StopIndex } from '../src/mcp/stops.ts';
import { closeAll, fakeDeps, serve, type DepsOverrides } from './harness.mts';

afterEach(closeAll);

// 0,001° de latitude ≈ 111 m
const at = (metres: number) => ({ lat: 48.85 + metres / 111_195, lon: 2.35 });
const STOPS = [
  { arrid: '1', zdaid: '100', arrname: 'Loin', arrtype: 'metro', arrgeopoint: at(2500) },
  { arrid: '2', zdaid: '200', arrname: 'Proche', arrtype: 'bus', arrgeopoint: at(900) },
  { arrid: '3', zdaid: '200', arrname: 'Proche', arrtype: 'bus', arrgeopoint: at(100) },
  { arrid: '9', zdaid: '200', arrname: 'Proche', arrtype: 'bus', arrgeopoint: at(1200) },
  { arrid: '4', zdaid: '300', arrname: 'Moyen', arrtype: 'metro', arrgeopoint: at(500) },
  { arrid: '5', zdaid: '400', arrname: 'Hors', arrtype: 'metro', arrgeopoint: at(3500) },
  ...Array.from({ length: 40 }, (_, i) => ({ arrid: `b${i}`, zdaid: `${500 + i}`, arrname: 'Bus', arrtype: 'bus', arrgeopoint: at(600) })),
];

const connect = (over: DepsOverrides = {}) => serve(fakeDeps({ stops: new StopIndex(STOPS), ...over }));

describe('nearby_stops', () => {
  it('mesure au quai le plus proche et trie par distance', async () => {
    const { call } = await connect();
    expect((await call('nearby_stops', { ...at(0), limit: 2 })).lines).toEqual([
      "Autour de la position, à moins de 800 m à vol d'oiseau", 'm|id|arrêt|mode', '100|200|Proche|bus', '500|300|Moyen|metro',
    ]);
  });

  it('filtre par mode et plafonne rayon et nombre', async () => {
    const { call } = await connect();
    const metro = await call('nearby_stops', { ...at(0), mode: 'metro', radius: 99_999 });
    expect(metro.text).toContain('moins de 3000 m');
    expect(metro.lines.slice(2).map(l => l.split('|')[2])).toEqual(['Moyen', 'Loin']);
    expect((await call('nearby_stops', { ...at(0), limit: 999 })).lines).toHaveLength(32);
  });

  it('géocode une adresse et cite les autres correspondances', async () => {
    const { call } = await connect({ geocode: async () => [
      { name: '10 Rue A (Paris)', ...at(0) }, { name: '10 Rue A (Lyon)', ...at(9000) },
    ] });
    const { lines } = await call('nearby_stops', { address: '10 rue a' });
    expect(lines[0]).toContain('Autour de 10 Rue A (Paris)');
    expect(lines[1]).toMatch(/^Autres adresses .* : 10 Rue A \(Lyon\)\.$/);
  });

  it('refuse une saisie ambiguë, une adresse introuvable ou un géocodage en panne', async () => {
    const { call } = await connect();
    expect((await call('nearby_stops', {})).isError).toBe(true);
    expect((await call('nearby_stops', { lat: 48 })).isError).toBe(true);
    expect((await call('nearby_stops', { address: 'rue a', ...at(0) })).isError).toBe(true);
    expect((await call('nearby_stops', { address: 'rue a' })).text).toContain('introuvable');
    const down = await connect({ geocode: async () => { throw new Error('HTTP 500'); } });
    expect((await down.call('nearby_stops', { address: 'rue a' })).text).toContain('Géocodage indisponible');
  });
});

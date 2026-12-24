import { describe, expect, it } from 'vitest';
import { createGeocoder, createJourneySource } from '../src/mcp/prim.ts';

const body = (name: string) => Response.json({ Siri: { ServiceDelivery: { EstimatedTimetableDelivery: [
  { EstimatedJourneyVersionFrame: [{ EstimatedVehicleJourney: [{ VehicleJourneyName: [{ value: name }] }] }] },
] } } });

function source() {
  let time = 1_000_000;
  let fail = false;
  const calls: string[] = [];
  const get = createJourneySource(async path => {
    calls.push(path);
    if (fail) return new Response('', { status: 429 });
    return body(`T${calls.length}`);
  }, () => time);
  const name = async (line = 'C01739') => {
    const snapshot = await get(line);
    return [snapshot.journeys[0]!.VehicleJourneyName![0]!.value, snapshot.stale];
  };
  return { get, name, calls, advance: (ms: number) => { time += ms; }, break: () => { fail = true; } };
}

describe('horaires estimés', () => {
  it('fusionne les appels simultanés et garde la réponse 30 s', async () => {
    const s = source();
    await Promise.all([s.get('C01739'), s.get('C01739'), s.get('C01739')]);
    expect(s.calls).toEqual(['/estimated-timetable?LineRef=STIF%3ALine%3A%3AC01739%3A']);
    s.advance(29_000);
    await s.get('C01739');
    expect(s.calls).toHaveLength(1);
    s.advance(2_000);
    expect(await s.name()).toEqual(['T2', false]);
  });

  it("ressert la réponse de moins de 2 min en cas d'échec, sans retenter avant 30 s", async () => {
    const s = source();
    await s.get('C01739');
    s.break();
    s.advance(40_000);
    expect(await s.name()).toEqual(['T1', true]);
    await s.get('C01739');
    expect(s.calls).toHaveLength(2);
    s.advance(90_000);
    await expect(s.get('C01739')).rejects.toThrow('429');
  });
});

describe('géocodage', () => {
  it('lit les coordonnées, ignore les entrées sans position et met en cache', async () => {
    let calls = 0;
    const geocode = createGeocoder(async () => {
      calls++;
      return Response.json({ places: [
        { name: '1 Rue A', address: { coord: { lat: '48.5', lon: '2.5' } } },
        { name: 'sans position', address: {} },
      ] });
    });
    expect(await geocode('1 rue a')).toEqual([{ name: '1 Rue A', lat: 48.5, lon: 2.5 }]);
    await geocode(' 1 Rue A ');
    expect(calls).toBe(1);
  });
});

import { afterEach, describe, expect, it } from 'vitest';
import type { RawCall, RawJourney } from '../src/mcp/prim.ts';
import { closeAll, fakeDeps, serve, type DepsOverrides } from './harness.mts';

afterEach(closeAll);

const ROUTES = [{ route_id: 'IDFM:C01739', route_short_name: 'J', route_type: 2 }];

function call(order: number, name: string, over: Partial<RawCall> = {}): RawCall {
  return {
    Order: order,
    StopPointRef: { value: `STIF:StopArea:SP:${order * 100}:` },
    StopPointName: [{ value: name }],
    AimedArrivalTime: '2026-12-24T14:10:00.000Z',
    ExpectedArrivalTime: '2026-12-24T14:14:00.000Z',
    ArrivalPlatformName: { value: 'unknown' },
    DeparturePlatformName: { value: 'unknown' },
    ...over,
  };
}

const JOURNEY: RawJourney = {
  VehicleJourneyName: [{ value: '137633' }],
  TrainNumbers: { TrainNumberRef: ['137633'] },
  JourneyNote: [{ value: 'EAPE' }],
  OriginName: [{ value: 'Paris Saint-Lazare' }],
  DestinationName: [{ value: 'Ermont - Eaubonne' }],
  EstimatedCalls: { EstimatedCall: [
    call(4, 'Sannois', { ArrivalStatus: 'CANCELLED', DepartureStatus: 'CANCELLED' }),
    call(2, 'Argenteuil', { ArrivalStatus: 'ON_TIME', DepartureStatus: 'ON_TIME', ArrivalPlatformName: { value: '2' } }),
    call(3, 'Val', { ArrivalStatus: 'ON_TIME', DepartureStatus: 'CANCELLED' }),
  ] },
  RecordedCalls: { RecordedCall: [call(1, 'Saint-Lazare', { ActualDepartureTime: '2026-12-24T13:50:06.744Z' })] },
};

function connect(journeys: RawJourney[] = [JOURNEY], over: DepsOverrides = {}) {
  return serve(fakeDeps({
    gtfs: { getRoutes: () => ROUTES },
    getJourneys: async () => ({ journeys, fetchedAt: 0, stale: false }),
    ...over,
  }));
}

describe('train_info', () => {
  it('ordonne les arrêts, distingue desservis, à venir et supprimés, et repère le prochain', async () => {
    const { call: tool } = await connect();
    expect((await tool('train_info', { train: '137633', line: 'J' })).lines).toEqual([
      'Train 137633 EAPE, ligne J, Paris Saint-Lazare → Ermont - Eaubonne : prochain arrêt Argenteuil à 15:14 (retard 4 min), voie 2. 1 arrêt(s) supprimé(s).',
      'desservis|prévu|réel',
      'Saint-Lazare|15:10|14:50',
      'à venir|prévu|attendu|voie',
      'Argenteuil|15:10|15:14|2',
      'Val|15:10|15:14', // seul le départ est supprimé : l'arrêt reste desservi
      'Sannois|15:10|supprimé',
    ]);
  });

  it("n'invente pas l'heure réelle d'un arrêt desservi, et reconnaît un train arrivé", async () => {
    const { call: tool } = await connect([{ ...JOURNEY, RecordedCalls: { RecordedCall: [call(1, 'Saint-Lazare')] }, EstimatedCalls: {} }]);
    const { lines } = await tool('train_info', { train: '137633', line: 'J' });
    expect(lines[0]).toContain("plus aucun arrêt à venir");
    expect(lines.slice(1)).toEqual(['desservis|prévu', 'Saint-Lazare|15:10']);
  });

  it("signale un historique tronqué par la source", async () => {
    const { call: tool } = await connect([{ ...JOURNEY, RecordedCalls: {} }]);
    expect((await tool('train_info', { train: '137633', line: 'J' })).text).toContain('Premiers arrêts non fournis');
    const fromOrigin = await connect([{ ...JOURNEY, OriginName: [{ value: 'ARGENTEUIL' }], RecordedCalls: {} }]);
    expect((await fromOrigin.call('train_info', { train: '137633', line: 'J' })).text).not.toContain('non fournis');
  });

  it('propose des numéros quand le train est introuvable', async () => {
    const { call: tool } = await connect();
    expect(await tool('train_info', { train: '000000', line: 'J' }))
      .toMatchObject({ isError: true, text: expect.stringContaining('137633') });
  });

  it('annonce les données périmées et les pannes', async () => {
    const stale = await connect([JOURNEY], { getJourneys: async () => ({ journeys: [JOURNEY], fetchedAt: 0, stale: true }) });
    const result = await stale.call('train_info', { train: '137633', line: 'J' });
    expect(result.text).toContain('moins de 2 minutes');

    const down = await connect([], { getJourneys: async () => { throw new Error('HTTP 429'); } });
    expect((await down.call('train_info', { train: '137633', line: 'J' })).isError).toBe(true);
  });
});

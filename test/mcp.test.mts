import { afterEach, describe, expect, it } from 'vitest';
import type { RouteRow } from '../src/mcp/lines.ts';
import type { Disruption, RealtimeDeparture, ScheduledRow } from '../src/mcp/server.ts';
import { StopIndex } from '../src/mcp/stops.ts';
import { closeAll, fakeDeps, serve } from './harness.mts';

const RAW_STOPS = [
  { arrid: '1', zdaid: '100', arrname: 'Nation', arrtown: 'Paris 12e', arrtype: 'rail' },
  { arrid: '2', zdaid: '200', arrname: 'Nation', arrtown: 'Paris 12e', arrtype: 'metro' },
  { arrid: '3', zdaid: '200', arrname: 'Nation', arrtown: 'Paris 12e', arrtype: 'metro' },
  { arrid: '4', zdaid: '300', arrname: 'Lyon', arrtown: 'Maisons-Alfort', arrtype: 'bus' },
  { arrid: '5', zdaid: '400', arrname: 'Gare de Lyon', arrtown: 'Paris 12e', arrtype: 'rail' },
  { arrid: '7', zdaid: '700', arrname: 'Nanterre Préfecture', arrtype: 'rail', arrgeopoint: { lat: 48.8, lon: 2.2 } },
  { arrid: '8', zdaid: '701', arrname: 'Nanterre Ville', arrtype: 'rail', arrgeopoint: { lat: 48.9, lon: 2.2 } },
  { arrid: '6', zdaid: '500', arrname: 'Saint-Lazare', arrtown: 'Paris 9e', arrtype: 'metro' },
  ...Array.from({ length: 25 }, (_, i) => ({ arrid: `m${i}`, zdaid: `${600 + i}`, arrname: 'Mairie', arrtown: `Ville ${i}`, arrtype: 'bus' })),
];

const TERMINI: Record<string, { stopId: string; name: string }> = {
  boissy: { stopId: 'IDFM:8', name: 'Boissy-Saint-Léger' },
  ici: { stopId: 'IDFM:monomodalStopPlace:100', name: 'Nation' },
};

const ROUTES = [
  { route_id: 'IDFM:C01742', route_short_name: 'A', route_type: 2 },
  { route_id: 'IDFM:C01371', route_short_name: '1', route_type: 1 },
  { route_id: 'IDFM:C09999', route_short_name: '1', route_type: 3 },
  { route_id: 'IDFM:C01390', route_short_name: 'T2', route_type: 0 },
];

function live(over: Partial<RealtimeDeparture> = {}): RealtimeDeparture {
  return {
    line: 'STIF:Line::C01742:', destination: 'Marne-la-Vallée Chessy', mission: 'QIKY', trainNum: '123', quai: '2',
    times: { st: { departure: '2026-12-24T14:07:00Z' }, rt: { departure: '2026-12-24T14:05:00Z' } },
    aQuai: false, status: 'expected', delaySeconds: 120, ...over,
  };
}

function disruption(over: Partial<Disruption> = {}): Disruption {
  return {
    id: 'd1', title: 'RER A : trafic ralenti', message: 'Incident', cause: 'PERTURBATION', severity: 'PERTURBEE',
    applicationPeriods: [{ begin: '20261224T140000', end: '20261224T160000' }],
    impactedSections: [{ lineId: 'line:IDFM:C01742' }], lineIds: [], ...over,
  };
}

interface Options {
  realtime?: RealtimeDeparture[] | null;
  scheduled?: ScheduledRow[] | null;
  disruptions?: Disruption[] | null;
  routes?: RouteRow[];
}

afterEach(closeAll);

async function connect({ realtime = [], scheduled = [], disruptions = [], routes = ROUTES }: Options = {}) {
  const scheduleCalls: string[][] = [];
  const deps = fakeDeps({
    stops: new StopIndex(RAW_STOPS),
    gtfs: {
      hasService: () => scheduled !== null,
      getRoutes: () => routes,
      getRouteIdsAt: ids => (ids.includes('IDFM:3') ? ['IDFM:C01371'] : []),
      getScheduledDepartures: (_id, { stopIds }) => { scheduleCalls.push(stopIds); return scheduled ?? []; },
      getTermini: ids => new Map(ids.map(id => [id, TERMINI[id] ?? { stopId: 'IDFM:9', name: 'Ailleurs' }])),
    },
    departures: {
      getNextDepartures: async () => ({ departures: realtime ?? [], sources: { realtime: realtime !== null } }),
    },
    getDisruptions: async () => disruptions,
  });
  return { ...await serve(deps), scheduleCalls };
}

describe('serveur', () => {
  it('expose huit outils, tous en lecture seule en HTTP', async () => {
    const { client } = await connect();
    const { tools } = await client.listTools();
    expect(tools.map(t => t.name).sort()).toEqual([
      'line_icon', 'line_status', 'nearby_stops', 'next_departures', 'search_stop', 'timetable', 'timetable_pdf', 'train_info',
    ]);
    expect(tools.every(t => t.annotations?.readOnlyHint === true)).toBe(true);
  });

  it('répond en texte seul : un JSON structuré remplacerait le texte chez le client', async () => {
    const { call, client } = await connect();
    const { content, structured } = await call('search_stop', { query: 'nation' });
    expect(content).toHaveLength(1);
    expect(structured).toBeUndefined();
    expect((await client.listTools()).tools.some(t => t.outputSchema)).toBe(false);
  });
});

describe('search_stop', () => {
  it('ignore accents et abréviations, et joint les lignes', async () => {
    const { call } = await connect();
    expect((await call('search_stop', { query: 'st lazare' })).lines[1]).toMatch(/^500\|/);
    expect((await call('search_stop', { query: 'NATION', mode: 'metro' })).lines)
      .toEqual(['id|arrêt|commune|mode|lignes', '200|Nation|Paris 12e|metro|1']);
  });

  it('place la gare devant un arrêt de bus homonyme', async () => {
    const { call } = await connect();
    expect((await call('search_stop', { query: 'lyon' })).lines.slice(1).map(l => l.split('|')[0])).toEqual(['400', '300']);
    expect((await call('search_stop', { query: 'gare de nation' })).lines[1]).toContain('|Nation|');
  });

  it('plafonne limit côté serveur', async () => {
    const { call } = await connect();
    expect((await call('search_stop', { query: 'mairie', limit: 5000 })).lines).toHaveLength(21);
  });
});

describe('next_departures', () => {
  it('donne heure attendue, retard, voie et état, en heure de Paris', async () => {
    const { call } = await connect({ realtime: [
      live(),
      live({ mission: 'NANI', trainNum: 'NANI22', aQuai: true, delaySeconds: 30 }),
      live({ status: 'cancelled', delaySeconds: 0 }),
      live({ status: 'missed', delaySeconds: -90, destination: 'A|B' }),
    ] });
    expect((await call('next_departures', { stop: '100' })).lines).toEqual([
      'Nation 100 (rail), temps réel, 24/12/2026 15:00',
      'ligne|destination|train|heure|retard min|voie|état',
      'A|Marne-la-Vallée Chessy|QIKY 123|15:07|+2|2',
      'A|Marne-la-Vallée Chessy|NANI22|15:07||2|à quai',
      'A|Marne-la-Vallée Chessy|QIKY 123|15:07||2|supprimé',
      'A|A/B|QIKY 123|15:07|-1|2|missed',
      'Aucune perturbation signalée sur ces lignes.',
    ]);
  });

  it('écarte les trains en terminus, la voie « unknown » et les colonnes vides', async () => {
    const { call } = await connect({ realtime: [live({ destination: 'NATION' }), live({ quai: 'unknown', delaySeconds: 0 })] });
    expect((await call('next_departures', { stop: '100' })).lines.slice(1, -1))
      .toEqual(['ligne|destination|train|heure', 'A|Marne-la-Vallée Chessy|QIKY 123|15:07']);
  });

  it('se replie sur les horaires théoriques quand PRIM est coupé', async () => {
    const { call, scheduleCalls } = await connect({
      realtime: null,
      scheduled: [{ tripId: 't', routeId: 'IDFM:C01371', line: '1', destination: 'La Défense', departure: '15:10:00' }],
    });
    expect((await call('next_departures', { stop: '200' })).lines).toEqual([
      'Nation 200 (metro), horaires théoriques, 24/12/2026 15:00', 'ligne|destination|heure', '1|La Défense|15:10', 'Aucune perturbation signalée sur ces lignes.',
    ]);
    expect(scheduleCalls[0]).toEqual(expect.arrayContaining(['IDFM:2', 'IDFM:3']));
  });

  it('complète un temps réel trop court après le dernier train suivi de chaque ligne', async () => {
    const row = { routeId: 'IDFM:C01742', line: 'A', destination: 'NELY', tripId: 'boissy' };
    // Train suivi : prévu 15:05, attendu 15:07. La fiche le donne à 15:06 : même train
    const { call } = await connect({ realtime: [live()], scheduled: [
      { ...row, departure: '15:02:00' }, { ...row, departure: '15:06:00' }, { ...row, departure: '15:20:00' },
      { ...row, routeId: 'IDFM:C01371', line: '1', departure: '15:03:00' },
    ] });
    const { lines } = await call('next_departures', { stop: '100' });
    expect(lines[0]).toContain('temps réel puis horaires théoriques');
    const shown = lines.filter(l => /^[A1]\|/.test(l));
    expect(shown.map(l => l.match(/\d\d:\d\d/)![0])).toEqual(['15:03', '15:07', '15:20']);
    expect(shown.map(l => l.endsWith('théorique'))).toEqual([true, false, true]);
    const full = await call('next_departures', { stop: '100', limit: 1 });
    expect(full.text).not.toContain('théorique');
  });

  it('traduit le code mission et écarte les trains qui terminent ici', async () => {
    const row = { routeId: 'IDFM:C01742', line: 'A', departure: '15:10:00' };
    const { call } = await connect({ realtime: null, scheduled: [
      { ...row, tripId: 'boissy', destination: 'NELY' },
      { ...row, tripId: 'ici', destination: 'ZZZZ' },
    ] });
    const { lines } = await call('next_departures', { stop: '100', direction: 'boissy' });
    expect(lines.slice(2, -1)).toEqual(['A|Boissy-Saint-Léger|NELY|15:10']);
    expect((await call('next_departures', { stop: '100' })).lines).toHaveLength(4);
  });

  it('signale une panne totale comme une erreur', async () => {
    const { call } = await connect({ realtime: null, scheduled: null });
    expect((await call('next_departures', { stop: '100' })).isError).toBe(true);
  });

  it('filtre par ligne et par direction', async () => {
    const { call } = await connect({ realtime: [
      live(),
      live({ destination: 'Boissy-Saint-Léger' }),
      live({ line: 'STIF:Line::C01371:', destination: 'Boissy' }),
    ] });
    const { lines } = await call('next_departures', { stop: '100', line: 'RER A', direction: 'boissy saint leger' });
    expect(lines.slice(2, -1).map(l => l.split('|')[1])).toEqual(['Boissy-Saint-Léger']);
  });

  it('refuse un arrêt ou une ligne inconnus', async () => {
    const { call } = await connect({ realtime: [live()] });
    expect((await call('next_departures', { stop: '999' })).text).toContain('search_stop');
    expect((await call('next_departures', { stop: '100', line: 'ZZ' })).isError).toBe(true);
  });
});

describe('next_departures en un seul appel', () => {
  const heading = async (args: Record<string, unknown>) => {
    const { call } = await connect({ realtime: [live()] });
    return (await call('next_departures', args)).lines;
  };

  it('accepte un nom, préfère le train et cite les homonymes', async () => {
    const lines = await heading({ stop: 'nation' });
    expect(lines[0]).toContain('Nation 100 (rail)');
    expect(lines[1]).toBe('Autres arrêts possibles : Nation 200 (metro, Paris 12e)');
  });

  it("choisit l'arrêt desservi par la ligne, ou celui du mode, sans citer les autres", async () => {
    for (const args of [{ line: '1' }, { mode: 'metro' }]) {
      const lines = await heading({ stop: 'nation', ...args });
      expect(lines[0]).toContain('Nation 200 (metro)');
      expect(lines.join()).not.toContain('Autres arrêts');
    }
  });

  it('joint sur demande le logo des lignes affichées, sauf bus', async () => {
    const realtime = [live(), live(), live({ line: 'STIF:Line::C09999:' })];
    const { call } = await connect({ realtime });
    const { lines } = await call('next_departures', { stop: '100', icons: true });
    expect(lines.slice(-3)).toEqual(['Logos :', 'A (rail) :', '<svg viewBox="0 0 10 10"><rect width="10" height="10"/></svg>']);
    expect((await call('next_departures', { stop: '100' })).text).not.toContain('<svg');
  });

  it('donne la couleur des seules lignes affichées', async () => {
    const colored = ROUTES.map((r, i) => ({ ...r, route_color: `00000${i}` }));
    const { call } = await connect({ realtime: [live()], routes: colored });
    expect((await call('next_departures', { stop: '100' })).lines).toContain('Couleurs : A #000000');
  });

  it('ne propose pas d\'arrêt de bus pour une gare', async () => {
    expect((await heading({ stop: 'lyon' })).join()).not.toContain('Autres arrêts');
  });

  it('ne choisit pas entre des arrêts équivalents, sauf si la position les départage', async () => {
    const lines = await heading({ stop: 'nanterre' });
    expect(lines[0]).toContain('« nanterre » désigne plusieurs arrêts. Rappeler');
    expect(lines.slice(1).map(l => l.split('|')[0])).toEqual(['id', '700', '701']);
    expect(await heading({ stop: 'nanterre', lat: 48.9 })).toEqual(lines); // position incomplète

    const near = await heading({ stop: 'nanterre', lat: 48.901, lon: 2.2 });
    expect(near[0]).toContain('Nanterre Ville 701 (rail)');
    expect(near[1]).toBe("Arrêt le plus proche de la position (111 m à vol d'oiseau).");
    expect(near[2]).toContain('Nanterre Préfecture 700');
  });

  it('ne se sert pas de la position quand le nom suffit, ni sans arrêt localisé', async () => {
    expect((await heading({ stop: 'nation', lat: 48.9, lon: 2.2 }))[0]).toContain('Nation 100 (rail)');
    const mairies = await heading({ stop: 'mairie', lat: 48.9, lon: 2.2 });
    expect(mairies[0]).toContain('dont 10 listés');
    expect(mairies).toHaveLength(12);
  });

  it('montre tout quand la direction ne correspond à aucun terminus', async () => {
    const lines = await heading({ stop: '100', direction: 'Paris' });
    expect(lines[1]).toBe('Aucun terminus ne contient « Paris » : tous les passages sont listés.');
    expect(lines[3]).toContain('Marne-la-Vallée');
  });

  it('joint les perturbations des lignes affichées, les plus graves, et elles seules', async () => {
    const { call } = await connect({ realtime: [live()], disruptions: [
      ...Array.from({ length: 6 }, () => disruption()),
      disruption({ title: 'fermée', severity: 'BLOQUANTE' }),
      disruption({ title: 'métro', impactedSections: [{ lineId: 'line:IDFM:C01371' }] }),
    ] });
    const { lines, text } = await call('next_departures', { stop: '100' });
    expect(lines[3]).toBe('7 perturbation(s), détail avec line_status, les 5 plus graves :');
    expect(lines[5]).toContain('BLOQUANTE|A|perturbation|fermée');
    expect(lines).toHaveLength(10);
    expect(text).not.toContain('métro');
  });

  it("signale une ligne perturbée même sans aucun passage, et une panne de l'info trafic", async () => {
    const closed = await connect({ disruptions: [disruption({ title: 'fermée', impactedSections: [{ lineId: 'line:IDFM:C01371' }] })] });
    const { text } = await closed.call('next_departures', { stop: '200' });
    expect(text).toContain('Aucun passage trouvé');
    expect(text).toContain('|fermée|');
    const down = await connect({ realtime: [live()], disruptions: null });
    expect((await down.call('next_departures', { stop: '100' })).lines.at(-1)).toBe('Information trafic indisponible.');
  });
});

describe('line_status', () => {
  it("sans ligne, ne donne que les titres des perturbations en cours", async () => {
    const { call } = await connect({ disruptions: [
      disruption(),
      disruption({ title: 'futur', applicationPeriods: [{ begin: '20261225T080000', end: '20271225T100000' }] }),
      disruption({ title: 'bus', impactedSections: [{ lineId: 'line:IDFM:C09999' }] }),
      disruption({ title: null, message: 'Sans titre', applicationPeriods: [{ begin: null, end: '20270102T100000' }] }),
    ] });
    expect((await call('line_status', {})).lines).toEqual([
      '2 perturbation(s) en cours : train, métro et tram.',
      'gravité|lignes|cause|titre|période',
      'PERTURBEE|A|perturbation|RER A : trafic ralenti|du 24/12 14:00 au 24/12 16:00',
      'PERTURBEE|A|perturbation|Sans titre|au 02/01/2027 10:00',
    ]);
  });

  it('rattache par lineIds, trie par gravité et compte celles sans ligne', async () => {
    const { call } = await connect({ disruptions: [
      disruption({ title: 'sans-section', impactedSections: [], lineIds: ['line:IDFM:C01742'], message: 'tr&#232;s perturb&#xE9;' }),
      disruption({ title: 'bloquante', severity: 'BLOQUANTE' }),
      disruption({ title: 'inconnue', impactedSections: [] }),
    ] });
    expect((await call('line_status', { line: 'RER A' })).lines).toEqual([
      '2 perturbation(s) en cours : A (rail). 1 autre(s) sans ligne identifiée.',
      'BLOQUANTE | perturbation | du 24/12 14:00 au 24/12 16:00 | bloquante',
      'Incident',
      'PERTURBEE | perturbation | du 24/12 14:00 au 24/12 16:00 | sans-section',
      'très perturbé',
    ]);
  });

  it('résout le nom de ligne selon le mode', async () => {
    const { call } = await connect();
    expect((await call('line_status', { line: '1' })).text).toContain(': 1 (metro).');
    expect((await call('line_status', { line: '1', mode: 'bus' })).text).toContain(': 1 (bus).');
    expect((await call('line_status', { line: 'tram 2' })).text).toContain(': T2 (tram).');
  });

  it('plafonne la liste et la longueur des messages', async () => {
    const { call } = await connect({ disruptions: Array.from({ length: 40 }, () => disruption({ message: 'x'.repeat(900) })) });
    const { lines } = await call('line_status', { line: 'A' });
    expect(lines[0]).toContain('Les 30 plus graves');
    expect(lines).toHaveLength(61);
    expect(lines[2]).toHaveLength(600);
  });

  it("ne présente pas une panne comme un trafic normal", async () => {
    const { call } = await connect({ disruptions: null });
    expect(await call('line_status', { line: 'A' })).toMatchObject({ isError: true, text: expect.stringContaining('indisponible') });
  });
});

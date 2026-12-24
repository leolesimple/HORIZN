import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDocumentSaver } from '../src/mcp/documents.ts';
import type { TripRow } from '../src/mcp/server.ts';
import { StopIndex } from '../src/mcp/stops.ts';
import { closeAll, fakeDeps, serve, type DepsOverrides } from './harness.mts';

afterEach(closeAll);

const STOPS = [
  { arrid: '1', zdaid: '100', arrname: 'Houilles - Carrières-sur-Seine', arrtype: 'rail' },
  { arrid: '2', zdaid: '200', arrname: 'Asnières-sur-Seine', arrtype: 'rail' },
];
const ROUTES = [{ route_id: 'IDFM:C01740', route_short_name: 'L', route_type: 2 }];

function row(tripId: string, departure: string, arrival: string, over: Partial<TripRow> = {}): TripRow {
  return {
    tripId, routeId: 'IDFM:C01740', headsign: 'POPU', routeColor: 'D282BE',
    departure, arrival, fromSequence: 1, toSequence: 5, ...over,
  };
}

/** Lignes de la base par date civile. */
const DAYS: Record<string, TripRow[]> = {
  '2026-12-25': [
    row('nuit-veille', '00:09:20', '00:21:40'),
    row('matin', '05:02:10', '05:14:40'),
    row('soir', '23:41:20', '23:53:40'),
    row('soir-bis', '23:41:25', '23:53:50'),
    row('tard', '24:05:00', '24:18:00'),
  ],
  '2026-12-26': [
    row('nuit', '00:11:20', '00:23:40'),
    row('jour-suivant', '05:00:00', '05:12:00'),
  ],
};

function connect(over: DepsOverrides = {}, days: Record<string, TripRow[]> = DAYS) {
  return serve(fakeDeps({
    stops: new StopIndex(STOPS),
    gtfs: {
      getRoutes: () => ROUTES,
      getDirectTrips: (_from, _to, date) => days[date.toISOString().slice(0, 10)] ?? [],
      getTermini: ids => new Map(ids.map(id => [id, { stopId: 'x', name: 'Gare Saint-Lazare' }])),
    },
    ...over,
  }));
}

const QUERY = { from: '100', to: '200', date: '2026-12-25' };
/** Trajets affichés, tous groupes confondus. */
const times = (text: string) => text.match(/\b\d\d:\d\d-\d\d:\d\d(\(\d+\))?/g) ?? [];

describe('timetable', () => {
  it('couvre de 03:00 au lendemain 03:00, à la minute la plus proche, sans doublon', async () => {
    const { call } = await connect();
    expect((await call('timetable', QUERY)).lines).toEqual([
      'Houilles - Carrières-sur-Seine → Asnières-sur-Seine, 25/12/2026, journée entière : 4 trajet(s) direct(s), horaires théoriques',
      'Ligne L (rail) C01740 #D282BE',
      // arrivée 05:14:40 arrondie ; doublon de 23:41 fusionné ; 24:05 et 00:11 du lendemain lus en fin de journée
      'L POPU → Gare Saint-Lazare, 13 min : 05:02-05:15 23:41-23:54(12) 00:05-00:18 00:11-00:24(12)',
      '(n) : durée en minutes si différente.',
      'Départs entre 00:00 et 03:00 : le lendemain.',
    ]);
  });

  it('sépare les trains ou directions, sans mention inutile', async () => {
    const { call } = await connect({}, { '2026-12-25': [
      row('a', '10:00:00', '10:10:00'), row('b', '10:05:00', '10:15:00', { headsign: 'PACA' }), row('c', '10:20:00', '10:30:00'),
    ] });
    expect((await call('timetable', QUERY)).lines.slice(2)).toEqual([
      'L POPU → Gare Saint-Lazare, 10 min : 10:00-10:10 10:20-10:30',
      'L PACA → Gare Saint-Lazare, 10 min : 10:05-10:15',
    ]);
  });

  it('lit after et before dans la journée de service', async () => {
    const { call } = await connect();
    expect(times((await call('timetable', { ...QUERY, after: '23:00' })).text)).toHaveLength(3);
    const slot = await call('timetable', { ...QUERY, after: '23:00', before: '00:05' });
    expect(slot.text).toContain("à partir de 23:00, jusqu'à 00:05");
    expect(times(slot.text)).toEqual(['23:41-23:54', '00:05-00:18(13)']);
    expect((await call('timetable', { ...QUERY, after: '10:00', before: '09:00' })).isError).toBe(true);
  });

  it('garde le trajet le plus court sur une ligne en boucle', async () => {
    const loop = [
      row('boucle', '10:00:00', '10:30:00', { fromSequence: 1, toSequence: 9 }),
      row('boucle', '10:00:00', '10:10:00', { fromSequence: 1, toSequence: 4 }),
      row('boucle', '10:20:00', '10:30:00', { fromSequence: 6, toSequence: 9 }),
    ];
    const { call } = await connect({}, { '2026-12-25': loop });
    expect(times((await call('timetable', QUERY)).text)).toEqual(['10:00-10:10', '10:20-10:30']);
  });

  it('plafonne la liste et le dit', async () => {
    const many = Array.from({ length: 550 }, (_, i) => {
      const time = `${String(5 + Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}:00`;
      return row(`t${i}`, time, time);
    });
    const { call } = await connect({}, { '2026-12-25': many });
    const { text } = await call('timetable', QUERY);
    expect(text).toContain('550 trajet(s)');
    expect(text).toContain('limitée aux 500 premiers');
    expect(times(text)).toHaveLength(500);
  });

  it('accepte des noms, dans un même mode, et fait choisir si un nom est ambigu', async () => {
    const stops = new StopIndex([...STOPS,
      { arrid: '3', zdaid: '300', arrname: 'Nation', arrtype: 'rail' }, { arrid: '4', zdaid: '301', arrname: 'Nation', arrtype: 'metro' },
      { arrid: '5', zdaid: '302', arrname: 'Bastille', arrtype: 'metro' },
      { arrid: '6', zdaid: '303', arrname: 'Nanterre Ville', arrtype: 'rail' }, { arrid: '7', zdaid: '304', arrname: 'Nanterre Préfecture', arrtype: 'rail' },
    ]);
    const asked: string[][] = [];
    const { call } = await connect({ stops, gtfs: {
      getRoutes: () => ROUTES, getDirectTrips: (from, to) => { asked.push([from[0]!, to[0]!]); return []; },
    } });
    await call('timetable', { from: 'houilles', to: 'Asnieres' });
    await call('timetable', { from: 'Nation', to: 'Bastille' });
    expect([asked[0], asked[2]]).toEqual([
      [stops.gtfsIds('100')[0], stops.gtfsIds('200')[0]], [stops.gtfsIds('301')[0], stops.gtfsIds('302')[0]],
    ]);
    const tied = await call('timetable', { from: 'Houilles', to: 'Nanterre' });
    expect(tied.lines.slice(1).map(l => l.split('|')[0])).toEqual(['id', '304', '303']);
  });

  it('explique une date hors calendrier, une date impossible et un arrêt inconnu', async () => {
    const { call } = await connect();
    expect((await call('timetable', { ...QUERY, date: '2027-06-01' })).text).toContain('disponibles du 01/12/2026 au 31/01/2027');
    expect((await call('timetable', { ...QUERY, date: '2026-02-30' })).text).toContain('invalide');
    expect((await call('timetable', { ...QUERY, to: '999' })).text).toContain('999');
    expect((await call('timetable', { ...QUERY, to: '100' })).isError).toBe(true);
    const empty = await connect({}, {});
    expect((await empty.call('timetable', QUERY)).text).toContain('correspondances');
  });
});

describe('timetable_pdf', () => {
  it('en HTTP, joint le PDF sans rien écrire', async () => {
    const { call } = await connect();
    const { text, content } = await call('timetable_pdf', QUERY);
    expect(text).toContain('4 trajet(s), 1 page(s). PDF joint.');
    const resource = content.find(c => c.type === 'resource')!.resource!;
    expect(resource.mimeType).toBe('application/pdf');
    expect(Buffer.from(resource.blob, 'base64').subarray(0, 5).toString()).toBe('%PDF-');
  });

  it('en local, écrit le fichier sans jamais en remplacer un', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'horizn-pdf-'));
    const { call, client } = await connect({ saveDocument: createDocumentSaver(dir) });
    const first = await call('timetable_pdf', QUERY);
    const second = await call('timetable_pdf', QUERY);
    expect(first.text).toContain(`Fichier : ${join(dir, 'fiche-horaire_houilles-carrieres-sur-seine_asnieres-sur-seine_2026-12-25.pdf')}`);
    expect(second.text).toMatch(/-2\.pdf$/);
    expect(readdirSync(dir)).toHaveLength(2);
    expect(first.content.some(c => c.type === 'resource')).toBe(false);
    const tool = (await client.listTools()).tools.find(t => t.name === 'timetable_pdf')!;
    expect(tool.annotations?.readOnlyHint).toBe(false);
  });

  it('pagine et refuse une fiche vide', async () => {
    const many = Array.from({ length: 60 }, (_, i) => row(`t${i}`, `10:${String(i).padStart(2, '0')}:00`, '12:00:00'));
    const { call } = await connect({}, { '2026-12-25': many });
    expect(Number((await call('timetable_pdf', QUERY)).text.match(/(\d+) page/)![1])).toBeGreaterThan(2);
    const empty = await connect({}, {});
    expect((await empty.call('timetable_pdf', QUERY)).isError).toBe(true);
  });
});

describe('écriture des documents', () => {
  it('reste dans le dossier, sous un nom assaini', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'horizn-doc-'));
    writeFileSync(join(dir, 'a.pdf'), 'ancien');
    const save = createDocumentSaver(dir);
    expect(await save('../../a.pdf', Buffer.from('neuf'))).toBe(join(dir, 'a-2.pdf'));
    expect(await save('.caché é.pdf', Buffer.from('x'))).toBe(join(dir, 'cach-.pdf'));
    expect(readFileSync(join(dir, 'a.pdf'), 'utf-8')).toBe('ancien');
  });
});

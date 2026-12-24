import type { CallToolResult, McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { gtfsTimeToDate, parisParts, parisWallToDate, toParisIso } from '../../js/utils/parisTime.js';
import { askWhichStop, findStop } from './find-stop.ts';
import { MODES, lineCode, lineLabel, type Line, type LineIndex, type Mode } from './lines.ts';
import { renderTimetable } from './pdf.ts';
import type { McpDeps, TripRow } from './server.ts';
import {
  MISSION_CODE, READ_ONLY, failure, lineInput, loadLines, success,
} from './shared.ts';
import type { Stop } from './stops.ts';
import { normalize } from './text.ts';

const MAX_TEXT_TRIPS = 500;
const MAX_PDF_TRIPS = 1500;
const DAY = 86_400;
/**
 * La journée d'une fiche va de 03:00 au lendemain 03:00. L'offre IDFM classe une partie des trains
 * d'après minuit à la date civile suivante (00:11) et non en fin de journée de service (24:11).
 */
const DAY_START = 3 * 3600;

export interface Trip {
  line: Line;
  color: string | null;
  mission: string | null;
  destination: string | null;
  departure: string;
  arrival: string;
  /** Vrai si le départ a lieu après minuit, donc le lendemain de la date demandée. */
  nextDay: boolean;
  durationMinutes: number;
}

export interface Timetable {
  from: Stop;
  to: Stop;
  date: string;
  after: string | null;
  before: string | null;
  trips: Trip[];
}

interface Query {
  from: string;
  to: string;
  date?: string | undefined;
  line?: string | undefined;
  after?: string | undefined;
  before?: string | undefined;
}

const clock = z.string().trim().regex(/^([01]?\d|2[0-7]):[0-5]\d$/, 'Heure HH:MM attendue');

const stopInput = z.string().trim().min(2).max(100);

const inputShape = {
  from: stopInput.describe('Arrêt de départ : nom ou identifiant'),
  to: stopInput.describe("Arrêt d'arrivée : nom ou identifiant"),
  mode: z.enum(MODES).optional().describe('Pour un nom porté par plusieurs modes ; par défaut le train, puis le métro'),
  date: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date YYYY-MM-DD attendue').optional().describe("Défaut : aujourd'hui"),
  line: lineInput.optional().describe('Nom ou identifiant : "L", "RER A", "métro 14"'),
  after: clock.optional().describe('Départ à partir de HH:MM. Avant 03:00 = après minuit, en fin de journée'),
  before: clock.optional().describe("Départ jusqu'à HH:MM inclus, mêmes règles"),
};

export function registerTimetable(server: McpServer, deps: McpDeps): void {
  server.registerTool('timetable', {
    title: "Fiche horaire d'une journée",
    description: "Horaires théoriques d'une journée entre deux arrêts, trajets directs uniquement (sans correspondance). "
      + 'Texte compact, à mettre en forme : couleur et identifiant de chaque ligne, puis départs-arrivées.',
    inputSchema: z.object(inputShape),
    annotations: { ...READ_ONLY, openWorldHint: false },
  }, async input => {
    const located = locate(deps, input);
    if ('reply' in located) return located.reply;
    const result = buildTimetable(deps, located.query);
    if (typeof result === 'string') return failure(result);
    return success(result.trips.length ? renderText(result) : noTrip(result));
  });

  server.registerTool('timetable_pdf', {
    title: 'Fiche horaire en PDF',
    description: "Fiche horaire d'une journée en PDF, mêmes entrées que timetable. Document non officiel. "
      + (deps.saveDocument ? 'Le fichier est écrit sur ce poste, son chemin est renvoyé.' : 'Le PDF est joint à la réponse.'),
    inputSchema: z.object(inputShape),
    annotations: {
      readOnlyHint: !deps.saveDocument,
      destructiveHint: false,
      idempotentHint: !deps.saveDocument,
      openWorldHint: true,
    },
  }, async input => {
    const located = locate(deps, input);
    if ('reply' in located) return located.reply;
    const result = buildTimetable(deps, located.query);
    if (typeof result === 'string') return failure(result);
    if (!result.trips.length) return failure(noTrip(result));

    const printed = { ...result, trips: result.trips.slice(0, MAX_PDF_TRIPS) };
    const logos = new Map<string, string>();
    for (const { line, color } of printed.trips) {
      if (!logos.has(line.id)) logos.set(line.id, (await deps.getLineIcon(line, color)).svg);
    }
    const { data, pages } = await renderTimetable(printed, logos, deps.now());
    const fileName = `fiche-horaire_${slug(result.from.name)}_${slug(result.to.name)}_${result.date}.pdf`;

    let path: string | null = null;
    if (deps.saveDocument) {
      try {
        path = await deps.saveDocument(fileName, data);
      } catch (err) {
        return failure(`Écriture du PDF impossible : ${(err as Error).message}`);
      }
    }

    const summary = `Fiche horaire ${result.from.name} → ${result.to.name} du ${frenchDate(result.date)} : `
      + `${printed.trips.length} trajet(s), ${pages} page(s). ${path ? `Fichier : ${path}` : 'PDF joint.'}`;
    const response = success(summary);
    if (!path) {
      response.content.push({
        type: 'resource',
        resource: { uri: `infostation://fiches/${fileName}`, mimeType: 'application/pdf', blob: data.toString('base64') },
      });
    }
    return response;
  });
}

/** Un groupe par ligne et par train ou direction ; la durée la plus fréquente est mise en facteur. */
export function renderText({ from, to, date, after, before, trips }: Timetable): string {
  const shown = trips.slice(0, MAX_TEXT_TRIPS);
  const slot = [after && `à partir de ${after}`, before && `jusqu'à ${before}`].filter(Boolean).join(', ') || 'journée entière';
  const lines = new Map(shown.map(({ line, color }) => [line.id, `Ligne ${lineLabel(line)} ${line.id}${color ? ` #${color}` : ''}`]));
  const groups = Map.groupBy(shown, t => `${t.line.name} ${[t.mission, t.destination].filter(Boolean).join(' → ')}`.trim());
  let exceptions = false;
  const body = [
    `${from.name} → ${to.name}, ${frenchDate(date)}, ${slot} : ${trips.length} trajet(s) direct(s), horaires théoriques`,
    ...lines.values(),
    ...[...groups].map(([label, group]) => {
      const usual = mostFrequent(group.map(t => t.durationMinutes));
      exceptions ||= group.some(t => t.durationMinutes !== usual);
      return `${label}, ${usual} min : ${group.map(t => `${hour(t)}-${t.arrival.slice(11, 16)}`
        + (t.durationMinutes === usual ? '' : `(${t.durationMinutes})`)).join(' ')}`;
    }),
  ];
  return [
    ...body,
    ...(exceptions ? ['(n) : durée en minutes si différente.'] : []),
    ...(shown.some(t => t.nextDay) ? ['Départs entre 00:00 et 03:00 : le lendemain.'] : []),
    ...(shown.length < trips.length ? [`Liste limitée aux ${shown.length} premiers trajets : préciser after ou before.`] : []),
  ].join('\n');
}

/** Remplace les noms d'arrêts par leurs identifiants, dans un même mode ; sinon, la réponse à renvoyer. */
function locate(deps: McpDeps, query: Query & { mode?: Mode | undefined }): { query: Query } | { reply: CallToolResult } {
  const lines = loadLines(deps);
  const find = (input: string, mode = query.mode) => findStop(deps, lines, input, { line: query.line, mode, position: null });
  let from = find(query.from);
  let to = find(query.to, query.mode ?? from.stop?.mode ?? undefined);
  if (from.stop && !to.stop && !to.tied.length && !query.mode) {
    // « Nation » → « Bastille » : le départ existe en train, l'arrivée seulement en métro
    to = find(query.to);
    if (to.stop?.mode) {
      const sameMode = find(query.from, to.stop.mode);
      if (sameMode.stop) from = sameMode;
    }
  }
  for (const [input, { stop, tied }] of [[query.from, from], [query.to, to]] as const) {
    if (tied.length) return { reply: success(askWhichStop(deps, lines, input, tied, "Demander lequel à l'utilisateur, puis rappeler avec son identifiant.")) };
    if (!stop) return { reply: failure(`Arrêt « ${input} » inconnu. Essayer un nom plus court ou search_stop.`) };
  }
  return { query: { ...query, from: from.stop!.id, to: to.stop!.id } };
}

/** Trajets directs de la journée, ou un message d'erreur. `from` et `to` sont des identifiants. */
export function buildTimetable(deps: McpDeps, query: Query): Timetable | string {
  const from = deps.stops.get(query.from);
  const to = deps.stops.get(query.to);
  if (!from || !to) return `Arrêt ${from ? query.to : query.from} inconnu. Utiliser search_stop pour obtenir un identifiant.`;
  if (from.id === to.id) return 'Départ et arrivée identiques.';

  const today = parisParts(deps.now());
  const date = query.date ?? isoDate(today.year, today.month, today.day);
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  const noon = parisWallToDate(year, month, day, 12);
  if (toParisIso(noon).slice(0, 10) !== date) return `Date ${date} invalide.`;

  const after = query.after === undefined ? null : serviceSeconds(query.after);
  const before = query.before === undefined ? null : serviceSeconds(query.before);
  if (after !== null && before !== null && before < after) return 'before précède after.';

  const lines = loadLines(deps);
  if (!lines) return 'Horaires théoriques indisponibles.';
  let wanted: Set<string> | null = null;
  if (query.line) {
    const found = lines.resolve(query.line, { prefer: from.mode });
    if (!found.length) return `Ligne « ${query.line} » inconnue.`;
    wanted = new Set(found.map(l => l.id));
  }

  try {
    const range = deps.gtfs.getCalendarRange();
    if (!range) return 'Horaires théoriques indisponibles.';
    const compact = date.replaceAll('-', '');
    if (compact < range.first || compact > range.last) {
      return `Pas d'horaires pour le ${frenchDate(date)} : disponibles du ${frenchCompact(range.first)} au ${frenchCompact(range.last)}.`;
    }
    const trips = tripsOfDay(deps, lines, from.id, to.id, noon, parisWallToDate(year, month, day + 1, 12))
      .filter(t => (!wanted || wanted.has(t.trip.line.id))
        && (after === null || t.seconds >= after)
        && (before === null || t.seconds <= before))
      .map(t => t.trip);
    return { from, to, date, after: query.after ?? null, before: query.before ?? null, trips };
  } catch (err) {
    console.error(`[MCP] Fiche horaire impossible : ${(err as Error).message}`);
    return 'Horaires théoriques indisponibles.';
  }
}

function tripsOfDay(deps: McpDeps, lines: LineIndex, from: string, to: string, noon: Date, nextNoon: Date) {
  const fromIds = deps.stops.gtfsIds(from);
  const toIds = deps.stops.gtfsIds(to);
  const rows = [
    ...boardings(deps.gtfs.getDirectTrips(fromIds, toIds, noon))
      .map(row => ({ row, start: seconds(row.departure), end: seconds(row.arrival) }))
      .filter(r => r.start >= DAY_START),
    ...boardings(deps.gtfs.getDirectTrips(fromIds, toIds, nextNoon))
      .map(row => ({ row, start: seconds(row.departure) + DAY, end: seconds(row.arrival) + DAY }))
      .filter(r => r.start < DAY + DAY_START),
  ].sort((a, b) => a.start - b.start || a.end - b.end);

  const termini = deps.gtfs.getTermini(rows.filter(r => MISSION_CODE.test(r.row.headsign ?? '')).map(r => r.row.tripId));
  const seen = new Set<string>();
  return rows.flatMap(({ row, start, end }) => {
    const code = lineCode(row.routeId) ?? row.routeId;
    const line = lines.get(code) ?? { id: code, name: code, mode: null };
    const mission = MISSION_CODE.test(row.headsign ?? '') ? row.headsign : null;
    const departure = Math.round(start / 60);
    const arrival = Math.round(end / 60);
    // Un même train figure parfois dans plusieurs services actifs
    const key = `${line.id}|${mission ?? row.headsign}|${departure}|${arrival}`;
    if (seen.has(key)) return [];
    seen.add(key);
    return [{
      seconds: departure * 60,
      trip: {
        line,
        color: row.routeColor,
        mission,
        destination: mission ? termini.get(row.tripId)?.name ?? null : row.headsign,
        departure: instant(departure, noon),
        arrival: instant(arrival, noon),
        nextDay: departure * 60 >= DAY,
        durationMinutes: Math.round((end - start) / 60),
      },
    }];
  });
}

/** Ligne en boucle : une course peut passer deux fois par un arrêt, seul le trajet le plus court reste. */
function boardings(rows: TripRow[]): TripRow[] {
  const nearest = (input: TripRow[], key: (r: TripRow) => string, better: (a: TripRow, b: TripRow) => boolean) => {
    const kept = new Map<string, TripRow>();
    for (const row of input) {
      const known = kept.get(key(row));
      if (!known || better(row, known)) kept.set(key(row), row);
    }
    return [...kept.values()];
  };
  const first = nearest(rows, r => `${r.tripId}|${r.fromSequence}`, (a, b) => a.toSequence < b.toSequence);
  return nearest(first, r => `${r.tripId}|${r.toSequence}`, (a, b) => a.fromSequence > b.fromSequence);
}

function mostFrequent(values: number[]): number {
  const counts = Map.groupBy(values, v => v);
  return [...counts].reduce((best, entry) => (entry[1].length > best[1].length ? entry : best))[0];
}

function seconds(time: string): number {
  const [h, m, s] = time.split(':').map(Number) as [number, number, number?];
  return h * 3600 + m * 60 + (s ?? 0);
}

function serviceSeconds(time: string): number {
  const value = seconds(time);
  return value < DAY_START ? value + DAY : value;
}

function instant(minutes: number, noon: Date): string {
  return toParisIso(gtfsTimeToDate(`${Math.floor(minutes / 60)}:${minutes % 60}:00`, noon)!);
}

function isoDate(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function frenchDate(date: string): string {
  return date.split('-').reverse().join('/');
}

function frenchCompact(date: string): string {
  return `${date.slice(6, 8)}/${date.slice(4, 6)}/${date.slice(0, 4)}`;
}

function hour(trip: Trip): string {
  return trip.departure.slice(11, 16);
}

function noTrip({ from, to, date, after, before }: Timetable): string {
  return `Aucun trajet direct de ${from.name} (${from.mode ?? 'mode inconnu'}) à ${to.name} `
    + `le ${frenchDate(date)}${after || before ? ' sur ce créneau' : ''}. `
    + 'Les correspondances ne sont pas calculées, et chaque mode a son identifiant d’arrêt.';
}

function slug(name: string): string {
  return normalize(name).replaceAll(' ', '-').slice(0, 40) || 'arret';
}

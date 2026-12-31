import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { toParisIso } from '../../js/utils/parisTime.js';
import { lineLabel } from './lines.ts';
import type { RawCall, RawJourney } from './prim.ts';
import type { McpDeps } from './server.ts';
import { READ_ONLY, clockOf, failure, lineInput, loadLines, success, table } from './shared.ts';
import { normalize } from './text.ts';

const MAX_SUGGESTIONS = 8;
const LATE_SECONDS = 60;

interface Call {
  name: string | null;
  status: 'passed' | 'upcoming' | 'cancelled';
  atStop: boolean;
  aimed: string | null;
  /** Heure réelle si l'arrêt est desservi (null si la source ne la donne pas), attendue sinon. */
  observed: string | null;
  platform: string | null;
}

export function registerTrainInfo(server: McpServer, deps: McpDeps): void {
  server.registerTool('train_info', {
    title: "Détail d'un train",
    description: "Un train arrêt par arrêt, en temps réel : heures d'arrivée prévues, attendues et réelles, voies, prochain arrêt, suppressions.",
    inputSchema: z.object({
      train: z.string().trim().min(1).max(20).describe('Numéro renvoyé par next_departures, ex. "NANI22" ou "137633"'),
      line: lineInput.describe('Nom ou identifiant : "A", "J", "RER C", "C01742"'),
    }),
    annotations: READ_ONLY,
  }, async ({ train, line: input }) => {
    const lines = loadLines(deps);
    if (!lines) return failure('Référentiel des lignes indisponible. Réessayer plus tard.');
    const found = lines.resolve(input, { prefer: 'rail' });
    const line = found[0];
    if (!line) return failure(`Ligne « ${input} » inconnue.`);
    if (found.length > 1) {
      return failure(`Plusieurs lignes « ${input} » : préciser ${found.map(l => `${l.id} (${lineLabel(l)})`).join(' ou ')}.`);
    }

    let snapshot;
    try {
      snapshot = await deps.getJourneys(line.id);
    } catch {
      return failure(`Horaires en temps réel de la ligne ${line.name} indisponibles. Réessayer plus tard.`);
    }

    const wanted = train.replace(/\s+/g, '').toUpperCase();
    const journey = snapshot.journeys.find(j => numbersOf(j).some(n => n.toUpperCase() === wanted));
    if (!journey) {
      const others = suggestions(snapshot.journeys);
      return failure(others.length
        ? `Train « ${train} » introuvable sur la ligne ${line.name}. Trains suivis en ce moment : ${others.join(', ')}.`
        : `Aucun train numéroté suivi en ce moment sur la ligne ${line.name}.`);
    }

    const stops = callsOf(journey);
    const next = stops.find(stop => stop.status === 'upcoming') ?? null;
    const trainNumber = numbersOf(journey)[0]!;
    const mission = journey.JourneyNote?.[0]?.value;
    const cancelled = stops.filter(s => s.status === 'cancelled').length;
    const heading = [
      `Train ${trainNumber}${mission && !trainNumber.startsWith(mission) ? ` ${mission}` : ''}, ligne ${line.name},`,
      `${journey.OriginName?.[0]?.value || 'origine inconnue'} → ${journey.DestinationName?.[0]?.value || 'destination inconnue'} :`,
      next ? `${describeNext(next)}.` : cancelled === stops.length ? 'supprimé.' : 'plus aucun arrêt à venir.',
      cancelled && cancelled < stops.length ? `${cancelled} arrêt(s) supprimé(s).` : '',
      snapshot.stale ? 'Source indisponible : données de moins de 2 minutes.' : '',
      // L'ordre du premier arrêt ne vaut pas toujours 1, même quand la liste part bien de l'origine
      firstOrder(journey) > 1 && normalize(stops[0]?.name ?? '') !== normalize(journey.OriginName?.[0]?.value ?? '') ? 'Premiers arrêts non fournis par la source.' : '',
    ].filter(Boolean).join(' ');

    const split = next ? stops.indexOf(next) : stops.findLastIndex(s => s.status === 'passed') + 1;
    const row = (s: Call) => [s.name, clockOf(s.aimed), s.status === 'cancelled' ? 'supprimé' : clockOf(s.observed), s.platform];
    return success([
      heading,
      split > 0 ? table(['desservis', 'prévu', 'réel', 'voie'], stops.slice(0, split).map(row)) : '',
      split < stops.length ? table(['à venir (arrivée)', 'prévu', 'attendu', 'voie'], stops.slice(split).map(row)) : '',
    ].filter(Boolean).join('\n'));
  });
}

function numbersOf(journey: RawJourney): string[] {
  const refs = journey.TrainNumbers?.TrainNumberRef ?? [];
  return [journey.VehicleJourneyName?.[0]?.value, ...refs.map(ref => typeof ref === 'string' ? ref : ref.value)]
    .filter((n): n is string => !!n);
}

/** Les trains déjà partis et pas encore arrivés d'abord : ce sont ceux dont on parle. */
function suggestions(journeys: RawJourney[]): string[] {
  const running = (j: RawJourney): number =>
    j.RecordedCalls?.RecordedCall?.length && j.EstimatedCalls?.EstimatedCall?.length ? 0 : 1;
  const sorted = [...journeys].sort((a, b) => running(a) - running(b));
  return [...new Set(sorted.flatMap(j => numbersOf(j).slice(0, 1)))].slice(0, MAX_SUGGESTIONS);
}

function firstOrder(journey: RawJourney): number {
  const calls = [...journey.RecordedCalls?.RecordedCall ?? [], ...journey.EstimatedCalls?.EstimatedCall ?? []];
  return Math.min(...calls.map(c => c.Order ?? 1));
}

function callsOf(journey: RawJourney): Call[] {
  const recorded = (journey.RecordedCalls?.RecordedCall ?? []).map(raw => ({ raw, passed: true }));
  const estimated = (journey.EstimatedCalls?.EstimatedCall ?? []).map(raw => ({ raw, passed: false }));
  return [...recorded, ...estimated]
    .sort((a, b) => (a.raw.Order ?? 0) - (b.raw.Order ?? 0))
    .map(({ raw, passed }) => toCall(raw, passed));
}

function toCall(raw: RawCall, passed: boolean): Call {
  // Un arrêt dont seule l'arrivée ou seul le départ est supprimé reste desservi
  const statuses = [raw.ArrivalStatus, raw.DepartureStatus].filter(Boolean);
  const cancelled = statuses.length > 0 && statuses.every(s => s === 'CANCELLED');
  const aimed = [raw.AimedDepartureTime, raw.AimedArrivalTime];
  const observed = passed
    ? [raw.ActualDepartureTime, raw.ActualArrivalTime]
    : [raw.ExpectedDepartureTime, raw.ExpectedArrivalTime];
  // À venir, c'est l'arrivée du train qui compte
  if (!passed) { aimed.reverse(); observed.reverse(); }
  return {
    name: raw.StopPointName?.[0]?.value || null,
    status: cancelled ? 'cancelled' : passed ? 'passed' : 'upcoming',
    atStop: !passed && raw.ArrivalStatus === 'ARRIVED',
    aimed: iso(aimed[0]) ?? iso(aimed[1]),
    observed: iso(observed[0]) ?? iso(observed[1]),
    platform: platform(raw.DeparturePlatformName?.value) ?? platform(raw.ArrivalPlatformName?.value),
  };
}

function platform(value: string | undefined): string | null {
  return value && value.toLowerCase() !== 'unknown' ? value : null;
}

function iso(value: string | undefined): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : toParisIso(date);
}

function describeNext(call: Call): string {
  const at = clockOf(call.observed ?? call.aimed);
  const delay = call.observed && call.aimed ? (Date.parse(call.observed) - Date.parse(call.aimed)) / 1000 : 0;
  return `${call.atStop ? 'à quai à' : 'prochain arrêt'} ${call.name ?? 'inconnu'}`
    + (at ? ` à ${at}` : '')
    + (delay >= LATE_SECONDS ? ` (retard ${Math.round(delay / 60)} min)` : '')
    + (call.platform ? `, voie ${call.platform}` : '');
}

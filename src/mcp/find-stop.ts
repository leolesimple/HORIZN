import type { LineIndex, Mode } from './lines.ts';
import type { McpDeps } from './server.ts';
import { linesAt, table } from './shared.ts';
import type { Stop } from './stops.ts';

const MAX_OTHER_STOPS = 3;
const MAX_TIED_STOPS = 10;
const MAX_MATCHES = 50;

export interface FoundStop {
  stop: Stop | null;
  /** Autres arrêts à citer : homonymes d'un autre mode, ou écartés car plus loin. */
  others: Stop[];
  /** Arrêts entre lesquels rien ne permet de choisir ; `stop` est alors null. */
  tied: Stop[];
  /** Distance à la position fournie, si c'est elle qui a départagé. */
  distance?: number;
}

/**
 * Arrêt désigné par son identifiant ou son nom. À pertinence et mode égaux (« Nanterre »), la ligne demandée
 * puis la position départagent ; sinon le choix revient au client, qui connaît l'utilisateur.
 */
export function findStop(deps: McpDeps, lines: LineIndex | null, input: string, { line, mode, position }: {
  line?: string | undefined;
  mode?: Mode | undefined;
  position: { lat: number; lon: number } | null;
}): FoundStop {
  if (/^\d+$/.test(input)) return { stop: deps.stops.get(input), others: [], tied: [] };
  const found = deps.stops.match(input, MAX_MATCHES, mode);
  const served = line && lines ? found.filter(({ stop }) => {
    const wanted = new Set(lines.resolve(line, { prefer: stop.mode }).map(l => l.id));
    return linesAt(deps, lines, stop.id).some(l => wanted.has(l.id));
  }) : [];
  const candidates = served.length ? served : found;
  const best = candidates[0];
  if (!best) return { stop: null, others: [], tied: [] };

  const tied = candidates.filter(c => c.score === best.score && c.stop.mode === best.stop.mode).map(c => c.stop);
  if (tied.length > 1) {
    if (!position) return { stop: null, others: [], tied };
    const [nearest, ...farther] = tied
      .map(stop => ({ stop, distance: deps.stops.distance(stop.id, position.lat, position.lon) }))
      .sort((a, b) => a.distance - b.distance);
    if (nearest!.distance === Infinity) return { stop: null, others: [], tied };
    return { stop: nearest!.stop, others: farther.slice(0, MAX_OTHER_STOPS).map(f => f.stop), tied: [], distance: Math.round(nearest!.distance) };
  }
  // Pour une gare, les arrêts de bus voisins ne sont que du bruit : mode permet de les demander
  const others = candidates.slice(1).map(c => c.stop).filter(s => best.stop.mode === 'bus' || s.mode !== 'bus');
  return { stop: best.stop, others: others.slice(0, MAX_OTHER_STOPS), tied: [] };
}

export function stopTable(deps: McpDeps, lines: LineIndex | null, stops: Stop[]): string {
  return table(['id', 'arrêt', 'commune', 'mode', 'lignes'], stops.map(stop =>
    [stop.id, stop.name, stop.town, stop.mode, linesAt(deps, lines, stop.id).map(l => l.name).join(' ')]));
}

/** Demande au client de choisir entre des arrêts équivalents. */
export function askWhichStop(deps: McpDeps, lines: LineIndex | null, input: string, tied: Stop[], hint: string): string {
  return `« ${input} » désigne plusieurs arrêts${tied.length > MAX_TIED_STOPS ? `, dont ${MAX_TIED_STOPS} listés` : ''}. ${hint}\n`
    + stopTable(deps, lines, tied.slice(0, MAX_TIED_STOPS));
}

export function describeStop({ id, name, town, mode }: Stop): string {
  return `${name} ${id} (${[mode, town].filter(Boolean).join(', ')})`;
}

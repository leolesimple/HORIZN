import { readFileSync } from 'node:fs';
import type { Mode } from './lines.ts';
import { normalize } from './text.ts';

export interface Stop {
  id: string;
  name: string;
  town: string | null;
  mode: Mode | null;
}

export interface RawStop {
  arrid: string;
  zdaid: string;
  arrname: string;
  arrtown?: string | null;
  arrtype?: string | null;
  arrgeopoint?: { lat: number; lon: number } | null;
}

interface IndexedStop extends Stop {
  nameKey: string;
  fullKey: string;
  quayIds: string[];
  points: { lat: number; lon: number }[];
}

const MODE_RANK: Record<string, number> = { rail: 0, metro: 1, tram: 2, bus: 3 };

/** Recherche locale d'arrêts : aucun appel à une API externe. */
export class StopIndex {
  readonly #byId = new Map<string, IndexedStop>();

  constructor(raw: RawStop[]) {
    for (const row of raw) {
      const known = this.#byId.get(row.zdaid);
      if (known) {
        known.quayIds.push(row.arrid);
        if (row.arrgeopoint) known.points.push(row.arrgeopoint);
        continue;
      }
      const nameKey = normalize(row.arrname);
      this.#byId.set(row.zdaid, {
        id: row.zdaid,
        name: row.arrname,
        town: row.arrtown ?? null,
        mode: (row.arrtype as Mode) ?? null,
        nameKey,
        fullKey: `${nameKey} ${normalize(row.arrtown ?? '')}`.trim(),
        quayIds: [row.arrid],
        points: row.arrgeopoint ? [row.arrgeopoint] : [],
      });
    }
  }

  static fromFile(path: string): StopIndex {
    try {
      return new StopIndex(JSON.parse(readFileSync(path, 'utf-8')) as RawStop[]);
    } catch (err) {
      console.error(`[MCP] Référentiel des arrêts illisible (${path}) : ${(err as Error).message}`);
      return new StopIndex([]);
    }
  }

  get size(): number {
    return this.#byId.size;
  }

  get(id: string): Stop | null {
    const stop = this.#byId.get(id);
    return stop ? toStop(stop) : null;
  }

  /** stop_id GTFS de la zone : la zone elle-même pour le train, ses quais pour les autres modes. */
  gtfsIds(id: string): string[] {
    const quays = this.#byId.get(id)?.quayIds ?? [];
    return [`IDFM:monomodalStopPlace:${id}`, ...quays.map(quay => `IDFM:${quay}`)];
  }

  /** Arrêts à moins de `radius` mètres à vol d'oiseau, mesurés au quai le plus proche. */
  near(lat: number, lon: number, radius: number, limit: number, mode?: Mode): (Stop & { distance: number })[] {
    const found: (Stop & { distance: number })[] = [];
    for (const stop of this.#byId.values()) {
      if (mode && stop.mode !== mode) continue;
      let best = Infinity;
      for (const point of stop.points) best = Math.min(best, meters(lat, lon, point.lat, point.lon));
      if (best <= radius) found.push({ ...toStop(stop), distance: Math.round(best) });
    }
    return found.sort((a, b) => a.distance - b.distance).slice(0, limit);
  }

  /** Distance en mètres au quai le plus proche, Infinity si l'arrêt n'est pas localisé. */
  distance(id: string, lat: number, lon: number): number {
    return Math.min(Infinity, ...(this.#byId.get(id)?.points ?? []).map(point => meters(lat, lon, point.lat, point.lon)));
  }

  search(query: string, limit: number, mode?: Mode): Stop[] {
    return this.match(query, limit, mode).map(({ stop }) => stop);
  }

  /** Résultats de recherche avec leur score : à score et mode égaux, rien ne permet de choisir. */
  match(query: string, limit: number, mode?: Mode): { stop: Stop; score: number }[] {
    const key = normalize(query);
    if (!key) return [];
    // "gare de Nation" n'est le nom d'aucun arrêt : on cherche aussi sans le préfixe
    const short = key.replace(/^(?:gare|station|arret) (?:de |du |d |des )?(?=.)/, '');
    const keys = short === key ? [key] : [key, short];

    const scored: { stop: IndexedStop; score: number }[] = [];
    for (const stop of this.#byId.values()) {
      if (mode && stop.mode !== mode) continue;
      const score = scoreOf(stop, keys);
      if (score !== null) scored.push({ stop, score });
    }

    return scored
      .sort((a, b) =>
        a.score - b.score
        || (MODE_RANK[a.stop.mode ?? ''] ?? 4) - (MODE_RANK[b.stop.mode ?? ''] ?? 4)
        || b.stop.quayIds.length - a.stop.quayIds.length
        || a.stop.fullKey.localeCompare(b.stop.fullKey))
      .slice(0, limit)
      .map(({ stop, score }) => ({ stop: toStop(stop), score }));
  }
}

/** Plus petit = plus pertinent. À pertinence proche, une gare ou une station passe devant un arrêt de bus. */
function scoreOf(stop: IndexedStop, keys: string[]): number | null {
  const tokens = stop.fullKey.split(' ');
  let best: number | null = null;
  for (const [i, key] of keys.entries()) {
    let score: number;
    if (stop.nameKey === key || stop.fullKey === key) score = 0;
    else if (!key.split(' ').every(word => tokens.some(token => token.startsWith(word)))) continue;
    else if (` ${stop.nameKey} `.includes(` ${key} `)) score = 1;
    else score = 3;
    score += (stop.mode === 'bus' ? 1.5 : 0) + i * 0.5;
    if (best === null || score < best) best = score;
  }
  return best;
}

function meters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const rad = Math.PI / 180;
  const a = Math.sin((lat2 - lat1) * rad / 2) ** 2
    + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin((lon2 - lon1) * rad / 2) ** 2;
  return 12_742_000 * Math.asin(Math.sqrt(a));
}

function toStop({ id, name, town, mode }: IndexedStop): Stop {
  return { id, name, town, mode };
}

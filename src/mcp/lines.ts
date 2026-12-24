import { normalize } from './text.ts';

export const MODES = ['rail', 'metro', 'tram', 'bus'] as const;
export type Mode = (typeof MODES)[number];

export interface Line {
  id: string;
  name: string;
  mode: Mode | null;
}

export interface RouteRow {
  route_id: string;
  route_short_name: string | null;
  route_type: number | null;
  route_color?: string | null;
}

const MODE_BY_ROUTE_TYPE: Record<number, Mode> = { 0: 'tram', 1: 'metro', 2: 'rail', 3: 'bus' };
const MODE_PREFIX = /^(?:ligne |line )?(?:(rer|transilien|train|metro|tramway|tram|bus) )?(?:ligne |line )?(.+)$/;
const MODE_BY_PREFIX: Record<string, Mode> = {
  rer: 'rail', transilien: 'rail', train: 'rail', metro: 'metro', tramway: 'tram', tram: 'tram', bus: 'bus',
};

/** Extrait "C01742" de "STIF:Line::C01742:", "IDFM:C01742" ou "line:IDFM:C01742". */
export function lineCode(ref: string | null | undefined): string | null {
  return ref?.match(/(?:^|:)(C\d{5})(?::|$)/)?.[1] ?? null;
}

export function lineLabel(line: Line): string {
  return line.mode ? `${line.name} (${line.mode})` : line.name;
}

export class LineIndex {
  readonly #byId = new Map<string, Line>();

  constructor(rows: RouteRow[]) {
    for (const row of rows) {
      const id = lineCode(row.route_id);
      if (!id) continue;
      this.#byId.set(id, {
        id,
        name: row.route_short_name ?? id,
        mode: MODE_BY_ROUTE_TYPE[row.route_type ?? -1] ?? null,
      });
    }
  }

  get(id: string | null): Line | null {
    return (id && this.#byId.get(id)) || null;
  }

  /**
   * Lignes correspondant à une saisie libre ("C", "RER C", "métro 14", "C01727").
   * `mode` est une contrainte ; `prefer` départage un nom porté par plusieurs modes
   * ("1" à un arrêt de bus). Sans indication, une ligne ferrée passe devant un bus.
   */
  resolve(input: string, { mode, prefer }: { mode?: Mode | undefined; prefer?: Mode | null } = {}): Line[] {
    const code = input.trim().toUpperCase().match(/\bC\d{5}\b/)?.[0];
    if (code) {
      const line = this.#byId.get(code);
      return line ? [line] : [];
    }

    const [, prefix, rest = ''] = normalize(input).match(MODE_PREFIX) ?? [];
    const wantedMode = mode ?? (prefix ? MODE_BY_PREFIX[prefix] : undefined);
    const names = new Set([rest]);
    if (wantedMode === 'tram') names.add(`t${rest}`);

    const matches = [...this.#byId.values()].filter(
      line => names.has(normalize(line.name)) && (!wantedMode || line.mode === wantedMode),
    );
    if (wantedMode) return matches;
    const preferred = matches.filter(line => line.mode === prefer);
    if (prefer && preferred.length) return preferred;
    const rapid = matches.filter(line => line.mode !== 'bus' && line.mode !== null);
    return rapid.length ? rapid : matches;
  }
}

import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { MODES } from './lines.ts';
import type { Address } from './prim.ts';
import type { McpDeps } from './server.ts';
import { READ_ONLY, failure, linesAt, loadLines, success, table } from './shared.ts';

const DEFAULT_RADIUS = 800;
const MAX_RADIUS = 3000;
const DEFAULT_STOPS = 10;
const MAX_STOPS = 30;

export function registerNearbyStops(server: McpServer, deps: McpDeps): void {
  server.registerTool('nearby_stops', {
    title: "Arrêts autour d'une adresse",
    description: "Arrêts proches d'une adresse ou d'une position, avec leurs lignes et la distance à vol d'oiseau. "
      + 'Enchaîner avec next_departures.',
    inputSchema: z.object({
      address: z.string().trim().min(3).max(200).optional().describe('Adresse avec la commune. Sinon, fournir lat et lon'),
      lat: z.number().min(-90).max(90).optional(),
      lon: z.number().min(-180).max(180).optional(),
      mode: z.enum(MODES).optional().describe('rail = RER, Transilien et TER'),
      radius: z.number().int().min(1).default(DEFAULT_RADIUS).describe(`Rayon en mètres, plafonné à ${MAX_RADIUS}`),
      limit: z.number().int().min(1).default(DEFAULT_STOPS).describe(`Nombre d'arrêts, plafonné à ${MAX_STOPS}`),
    }),
    annotations: READ_ONLY,
  }, async ({ address, lat, lon, mode, radius, limit }) => {
    const position = lat !== undefined && lon !== undefined;
    if (address ? lat !== undefined || lon !== undefined : !position) {
      return failure('Fournir soit address, soit lat et lon.');
    }
    if (!deps.stops.size) return failure('Référentiel des arrêts indisponible.');

    let origin: { name: string | null; lat: number; lon: number };
    let alternatives: Address[] = [];
    if (address) {
      let found: Address[];
      try {
        found = await deps.geocode(address);
      } catch {
        return failure("Géocodage indisponible. Réessayer plus tard, ou fournir lat et lon.");
      }
      const [first, ...others] = found;
      if (!first) return failure("Adresse introuvable en Île-de-France. Préciser le numéro, la voie et la commune.");
      origin = first;
      alternatives = others;
    } else {
      origin = { name: null, lat: lat!, lon: lon! };
    }

    const distance = Math.min(radius, MAX_RADIUS);
    const lines = loadLines(deps);
    const stops = deps.stops.near(origin.lat, origin.lon, distance, Math.min(limit, MAX_STOPS), mode);
    const where = origin.name ?? 'la position';
    const others = alternatives.length
      ? `\nAutres adresses possibles, à confirmer si ce n'est pas la bonne : ${alternatives.map(a => a.name).join(' ; ')}.`
      : '';
    if (!stops.length) {
      return success(`Aucun arrêt à moins de ${distance} m à vol d'oiseau de ${where}. Augmenter radius (maximum ${MAX_RADIUS}).${others}`);
    }
    return success(`Autour de ${where}, à moins de ${distance} m à vol d'oiseau${others}\n`
      + table(['m', 'id', 'arrêt', 'mode', 'lignes'], stops.map(stop =>
        [stop.distance, stop.id, stop.name, stop.mode, linesAt(deps, lines, stop.id).map(l => l.name).join(' ')])));
  });
}

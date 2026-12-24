import { createRequire } from 'node:module';
import type { Request, RequestHandler, Response } from 'express';
import { LineIndex, type RouteRow } from '../mcp/lines.ts';
import type { LineIconService } from './service.ts';

const require = createRequire(import.meta.url);
const { rateLimitPublic } = require('../../js/middleware/rateLimit.js') as { rateLimitPublic: RequestHandler };
const { requireFrontend } = require('../../js/middleware/auth.js') as { requireFrontend: RequestHandler };

const CACHE_LOGO = 'public, max-age=86400, stale-while-revalidate=604800';
// Un badge de repli doit laisser sa chance au vrai logo
const CACHE_BADGE = 'public, max-age=3600';

interface RouteDeps {
  gtfs: { isAvailable(): boolean; getRoutes(): RouteRow[] };
  getLineIcon: LineIconService;
  /** En maintenance, les logos connus restent servis mais aucune source externe n'est appelée. */
  isMaintenance(): boolean;
}

/** Chaîne complète de `GET /line-icon/:lineId`. */
export function lineIconRoute({ gtfs, getLineIcon, isMaintenance }: RouteDeps): RequestHandler[] {
  const handler = async (req: Request, res: Response): Promise<void> => {
    const lineId = String(req.params.lineId);
    if (!/^C\d{5}$/.test(lineId)) {
      res.status(400).json({ error: 'Paramètre lineId invalide. Format attendu : C00000.' });
      return;
    }

    let rows: RouteRow[];
    try {
      if (!gtfs.isAvailable()) throw new Error('base absente');
      rows = gtfs.getRoutes();
    } catch (err) {
      console.error(`[ERROR] /line-icon ${lineId}: ${(err as Error).message}`);
      res.status(503).json({ error: 'Référentiel des lignes indisponible.' });
      return;
    }
    const line = new LineIndex(rows).get(lineId);
    if (!line) {
      res.status(404).json({ error: `Ligne ${lineId} inconnue.` });
      return;
    }

    const color = rows.find(row => row.route_id === `IDFM:${lineId}`)?.route_color ?? null;
    const { svg, source } = await getLineIcon(line, color, { remote: !isMaintenance() });
    res.vary('Origin');
    res.set({
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'Cache-Control': source === 'generated' ? CACHE_BADGE : CACHE_LOGO,
      // Le SVG peut venir d'un tiers : ouvert directement, il ne doit rien exécuter ni charger
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      'X-Icon-Source': source,
    });
    // send() calcule l'ETag et répond 304 si le client a déjà cette version
    res.send(Buffer.from(svg));
  };

  return [rateLimitPublic, requireFrontend, handler];
}

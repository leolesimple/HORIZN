import { fileURLToPath } from 'node:url';
import { primRequest } from '../mcp/prim.ts';
import { createLineIconService } from './service.ts';

/** Service unique, partagé par la route /line-icon et les fiches PDF. */
export const getLineIcon = createLineIconService({
  request: primRequest(process.env.PRIM_API_KEY),
  cacheDir: fileURLToPath(new URL('../../data/line-icons', import.meta.url)),
  brandDir: fileURLToPath(new URL('../../assets/brand/lines', import.meta.url)),
});

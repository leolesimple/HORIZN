import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { getLineIcon } from '../line-icons/instance.ts';
import { createGeocoder, createJourneySource, primRequest } from './prim.ts';
import type { McpDeps } from './server.ts';
import { StopIndex } from './stops.ts';

const require = createRequire(import.meta.url);
const departures = require('../../js/services/DeparturesService.js') as McpDeps['departures'];
const gtfs = require('../../js/services/GTFSService.js') as McpDeps['gtfs'];
const traffic = require('../../js/services/TrafficService.js') as Pick<McpDeps, 'getDisruptions'>;
const { version } = require('../../package.json') as { version: string };

const STOPS_PATH = process.env.STOPS_MAP_PATH
  || fileURLToPath(new URL('../../json/arrets-stopPoint.json', import.meta.url));

const prim = primRequest(process.env.PRIM_API_KEY);

/** Services réels de HORIZN, communs aux transports HTTP et stdio. */
export const deps: McpDeps = {
  stops: StopIndex.fromFile(STOPS_PATH),
  gtfs,
  departures,
  getDisruptions: traffic.getDisruptions,
  getJourneys: createJourneySource(prim),
  geocode: createGeocoder(prim),
  getLineIcon,
  now: () => new Date(),
  version,
};

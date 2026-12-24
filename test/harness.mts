import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { createMcpServer, type McpDeps } from '../src/mcp/server.ts';
import { StopIndex } from '../src/mcp/stops.ts';

export const NOW = new Date('2026-12-24T14:00:00Z'); // 15:00 à Paris

export type DepsOverrides = Partial<Omit<McpDeps, 'gtfs'>> & { gtfs?: Partial<McpDeps['gtfs']> };

/** Dépendances sans réseau ni base ; chaque test remplace ce qu'il observe. */
export function fakeDeps({ gtfs, ...over }: DepsOverrides = {}): McpDeps {
  return {
    stops: new StopIndex([]),
    gtfs: {
      isAvailable: () => true,
      hasService: () => true,
      getRoutes: () => [],
      getRouteIdsAt: () => [],
      getScheduledDepartures: () => [],
      getTermini: () => new Map(),
      getDirectTrips: () => [],
      getCalendarRange: () => ({ first: '20261201', last: '20270131' }),
      ...gtfs,
    },
    departures: { getNextDepartures: async () => ({ departures: [], sources: { realtime: true } }) },
    getDisruptions: async () => [],
    getJourneys: async () => ({ journeys: [], fetchedAt: NOW.getTime(), stale: false }),
    geocode: async () => [],
    getLineIcon: async () => ({ svg: '<svg viewBox="0 0 10 10"><rect width="10" height="10"/></svg>', source: 'local' }),
    now: () => NOW,
    version: 'test',
    ...over,
  };
}

const cleanups: (() => Promise<unknown>)[] = [];

export async function closeAll(): Promise<void> {
  for (const fn of cleanups.splice(0).reverse()) await fn();
}

/** Serveur MCP en HTTP sur un port libre, avec son client. */
export async function serve(deps: McpDeps) {
  const node = toNodeHandler(createMcpHandler(() => createMcpServer(deps)));
  const http: Server = createServer((req, res) => void node(req, res));
  await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve));
  cleanups.push(() => new Promise(resolve => { http.close(resolve); http.closeAllConnections(); }));

  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${(http.address() as AddressInfo).port}/`)));
  cleanups.push(() => client.close());

  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args });
    const content = result.content as { type: string; text: string; resource?: { mimeType: string; blob: string; uri: string } }[];
    return { isError: result.isError === true, text: content[0]!.text, lines: content[0]!.text.split('\n'), content, structured: result.structuredContent };
  };
  return { client, call };
}

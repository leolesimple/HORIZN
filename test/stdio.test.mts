import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { expect, it } from 'vitest';

it('répond en stdio, quel que soit le dossier de lancement', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'horizn-stdio-'));
  const stops = join(dir, 'stops.json');
  writeFileSync(stops, JSON.stringify([{ arrid: '1', zdaid: '100', arrname: 'Nation', arrtown: 'Paris', arrtype: 'metro' }]));

  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL('../src/mcp/stdio.ts', import.meta.url))],
    cwd: dir,
    env: { STOPS_MAP_PATH: stops, CACHE_DB_PATH: join(dir, 'cache.db'), DATABASE_PATH: join(dir, 'absente.db') },
    stderr: 'ignore',
  }));
  try {
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(8);
    // En stdio, la fiche PDF est écrite sur le disque : l'outil ne peut pas se dire en lecture seule
    expect(tools.find(t => t.name === 'timetable_pdf')!.annotations)
      .toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: false });
    const result = await client.callTool({ name: 'search_stop', arguments: { query: 'nation' } });
    expect(result.content).toEqual([{ type: 'text', text: 'id|arrêt|commune|mode\n100|Nation|Paris|metro' }]);
  } finally {
    await client.close();
  }
});

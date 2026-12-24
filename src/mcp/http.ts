import { toNodeHandler } from '@modelcontextprotocol/node';
import { createMcpHandler } from '@modelcontextprotocol/server';
import type { Request, Response } from 'express';
import { deps } from './deps.ts';
import { createMcpServer } from './server.ts';
import { loadInfostationSkills } from './skills.ts';

// Pas d'await ici : js/index.js charge ce module par require()
const skills = loadInfostationSkills();

const handler = toNodeHandler(createMcpHandler(async () => createMcpServer({ ...deps, extensions: [await skills] }), {
  onerror: err => console.error(`[MCP] ${err.message}`),
}));

export function mcpHandler(req: Request, res: Response): Promise<void> {
  return handler(req, res, req.body);
}

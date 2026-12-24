import { fileURLToPath } from 'node:url';
import { loadSkills } from '@modelcontextprotocol/server/ext/skills/node';

const SKILLS_DIR = fileURLToPath(new URL('./skills', import.meta.url));

/** Skills servis avec les outils (extension MCP SEP-2640) : un dossier par skill, avec son SKILL.md. */
export function loadInfostationSkills(options: { strict?: boolean } = {}) {
  return loadSkills(SKILLS_DIR, { ...options, cacheHint: { ttlMs: 3_600_000, cacheScope: 'public' } });
}

import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { SkillsClient } from '@modelcontextprotocol/client/ext/skills';
import { afterEach, expect, it } from 'vitest';
import { loadInfostationSkills } from '../src/mcp/skills.ts';
import { closeAll, fakeDeps, serve } from './harness.mts';

afterEach(closeAll);

const FOLDERS = readdirSync(fileURLToPath(new URL('../src/mcp/skills', import.meta.url))).sort();

it('sert chaque skill, vérifiable par le client', async () => {
  // strict : un SKILL.md invalide est une erreur, pas un skill absent en silence
  const { client } = await serve(fakeDeps({ extensions: [await loadInfostationSkills({ strict: true })] }));
  const skills = new SkillsClient(client);
  const { skills: listed } = await skills.list();
  expect(listed.map(s => s.uri).sort()).toEqual(FOLDERS.map(name => `skill://${name}/SKILL.md`));
  for (const skill of listed) {
    expect(skill.frontmatter.description).toMatch(/À utiliser pour/);
    // Limite de l'import d'un skill dans un compte Claude
    expect(skill.frontmatter.description!.length).toBeLessThanOrEqual(200);
    expect(await skills.read(skill, skill.uri)).toMatchObject({ verified: true });
  }
});

it('ne cite que des outils existants', async () => {
  const { client } = await serve(fakeDeps({ extensions: [await loadInfostationSkills()] }));
  const tools = new Set((await client.listTools()).tools.map(t => t.name));
  const skills = new SkillsClient(client);
  for (const skill of (await skills.list()).skills) {
    const { text } = await skills.read(skill, skill.uri);
    expect(text).toContain('**InfoStation**');
    const cited = text!.match(/`[a-z]+_[a-z_]+`|`timetable`/g) ?? [];
    expect(cited.length).toBeGreaterThan(0);
    for (const name of cited) expect(tools, `${skill.uri} : ${name}`).toContain(name.replaceAll('`', ''));
  }
});

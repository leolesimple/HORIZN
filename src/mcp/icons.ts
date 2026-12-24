import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { lineCode, lineLabel, type Line } from './lines.ts';
import type { McpDeps } from './server.ts';
import { READ_ONLY, failure, lineInput, loadLines, success } from './shared.ts';

const MAX_ICONS = 8;

export function registerLineIcon(server: McpServer, deps: McpDeps): void {
  server.registerTool('line_icon', {
    title: 'Logo de ligne',
    description: "Logo SVG d'une ou plusieurs lignes, à insérer tel quel dans un widget. "
      + 'Pour un écran de départs, préférer next_departures avec icons.',
    inputSchema: z.object({
      lines: z.array(lineInput).min(1).max(MAX_ICONS).describe('Noms ou identifiants : ["RER A", "métro 14", "T2", "6433"]'),
    }),
    annotations: READ_ONLY,
  }, async ({ lines: inputs }) => {
    const index = loadLines(deps);
    if (!index) return failure('Référentiel des lignes indisponible. Réessayer plus tard.');
    const found = new Map<string, Line>();
    const problems: string[] = [];
    for (const input of inputs) {
      const matches = index.resolve(input);
      if (matches.length === 1) found.set(matches[0]!.id, matches[0]!);
      else if (!matches.length) problems.push(`Ligne « ${input} » inconnue.`);
      else problems.push(`Plusieurs lignes « ${input} » : préciser ${matches.slice(0, MAX_ICONS).map(l => l.id).join(', ')}.`);
    }
    if (!found.size) return failure(problems.join('\n'));
    return success([...problems, await renderIcons(deps, [...found.values()])].join('\n'));
  });
}

/** Une ligne de description puis le SVG, pour chaque ligne de transport. */
export async function renderIcons(deps: McpDeps, lines: Line[]): Promise<string> {
  const colors = new Map(deps.gtfs.getRoutes().map(route => [lineCode(route.route_id), route.route_color ?? null]));
  const icons = await Promise.all(lines.map(async line => {
    const { svg, source } = await deps.getLineIcon(line, colors.get(line.id) ?? null);
    return `${lineLabel(line)}${source === 'generated' ? ', badge de remplacement (logo officiel indisponible)' : ''} :\n${compactSvg(svg)}`;
  }));
  return icons.join('\n');
}

/** Retire ce qui ne change pas le rendu : commentaires, classes, hauteur imposée, espaces. */
export function compactSvg(svg: string): string {
  return svg
    .replace(/<\?xml[^>]*\?>|<!--[\s\S]*?-->/g, '')
    .replace(/\s(?:class|aria-hidden)="[^"]*"/g, '')
    .replace(/(<svg\b[^>]*?)\sstyle="\s*height:[^";]*;?\s*"/, '$1')
    .replace(/\s+/g, ' ')
    .replace(/> </g, '><')
    .replace(/ (?=\/?>)/g, '')
    .trim();
}

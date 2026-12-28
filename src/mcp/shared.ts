import type { CallToolResult } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { LineIndex, lineCode, type Line } from './lines.ts';
import type { McpDeps } from './server.ts';

/** Pour le train, le GTFS IDFM donne le code mission à la place de la destination. */
export const MISSION_CODE = /^[A-Z]{4}$/;

export const lineInput = z.string().trim().min(1).max(40);

export const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };

/**
 * Les clients transmettent `structuredContent` au modèle à la place du texte : tout est donc renvoyé
 * en texte compact, sans JSON, pour limiter les tokens.
 */
export function success(text: string): CallToolResult {
  return { content: [{ type: 'text', text }] };
}

type Cell = string | number | null;

/** Tableau « a|b|c » avec en-tête ; les colonnes entièrement vides sont omises. */
export function table(header: string[], rows: Cell[][]): string {
  const kept = header.map((_, i) => i).filter(i => rows.some(row => row[i] !== null && row[i] !== ''));
  return [header, ...rows]
    .map(row => kept.map(i => String(row[i] ?? '').replace(/\s+/g, ' ').replaceAll('|', '/')).join('|').replace(/\|+$/, ''))
    .join('\n');
}

/** "2026-12-24T17:05:00+01:00" → "17:05" */
export function clockOf(iso: string | null): string | null {
  return iso && iso.slice(11, 16);
}

export function failure(message: string): CallToolResult {
  return { content: [{ type: 'text', text: message }], isError: true };
}

export function loadLines(deps: McpDeps): LineIndex | null {
  try {
    return deps.gtfs.isAvailable() ? new LineIndex(deps.gtfs.getRoutes()) : null;
  } catch {
    return null;
  }
}

export function linesAt(deps: McpDeps, lines: LineIndex | null, stopId: string): Line[] {
  if (!lines) return [];
  return deps.gtfs.getRouteIdsAt(deps.stops.gtfsIds(stopId))
    .map(id => lines.get(lineCode(id)))
    .filter(line => line !== null)
    .sort((a, b) => a.name.localeCompare(b.name, 'fr', { numeric: true }));
}

/** Noms des lignes d'un arrêt. Un bus qui porte le nom d'un train (substitution de la J) est signalé. */
export function lineNamesAt(deps: McpDeps, lines: LineIndex | null, stopId: string): string {
  return linesAt(deps, lines, stopId)
    .map(l => (l.mode === 'bus' && lines?.resolve(l.name, { mode: 'rail' }).length ? `${l.name} (bus)` : l.name))
    .join(' ');
}
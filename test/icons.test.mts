import { afterEach, describe, expect, it } from 'vitest';
import { compactSvg } from '../src/mcp/icons.ts';
import { closeAll, fakeDeps, serve } from './harness.mts';

afterEach(closeAll);

const ROUTES = [
  { route_id: 'IDFM:C01742', route_short_name: 'A', route_type: 2, route_color: 'FF1400' },
  { route_id: 'IDFM:C00316', route_short_name: '6433', route_type: 3, route_color: '6E491E' },
  { route_id: 'IDFM:C00001', route_short_name: 'TER', route_type: 2 },
  { route_id: 'IDFM:C00002', route_short_name: 'TER', route_type: 2 },
];

describe('line_icon', () => {
  it('donne chaque logo une fois, signale les badges et les lignes introuvables', async () => {
    const { call } = await serve(fakeDeps({
      gtfs: { getRoutes: () => ROUTES },
      getLineIcon: async (line, color) => ({ svg: `<svg fill="${color}"/>`, source: line.mode === 'bus' ? 'generated' : 'local' }),
    }));
    expect((await call('line_icon', { lines: ['RER A', 'A', '6433', 'ZZ', 'TER'] })).lines).toEqual([
      'Ligne « ZZ » inconnue.',
      'Plusieurs lignes « TER » : préciser C00001, C00002.',
      'A (rail) :', '<svg fill="FF1400"/>',
      '6433 (bus), badge de remplacement (logo officiel indisponible) :', '<svg fill="6E491E"/>',
    ]);
    expect((await call('line_icon', { lines: ['ZZ'] })).isError).toBe(true);
  });

  it('allège le SVG sans toucher au dessin', () => {
    expect(compactSvg(`<?xml version="1.0"?>\n<!-- a\n b -->\n<svg class="x y" viewBox="0 0 48 48"\n  aria-hidden="true" style="height: 40px;">\n  <path\n  d="M1 2\n\tL3 4" style="fill: white;"></path>\n</svg>\n`))
      .toBe('<svg viewBox="0 0 48 48"><path d="M1 2 L3 4" style="fill: white;"></path></svg>');
  });
});

import { mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { request as httpRequest, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { afterAll, describe, expect, it } from 'vitest';
import type { Line } from '../src/mcp/lines.ts';
import { badge, brandFile, createLineIconService, cropToPlate, safeSvg } from '../src/line-icons/service.ts';

const temp = () => mkdtempSync(join(tmpdir(), 'horizn-icons-'));
process.env.FRONTEND_API_KEY = 'cle-test';
process.env.API_KEYS_FILE = join(temp(), 'api_keys.json');
const { lineIconRoute } = await import('../src/line-icons/route.ts');

const DAY = 24 * 3600_000;
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 31.5 20"><rect width="31.5" height="14" fill="#000"/></svg>';
const bus = (id = 'C00001'): Line => ({ id, name: '6438', mode: 'bus' });

function setup(dailyCap?: number, cacheDir = temp()) {
  const brandDir = temp();
  mkdirSync(join(brandDir, 'metro'));
  writeFileSync(join(brandDir, 'rer-a.svg'), '<svg viewBox="0 0 1 1"/>');
  const state = { time: Date.parse('2026-12-24T12:00:00Z'), reply: () => new Response(SVG), calls: [] as string[] };
  const get = createLineIconService({
    request: async path => { state.calls.push(path); return state.reply(); },
    cacheDir,
    brandDir,
    now: () => state.time,
    ...(dailyCap === undefined ? {} : { dailyCap }),
  });
  const source = async (line = bus(), options = {}) => (await get(line, '6E6E00', options)).source;
  return { get, source, state, cacheDir, brandDir };
}

const settled = () => new Promise(resolve => setTimeout(resolve, 20));

describe('service de logos', () => {
  it('cherche dans le dépôt, puis le cache, puis ILICO', async () => {
    const s = setup();
    expect(await s.source({ id: 'C01742', name: 'A', mode: 'rail' })).toBe('local');
    expect(s.state.calls).toHaveLength(0);
    expect(await s.source()).toBe('ilico');
    expect(await s.source()).toBe('cache');
    expect(s.state.calls).toEqual(['/ilico/getIcon/C00001?usage=mapping']);
  });

  it('fusionne les appels simultanés', async () => {
    const s = setup();
    await Promise.all([s.source(), s.source(), s.source()]);
    expect(s.state.calls).toHaveLength(1);
  });

  it('s’arrête au plafond du jour, compté sur disque, et repart le lendemain', async () => {
    const s = setup(2);
    await s.source(bus('C00001'));
    await s.source(bus('C00002'));
    expect(await s.source(bus('C00003'))).toBe('generated');
    const restarted = setup(2, s.cacheDir);
    restarted.state.time = s.state.time;
    expect(await restarted.source(bus('C00003'))).toBe('generated');
    expect(restarted.state.calls).toHaveLength(0);
    restarted.state.time += DAY;
    expect(await restarted.source(bus('C00003'))).toBe('ilico');
  });

  it('reste sous les 50 appels du quota par défaut', async () => {
    const s = setup();
    for (let i = 0; i < 60; i++) await s.source(bus(`C${String(i).padStart(5, '0')}`));
    expect(s.state.calls).toHaveLength(40);
  });

  it('mémorise un échec au lieu de réessayer, 24 h au plus', async () => {
    const s = setup();
    s.state.reply = () => new Response('', { status: 404 });
    expect(await s.source()).toBe('generated');
    await s.source();
    expect(s.state.calls).toHaveLength(1);
    s.state.time += DAY + 1;
    await s.source();
    expect(s.state.calls).toHaveLength(2);
  });

  it('suspend les appels après un 429', async () => {
    const s = setup();
    s.state.reply = () => new Response('', { status: 429 });
    await s.source(bus('C00001'));
    await s.source(bus('C00002'));
    expect(s.state.calls).toHaveLength(1);
  });

  it('garde un logo 548 jours, puis le sert en le rafraîchissant', async () => {
    const s = setup();
    await s.source();
    s.state.time += 547 * DAY;
    expect(await s.source()).toBe('cache');
    await settled();
    expect(s.state.calls).toHaveLength(1);

    s.state.time += 2 * DAY;
    s.state.reply = () => new Response(SVG.replace('#000', '#123456'));
    const [first, second] = await Promise.all([s.get(bus(), null), s.get(bus(), null)]);
    expect([first.source, second.source]).toEqual(['cache', 'cache']);
    expect(first.svg).toContain('#000');
    await settled();
    expect(s.state.calls).toHaveLength(2);
    expect((await s.get(bus(), null)).svg).toContain('#123456');
    expect(s.state.calls).toHaveLength(2);
  });

  it('conserve l’ancien logo si le rafraîchissement échoue', async () => {
    const s = setup();
    await s.source();
    s.state.time += 549 * DAY;
    s.state.reply = () => new Response('', { status: 500 });
    expect(await s.source()).toBe('cache');
    await settled();
    expect((await s.get(bus(), null)).svg).toContain('#000');
    expect(s.state.calls).toHaveLength(2); // l'échec est mémorisé
  });

  it('date le logo dans son contenu, pas par le fichier', async () => {
    const s = setup();
    await s.source();
    expect(JSON.parse(readFileSync(join(s.cacheDir, 'C00001.json'), 'utf-8')).fetchedAt).toBe(s.state.time);
  });

  it('n’appelle rien quand les sources externes sont coupées', async () => {
    const s = setup();
    expect(await s.source(bus(), { remote: false })).toBe('generated');
    expect(s.state.calls).toHaveLength(0);
  });

  it('refuse un SVG actif ou dépendant de ressources externes', async () => {
    const wrap = (inner: string) => `<svg xmlns="http://www.w3.org/2000/svg">${inner}</svg>`;
    for (const bad of [
      '<script>alert(1)</script>', '<svg:script/>', '<rect onload="x()"/>', '<g/onclick="x()"/>', '<foreignObject/>',
      '<image href="/etc/passwd"/>', '<use xlink:href="https://exemple.fr/a.svg#b"/>', '<a href="javascript:x()"/>',
      '<style>@import url(https://exemple.fr)</style>', '<rect fill="url(https://exemple.fr/#a)"/>',
    ]) expect(safeSvg(wrap(bad)), bad).toBeNull();
    expect(safeSvg('<!DOCTYPE svg [<!ENTITY a "b">]><svg></svg>')).toBeNull();
    expect(safeSvg('<p>erreur</p>')).toBeNull();
    expect(safeSvg(wrap('<use href = "#a"/><rect fill="url( \'#g\' )" version="1"/>'))).not.toBeNull();

    const s = setup();
    s.state.reply = () => new Response(wrap('<script/>'));
    expect(await s.source()).toBe('generated');
    expect(readdirSync(s.cacheDir)).not.toContain('C00001.json');
  });

  it('recadre les plaques de bus sur leur hauteur', () => {
    expect(cropToPlate(SVG)).toContain('viewBox="0 0 31.5 14"');
    const square = '<svg viewBox="0 0 10 10"><rect width="10" height="10"/></svg>';
    expect(cropToPlate(square)).toBe(square);
  });

  it('génère un badge lisible et échappé', () => {
    expect(badge('<b>', 'FFFFFF')).toContain('fill="#000000">&#60;b&#62;</text>');
    expect(badge('12', '000000')).toContain('fill="#ffffff"');
    expect(badge('12', 'pas une couleur')).toContain('fill="#555555"');
  });
});

describe('logos du dépôt', () => {
  const lines = (mode: Line['mode'], names: string) => names.split(' ').map(name => brandFile({ id: 'C00000', name, mode }));

  it('correspondent chacun à une ligne ferrée, de métro ou de tram', () => {
    const expected = [
      ...lines('rail', 'A B C D E H J K L N P R U V'),
      ...lines('tram', 'T1 T2 T3a T3b T4 T5 T6 T7 T8 T9 T10 T11 T12 T13 T14'),
      ...lines('metro', '1 2 3 3B 4 5 6 7 7B 8 9 10 11 12 13 14 15'),
    ];
    const root = fileURLToPath(new URL('../assets/brand/lines', import.meta.url));
    const files = [...readdirSync(root).filter(f => f.endsWith('.svg')), ...readdirSync(join(root, 'metro')).map(f => `metro/${f}`)];
    expect([...expected].sort()).toEqual(files.sort());
    for (const file of files) expect(safeSvg(readFileSync(join(root, file), 'utf-8')), file).not.toBeNull();
  });

  it('ne servent pas aux lignes homonymes d’un autre mode', () => {
    expect(brandFile({ id: 'C00000', name: '1', mode: 'bus' })).toBeNull();
    expect(brandFile({ id: 'C00000', name: 'CDG VAL', mode: 'tram' })).toBeNull();
  });
});

describe('GET /line-icon/:lineId', () => {
  const s = setup();
  let maintenance = false;
  const app = express();
  app.get('/line-icon/:lineId', ...lineIconRoute({
    gtfs: {
      isAvailable: () => true,
      getRoutes: () => [
        { route_id: 'IDFM:C01742', route_short_name: 'A', route_type: 2, route_color: 'FF1400' },
        { route_id: 'IDFM:C00001', route_short_name: '6438', route_type: 3, route_color: '6E6E00' },
        { route_id: 'IDFM:C00002', route_short_name: '12', route_type: 3, route_color: '6E6E00' },
      ],
    },
    getLineIcon: s.get,
    isMaintenance: () => maintenance,
  }));
  const server = app.listen(0, '127.0.0.1');
  afterAll(() => { server.close(); });

  function get(id: string, headers: Record<string, string> = { 'x-api-key': 'cle-test' }) {
    return new Promise<{ status: number; headers: IncomingHttpHeaders; body: string }>((resolve, reject) => {
      const { port } = server.address() as AddressInfo;
      httpRequest({ port, host: '127.0.0.1', path: `/line-icon/${id}`, headers }, res => {
        let body = '';
        res.on('data', chunk => { body += chunk; });
        res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body }));
      }).on('error', reject).end();
    });
  }

  it('refuse sans clé, un identifiant mal formé ou une ligne inconnue, sans appeler ILICO', async () => {
    expect((await get('C01742', {})).status).toBe(401);
    expect((await get('abc')).status).toBe(400);
    expect((await get('C99999')).status).toBe(404);
    expect(s.state.calls).toHaveLength(0);
  });

  it('sert le SVG avec cache, CSP, ETag puis 304', async () => {
    const first = await get('C01742');
    expect(first.status).toBe(200);
    expect(first.headers).toMatchObject({
      'content-type': 'image/svg+xml; charset=utf-8',
      'cache-control': 'public, max-age=86400, stale-while-revalidate=604800',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      'x-icon-source': 'local',
    });
    const again = await get('C01742', { 'x-api-key': 'cle-test', 'if-none-match': first.headers.etag! });
    expect([again.status, again.body]).toEqual([304, '']);
  });

  it('en maintenance, ne sollicite pas ILICO et sert un badge à cache court', async () => {
    maintenance = true;
    const reply = await get('C00002');
    expect(reply.headers).toMatchObject({ 'x-icon-source': 'generated', 'cache-control': 'public, max-age=3600' });
    expect(reply.body).toContain('>12</text>');
    expect(s.state.calls).toHaveLength(0);
    maintenance = false;
    expect((await get('C00001')).headers['x-icon-source']).toBe('ilico');
  });
});

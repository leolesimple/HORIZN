import { existsSync, readFileSync, renameSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Line } from '../mcp/lines.ts';
import type { PrimRequest } from '../mcp/prim.ts';

const MAX_SVG_BYTES = 100_000;
/** Sous le quota ILICO de 50 appels par jour, pour laisser de la marge au reste. */
const DAILY_CAP = 40;
/** Un logo ILICO change rarement : 18 mois à partir de sa récupération, puis rafraîchi. */
const KEPT_MS = 548 * 24 * 3600_000;
const REFUSED_MS = 24 * 3600_000;
const FAILED_MS = 3600_000;

export type IconSource = 'local' | 'cache' | 'ilico' | 'generated';

export interface LineIcon {
  svg: string;
  source: IconSource;
}

export interface LineIconOptions {
  /** Faux : aucun appel à ILICO, seuls le dépôt, le cache et le badge servent. */
  remote?: boolean;
}

interface ServiceOptions {
  request: PrimRequest;
  /** Cache disque, compteur d'appels et mémoire des échecs. */
  cacheDir: string;
  brandDir: string;
  now?: () => number;
  dailyCap?: number;
}

/**
 * Logo d'une ligne : fichiers du dépôt, cache disque, API ILICO, puis badge généré.
 * La réponse est toujours un SVG affichable.
 */
export function createLineIconService({ request, cacheDir, brandDir, now = Date.now, dailyCap = DAILY_CAP }: ServiceOptions) {
  const pending = new Map<string, Promise<string | null>>();
  let pausedUntil = 0;

  const read = (path: string): string | null => existsSync(path) ? readFileSync(path, 'utf-8') : null;

  // Écriture par renommage : le serveur HTTP et le serveur stdio partagent ce dossier
  function write(name: string, content: string): void {
    mkdirSync(cacheDir, { recursive: true });
    const tmp = join(cacheDir, `${name}.${process.pid}.tmp`);
    writeFileSync(tmp, content);
    renameSync(tmp, join(cacheDir, name));
  }

  /** Logo récupéré auparavant, avec sa date : celle du fichier change à la moindre copie. */
  function cachedLogo(id: string): { svg: string; fetchedAt: number } | null {
    try {
      const saved = JSON.parse(read(join(cacheDir, `${id}.json`)) ?? 'null') as { fetchedAt?: number; svg?: string } | null;
      const svg = saved?.svg ? safeSvg(saved.svg) : null;
      return svg ? { svg, fetchedAt: saved?.fetchedAt ?? 0 } : null;
    } catch {
      return null;
    }
  }

  /** Réserve un appel sur le plafond du jour, compté sur disque pour survivre aux redémarrages. */
  function reserveCall(): boolean {
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris' }).format(now());
    let count = 0;
    try {
      const saved = JSON.parse(read(join(cacheDir, 'quota.json')) ?? '{}') as { day?: string; count?: number };
      if (saved.day === day) count = saved.count ?? 0;
    } catch {
      // Compteur illisible : on considère le plafond atteint plutôt que de dépasser le quota
      count = dailyCap;
    }
    if (count >= dailyCap) return false;
    write('quota.json', JSON.stringify({ day, count: count + 1 }));
    return true;
  }

  async function download(id: string): Promise<string | null> {
    if (now() < pausedUntil || !reserveCall()) return null;
    let failure = FAILED_MS;
    try {
      const response = await request(`/ilico/getIcon/${id}?usage=mapping`);
      if (response.status === 429) {
        pausedUntil = now() + FAILED_MS;
        return null;
      }
      if (response.ok) {
        const svg = safeSvg(await response.text());
        if (svg) {
          write(`${id}.json`, JSON.stringify({ fetchedAt: now(), svg }));
          return svg;
        }
      }
      if (response.status < 500) failure = REFUSED_MS;
      console.error(`[line-icon] ${id} refusé (HTTP ${response.status})`);
    } catch (err) {
      console.error(`[line-icon] ${id} indisponible : ${(err as Error).message}`);
    }
    write(`${id}.none`, String(now() + failure));
    return null;
  }

  function fetchOnce(id: string): Promise<string | null> {
    let call = pending.get(id);
    if (!call) {
      call = download(id).finally(() => pending.delete(id));
      pending.set(id, call);
    }
    return call;
  }

  async function find(line: Line, remote: boolean): Promise<LineIcon | null> {
    const file = brandFile(line);
    const local = file && read(join(brandDir, file));
    if (local) return { svg: local, source: 'local' };
    if (!/^C\d{5}$/.test(line.id)) return null;

    const cached = cachedLogo(line.id);
    const allowed = remote && !(Number(read(join(cacheDir, `${line.id}.none`)) ?? 0) > now());
    if (cached) {
      // Périmé : l'ancien est servi tout de suite, et reste en place si le rafraîchissement échoue
      if (allowed && now() - cached.fetchedAt > KEPT_MS) {
        void fetchOnce(line.id).catch(err => console.error(`[line-icon] ${line.id} : ${(err as Error).message}`));
      }
      return { svg: cropToPlate(cached.svg), source: 'cache' };
    }

    if (!allowed) return null;
    const svg = await fetchOnce(line.id);
    return svg ? { svg: cropToPlate(svg), source: 'ilico' } : null;
  }

  return async function getLineIcon(line: Line, color: string | null, { remote = true }: LineIconOptions = {}): Promise<LineIcon> {
    try {
      const found = await find(line, remote);
      if (found) return found;
    } catch (err) {
      console.error(`[line-icon] ${line.id} : ${(err as Error).message}`);
    }
    return { svg: badge(line.name, color), source: 'generated' };
  };
}

export type LineIconService = ReturnType<typeof createLineIconService>;

/** Les fichiers du dépôt sont nommés d'après le mode et le nom court de la ligne. */
export function brandFile({ name, mode }: Line): string | null {
  const key = name.toLowerCase();
  if (!/^[a-z0-9]+$/.test(key)) return null;
  if (mode === 'rail') return `${/^[a-e]$/.test(key) ? 'rer' : 'train'}-${key}.svg`;
  if (mode === 'metro') return join('metro', `${key}.svg`);
  if (mode === 'tram' && /^t\d/.test(key)) return `tram-${key.slice(1)}.svg`;
  return null;
}

/**
 * SVG tiers : refusé s'il contient un script, un gestionnaire d'évènement, du contenu HTML,
 * une entité ou la moindre référence hors du document.
 */
export function safeSvg(source: string): string | null {
  if (source.length > MAX_SVG_BYTES) return null;
  const svg = source.replace(/<!DOCTYPE[^>[]*>/i, '');
  if (!/<svg[\s>]/i.test(svg)) return null;
  const forbidden = [
    /<!(DOCTYPE|ENTITY)/i,
    /<(?:[\w-]+:)?(script|foreignObject|image|iframe|set|animate\w*)[\s/>]/i,
    /[\s/"']on[a-z]+\s*=/i,
    /@import|javascript:/i,
    /href\s*=(?!\s*["']#)/i,
    /url\((?!\s*["']?#)/i,
  ];
  return forbidden.some(pattern => pattern.test(svg)) ? null : svg;
}

/**
 * Les pictogrammes de bus ILICO placent la plaque en haut d'un cadre plus haut qu'elle :
 * le cadre est ramené à la plaque, comme le fait le front.
 */
export function cropToPlate(svg: string): string {
  const source = svg.trimStart().replace(/^<\?xml[^>]*\?>\s*/, '');
  const root = /^(<svg\b[^>]*\bviewBox=")0 0 ([\d.]+) ([\d.]+)(")/;
  const viewBox = root.exec(source);
  const plate = /<rect\b(?![^>]*\b[xy]=)[^>]*\bwidth="([\d.]+)"[^>]*\bheight="([\d.]+)"/.exec(source);
  if (!viewBox || !plate) return svg;
  const [, width, height] = plate;
  if (Number(width) !== Number(viewBox[2]) || !(Number(height) < Number(viewBox[3]))) return svg;
  return source.replace(root, (_, start: string, w: string, _h: string, end: string) => `${start}0 0 ${w} ${height}${end}`)
    // Un attribut height resté à l'ancienne valeur ajouterait des marges
    .replace(/^(<svg\b[^>]*?\sheight=")[\d.]+(")/, `$1${height}$2`);
}

/** Badge à la couleur de la ligne, texte noir ou blanc selon sa luminosité. */
export function badge(name: string, color: string | null): string {
  const fill = /^[0-9a-f]{6}$/i.test(color ?? '') ? color! : '555555';
  const [r, g, b] = [0, 2, 4].map(i => Number.parseInt(fill.slice(i, i + 2), 16)) as [number, number, number];
  const ink = r * 0.299 + g * 0.587 + b * 0.114 > 150 ? '000000' : 'ffffff';
  const label = name.length > 8 ? `${name.slice(0, 7)}…` : name;
  const width = Math.max(32, label.length * 12 + 12);
  const escaped = label.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} 32" width="${width}" height="32">`
    + `<rect width="${width}" height="32" rx="6" fill="#${fill}"/>`
    + `<text x="${width / 2}" y="22.5" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" `
    + `font-size="18" font-weight="bold" fill="#${ink}">${escaped}</text></svg>`;
}

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import PDFDocument from 'pdfkit';
import SVGtoPDF from 'svg-to-pdfkit';
import { parisParts } from '../../js/utils/parisTime.js';
import type { Line } from './lines.ts';
import type { Timetable, Trip } from './timetable.ts';

type Doc = InstanceType<typeof PDFDocument>;

const WIDTH = 595.28;
const HEIGHT = 841.89;
const MARGIN = 40;
const RIGHT = WIDTH - MARGIN;
const BOTTOM = HEIGHT - 50;
const ROW = 30;
const ICON = 16;
// Les plaques de bus et les badges sont plus larges que hauts
const MAX_LOGO_WIDTH = 44;
const COLUMNS = { departure: MARGIN + 290, arrival: MARGIN + 370, duration: MARGIN + 450 };
const REGULAR = 'Helvetica';
const BOLD = 'Helvetica-Bold';
const INK = '#202124';
const GREY = '#6b6b6b';
const RULE = '#e2e2e2';
const RED = '#c8102e';

const brand = (name: string): string => readFileSync(fileURLToPath(new URL(`../../assets/brand/${name}.svg`, import.meta.url)), 'utf-8');

/** Rendu A4 d'une fiche horaire. `logos` : SVG par identifiant de ligne. */
export function renderTimetable(sheet: Timetable, logos: Map<string, string>, now: Date): Promise<{ data: Buffer; pages: number }> {
  const date = sheet.date.split('-').reverse().join('/');
  const doc = new PDFDocument({
    size: 'A4',
    margin: 0,
    bufferPages: true,
    info: { Title: `Fiche horaire ${sheet.from.name} - ${sheet.to.name} - ${date}`, Author: 'InfoStation' },
  });
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', chunk => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  const images = { wordmark: brand('wordmark'), rail: brand('train-logo'), rer: brand('rer-logo'), metro: brand('metro-logo'), tram: brand('tram-logo') };

  const pageHeader = (): number => {
    write(doc, date, MARGIN, 18, { size: 8, color: GREY });
    write(doc, 'Fiche horaire | InfoStation', MARGIN, 18, { size: 8, color: GREY, width: RIGHT - MARGIN, align: 'center' });
    svg(doc, images.wordmark, MARGIN, 34, 104, 28);
    return 76;
  };

  let y = pageHeader();
  write(doc, 'Résultats valides uniquement pour des trajets sans correspondance.', MARGIN, y, { size: 10, color: RED });
  write(doc, 'Horaires théoriques : ils ne tiennent pas compte des perturbations ni des modifications de dernière minute.', MARGIN, y + 15, { size: 10, color: RED });
  write(doc, 'Document non officiel, produit par InfoStation.', MARGIN, y + 30, { size: 9, color: GREY });
  y += 62;
  write(doc, 'Votre fiche horaire', MARGIN, y, { size: 22, width: RIGHT - MARGIN, align: 'center' });
  write(doc, 'personnalisée', MARGIN, y + 28, { size: 22, font: BOLD, width: RIGHT - MARGIN, align: 'center' });
  y += 76;

  write(doc, 'Le', MARGIN, y, { font: BOLD });
  write(doc, date, MARGIN + 30, y);
  const slot = sheet.after || sheet.before
    ? `Départs ${sheet.after ? `à partir de ${sheet.after}` : ''}${sheet.after && sheet.before ? ' ' : ''}${sheet.before ? `jusqu'à ${sheet.before}` : ''}`
    : 'Journée entière';
  write(doc, `- ${slot}`, MARGIN + 100, y, { font: BOLD });
  if (!sheet.after && !sheet.before) {
    write(doc, "(jusqu'au lendemain 03:00)", MARGIN + 110 + widthOf(doc, `- ${slot}`, BOLD, 10), y + 1, { size: 9, color: GREY });
  }
  y = journey(doc, sheet, y + 22) + 30;
  y = tableHeader(doc, y);

  for (const trip of sheet.trips) {
    if (y + ROW > BOTTOM) {
      doc.addPage();
      y = journey(doc, sheet, pageHeader() + 6) + 24;
      y = tableHeader(doc, y);
    }
    row(doc, trip, y, logos.get(trip.line.id), images);
    y += ROW;
  }

  const { count } = doc.bufferedPageRange();
  const p = parisParts(now);
  const two = (n: number): string => String(n).padStart(2, '0');
  const generated = `Généré le ${two(p.day)}/${two(p.month)}/${p.year} à ${two(p.hour)}:${two(p.minute)}`;
  for (let i = 0; i < count; i++) {
    doc.switchToPage(i);
    write(doc, `${generated} · Source : offre théorique Île-de-France Mobilités · +1 : le lendemain`, MARGIN, HEIGHT - 30, { size: 8, color: GREY });
    write(doc, `Page ${i + 1} / ${count}`, MARGIN, HEIGHT - 30, { size: 8, color: GREY, width: RIGHT - MARGIN, align: 'right' });
  }
  doc.end();
  return done.then(data => ({ data, pages: count }));
}

/** Bloc « De … → À … » ; renvoie l'ordonnée sous le texte. Les noms longs passent à la ligne. */
function journey(doc: Doc, sheet: Timetable, y: number): number {
  const fromWidth = 215;
  const toX = MARGIN + 300;
  write(doc, 'De', MARGIN, y, { font: BOLD });
  write(doc, 'À', toX, y, { font: BOLD });
  doc.font(REGULAR).fontSize(10).fillColor(INK);
  const height = Math.max(
    doc.heightOfString(clean(sheet.from.name), { width: fromWidth }),
    doc.heightOfString(clean(sheet.to.name), { width: RIGHT - toX - 24 }),
  );
  doc.text(clean(sheet.from.name), MARGIN + 30, y, { width: fromWidth });
  doc.text(clean(sheet.to.name), toX + 24, y, { width: RIGHT - toX - 24 });

  const x = MARGIN + 262;
  doc.save().lineWidth(1.5).strokeColor('#1a8fd6')
    .moveTo(x, y + 4).lineTo(x + 18, y + 4).moveTo(x + 13, y - 1).lineTo(x + 18, y + 4).lineTo(x + 13, y + 9)
    .stroke().restore();
  return y + height;
}

function tableHeader(doc: Doc, y: number): number {
  write(doc, 'Ligne', MARGIN, y, { color: GREY });
  write(doc, 'Départ', COLUMNS.departure, y, { color: GREY });
  write(doc, 'Arrivée', COLUMNS.arrival, y, { color: GREY });
  write(doc, 'Durée', COLUMNS.duration, y, { color: GREY });
  rule(doc, y + 20);
  return y + 20;
}

function row(doc: Doc, trip: Trip, y: number, logo: string | undefined, images: Record<string, string>): void {
  const top = y + (ROW - ICON) / 2;
  const text = y + 10.5;
  modeIcon(doc, trip.line, MARGIN, top, images);

  let x = MARGIN + ICON + 6;
  if (logo) {
    const width = Math.min(MAX_LOGO_WIDTH, ICON * aspectRatio(logo));
    svg(doc, logo, x, top, width, ICON);
    x += width;
  }
  x += 8;

  const label = trip.mission ?? trip.destination ?? '';
  write(doc, fit(doc, label, COLUMNS.departure - x - 12), x, text);
  write(doc, trip.departure.slice(11, 16), COLUMNS.departure, text);
  write(doc, trip.arrival.slice(11, 16), COLUMNS.arrival, text);
  if (trip.nextDay) write(doc, '+1', COLUMNS.departure + 28, text - 3, { size: 7, color: GREY });
  if (trip.arrival.slice(0, 10) !== trip.departure.slice(0, 10) || trip.nextDay) {
    write(doc, '+1', COLUMNS.arrival + 28, text - 3, { size: 7, color: GREY });
  }
  write(doc, duration(trip.durationMinutes), COLUMNS.duration, text);
  rule(doc, y + ROW);
}

function modeIcon(doc: Doc, line: Line, x: number, y: number, images: Record<string, string>): void {
  const image = line.mode === 'rail' ? images[/^[A-E]$/.test(line.name) ? 'rer' : 'rail']
    : line.mode === 'metro' ? images.metro
    : line.mode === 'tram' ? images.tram
    : null;
  if (image) svg(doc, image, x, y, ICON, ICON);
  else if (line.mode === 'bus') busIcon(doc, x, y);
}

/** Pictogramme de bus dessiné pour la fiche, dans le style des pictogrammes de mode. */
function busIcon(doc: Doc, x: number, y: number): void {
  doc.save().lineWidth(1.2).strokeColor('#000').fillColor('#000');
  doc.roundedRect(x + 0.6, y + 0.6, ICON - 1.2, ICON - 1.2, 3.5).stroke();
  doc.roundedRect(x + 4, y + 3.5, 8, 8, 1.5).fill();
  doc.rect(x + 5, y + 5, 6, 3).fill('#fff');
  doc.circle(x + 5.8, y + 9.8, 0.8).circle(x + 10.2, y + 9.8, 0.8).fill('#fff');
  doc.rect(x + 4.8, y + 11.2, 1.8, 1.8).rect(x + 9.4, y + 11.2, 1.8, 1.8).fill('#000');
  doc.restore();
}

function aspectRatio(logo: string): number {
  const box = logo.match(/<svg\b[^>]*?\bviewBox="\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)/);
  return box ? Number(box[1]) / Number(box[2]) : 1;
}

/** Les SVG peuvent venir de PRIM : aucune ressource qu'ils référencent n'est chargée. */
function svg(doc: Doc, source: string, x: number, y: number, width: number, height: number): boolean {
  try {
    doc.save();
    SVGtoPDF(doc, source, x, y, {
      width,
      height,
      preserveAspectRatio: 'xMinYMid meet',
      imageCallback: () => '',
      documentCallback: () => null as never,
      fontCallback: () => BOLD,
      warningCallback: () => {},
    });
    return true;
  } catch (err) {
    console.error(`[MCP] Logo illisible : ${(err as Error).message}`);
    return false;
  } finally {
    doc.restore();
  }
}

interface WriteOptions {
  font?: string;
  size?: number;
  color?: string;
  width?: number;
  align?: 'left' | 'center' | 'right';
}

function write(doc: Doc, value: string, x: number, y: number, { font = REGULAR, size = 10, color = INK, width, align }: WriteOptions = {}): void {
  doc.font(font).fontSize(size).fillColor(color);
  doc.text(clean(value), x, y, width ? { width, align: align ?? 'left', lineBreak: false } : { lineBreak: false });
}

function widthOf(doc: Doc, value: string, font = REGULAR, size = 10): number {
  return doc.font(font).fontSize(size).widthOfString(clean(value));
}

function fit(doc: Doc, value: string, max: number, font = REGULAR, size = 10): string {
  if (widthOf(doc, value, font, size) <= max) return value;
  let cut = value;
  while (cut && widthOf(doc, `${cut}…`, font, size) > max) cut = cut.slice(0, -1);
  return `${cut.trimEnd()}…`;
}

/** Les polices PDF standard ne couvrent que WinAnsi. */
function clean(value: string): string {
  return value.replace(/\s+/g, ' ').replace(/[^\x20-\x7e\xa0-\xff’‘“”–—…œŒ€]/g, '?');
}

function rule(doc: Doc, y: number): void {
  doc.moveTo(MARGIN, y).lineTo(RIGHT, y).lineWidth(0.5).strokeColor(RULE).stroke();
}

function duration(minutes: number): string {
  return minutes < 60 ? `${minutes}min` : `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, '0')}`;
}

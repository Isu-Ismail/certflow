// CMYK colours for print. A design is HTML, and browsers only know RGB, so a colour picked as CMYK is kept as its RGB
// twin in the HTML (what the screen shows) plus an entry in <meta name="certflow:cmyk" content="#1a2b3c=10,20,30,40;...">
// that says "this exact RGB colour is really this CMYK ink mix". The PDF writer reads the table: listed colours print
// with their exact ink values; every other colour is converted by the plain formula below.
export type Cmyk = [number, number, number, number]; // each 0..100

export const CMYK_META = 'certflow:cmyk';
const META = /<meta\s+name=["']certflow:cmyk["'][^>]*>/i;

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const round1 = (n: number) => Math.round(n * 10) / 10;

export function toHex(r: number, g: number, b: number): string {
  return '#' + [r, g, b].map((n) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, '0')).join('');
}

export function hexToRgb(hex: string): [number, number, number] | null {
  const m = hex.trim().toLowerCase().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/);
  if (!m) return null;
  const h = m[1].length === 3 ? [...m[1]].map((c) => c + c).join('') : m[1];
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

/** Plain conversion (no colour profile): fine for flat colours, and pure greys/black come out as K only. */
export function rgbToCmyk(r: number, g: number, b: number): Cmyk {
  const R = r / 255, G = g / 255, B = b / 255;
  const k = 1 - Math.max(R, G, B);
  if (k >= 1) return [0, 0, 0, 100];
  return [round1(((1 - R - k) / (1 - k)) * 100), round1(((1 - G - k) / (1 - k)) * 100), round1(((1 - B - k) / (1 - k)) * 100), round1(k * 100)];
}

export function cmykToRgb([c, m, y, k]: Cmyk): [number, number, number] {
  const K = 1 - clamp(k, 0, 100) / 100;
  return [255 * (1 - clamp(c, 0, 100) / 100) * K, 255 * (1 - clamp(m, 0, 100) / 100) * K, 255 * (1 - clamp(y, 0, 100) / 100) * K].map(Math.round) as [number, number, number];
}

export function parseCmykMap(content: string | null | undefined): Map<string, Cmyk> {
  const out = new Map<string, Cmyk>();
  for (const part of (content ?? '').split(';')) {
    const m = part.trim().match(/^(#[0-9a-f]{6})=([\d.]+),([\d.]+),([\d.]+),([\d.]+)$/i);
    if (m) out.set(m[1].toLowerCase(), [+m[2], +m[3], +m[4], +m[5]].map((n) => clamp(n, 0, 100)) as Cmyk);
  }
  return out;
}

const serialise = (map: Map<string, Cmyk>) => [...map].map(([hex, v]) => `${hex}=${v.map(round1).join(',')}`).join(';');

/** The table of a document (the live preview or the source copy). */
export function readCmykMap(doc: Document): Map<string, Cmyk> {
  return parseCmykMap(doc.querySelector(`meta[name="${CMYK_META}"]`)?.getAttribute('content'));
}

/** The table of a design's HTML text. */
export function readCmykMapFromHtml(html: string): Map<string, Cmyk> {
  return parseCmykMap(html.match(META)?.[0].match(/content=["']([^"']*)["']/i)?.[1]);
}

/** Says that the RGB colour `hex` is really this CMYK mix (changes the document in place). */
export function writeCmykEntry(doc: Document, hex: string, cmyk: Cmyk) {
  const map = readCmykMap(doc);
  map.set(hex.toLowerCase(), cmyk);
  if (map.size > 300) map.delete(map.keys().next().value!); // the oldest entries go first
  let meta = doc.querySelector(`meta[name="${CMYK_META}"]`);
  if (!meta) {
    meta = doc.createElement('meta');
    meta.setAttribute('name', CMYK_META);
    doc.head.appendChild(meta);
  }
  meta.setAttribute('content', serialise(map));
}

/** The CMYK values to show / print for an RGB colour: the exact ones when listed, else converted. */
export function cmykFor(map: Map<string, Cmyk>, hex: string): { value: Cmyk; exact: boolean } | null {
  const rgb = hexToRgb(hex);
  if (!rgb) return null;
  const hit = map.get(hex.toLowerCase());
  return hit ? { value: hit, exact: true } : { value: rgbToCmyk(...rgb), exact: false };
}

/** Drops table entries for colours the design no longer uses (called before a design is saved). */
export function pruneCmykEntries(doc: Document) {
  const map = readCmykMap(doc);
  if (!map.size) return;
  const meta = doc.querySelector(`meta[name="${CMYK_META}"]`);
  const text = doc.documentElement.outerHTML.replace(meta?.outerHTML ?? '', '').toLowerCase();
  const used = new Set<string>(text.match(/#[0-9a-f]{6}\b/g));
  for (const m of text.matchAll(/rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/g)) used.add(toHex(+m[1], +m[2], +m[3]));
  let changed = false;
  for (const hex of [...map.keys()]) if (!used.has(hex)) { map.delete(hex); changed = true; }
  if (!changed) return;
  if (map.size) meta?.setAttribute('content', serialise(map));
  else meta?.remove();
}

// Finds the real font files a design uses, so the PDF can carry them (sharp text at any zoom, selectable, searchable).
// The faces come from the design's own @font-face rules and the stylesheets it links (Google Fonts). A font the design
// names that we cannot get as a file (a system font such as Georgia) cannot go into the PDF: that text is drawn as a
// picture instead (see extract.ts), so it still looks exactly right.
import fontkit from '@pdf-lib/fontkit';
import { splitTop } from './css';

export interface Face {
  family: string; lo: number; hi: number; italic: boolean; url: string; ranges: [number, number][] | null;
  /** ascent and descent as fractions of the font size (set once the file is read) */
  asc?: number; desc?: number;
}
export type StdBase = 'Helvetica' | 'Times' | 'Courier';
export interface StdFont { base: StdBase; bold: boolean; italic: boolean }
/** What one piece of text is drawn with. */
export interface Plan { std: StdFont | null; faces: Face[]; fauxBold: boolean; fauxItalic: boolean; label: string; /** the CSS weight asked for */ weight: number; /** a variable font: drawn as outlines (type3.ts) */ variable: boolean }
/** A run of characters [start, end) of one text that uses one face (face null = the standard font of the plan). */
export interface Seg { face: Face | null; start: number; end: number }

// shared by every design and every run: files are downloaded and read once
const sheets = new Map<string, Promise<string>>();
const files = new Map<string, Promise<Uint8Array>>();
export type Parsed = {
  hasGlyphForCodePoint(cp: number): boolean; ascent: number; descent: number; unitsPerEm: number;
  bbox: { minX: number; minY: number; maxX: number; maxY: number };
  variationAxes?: Record<string, { min: number; default: number; max: number }>;
  getVariation(settings: Record<string, number>): Parsed;
  layout(text: string): { glyphs: { id: number; advanceWidth: number; codePoints: number[]; path: { commands: { command: string; args: number[] }[] }; bbox: { minX: number; minY: number; maxX: number; maxY: number } }[] };
};
const parsed = new Map<string, Parsed>();

const fetchText = (url: string) => {
  let p = sheets.get(url);
  if (!p) sheets.set(url, (p = fetch(url).then((r) => (r.ok ? r.text() : '')).catch(() => '')));
  return p;
};

/**
 * The font as plain TrueType/OpenType bytes. Google serves WOFF2 (compressed); a PDF needs the plain file, and the
 * subsetting of the PDF library only works on it. WOFF2 and WOFF are unpacked here (see woff2.ts).
 */
export const faceBytes = (url: string) => {
  let p = files.get(url);
  if (!p) {
    p = (async () => {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`font ${res.status}`);
      const bytes = new Uint8Array(await res.arrayBuffer());
      const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
      if (magic === 'wOF2') return (await import('./woff2')).woff2ToSfnt(bytes);
      if (magic === 'wOFF') return (await import('./woff2')).woffToSfnt(bytes);
      return bytes;
    })();
    p.catch(() => files.delete(url)); // try again next time
    files.set(url, p);
  }
  return p;
};

const STD_NAMES: Record<string, StdBase> = {
  arial: 'Helvetica', helvetica: 'Helvetica', 'helvetica neue': 'Helvetica', 'liberation sans': 'Helvetica', 'sans-serif': 'Helvetica',
  'times new roman': 'Times', times: 'Times', 'liberation serif': 'Times', serif: 'Times',
  'courier new': 'Courier', courier: 'Courier', monospace: 'Courier',
};

// letters the standard (WinAnsi) fonts can show
const WIN_ANSI_EXTRA = new Set([0x20ac, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x2026, 0x2122, 0x152, 0x153, 0x160, 0x161, 0x17d, 0x17e, 0x178, 0x192, 0x2c6, 0x2dc, 0x2020, 0x2021, 0x2030, 0x2039, 0x203a, 0x201a, 0x201e]);
const inWinAnsi = (cp: number) => (cp >= 0x20 && cp <= 0x7e) || (cp >= 0xa0 && cp <= 0xff) || WIN_ANSI_EXTRA.has(cp);

const unquote = (s: string) => s.trim().replace(/^["']|["']$/g, '').trim();

function parseRanges(text: string | undefined): [number, number][] | null {
  if (!text) return null;
  const out: [number, number][] = [];
  for (const m of text.matchAll(/U\+([0-9A-F?]+)(?:-([0-9A-F]+))?/gi)) {
    if (m[1].includes('?')) out.push([parseInt(m[1].replace(/\?/g, '0'), 16), parseInt(m[1].replace(/\?/g, 'F'), 16)]);
    else out.push([parseInt(m[1], 16), parseInt(m[2] ?? m[1], 16)]);
  }
  return out.length ? out : null;
}

function parseFaces(css: string, base: string): Face[] {
  const out: Face[] = [];
  for (const block of css.matchAll(/@font-face\s*\{([^}]*)\}/gi)) {
    const body = block[1];
    const prop = (name: string) => body.match(new RegExp(`(?:^|[;\\s])${name}\\s*:\\s*([^;]+)`, 'i'))?.[1].trim();
    const family = unquote(prop('font-family') ?? '');
    const src = prop('src') ?? '';
    // the first real file (not local(...)); any of woff2 / woff / ttf / otf is fine
    const url = src.match(/url\(\s*(?:"([^"]+)"|'([^']+)'|([^)]+?))\s*\)/i);
    const href = url && (url[1] ?? url[2] ?? url[3]);
    if (!family || !href) continue;
    let abs = href;
    try { abs = new URL(href, base).href; } catch { /* keep as written */ }
    const w = (prop('font-weight') ?? '400').toLowerCase();
    const nums = w.match(/\d+/g)?.map(Number) ?? [];
    const lo = nums.length ? nums[0] : w === 'bold' ? 700 : 400;
    const hi = nums.length > 1 ? nums[1] : lo;
    out.push({ family: family.toLowerCase(), lo, hi, italic: /italic|oblique/i.test(prop('font-style') ?? ''), url: abs, ranges: parseRanges(prop('unicode-range')) });
  }
  return out;
}

const covers = (face: Face, cp: number) => !face.ranges || face.ranges.some(([a, b]) => cp >= a && cp <= b);

export async function fontOf(face: Face) {
  let f = parsed.get(face.url);
  if (!f) {
    f = fontkit.create(await faceBytes(face.url)) as unknown as Parsed;
    parsed.set(face.url, f);
  }
  face.asc = f.ascent / f.unitsPerEm;
  face.desc = -f.descent / f.unitsPerEm;
  return f;
}

export class FontBook {
  #faces = new Map<string, Face[]>();

  /** Reads the font rules of a design (its own <style>s and the stylesheets it links). */
  static async fromDocument(doc: Document): Promise<FontBook> {
    const book = new FontBook();
    const jobs: Promise<void>[] = [];
    const add = (css: string, base: string) => {
      for (const f of parseFaces(css, base)) (book.#faces.get(f.family) ?? book.#faces.set(f.family, []).get(f.family)!).push(f);
    };
    for (const s of doc.querySelectorAll('style')) {
      const css = s.textContent ?? '';
      add(css, doc.baseURI);
      for (const m of css.matchAll(/@import\s+(?:url\(\s*)?["']?([^"')\s;]+)/gi)) jobs.push(fetchText(m[1]).then((t) => add(t, m[1])));
    }
    for (const l of doc.querySelectorAll<HTMLLinkElement>('link[rel~="stylesheet"][href]')) {
      const href = l.href;
      if (/^https?:/i.test(href)) jobs.push(fetchText(href).then((t) => add(t, href)));
    }
    await Promise.all(jobs);
    return book;
  }

  /**
   * How to draw `text` set in this CSS font stack: the design's own font files first, else the matching standard PDF font
   * (Arial = Helvetica, Times New Roman = Times, Courier New = Courier). null = cannot be done (a system font we have no
   * file for, a letter the font lacks…): the caller draws that text as a picture.
   */
  async plan(stack: string, weight: number, italic: boolean, text: string): Promise<Plan | null> {
    const cps = [...text].map((c) => c.codePointAt(0)!).filter((cp) => cp > 0x20 && cp !== 0xa0);
    for (const raw of splitTop(stack)) {
      const name = unquote(raw).toLowerCase();
      const faces = this.#faces.get(name);
      if (faces) return this.#webPlan(name, faces, weight, italic, cps);
      const base = STD_NAMES[name];
      if (base) {
        if (!cps.every(inWinAnsi)) return null;
        return { std: { base, bold: weight >= 600, italic }, faces: [], fauxBold: false, fauxItalic: false, label: name, weight, variable: false };
      }
      if (/^(system-ui|ui-|-apple-system|blinkmacsystemfont|cursive|fantasy|emoji|math|fangsong)/.test(name)) return null;
      // another named font that is not a web font: it is on this computer only, we cannot get its file
      return null;
    }
    return null;
  }

  async #webPlan(label: string, faces: Face[], weight: number, italic: boolean, cps: number[]): Promise<Plan | null> {
    const dist = (f: Face) => (f.italic === italic ? 0 : 1000) + (weight >= f.lo && weight <= f.hi ? 0 : Math.min(Math.abs(weight - f.lo), Math.abs(weight - f.hi)));
    const best = faces.reduce((a, b) => (dist(b) < dist(a) ? b : a));
    const group = faces.filter((f) => f.lo === best.lo && f.hi === best.hi && f.italic === best.italic);
    const plan: Plan = { std: null, faces: group, fauxBold: weight >= 600 && best.hi < 600, fauxItalic: italic && !best.italic, label, weight, variable: false };
    try {
      for (const cp of new Set(cps)) {
        const face = group.find((f) => covers(f, cp));
        const parsedFace = face ? await fontOf(face) : null;
        if (parsedFace?.variationAxes?.wght) plan.variable = true;
        if (!face || !parsedFace!.hasGlyphForCodePoint(cp)) { console.warn(`font ${label}: no glyph for U+${cp.toString(16)}`); return null; }
      }
    } catch (e) { console.warn(`font ${label}: could not be loaded`, e instanceof Error ? e.stack : e); return null; } // the font file could not be downloaded or read
    return plan;
  }

  /** Splits a text into runs that each use one face. Only valid for a text that `plan` accepted. */
  segments(plan: Plan, text: string): Seg[] {
    if (plan.std) return [{ face: null, start: 0, end: text.length }];
    const out: Seg[] = [];
    let prev: Face | undefined;
    for (let i = 0; i < text.length;) {
      const cp = text.codePointAt(i)!;
      const len = cp > 0xffff ? 2 : 1;
      const face = cp <= 0x20 || cp === 0xa0 ? prev ?? plan.faces.find((f) => covers(f, 0x61)) ?? plan.faces[0] : plan.faces.find((f) => covers(f, cp)) ?? plan.faces[0];
      if (out.length && out[out.length - 1].face === face) out[out.length - 1].end = i + len;
      else out.push({ face, start: i, end: i + len });
      prev = face;
      i += len;
    }
    return out;
  }
}

/** Ascent and descent (fractions of the size) of the font a line is drawn in, as the browser lays it out. */
export function metricsOf(plan: Plan, seg: Seg): { asc: number; desc: number } {
  if (seg.face?.asc !== undefined) return { asc: seg.face.asc, desc: seg.face.desc ?? 0.25 };
  const base = plan.std?.base;
  return base === 'Times' ? { asc: 0.891, desc: 0.216 } : base === 'Courier' ? { asc: 0.833, desc: 0.3 } : { asc: 0.905, desc: 0.212 };
}

// Small readers for computed CSS values (what getComputedStyle returns).
import { parseColor } from './color';
import type { Gradient, Radii, Rect, Shadow, Stop } from './types';

/** Splits at commas that are not inside brackets. */
export function splitTop(s: string): string[] {
  const out: string[] = [];
  let depth = 0, cur = '';
  for (const ch of s) {
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

export const px = (v: string) => parseFloat(v) || 0;

/** Corner radii in px, scaled down like the browser does when they do not fit the box. */
export function parseRadii(cs: CSSStyleDeclaration, w: number, h: number): Radii {
  const one = (v: string) => {
    const [a, b = a] = v.trim().split(/\s+/);
    const len = (t: string, base: number) => (t.endsWith('%') ? (parseFloat(t) / 100) * base : parseFloat(t) || 0);
    return Math.min(len(a, w), len(b, h));
  };
  const r: Radii = [one(cs.borderTopLeftRadius), one(cs.borderTopRightRadius), one(cs.borderBottomRightRadius), one(cs.borderBottomLeftRadius)];
  const f = Math.min(1, w / ((r[0] + r[1]) || 1e9), w / ((r[3] + r[2]) || 1e9), h / ((r[0] + r[3]) || 1e9), h / ((r[1] + r[2]) || 1e9));
  return f < 1 ? (r.map((n) => n * f) as Radii) : r;
}

/** box-shadow list. `inset` = true when an inner shadow is present (the caller draws that box as a picture). */
export function parseShadows(value: string): { shadows: Shadow[]; inset: boolean } {
  const shadows: Shadow[] = [];
  let inset = false;
  if (!value || value === 'none') return { shadows, inset };
  for (const part of splitTop(value)) {
    if (/\binset\b/.test(part)) { inset = true; continue; }
    const color = part.match(/(?:rgba?|hsla?|color|oklch|oklab|lab|lch)\([^)]*\)|#[0-9a-f]{3,8}\b|\b[a-z]+\b(?!\()/i)?.[0];
    const nums = (part.replace(color ?? '', '').match(/-?[\d.]+(?:px)?/g) ?? []).map(parseFloat);
    if (!color || nums.length < 2) continue;
    const c = parseColor(color);
    if (c.a > 0) shadows.push({ dx: nums[0], dy: nums[1], blur: Math.max(0, nums[2] ?? 0), spread: nums[3] ?? 0, color: c });
  }
  return { shadows, inset };
}

const ANGLE = /^(-?[\d.]+)(deg|rad|grad|turn)$/;

/** Colour stops: `parts` are the comma parts after the gradient's header; `length` turns px positions into 0..1. null = not drawable. */
function parseStops(parts: string[], length: number): Stop[] | null {
  const raw: { color: ReturnType<typeof parseColor>; pos: number | null }[] = [];
  for (const part of parts) {
    const s = part.match(/^((?:[a-z-]+\((?:[^()]|\([^()]*\))*\))|#[0-9a-f]+|[a-z]+)\s*(.*)$/i);
    if (!s) return null; // a colour hint (only a position)
    const color = parseColor(s[1]);
    const positions = [...s[2].matchAll(/(-?[\d.]+)(%|px)/g)].map((p) => (p[2] === '%' ? parseFloat(p[1]) / 100 : parseFloat(p[1]) / (length || 1)));
    if (positions.length === 0) raw.push({ color, pos: null });
    else for (const p of positions) raw.push({ color, pos: p });
  }
  if (raw.length < 2) return null;
  if (raw[0].pos === null) raw[0].pos = 0;
  if (raw[raw.length - 1].pos === null) raw[raw.length - 1].pos = 1;
  for (let i = 1; i < raw.length; i++) {
    if (raw[i].pos !== null) continue;
    let j = i;
    while (raw[j].pos === null) j++;
    const lo = raw[i - 1].pos!, hi = raw[j].pos!;
    for (let k = i; k < j; k++) raw[k].pos = lo + ((hi - lo) * (k - i + 1)) / (j - i + 1);
  }
  let prev = -Infinity;
  return raw.map((s) => { prev = Math.max(prev, s.pos!); return { pos: prev, color: s.color }; });
}

/**
 * One `linear-gradient(...)` layer. null = not a gradient this writer can draw (repeating, colour
 * hints): the caller draws that element as a picture.
 */
export function parseLinearGradient(layer: string, box: Rect): Gradient | null {
  const m = layer.trim().match(/^linear-gradient\((.*)\)$/is);
  if (!m) return null;
  const parts = splitTop(m[1]);
  let angle = 180;
  const first = parts[0];
  const a = first.match(ANGLE);
  if (a) {
    const n = parseFloat(a[1]);
    angle = a[2] === 'deg' ? n : a[2] === 'rad' ? (n * 180) / Math.PI : a[2] === 'grad' ? n * 0.9 : n * 360;
    parts.shift();
  } else if (/^to\s/i.test(first)) {
    const dirs = first.toLowerCase().replace(/^to\s+/, '').split(/\s+/);
    const has = (d: string) => dirs.includes(d);
    const k = (Math.atan2(box.h, box.w) * 180) / Math.PI;
    if (dirs.length === 1) angle = has('top') ? 0 : has('right') ? 90 : has('bottom') ? 180 : 270;
    else angle = has('top') && has('right') ? k : has('bottom') && has('right') ? 180 - k : has('bottom') && has('left') ? 180 + k : 360 - k;
    parts.shift();
  }
  const rad = (angle * Math.PI) / 180;
  const length = Math.abs(box.w * Math.sin(rad)) + Math.abs(box.h * Math.cos(rad)) || 1;
  const stops = parseStops(parts, length);
  return stops ? { kind: 'linear', box, angle, stops } : null;
}

/** One `radial-gradient(...)` layer (circle or ellipse, any size keyword or length, any position). */
export function parseRadialGradient(layer: string, box: Rect): Gradient | null {
  const m = layer.trim().match(/^radial-gradient\((.*)\)$/is);
  if (!m) return null;
  const parts = splitTop(m[1]);
  let header = '';
  const looksLikeHeader = /\b(circle|ellipse|closest|farthest|at)\b|^[\d.-]+(px|%)/i.test(parts[0]);
  if (looksLikeHeader && !/^(?:[a-z-]+\(|#)/i.test(parts[0])) header = parts.shift()!.toLowerCase();
  const at = header.match(/\bat\s+(.*)$/);
  const shapeSize = (at ? header.slice(0, at.index) : header).trim();
  const circle = /\bcircle\b/.test(shapeSize) || (!/\bellipse\b/.test(shapeSize) && /^[\d.]+(px)?$/.test(shapeSize));

  const place = (tok: string, size: number, vertical: boolean) => {
    if (tok === 'center') return size / 2;
    if (tok === (vertical ? 'top' : 'left')) return 0;
    if (tok === (vertical ? 'bottom' : 'right')) return size;
    return tok.endsWith('%') ? (parseFloat(tok) / 100) * size : px(tok);
  };
  const pos = at ? at[1].trim().split(/\s+/) : ['center', 'center'];
  if (pos.length === 1) pos.push('center');
  let [p0, p1] = pos;
  if (p0 === 'top' || p0 === 'bottom' || p1 === 'left' || p1 === 'right') [p0, p1] = [p1, p0];
  const cx = box.x + place(p0, box.w, false), cy = box.y + place(p1, box.h, true);

  const dl = cx - box.x, dr = box.x + box.w - cx, dt = cy - box.y, db = box.y + box.h - cy;
  let rx: number, ry: number;
  const lens = [...shapeSize.matchAll(/(-?[\d.]+)(px|%)/g)].map((l) => ({ n: parseFloat(l[1]), pct: l[2] === '%' }));
  if (lens.length) {
    rx = lens[0].pct ? (lens[0].n / 100) * box.w : lens[0].n;
    ry = lens.length > 1 ? (lens[1].pct ? (lens[1].n / 100) * box.h : lens[1].n) : rx;
    if (circle) ry = rx;
  } else {
    const kind = shapeSize.match(/closest-side|farthest-side|closest-corner|farthest-corner/)?.[0] ?? 'farthest-corner';
    const near = kind.startsWith('closest');
    const sx = near ? Math.min(dl, dr) : Math.max(dl, dr), sy = near ? Math.min(dt, db) : Math.max(dt, db);
    if (circle) rx = ry = kind.endsWith('side') ? (near ? Math.min(sx, sy) : Math.max(sx, sy)) : Math.hypot(sx, sy);
    else if (kind.endsWith('side')) { rx = sx; ry = sy; }
    else { rx = sx * Math.SQRT2; ry = sy * Math.SQRT2; }
  }
  if (rx <= 0 || ry <= 0) return null;
  const stops = parseStops(parts, rx);
  return stops ? { kind: 'radial', cx, cy, rx, ry, stops } : null;
}

export const parseGradient = (layer: string, box: Rect): Gradient | null =>
  layer.trim().startsWith('radial-gradient(') ? parseRadialGradient(layer, box) : parseLinearGradient(layer, box);

/** The layers of a multi-value property (background-image, -size, -position…), one string each. */
export const layersOf = (value: string) => (value ? splitTop(value) : []);

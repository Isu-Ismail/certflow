// A box's background: colour, gradients and pictures (the layers of `background-*`).
import { parseColor } from './color';
import { layersOf, parseGradient, px } from './css';
import type { Fill, Rect } from './types';

const urlOf = (layer: string) => layer.match(/^url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)$/i)?.slice(1).find((v) => v !== undefined)?.trim() ?? null;

export interface FillResult { fills: Fill[]; /** why the box has to be drawn as a picture ('' = fine) */ raster: string; urls: string[] }

/**
 * `sizeOf(url)` gives a picture's natural size. Layers are listed top first in CSS; the result is bottom first
 * (the order they are painted in).
 */
export function backgroundFills(cs: CSSStyleDeclaration, box: Rect, sizeOf: (url: string) => { w: number; h: number } | null): FillResult {
  const out: Fill[] = [];
  const urls: string[] = [];
  let raster = '';
  const color = parseColor(cs.backgroundColor);
  if (color.a > 0) out.push({ kind: 'color', color });

  const images = layersOf(cs.backgroundImage);
  const sizes = layersOf(cs.backgroundSize);
  const positions = layersOf(cs.backgroundPosition);
  const repeats = layersOf(cs.backgroundRepeat);
  const layers: Fill[] = [];
  images.forEach((layer, i) => {
    if (layer === 'none') return;
    const pick = <T,>(list: T[], fallback: T) => (list.length ? list[i % list.length] : fallback);
    const url = urlOf(layer);
    if (url) {
      const nat = sizeOf(url);
      if (!nat) return; // could not be loaded: nothing to paint
      const [dw, dh] = drawnSize(pick(sizes, 'auto'), box, nat);
      const [ax, ay] = anchor(pick(positions, '0% 0%'), box, dw, dh);
      const rep = pick(repeats, 'repeat');
      const tilesX = !rep.startsWith('no-repeat') && rep !== 'repeat-y' && dw < box.w - 1;
      const tilesY = !rep.startsWith('no-repeat') && rep !== 'repeat-x' && dh < box.h - 1;
      if (tilesX || tilesY) { raster = 'a repeating background picture'; return; }
      urls.push(url);
      layers.push({ kind: 'image', url, rect: { x: box.x + ax, y: box.y + ay, w: dw, h: dh } });
    } else if (/^(?:linear|radial)-gradient\(/.test(layer)) {
      const g = parseGradient(layer, box);
      if (!g) raster = 'a gradient the PDF cannot draw (repeating or with colour hints)';
      else layers.push({ kind: 'gradient', gradient: g });
    } else raster = 'a background effect (repeating or conic gradient)';
  });
  out.push(...layers.reverse());
  return { fills: out, raster, urls };
}

function drawnSize(size: string, box: Rect, nat: { w: number; h: number }): [number, number] {
  const aspect = nat.w / nat.h;
  if (size === 'cover') { const s = Math.max(box.w / nat.w, box.h / nat.h); return [nat.w * s, nat.h * s]; }
  if (size === 'contain') { const s = Math.min(box.w / nat.w, box.h / nat.h); return [nat.w * s, nat.h * s]; }
  const [a = 'auto', b = 'auto'] = size.trim().split(/\s+/);
  const len = (t: string, base: number) => (t === 'auto' ? null : t.endsWith('%') ? (parseFloat(t) / 100) * base : px(t));
  const w = len(a, box.w), h = len(b, box.h);
  if (w !== null && h !== null) return [w, h];
  if (w !== null) return [w, w / aspect];
  if (h !== null) return [h * aspect, h];
  return [nat.w, nat.h];
}

function anchor(pos: string, box: Rect, dw: number, dh: number): [number, number] {
  const [a = '0%', b = '0%'] = pos.trim().split(/\s+/);
  const at = (t: string, free: number) => (t.endsWith('%') ? (parseFloat(t) / 100) * free : px(t));
  return [at(a, box.w - dw), at(b, box.h - dh)];
}

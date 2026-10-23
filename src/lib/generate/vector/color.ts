// CSS colour text (as the browser reports it) -> numbers.
import type { RGBA } from './types';

const cache = new Map<string, RGBA>();
let probe: CanvasRenderingContext2D | null = null;

const RGB = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/;

export function parseColor(css: string): RGBA {
  const hit = cache.get(css);
  if (hit) return hit;
  let out: RGBA = { r: 0, g: 0, b: 0, a: 0 };
  const m = css.trim().match(RGB);
  if (m) {
    const a = m[4] === undefined ? 1 : m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
    out = { r: +m[1], g: +m[2], b: +m[3], a };
  } else if (css.trim() && css.trim() !== 'transparent') {
    // lab(), oklch(), color(display-p3 …): let the canvas turn it into plain numbers
    probe ??= document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    if (probe) {
      probe.canvas.width = probe.canvas.height = 1;
      probe.fillStyle = 'rgba(0,0,0,0)';
      probe.fillStyle = css;
      probe.clearRect(0, 0, 1, 1);
      probe.fillRect(0, 0, 1, 1);
      const d = probe.getImageData(0, 0, 1, 1).data;
      out = { r: d[0], g: d[1], b: d[2], a: d[3] / 255 };
    }
  }
  cache.set(css, out);
  return out;
}

export const hexOf = (c: { r: number; g: number; b: number }) => '#' + [c.r, c.g, c.b].map((n) => Math.round(n).toString(16).padStart(2, '0')).join('');

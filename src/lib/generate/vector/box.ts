// Borders and shadows of a box.
import { concatTransformationMatrix, drawObject, popGraphicsState, pushGraphicsState, setDashPattern, setLineCap, setLineWidth, LineCapStyle } from 'pdf-lib';
import type { Embeddable } from './images';
import type { Pen } from './pen';
import type { BoxOp, Radii, Rect, Shadow, Side } from './types';

const inner = (r: Radii, [t, rt, b, l]: number[]): Radii => [Math.max(0, r[0] - Math.max(l, t)), Math.max(0, r[1] - Math.max(rt, t)), Math.max(0, r[2] - Math.max(rt, b)), Math.max(0, r[3] - Math.max(l, b))];
const same = (a: Side, b: Side) => a.width === b.width && a.style === b.style && a.color.r === b.color.r && a.color.g === b.color.g && a.color.b === b.color.b && a.color.a === b.color.a;

export function drawBorder(pen: Pen, op: BoxOp) {
  const sides = op.border;
  if (!sides) return;
  const { x, y, w, h } = op.rect;
  const live = sides.map((s) => (s.width > 0 && s.style !== 'none' && s.style !== 'hidden' && s.color.a > 0 ? s : null));
  if (!live.some(Boolean)) return;
  const widths = sides.map((s, i) => (live[i] ? s.width : 0));
  const [t, r, b, l] = widths;

  pen.save();
  if (live.every(Boolean) && sides.every((s) => same(s, sides[0]))) {
    const s = sides[0];
    pen.setAlpha(op.opacity * s.color.a);
    if (s.style === 'dashed' || s.style === 'dotted') {
      pen.setColor(s.color, true);
      pen.op(setLineWidth(s.width));
      if (s.style === 'dotted') pen.op(setLineCap(LineCapStyle.Round), setDashPattern([0.01, s.width * 2], 0));
      else pen.op(setDashPattern([s.width * 3, s.width * 2], 0));
      const d = s.width / 2;
      pen.rrect(x + d, y + d, w - s.width, h - s.width, op.r.map((n) => Math.max(0, n - d)) as Radii);
      pen.strokePath();
    } else {
      pen.setColor(s.color);
      pen.rrect(x, y, w, h, op.r);
      pen.rrect(x + l, y + t, w - l - r, h - t - b, inner(op.r, widths));
      pen.fillPath(true);
    }
  } else {
    // sides that differ: each one is a slanted strip, kept inside the rounded outline
    pen.rrect(x, y, w, h, op.r);
    pen.clipPath();
    const strips: [Side | null, [number, number][]][] = [
      [live[0], [[x, y], [x + w, y], [x + w - r, y + t], [x + l, y + t]]],
      [live[1], [[x + w, y], [x + w, y + h], [x + w - r, y + h - b], [x + w - r, y + t]]],
      [live[2], [[x + w, y + h], [x, y + h], [x + l, y + h - b], [x + w - r, y + h - b]]],
      [live[3], [[x, y + h], [x, y], [x + l, y + t], [x + l, y + h - b]]],
    ];
    for (const [side, pts] of strips) {
      if (!side) continue;
      pen.save();
      pen.setAlpha(op.opacity * side.color.a);
      pen.setColor(side.color);
      pen.polygon(pts);
      pen.fillPath();
      pen.restore();
    }
  }
  pen.restore();
}

const pictures = new Map<string, Embeddable>();

/** A soft shadow as a picture (a canvas does the blur); the same shadow is made once and reused. */
async function blurredShadow(rect: Rect, r: Radii, sh: Shadow): Promise<{ e: Embeddable; pad: number; key: string }> {
  const S = 2;
  const pad = Math.ceil(sh.blur * 1.6) + 2;
  const key = [rect.w, rect.h, ...r, sh.blur, sh.color.r, sh.color.g, sh.color.b, sh.color.a].join('|');
  let e = pictures.get(key);
  if (!e) {
    const cw = Math.ceil((rect.w + pad * 2) * S), ch = Math.ceil((rect.h + pad * 2) * S);
    const canvas = document.createElement('canvas');
    canvas.width = cw; canvas.height = ch;
    const ctx = canvas.getContext('2d')!;
    const far = cw + 200; // the shape itself is drawn far outside the canvas; only its shadow lands on it
    ctx.shadowColor = `rgba(${sh.color.r},${sh.color.g},${sh.color.b},${sh.color.a})`;
    ctx.shadowBlur = sh.blur * S;
    ctx.shadowOffsetX = far;
    ctx.fillStyle = '#000';
    ctx.beginPath();
    ctx.roundRect(pad * S - far, pad * S, rect.w * S, rect.h * S, r.map((n) => n * S));
    ctx.fill();
    const blob: Blob = await new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('shadow'))), 'image/png'));
    e = { kind: 'png', bytes: new Uint8Array(await blob.arrayBuffer()), width: cw, height: ch };
    pictures.set(key, e);
    canvas.width = canvas.height = 0;
  }
  return { e, pad, key };
}

/** Drops from the shadows of a box (drawn under it, never inside it). `put` places a picture at a rectangle. */
export async function drawShadows(pen: Pen, op: BoxOp, page: { w: number; h: number }, put: (e: Embeddable, rect: Rect, alpha: number, key: string) => Promise<void>) {
  for (const sh of op.shadows) {
    const rect = { x: op.rect.x + sh.dx - sh.spread, y: op.rect.y + sh.dy - sh.spread, w: op.rect.w + sh.spread * 2, h: op.rect.h + sh.spread * 2 };
    if (rect.w <= 0 || rect.h <= 0) continue;
    const radii = op.r.map((n) => Math.max(0, n + sh.spread)) as Radii;
    pen.save();
    // never inside the box itself
    pen.rrect(-page.w, -page.h, page.w * 3, page.h * 3);
    pen.rrect(op.rect.x, op.rect.y, op.rect.w, op.rect.h, op.r);
    pen.clipPath(true);
    if (sh.blur <= 0) {
      pen.setAlpha(op.opacity * sh.color.a);
      pen.setColor(sh.color);
      pen.rrect(rect.x, rect.y, rect.w, rect.h, radii);
      pen.fillPath();
    } else {
      const { e, pad, key } = await blurredShadow(rect, radii, sh);
      await put(e, { x: rect.x - pad, y: rect.y - pad, w: rect.w + pad * 2, h: rect.h + pad * 2 }, op.opacity, key);
    }
    pen.restore();
  }
}

/** Draws a registered picture into a rectangle (the page is y-down, so the picture is flipped back). */
export function placePicture(pen: Pen, name: Parameters<typeof drawObject>[0], r: Rect) {
  pen.op(pushGraphicsState(), concatTransformationMatrix(r.w, 0, 0, -r.h, r.x, r.y + r.h), drawObject(name), popGraphicsState());
}

// The parts of a page the writer cannot draw (rotation, filters, masks, fonts without a file…): the browser draws the
// page with only those parts showing, and each is cut out as a transparent picture. Parts that do not hold a {field}
// are the same for everyone, so they are drawn once and reused.
import { deflate } from './embed';
import type { Embeddable } from './images';
import type { RasterOp } from './types';

// Only the marked parts show. A marked ::before/::after part (data-cf-ps) shows just that generated box: its element's own
// paint is switched off, its real children stay hidden, and the other generated box is removed.
const STYLE = [
  '*{visibility:hidden!important}',
  '[data-cf-on],[data-cf-on]:not([data-cf-ps]) *{visibility:visible!important}',
  'html,body{background:transparent!important}',
  '[data-cf-ps="before"],[data-cf-ps="after"]{background:none!important;border-color:transparent!important;box-shadow:none!important;outline:none!important}',
  '[data-cf-ps="before"]::after,[data-cf-ps="after"]::before,[data-cf-ps="own"]::before,[data-cf-ps="own"]::after{display:none!important}',
].join('');

const isOpaque = (d: Uint8ClampedArray) => { for (let i = 3; i < d.length; i += 4) if (d[i] < 255) return false; return true; };

/** Pixels -> deflated colour (RGB, or plain-converted CMYK) and, when needed, a deflated alpha channel. */
async function pack(img: ImageData, cmyk: boolean): Promise<Embeddable> {
  const { data, width, height } = img;
  const n = width * height;
  const color = new Uint8Array(n * (cmyk ? 4 : 3));
  const alpha = new Uint8Array(n);
  let see = false;
  for (let i = 0, p = 0, j = 0; p < n; p++, i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    if (cmyk) {
      const k = 255 - Math.max(r, g, b);
      if (k === 255) { color[j + 3] = 255; } else { const f = 255 / (255 - k); color[j] = (255 - r - k) * f; color[j + 1] = (255 - g - k) * f; color[j + 2] = (255 - b - k) * f; color[j + 3] = k; }
      j += 4;
    } else { color[j++] = r; color[j++] = g; color[j++] = b; }
    alpha[p] = data[i + 3];
    if (data[i + 3] < 255) see = true;
  }
  return { kind: 'raw', width, height, space: cmyk ? 'cmyk' : 'rgb', color: await deflate(color), alpha: see ? await deflate(alpha) : null };
}

async function renderGroup(doc: Document, ops: RasterOp[], scale: number, W: number, H: number, cmyk: boolean): Promise<Embeddable[]> {
  const pseudo = ops[0].pseudo;
  const style = doc.createElement('style');
  style.textContent = STYLE;
  doc.head.appendChild(style);
  const marked = ops.map((op) => doc.querySelector(`[data-cf-r~="${op.id}"]`)).filter((e): e is Element => !!e);
  marked.forEach((e) => { e.setAttribute('data-cf-on', ''); if (pseudo) e.setAttribute('data-cf-ps', pseudo); });
  let page: HTMLCanvasElement;
  try {
    const { domToCanvas } = await import('modern-screenshot');
    page = await domToCanvas(doc.documentElement, { scale, width: W, height: H, timeout: 15000 });
  } finally {
    marked.forEach((e) => { e.removeAttribute('data-cf-on'); e.removeAttribute('data-cf-ps'); });
    style.remove();
  }
  const out: Embeddable[] = [];
  for (const op of ops) {
    const w = Math.max(1, Math.round(op.rect.w * scale)), h = Math.max(1, Math.round(op.rect.h * scale));
    const crop = document.createElement('canvas');
    crop.width = w; crop.height = h;
    const ctx = crop.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(page, Math.round(op.rect.x * scale), Math.round(op.rect.y * scale), w, h, 0, 0, w, h);
    const img = ctx.getImageData(0, 0, w, h);
    // a part with nothing see-through is stored as a JPEG (much smaller for smooth colour); CMYK keeps plain pixels
    if (!cmyk && isOpaque(img.data)) {
      const jpeg: Blob = await new Promise((res, rej) => crop.toBlob((b) => (b ? res(b) : rej(new Error('Could not draw part of the page'))), 'image/jpeg', 0.92));
      out.push({ kind: 'jpg', bytes: new Uint8Array(await jpeg.arrayBuffer()), width: w, height: h });
    } else out.push(await pack(img, cmyk));
    crop.width = crop.height = 0;
  }
  page.width = page.height = 0;
  return out;
}

/** `cache` keeps the pictures of the parts that are the same for everyone. Returns the picture of each RasterOp by id. */
export async function renderRasters(doc: Document, ops: RasterOp[], scale: number, W: number, H: number, cmyk: boolean, cache: Map<string, Embeddable[]>): Promise<Map<number, Embeddable>> {
  const result = new Map<number, Embeddable>();
  try {
    for (const [dynamic, pseudo] of [[false, undefined], [true, undefined], [false, 'before'], [false, 'after'], [false, 'own'], [true, 'own']] as const) {
      const group = ops.filter((op) => op.dynamic === dynamic && op.pseudo === pseudo);
      if (!group.length) continue;
      const key = `${scale}|${cmyk ? 'cmyk' : 'rgb'}|${pseudo ?? ''}|${group.map((op) => [op.rect.x, op.rect.y, op.rect.w, op.rect.h, op.reason].join(',')).join(';')}`;
      let pictures = dynamic ? undefined : cache.get(key);
      if (!pictures) {
        pictures = await renderGroup(doc, group, scale, W, H, cmyk);
        if (!dynamic) cache.set(key, pictures);
      }
      group.forEach((op, i) => result.set(op.id, pictures![i]));
    }
  } finally {
    for (const el of doc.querySelectorAll('[data-cf-r]')) el.removeAttribute('data-cf-r');
  }
  return result;
}

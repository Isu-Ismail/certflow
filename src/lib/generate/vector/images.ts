// Pictures a design uses (<img>, CSS background images): their size, and their bytes ready for a PDF.
/**
 * A picture ready for a PDF. png/jpg go in as the file; `raw` is already-unpacked pixels (deflated colour, plus a deflated
 * alpha channel when part of it is see-through) so putting it into a PDF costs nothing: used for the parts of a page that
 * are photographed by the browser.
 */
export type Embeddable =
  | { kind: 'png' | 'jpg'; bytes: Uint8Array; width: number; height: number }
  | { kind: 'raw'; width: number; height: number; space: 'rgb' | 'cmyk'; color: Uint8Array; alpha: Uint8Array | null };

const sizes = new Map<string, Promise<{ w: number; h: number } | null>>();
const bytes = new Map<string, Promise<Embeddable | null>>();

/** The picture's own size in px (null if it cannot be loaded). */
export function naturalSize(url: string, doc: Document): Promise<{ w: number; h: number } | null> {
  let p = sizes.get(url);
  if (!p) {
    p = new Promise((resolve) => {
      const img = new doc.defaultView!.Image();
      img.onload = () => resolve({ w: img.naturalWidth || 300, h: img.naturalHeight || 150 });
      img.onerror = () => resolve(null);
      img.src = url;
    });
    sizes.set(url, p);
  }
  return p;
}

/** PNG and JPEG go into the PDF as they are; anything else (SVG, WebP, GIF…) is drawn once and kept as PNG. */
export function embeddable(url: string, scale = 2): Promise<Embeddable | null> {
  let p = bytes.get(url);
  if (!p) {
    p = (async () => {
      try {
        const blob = await (await fetch(url)).blob();
        const buf = new Uint8Array(await blob.arrayBuffer());
        const isPng = buf[0] === 0x89 && buf[1] === 0x50;
        const isJpg = buf[0] === 0xff && buf[1] === 0xd8;
        const size = await naturalSize(url, document);
        if (!size) return null;
        if (isPng || isJpg) return { kind: isPng ? 'png' : 'jpg', bytes: buf, width: size.w, height: size.h };
        const bmp = await createImageBitmap(blob).catch(() => null);
        const w = Math.max(1, Math.round((bmp?.width ?? size.w) * (blob.type.includes('svg') ? scale : 1)));
        const h = Math.max(1, Math.round((bmp?.height ?? size.h) * (blob.type.includes('svg') ? scale : 1)));
        const canvas = document.createElement('canvas');
        canvas.width = w; canvas.height = h;
        const ctx = canvas.getContext('2d')!;
        if (bmp) ctx.drawImage(bmp, 0, 0, w, h);
        else {
          const img = new Image();
          img.src = URL.createObjectURL(blob);
          await img.decode();
          ctx.drawImage(img, 0, 0, w, h);
          URL.revokeObjectURL(img.src);
        }
        const png: Blob = await new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('png'))), 'image/png'));
        return { kind: 'png', bytes: new Uint8Array(await png.arrayBuffer()), width: w, height: h };
      } catch { return null; }
    })();
    bytes.set(url, p);
  }
  return p;
}

/** Forget the cached pictures (blob URLs of a finished run are dead). */
export function forgetImages() {
  sizes.clear();
  bytes.clear();
}

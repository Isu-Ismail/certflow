// The vector engine: one design page -> one PDF page. Reads the page (extract), draws what it can as vectors and text
// (write), and photographs the rest (raster).
import { readCmykMap } from '$lib/render/cmyk';
import type { PageSize } from '$lib/render/page';
import { extractScene } from './extract';
import { FontBook } from './fonts';
import type { Embeddable } from './images';
import { renderRasters } from './raster';
import { writePage } from './write';
import type { RasterOp, Scene } from './types';

export interface VectorOptions {
  cmyk: boolean;
  cropMarks: boolean;
  bleedMm: number;
  /** pictures of effects are made at this many times the page's css px size (2 = 192 dpi) */
  scale: number;
}

/** What one design keeps between certificates (fonts, pictures of parts that never change). */
export interface VectorCache { book?: Promise<FontBook>; rasters: Map<string, Embeddable[]> }

export interface VectorHost {
  doc: Document;
  size: PageSize;
  isDynamic(el: Element): boolean;
  cache: VectorCache;
}

export async function renderVector(host: VectorHost, o: VectorOptions): Promise<{ bytes: Uint8Array; notes: string[]; scene: Scene; ms: { extract: number; raster: number; write: number } }> {
  const t0 = performance.now();
  const book = await (host.cache.book ??= FontBook.fromDocument(host.doc));
  const scene = await extractScene({ doc: host.doc, size: host.size, book, isDynamic: (el) => host.isDynamic(el) });
  const t1 = performance.now();
  const rasterOps = scene.ops.filter((op): op is RasterOp => op.t === 'raster');
  const rasters = rasterOps.length ? await renderRasters(host.doc, rasterOps, o.scale, scene.width, scene.height, o.cmyk, host.cache.rasters) : new Map<number, Embeddable>();
  const t2 = performance.now();
  const bytes = await writePage(scene, { cmyk: o.cmyk, cropMarks: o.cropMarks, bleedMm: o.bleedMm, table: readCmykMap(host.doc), rasters });
  return { bytes, notes: scene.notes, scene, ms: { extract: t1 - t0, raster: t2 - t1, write: performance.now() - t2 } };
}

// Web fonts (WOFF, WOFF2) -> plain TrueType/OpenType bytes. Google Fonts serves WOFF2; a PDF needs the plain font file,
// and the subsetting of the PDF library only works on it. Written in plain JavaScript on purpose: the ready-made wasm
// decoders need `unsafe-eval`, which this app's security policy does not allow.
// WOFF2 spec: https://www.w3.org/TR/WOFF2/ (glyf/loca/hmtx transforms, section 5).

const KNOWN_TAGS = ['cmap', 'head', 'hhea', 'hmtx', 'maxp', 'name', 'OS/2', 'post', 'cvt ', 'fpgm', 'glyf', 'loca', 'prep', 'CFF ', 'VORG', 'EBDT', 'EBLC', 'gasp', 'hdmx', 'kern', 'LTSH', 'PCLT', 'VDMX', 'vhea', 'vmtx', 'BASE', 'GDEF', 'GPOS', 'GSUB', 'EBSC', 'JSTF', 'MATH', 'CBDT', 'CBLC', 'COLR', 'CPAL', 'SVG ', 'sbix', 'acnt', 'avar', 'bdat', 'bloc', 'bsln', 'cvar', 'fdsc', 'feat', 'fmtx', 'fvar', 'gvar', 'hsty', 'just', 'lcar', 'mort', 'morx', 'opbd', 'prop', 'trak', 'Zapf', 'Silf', 'Glat', 'Gloc', 'Feat', 'Sill'];

class Reader {
  p: number;
  b: Uint8Array;
  constructor(b: Uint8Array, p = 0) { this.b = b; this.p = p; }
  u8() { return this.b[this.p++]; }
  u16() { const v = (this.b[this.p] << 8) | this.b[this.p + 1]; this.p += 2; return v; }
  i16() { const v = this.u16(); return v > 0x7fff ? v - 0x10000 : v; }
  u32() { const v = ((this.b[this.p] << 24) | (this.b[this.p + 1] << 16) | (this.b[this.p + 2] << 8) | this.b[this.p + 3]) >>> 0; this.p += 4; return v; }
  tag() { const s = String.fromCharCode(...this.b.subarray(this.p, this.p + 4)); this.p += 4; return s; }
  bytes(n: number) { const v = this.b.subarray(this.p, this.p + n); this.p += n; return v; }
  /** UIntBase128 */
  base128() { let v = 0; for (let i = 0; i < 5; i++) { const c = this.u8(); v = v * 128 + (c & 0x7f); if (!(c & 0x80)) return v; } throw new Error('bad WOFF2 number'); }
  /** 255UInt16 */
  u255() { const c = this.u8(); if (c === 253) return this.u16(); if (c === 255) return this.u8() + 253; if (c === 254) return this.u8() + 506; return c; }
}

class Writer {
  parts: number[] = [];
  u8(v: number) { this.parts.push(v & 255); }
  u16(v: number) { this.parts.push((v >> 8) & 255, v & 255); }
  u32(v: number) { this.parts.push((v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255); }
  bytes(b: Uint8Array) { for (const x of b) this.parts.push(x); }
  pad4() { while (this.parts.length % 4) this.parts.push(0); }
  done() { return Uint8Array.from(this.parts); }
}

/** Puts tables together as an sfnt (TrueType/OpenType) file. */
function buildSfnt(flavor: number, tables: Map<string, Uint8Array>): Uint8Array {
  const tags = [...tables.keys()].sort();
  const n = tags.length;
  let log = 0;
  while (1 << (log + 1) <= n) log++;
  const searchRange = 16 * (1 << log);
  const w = new Writer();
  w.u32(flavor); w.u16(n); w.u16(searchRange); w.u16(log); w.u16(n * 16 - searchRange);
  let offset = 12 + 16 * n;
  for (const tag of tags) {
    const t = tables.get(tag)!;
    for (const c of tag) w.u8(c.charCodeAt(0));
    w.u32(0); w.u32(offset); w.u32(t.length);
    offset += (t.length + 3) & ~3;
  }
  for (const tag of tags) { w.bytes(tables.get(tag)!); w.pad4(); }
  return w.done();
}

/** One coordinate pair from the WOFF2 "triplet" encoding. */
function triplet(flag: number, g: Reader): [number, number] {
  const sign = (f: number, v: number) => (f & 1 ? v : -v);
  if (flag < 10) return [0, sign(flag, ((flag & 14) << 7) + g.u8())];
  if (flag < 20) return [sign(flag, (((flag - 10) & 14) << 7) + g.u8()), 0];
  if (flag < 84) { const b0 = flag - 20, b1 = g.u8(); return [sign(flag, 1 + (b0 & 0x30) + (b1 >> 4)), sign(flag >> 1, 1 + ((b0 & 0x0c) << 2) + (b1 & 0x0f))]; }
  if (flag < 120) { const b0 = flag - 84, a = g.u8(), b = g.u8(); return [sign(flag, 1 + ((b0 / 12 | 0) << 8) + a), sign(flag >> 1, 1 + (((b0 % 12) >> 2) << 8) + b)]; }
  if (flag < 124) { const a = g.u8(), b = g.u8(), c = g.u8(); return [sign(flag, (a << 4) + (b >> 4)), sign(flag >> 1, ((b & 0x0f) << 8) + c)]; }
  const a = g.u8(), b = g.u8(), c = g.u8(), d = g.u8();
  return [sign(flag, (a << 8) + b), sign(flag >> 1, (c << 8) + d)];
}

/** The transformed glyf table -> the real glyf and loca tables, and every glyph's xMin (for hmtx). */
function rebuildGlyf(t: Uint8Array) {
  const r = new Reader(t);
  r.u16(); const optionFlags = r.u16(); void optionFlags;
  const numGlyphs = r.u16(), indexFormat = r.u16();
  const sizes = [r.u32(), r.u32(), r.u32(), r.u32(), r.u32(), r.u32(), r.u32()];
  let pos = 36;
  const streams = sizes.map((s) => { const v = new Reader(t, pos); pos += s; return v; });
  const [nContours, nPoints, flags, glyph, composite, bboxes, instructions] = streams;
  const bitmap = bboxes.bytes(((numGlyphs + 31) >> 5) << 2);

  const glyf = new Writer();
  const offsets: number[] = [];
  const xMin: number[] = [];
  for (let i = 0; i < numGlyphs; i++) {
    offsets.push(glyf.parts.length);
    const nc = nContours.i16();
    const hasBox = !!(bitmap[i >> 3] & (0x80 >> (i & 7)));
    if (nc === 0) { xMin.push(0); continue; }
    if (nc === -1) {
      const box = [bboxes.i16(), bboxes.i16(), bboxes.i16(), bboxes.i16()];
      xMin.push(box[0]);
      glyf.u16(0xffff); box.forEach((v) => glyf.u16(v));
      let more = true, instr = false;
      while (more) {
        const f = composite.u16();
        glyf.u16(f); glyf.u16(composite.u16()); // flags, glyph index
        glyf.bytes(composite.bytes(f & 1 ? 4 : 2)); // arguments
        glyf.bytes(composite.bytes(f & 0x8 ? 2 : f & 0x40 ? 4 : f & 0x80 ? 8 : 0)); // scale
        more = !!(f & 0x20);
        if (f & 0x100) instr = true;
      }
      if (instr) { const n = glyph.u255(); glyf.u16(n); glyf.bytes(instructions.bytes(n)); }
    } else {
      const ends: number[] = [];
      let total = 0;
      for (let c = 0; c < nc; c++) { total += nPoints.u255(); ends.push(total - 1); }
      const pointFlags: number[] = [];
      for (let p = 0; p < total; p++) pointFlags.push(flags.u8());
      const xs: number[] = [], ys: number[] = [], onCurve: boolean[] = [];
      let x = 0, y = 0;
      for (const f of pointFlags) {
        const [dx, dy] = triplet(f & 0x7f, glyph);
        x += dx; y += dy; xs.push(x); ys.push(y); onCurve.push(!(f >> 7));
      }
      const nInstr = glyph.u255();
      const instr = instructions.bytes(nInstr);
      const box = hasBox ? [bboxes.i16(), bboxes.i16(), bboxes.i16(), bboxes.i16()] : [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
      xMin.push(box[0]);
      glyf.u16(nc); box.forEach((v) => glyf.u16(v));
      ends.forEach((e) => glyf.u16(e));
      glyf.u16(nInstr); glyf.bytes(instr);
      // flags, then all x, then all y (no repeat compression: the PDF library subsets the glyphs anyway)
      let px = 0, py = 0;
      const fl: number[] = [], xd: number[] = [], yd: number[] = [];
      for (let p = 0; p < total; p++) {
        let f = onCurve[p] ? 1 : 0;
        const dx = xs[p] - px, dy = ys[p] - py;
        px = xs[p]; py = ys[p];
        if (dx === 0) f |= 16; else if (Math.abs(dx) < 256) { f |= 2 | (dx > 0 ? 16 : 0); xd.push(Math.abs(dx)); } else xd.push(dx & 0xffff, -1);
        if (dy === 0) f |= 32; else if (Math.abs(dy) < 256) { f |= 4 | (dy > 0 ? 32 : 0); yd.push(Math.abs(dy)); } else yd.push(dy & 0xffff, -1);
        fl.push(f);
      }
      fl.forEach((f) => glyf.u8(f));
      for (const arr of [xd, yd]) for (let k = 0; k < arr.length; k++) { if (arr[k + 1] === -1) { glyf.u16(arr[k]); k++; } else glyf.u8(arr[k]); }
    }
    glyf.pad4();
  }
  offsets.push(glyf.parts.length);
  const loca = new Writer();
  for (const o of offsets) { if (indexFormat) loca.u32(o); else loca.u16(o >> 1); }
  return { glyf: glyf.done(), loca: loca.done(), xMin, indexFormat, numGlyphs };
}

/** The transformed hmtx table -> the real one (side bearings left out of the file are the glyphs' xMin). */
function rebuildHmtx(t: Uint8Array, numHMetrics: number, numGlyphs: number, xMin: number[]) {
  const r = new Reader(t);
  const f = r.u8();
  const adv: number[] = [], lsb: number[] = [];
  for (let i = 0; i < numHMetrics; i++) adv.push(r.u16());
  for (let i = 0; i < numHMetrics; i++) lsb.push(f & 1 ? xMin[i] : r.i16());
  const rest: number[] = [];
  for (let i = numHMetrics; i < numGlyphs; i++) rest.push(f & 2 ? xMin[i] : r.i16());
  const w = new Writer();
  for (let i = 0; i < numHMetrics; i++) { w.u16(adv[i]); w.u16(lsb[i]); }
  rest.forEach((v) => w.u16(v));
  return w.done();
}

export async function woff2ToSfnt(data: Uint8Array): Promise<Uint8Array> {
  const { decompress } = await import('brotli/decompress');
  const r = new Reader(data);
  r.u32();
  const flavor = r.u32();
  r.u32();
  const numTables = r.u16();
  r.p = 20;
  const compressedSize = r.u32();
  r.p = 48;
  const dir: { tag: string; length: number; transformed: boolean }[] = [];
  for (let i = 0; i < numTables; i++) {
    const f = r.u8();
    const tag = (f & 63) === 63 ? r.tag() : KNOWN_TAGS[f & 63];
    const transform = f >> 6;
    const origLength = r.base128();
    const transformed = tag === 'glyf' || tag === 'loca' ? transform === 0 : transform !== 0;
    dir.push({ tag, transformed, length: transformed ? r.base128() : origLength });
  }
  const body = decompress(data.subarray(r.p, r.p + compressedSize));
  const tables = new Map<string, Uint8Array>();
  let at = 0;
  const raw = new Map<string, { bytes: Uint8Array; transformed: boolean }>();
  for (const d of dir) { raw.set(d.tag, { bytes: body.subarray(at, at + d.length), transformed: d.transformed }); at += d.length; }

  let glyphs: ReturnType<typeof rebuildGlyf> | null = null;
  for (const [tag, t] of raw) {
    if (tag === 'glyf' && t.transformed) { glyphs = rebuildGlyf(t.bytes); tables.set('glyf', glyphs.glyf); tables.set('loca', glyphs.loca); }
    else if (!(tag === 'loca' && t.transformed) && !(tag === 'hmtx' && t.transformed)) tables.set(tag, t.bytes);
  }
  const hm = raw.get('hmtx');
  if (hm?.transformed) {
    if (!glyphs) throw new Error('WOFF2 hmtx without glyf');
    const numHMetrics = new Reader(raw.get('hhea')!.bytes, 34).u16();
    tables.set('hmtx', rebuildHmtx(hm.bytes, numHMetrics, glyphs.numGlyphs, glyphs.xMin));
  }
  if (glyphs && tables.has('head')) { // the glyph index format of the head table must match the loca table that was written
    const head = new Uint8Array(tables.get('head')!);
    head[50] = 0; head[51] = glyphs.indexFormat;
    tables.set('head', head);
  }
  return buildSfnt(flavor, tables);
}

/** WOFF 1: every table is stored as it is, or zlib-compressed. */
export async function woffToSfnt(data: Uint8Array): Promise<Uint8Array> {
  const r = new Reader(data);
  r.u32();
  const flavor = r.u32();
  r.p = 12;
  const numTables = r.u16();
  r.p = 44;
  const tables = new Map<string, Uint8Array>();
  for (let i = 0; i < numTables; i++) {
    const tag = r.tag(), offset = r.u32(), compLength = r.u32(), origLength = r.u32();
    r.u32();
    const raw = data.subarray(offset, offset + compLength);
    if (compLength < origLength) {
      const stream = new Blob([raw as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate'));
      tables.set(tag, new Uint8Array(await new Response(stream).arrayBuffer()));
    } else tables.set(tag, raw);
  }
  return buildSfnt(flavor, tables);
}

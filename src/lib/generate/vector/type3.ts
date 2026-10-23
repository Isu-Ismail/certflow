// A font for a variable-font weight, written into the PDF as a "Type 3" font: each letter used is stored as its outline.
// (A PDF cannot hold a variable font, and the browser draws such a font at the weight the design asks for, e.g. Google's
// Montserrat or Playfair Display. Plain letters are still real text: the font carries a ToUnicode table, so the text can
// be selected, searched and copied.)
import { PDFDocument, PDFName, PDFNumber, PDFRef } from 'pdf-lib';
import type { Parsed } from './fonts';

type Glyph = ReturnType<Parsed['layout']>['glyphs'][number];

const hex16 = (cp: number) => (cp > 0xffff ? ((cp - 0x10000) >> 10 | 0xd800).toString(16).padStart(4, '0') + (((cp - 0x10000) & 0x3ff) | 0xdc00).toString(16).padStart(4, '0') : cp.toString(16).padStart(4, '0'));
const n = (v: number) => (Math.round(v * 100) / 100).toString();

export class Type3Font {
  readonly ref: PDFRef;
  #codes = new Map<number, number>();
  #glyphs: Glyph[] = [];
  #pdf: PDFDocument;
  #font: Parsed;

  constructor(pdf: PDFDocument, font: Parsed) {
    this.#pdf = pdf;
    this.#font = font;
    this.ref = pdf.context.nextRef();
  }

  /** The characters as codes of this font, and the width of the line in font units. */
  encode(text: string): { codes: string; width: number } {
    let codes = '', width = 0;
    for (const g of this.#font.layout(text).glyphs) {
      let code = this.#codes.get(g.id);
      if (code === undefined) {
        if (this.#glyphs.length >= 254) throw new Error('too many different letters for one font');
        code = this.#glyphs.length + 1;
        this.#codes.set(g.id, code);
        this.#glyphs.push(g);
      }
      codes += code.toString(16).padStart(2, '0');
      width += g.advanceWidth;
    }
    return { codes, width };
  }

  /** Writes the font object. Call once, after the last text is drawn and before the PDF is saved. */
  finish() {
    const ctx = this.#pdf.context;
    const upm = this.#font.unitsPerEm;
    const procs = ctx.obj({});
    this.#glyphs.forEach((g, i) => {
      let x = 0, y = 0;
      let body = '';
      for (const { command, args } of g.path.commands) {
        if (command === 'moveTo') { [x, y] = args; body += `${n(x)} ${n(y)} m\n`; }
        else if (command === 'lineTo') { [x, y] = args; body += `${n(x)} ${n(y)} l\n`; }
        else if (command === 'quadraticCurveTo') {
          const [cx, cy, ex, ey] = args;
          body += `${n(x + ((cx - x) * 2) / 3)} ${n(y + ((cy - y) * 2) / 3)} ${n(ex + ((cx - ex) * 2) / 3)} ${n(ey + ((cy - ey) * 2) / 3)} ${n(ex)} ${n(ey)} c\n`;
          x = ex; y = ey;
        } else if (command === 'bezierCurveTo') { body += `${args.map(n).join(' ')} c\n`; x = args[4]; y = args[5]; }
        else if (command === 'closePath') body += 'h\n';
      }
      const b = Number.isFinite(g.bbox.minX) && Number.isFinite(g.bbox.maxX) ? g.bbox : { minX: 0, minY: 0, maxX: 0, maxY: 0 }; // a space has no outline
      const content = `${n(g.advanceWidth)} 0 ${n(b.minX)} ${n(b.minY)} ${n(b.maxX)} ${n(b.maxY)} d1\n${body ? body + 'f\n' : ''}`;
      procs.set(PDFName.of(`g${i + 1}`), ctx.register(ctx.stream(content)));
    });

    const count = this.#glyphs.length;
    const map = this.#glyphs.map((g, i) => `<${(i + 1).toString(16).padStart(2, '0')}> <${(g.codePoints.length ? g.codePoints : [0xfffd]).map(hex16).join('')}>`);
    const cmap = `/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def /CMapName /Adobe-Identity-UCS def /CMapType 2 def 1 begincodespacerange <00> <FF> endcodespacerange ${count} beginbfchar\n${map.join('\n')}\nendbfchar endcmap CMapName currentdict /CMap defineresource pop end end`;
    const bb = this.#font.bbox;
    const font = ctx.obj({
      Type: PDFName.of('Font'), Subtype: PDFName.of('Type3'),
      FontBBox: [bb.minX, bb.minY, bb.maxX, bb.maxY],
      FontMatrix: [1 / upm, 0, 0, 1 / upm, 0, 0],
      CharProcs: procs,
      Encoding: ctx.obj({ Type: PDFName.of('Encoding'), Differences: [1, ...this.#glyphs.map((_, i) => PDFName.of(`g${i + 1}`))] }),
      FirstChar: 1, LastChar: Math.max(1, count),
      Widths: this.#glyphs.map((g) => PDFNumber.of(Math.round(g.advanceWidth))),
      ToUnicode: ctx.register(ctx.stream(cmap)),
    });
    ctx.assign(this.ref, font);
  }
}

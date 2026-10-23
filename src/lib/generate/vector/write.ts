// Scene -> a one-page PDF. Text is real text in embedded fonts, boxes/borders/gradients are vector paths, and only what
// the scene marked as a picture is a picture. Optional: CMYK ink values, bleed, crop marks.
import {
  PDFDocument, PDFHexString, PDFName, PDFOperator, StandardFonts, TextRenderingMode,
  beginText, concatTransformationMatrix, endText, setCharacterSpacing, setFontAndSize, setLineWidth, setTextMatrix, setTextRenderingMode, showText,
} from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import type { Cmyk } from '$lib/render/cmyk';
import { drawBorder, drawShadows, placePicture } from './box';
import { addPicture } from './embed';
import { faceBytes, fontOf, metricsOf, type Face, type Plan } from './fonts';
import { embeddable, type Embeddable } from './images';
import { Pen } from './pen';
import { Type3Font } from './type3';
import type { BoxOp, Clip, Fill, ImageOp, Mat, Op, RGBA, Rect, Scene, TextOp } from './types';

export interface WriteOptions {
  /** ink values (CMYK) instead of screen colours (RGB) */
  cmyk: boolean;
  cropMarks: boolean;
  /** extra paper around the page that the background runs into, in mm */
  bleedMm: number;
  /** colours the design gave exact ink values for */
  table: Map<string, Cmyk>;
  /** the pictures of the parts that are drawn as pictures (by RasterOp id) */
  rasters: Map<number, Embeddable>;
}

const invert = ([a, b, c, d, e, f]: Mat): Mat => {
  const det = a * d - b * c || 1e-12;
  return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det];
};

const PT = 0.75; // 1 css px = 0.75 pt
const MM = 72 / 25.4;
const STD: Record<string, StandardFonts> = {
  Helvetica: StandardFonts.Helvetica, HelveticaBold: StandardFonts.HelveticaBold, HelveticaItalic: StandardFonts.HelveticaOblique, HelveticaBoldItalic: StandardFonts.HelveticaBoldOblique,
  Times: StandardFonts.TimesRoman, TimesBold: StandardFonts.TimesRomanBold, TimesItalic: StandardFonts.TimesRomanItalic, TimesBoldItalic: StandardFonts.TimesRomanBoldItalic,
  Courier: StandardFonts.Courier, CourierBold: StandardFonts.CourierBold, CourierItalic: StandardFonts.CourierOblique, CourierBoldItalic: StandardFonts.CourierBoldOblique,
};

export async function writePage(scene: Scene, o: WriteOptions): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  pdf.setProducer('CertFlow');
  pdf.setCreator('CertFlow');

  const bleedPt = Math.max(0, o.bleedMm) * MM;
  const bleedPx = bleedPt / PT;
  const trimW = scene.width * PT, trimH = scene.height * PT;
  const markOffset = bleedPt + 1.5 * MM, markLength = 5 * MM;
  const margin = o.cropMarks ? markOffset + markLength + MM : bleedPt;

  const page = pdf.addPage([trimW + margin * 2, trimH + margin * 2]);
  page.node.normalizedEntries(); // makes the resource tables (fonts, pictures, shadings) the pen adds to
  page.setTrimBox(margin, margin, trimW, trimH);
  page.setBleedBox(margin - bleedPt, margin - bleedPt, trimW + bleedPt * 2, trimH + bleedPt * 2);
  const pen = new Pen(pdf, page, o.cmyk, o.table);

  // ---- resources made on first use -------------------------------------------------------------------
  /** A font as the text drawing needs it: its name on the page, the width of a text, and the command that shows it. */
  interface Drawer { key: PDFName; width(text: string, size: number): number; show(text: string): PDFOperator }
  const fonts = new Map<string, Promise<Drawer>>();
  const type3s: Type3Font[] = [];
  const fontFor = (plan: Plan, face: Face | null) => {
    const std = plan.std;
    const id = face ? `${face.url}@${plan.weight}` : `std:${std!.base}${std!.bold ? 'Bold' : ''}${std!.italic ? 'Italic' : ''}`;
    let p = fonts.get(id);
    if (!p) {
      p = (async (): Promise<Drawer> => {
        if (face) {
          const parsed = await fontOf(face);
          const axis = parsed.variationAxes?.wght;
          if (axis) {
            // a variable font: the weight the design asks for is written out as outlines (see type3.ts)
            const instance = parsed.getVariation({ wght: Math.min(axis.max, Math.max(axis.min, plan.weight)) });
            const t3 = new Type3Font(pdf, instance);
            type3s.push(t3);
            return {
              key: page.node.newFontDictionary('T3', t3.ref),
              width: (text, size) => (t3.encode(text).width * size) / instance.unitsPerEm,
              show: (text) => showText(PDFHexString.of(t3.encode(text).codes)),
            };
          }
          const font = await pdf.embedFont(await faceBytes(face.url), { subset: true });
          return { key: page.node.newFontDictionary(font.name, font.ref), width: (t, s) => font.widthOfTextAtSize(t, s), show: (t) => showText(font.encodeText(t)) };
        }
        const font = await pdf.embedFont(STD[`${std!.base}${std!.bold ? 'Bold' : ''}${std!.italic ? 'Italic' : ''}`]);
        return { key: page.node.newFontDictionary(font.name, font.ref), width: (t, s) => font.widthOfTextAtSize(t, s), show: (t) => showText(font.encodeText(t)) };
      })();
      fonts.set(id, p);
    }
    return p;
  };

  const pictures = new Map<string, Promise<PDFName>>();
  const pictureOf = (id: string, load: () => Promise<Embeddable | null>) => {
    let p = pictures.get(id);
    if (!p) { p = load().then((e) => { if (!e) throw new Error('picture'); return addPicture(pdf, page, e, o.cmyk); }); pictures.set(id, p); }
    return p;
  };
  const putEmbedded = async (e: Embeddable, rect: Rect, alpha: number, id: string) => {
    const name = await pictureOf(id, async () => e);
    pen.save(); pen.setAlpha(alpha); placePicture(pen, name, rect); pen.restore();
  };

  // ---- drawing ---------------------------------------------------------------------------------------
  const clipTo = (clips: Clip[]) => {
    for (const c of clips) {
      // a clip inside a rotated part is made in that part's frame, then the frame is left again
      if (c.m) pen.op(concatTransformationMatrix(...c.m));
      pen.rrect(c.x, c.y, c.w, c.h, c.r);
      pen.clipPath();
      if (c.m) pen.op(concatTransformationMatrix(...invert(c.m)));
    }
  };
  const grow = (r: Rect, by: number): Rect => ({ x: r.x - by, y: r.y - by, w: r.w + by * 2, h: r.h + by * 2 });

  const drawFill = async (op: BoxOp, f: Fill, box: Rect, bleed: number) => {
    pen.save();
    pen.rrect(box.x, box.y, box.w, box.h, bleed ? [0, 0, 0, 0] : op.r);
    pen.clipPath();
    if (f.kind === 'color') {
      pen.setAlpha(op.opacity * f.color.a);
      pen.setColor(f.color);
      pen.rrect(box.x, box.y, box.w, box.h);
      pen.fillPath();
    } else if (f.kind === 'gradient') {
      pen.setAlpha(op.opacity * pen.gradientAlpha(f.gradient));
      pen.shade(f.gradient); // the shading runs on past its ends, so it covers the bleed too
    } else {
      const name = await pictureOf(f.url, () => embeddable(f.url));
      // a picture that covers the page keeps covering it when the page grows by the bleed
      const covers = f.rect.x <= op.rect.x + 1 && f.rect.y <= op.rect.y + 1 && f.rect.x + f.rect.w >= op.rect.x + op.rect.w - 1 && f.rect.y + f.rect.h >= op.rect.y + op.rect.h - 1;
      pen.setAlpha(op.opacity);
      placePicture(pen, name, bleed && covers ? grow(f.rect, bleed) : f.rect);
    }
    pen.restore();
  };

  const drawBox = async (op: BoxOp) => {
    await drawShadows(pen, op, { w: scene.width, h: scene.height }, (e, rect, alpha, key) => putEmbedded(e, rect, alpha, `shadow:${key}`));
    const bleed = op.fullPage ? bleedPx : 0;
    const box = bleed ? grow(op.rect, bleed) : op.rect;
    for (const f of op.fills) await drawFill(op, f, box, bleed);
    drawBorder(pen, op);
  };

  const drawImage = async (op: ImageOp) => {
    const name = await pictureOf(op.url, () => embeddable(op.url));
    pen.save();
    pen.rrect(op.clip.x, op.clip.y, op.clip.w, op.clip.h, op.clip.r);
    pen.clipPath();
    pen.setAlpha(op.opacity);
    placePicture(pen, name, op.rect);
    pen.restore();
  };

  const drawText = async (op: TextOp) => {
    const first = metricsOf(op.plan, op.segs[0]);
    const baseline = op.top + ((op.bottom - op.top) * first.asc) / (first.asc + first.desc);
    const slant = op.plan.fauxItalic ? 0.2 : 0;
    for (let i = 0; i < op.segs.length; i++) {
      const seg = op.segs[i];
      const drawer = await fontFor(op.plan, seg.face);
      const run = op.text.slice(seg.start, seg.end);
      // Word by word, each where the browser put it: this keeps justified text and the browser's own spacing exact
      for (const m of run.matchAll(/\S+/g)) {
        const text = m[0];
        const from = seg.start + m.index!, to = from + text.length;
        const x = op.lefts[from];
        const end = to < op.text.length ? op.lefts[to] : op.right;
        const count = [...text].length;
        // the browser's own width decides: any difference to the font's width is spread over the letters
        const natural = drawer.width(text, op.size) + op.letterSpacing * count;
        const extra = (end - x - natural) / count;
        const spacing = op.letterSpacing + (Math.abs(extra) < op.size * 0.25 ? extra : 0);
        const bold = op.plan.fauxBold && !op.gradient;

        pen.save();
        if (op.gradient) pen.setAlpha(op.opacity * pen.gradientAlpha(op.gradient));
        else {
          pen.setAlpha(op.opacity * op.color.a);
          pen.setColor(op.color);
          if (bold) { pen.setColor(op.color, true); pen.op(setLineWidth(op.size * 0.028)); }
        }
        pen.op(
          beginText(),
          setTextRenderingMode(op.gradient ? TextRenderingMode.Clip : bold ? TextRenderingMode.FillAndOutline : TextRenderingMode.Fill),
          setFontAndSize(drawer.key, op.size),
          setCharacterSpacing(spacing),
          setTextMatrix(1, 0, slant, -1, x, baseline), // the page is y-down: flip the text back up
          drawer.show(text),
          endText(),
        );
        if (op.gradient) pen.shade(op.gradient);
        pen.restore();
      }
    }
    // underline / strike-through
    if (op.underline || op.strike) {
      const colour: RGBA | null = op.gradient ? op.gradient.stops[0].color : op.color;
      const thick = Math.max(0.8, op.size / 18);
      const x = op.lefts[0], w = op.right - x;
      pen.save();
      pen.setAlpha(op.opacity * colour.a);
      pen.setColor(colour);
      if (op.underline) { pen.rrect(x, baseline + op.size * 0.1, w, thick); pen.fillPath(); }
      if (op.strike) { pen.rrect(x, baseline - op.size * 0.3, w, thick); pen.fillPath(); }
      pen.restore();
    }
  };

  const draw = async (op: Op) => {
    pen.save();
    clipTo(op.clips);
    if (op.t !== 'raster' && op.m) pen.op(concatTransformationMatrix(...op.m));
    try {
      if (op.t === 'box') await drawBox(op);
      else if (op.t === 'image') await drawImage(op);
      else if (op.t === 'text') await drawText(op);
      else {
        const e = o.rasters.get(op.id);
        if (e) {
          const name = await pictureOf(`raster:${op.id}`, async () => e);
          pen.setAlpha(op.opacity);
          placePicture(pen, name, op.rect);
        }
      }
    } finally { pen.restore(); }
  };

  // The page, in css px with y down; nothing is drawn outside the bleed
  pen.save();
  pen.op(concatTransformationMatrix(PT, 0, 0, -PT, margin, margin + trimH));
  pen.rrect(-bleedPx, -bleedPx, scene.width + bleedPx * 2, scene.height + bleedPx * 2);
  pen.clipPath();
  for (const op of scene.ops) {
    try { await draw(op); } catch (e) { console.warn('a part of the page could not be drawn', e); } // never lose the whole certificate for one picture
  }
  pen.restore();

  for (const t of type3s) t.finish();
  if (o.cropMarks) drawMarks(pen, margin, trimW, trimH, markOffset, markLength, o.cmyk);
  return pdf.save();
}

/** Corner marks outside the trim: a hairline in "registration" colour (all four inks) so it prints on every plate. */
function drawMarks(pen: Pen, m: number, w: number, h: number, offset: number, length: number, cmyk: boolean) {
  const color: RGBA = { r: 0, g: 0, b: 0, a: 1 };
  pen.save();
  if (cmyk) pen.op(pen.cmykOp(true, 1, 1, 1, 1));
  else pen.setColor(color, true);
  pen.op(setLineWidth(0.25));
  const left = m, right = m + w, bottom = m, top = m + h;
  const line = (x1: number, y1: number, x2: number, y2: number) => { pen.line(x1, y1, x2, y2); };
  for (const x of [left, right]) {
    line(x, top + offset, x, top + offset + length);
    line(x, bottom - offset, x, bottom - offset - length);
  }
  for (const y of [bottom, top]) {
    line(left - offset, y, left - offset - length, y);
    line(right + offset, y, right + offset + length, y);
  }
  pen.restore();
}

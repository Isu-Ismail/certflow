// A thin pen over pdf-lib's drawing commands. The page is set up so that 1 unit = 1 css px with y growing downward, so
// every number from the scene can be passed in as it is.
import {
  PDFDict, PDFDocument, PDFName, PDFOperator, PDFOperatorNames, PDFPage, PDFRef,
  appendBezierCurve, clip, closePath, concatTransformationMatrix, endPath, lineTo, moveTo, popGraphicsState, pushGraphicsState,
  setFillingCmykColor, setFillingRgbColor, setGraphicsState, setStrokingCmykColor, setStrokingRgbColor,
} from 'pdf-lib';
import { hexOf } from './color';
import { rgbToCmyk, type Cmyk } from '$lib/render/cmyk';
import type { Gradient, RGBA, Radii } from './types';

const K = 0.5522847498; // bezier circle constant

export class Pen {
  #alpha = new Map<number, PDFName>();
  #shadings = 0;

  constructor(readonly pdf: PDFDocument, readonly page: PDFPage, readonly cmyk: boolean, readonly table: Map<string, Cmyk>) {}

  op(...ops: PDFOperator[]) { this.page.pushOperators(...ops); }
  save() { this.op(pushGraphicsState()); }
  restore() { this.op(popGraphicsState()); }

  /** The ink values of a colour: exact when the design listed it, else converted. */
  inks(c: RGBA): Cmyk {
    return this.table.get(hexOf(c)) ?? rgbToCmyk(c.r, c.g, c.b);
  }

  /** Numbers for a colour in the document's colour space, each 0..1. */
  components(c: RGBA): number[] {
    if (!this.cmyk) return [c.r / 255, c.g / 255, c.b / 255];
    return this.inks(c).map((n) => n / 100);
  }

  setColor(c: RGBA, stroke = false) {
    const v = this.components(c);
    if (this.cmyk) this.op((stroke ? setStrokingCmykColor : setFillingCmykColor)(v[0], v[1], v[2], v[3]));
    else this.op((stroke ? setStrokingRgbColor : setFillingRgbColor)(v[0], v[1], v[2]));
  }

  cmykOp(stroke: boolean, c: number, m: number, y: number, k: number) {
    return (stroke ? setStrokingCmykColor : setFillingCmykColor)(c, m, y, k);
  }

  /** Everything drawn next is see-through by this much (inside save/restore). */
  setAlpha(a: number) {
    if (a >= 0.999) return;
    const key = Math.round(a * 100);
    let name = this.#alpha.get(key);
    if (!name) {
      name = this.page.node.newExtGState('GS', this.pdf.context.obj({ Type: 'ExtGState', ca: key / 100, CA: key / 100 }));
      this.#alpha.set(key, name);
    }
    this.op(setGraphicsState(name));
  }

  /** A rounded rectangle as a path (nothing painted yet). */
  rrect(x: number, y: number, w: number, h: number, r: Radii = [0, 0, 0, 0]) {
    const [tl, tr, br, bl] = r;
    if (!tl && !tr && !br && !bl) {
      this.op(moveTo(x, y), lineTo(x + w, y), lineTo(x + w, y + h), lineTo(x, y + h), closePath());
      return;
    }
    this.op(
      moveTo(x + tl, y), lineTo(x + w - tr, y),
      appendBezierCurve(x + w - tr + tr * K, y, x + w, y + tr - tr * K, x + w, y + tr),
      lineTo(x + w, y + h - br),
      appendBezierCurve(x + w, y + h - br + br * K, x + w - br + br * K, y + h, x + w - br, y + h),
      lineTo(x + bl, y + h),
      appendBezierCurve(x + bl - bl * K, y + h, x, y + h - bl + bl * K, x, y + h - bl),
      lineTo(x, y + tl),
      appendBezierCurve(x, y + tl - tl * K, x + tl - tl * K, y, x + tl, y),
      closePath(),
    );
  }

  /** A closed straight-edged shape (nothing painted yet). */
  polygon(points: [number, number][]) {
    this.op(moveTo(points[0][0], points[0][1]), ...points.slice(1).map(([x, y]) => lineTo(x, y)), closePath());
  }

  /** A straight line, stroked in the current stroke colour. */
  line(x1: number, y1: number, x2: number, y2: number) {
    this.op(moveTo(x1, y1), lineTo(x2, y2), PDFOperator.of(PDFOperatorNames.StrokePath));
  }

  fillPath(evenOdd = false) { this.op(PDFOperator.of(evenOdd ? PDFOperatorNames.FillEvenOdd : PDFOperatorNames.FillNonZero)); }
  strokePath() { this.op(PDFOperator.of(PDFOperatorNames.StrokePath)); }
  clipPath(evenOdd = false) { this.op(evenOdd ? PDFOperator.of(PDFOperatorNames.ClipEvenOdd) : clip(), endPath()); }

  /** The see-through amount of a gradient when it is the same everywhere (else 1: its stops carry the alpha). */
  gradientAlpha(g: Gradient): number {
    const a = g.stops[0].color.a;
    return g.stops.every((s) => Math.abs(s.color.a - a) < 0.001) ? a : 1;
  }

  #resource(kind: string, key: string, value: PDFRef) {
    const res = this.page.node.Resources()!;
    let table = res.lookup(PDFName.of(kind));
    if (!(table instanceof PDFDict)) { table = this.pdf.context.obj({}); res.set(PDFName.of(kind), table); }
    const name = PDFName.of(key);
    (table as PDFDict).set(name, value);
    return name;
  }

  /** Paints a gradient over the current clip. Stops that are see-through fade through a soft mask. */
  shade(g: Gradient) {
    const ctx = this.pdf.context;
    const fade = this.gradientAlpha(g) === 1 && g.stops.some((s) => s.color.a < 0.999);
    // stops from 0 to 1, with the ends held (the shading is extended past them)
    const ends = (list: { pos: number; c: number[] }[]) => {
      if (list[0].pos > 0) list.unshift({ pos: 0, c: list[0].c });
      if (list[list.length - 1].pos < 1) list.push({ pos: 1, c: list[list.length - 1].c });
      return list;
    };
    const func = (stops: { pos: number; c: number[] }[]): PDFRef => {
      const segment = (a: number[], b: number[]) => ctx.register(ctx.obj({ FunctionType: 2, Domain: [0, 1], C0: a, C1: b, N: 1 }));
      if (stops.length === 2) return segment(stops[0].c, stops[1].c);
      return ctx.register(ctx.obj({
        FunctionType: 3, Domain: [0, 1],
        Functions: stops.slice(0, -1).map((s, i) => segment(s.c, stops[i + 1].c)),
        Bounds: stops.slice(1, -1).map((s, i) => Math.max(s.pos, stops[i].pos + 1e-6)),
        Encode: stops.slice(0, -1).flatMap(() => [0, 1]),
      }));
    };
    // a see-through stop takes the colour of its neighbour (CSS fades the colour in step with the alpha, never through black)
    const solid = g.stops.map((s, i) => {
      if (s.color.a > 0.001) return s;
      const near = g.stops.slice(i).find((t) => t.color.a > 0.001) ?? [...g.stops.slice(0, i)].reverse().find((t) => t.color.a > 0.001);
      return near ? { ...s, color: { ...near.color, a: s.color.a } } : s;
    });
    const clamp = (n: number) => Math.min(1, Math.max(0, n));
    const colours = ends(solid.map((s) => ({ pos: clamp(s.pos), c: this.components(s.color) })));
    let coords: number[];
    if (g.kind === 'linear') {
      const rad = (g.angle * Math.PI) / 180;
      const dx = Math.sin(rad), dy = -Math.cos(rad);
      const L = Math.abs(g.box.w * Math.sin(rad)) + Math.abs(g.box.h * Math.cos(rad));
      const cx = g.box.x + g.box.w / 2, cy = g.box.y + g.box.h / 2;
      coords = [cx - (dx * L) / 2, cy - (dy * L) / 2, cx + (dx * L) / 2, cy + (dy * L) / 2];
    } else coords = [0, 0, 0, 0, 0, 1]; // a unit circle, stretched to the ellipse by the matrix below
    const shading = (space: string, fn: PDFRef) => ctx.register(ctx.obj({ ShadingType: g.kind === 'linear' ? 2 : 3, ColorSpace: PDFName.of(space), Coords: coords, Function: fn, Extend: [true, true] }));
    const name = this.#resource('Shading', `Sh${++this.#shadings}`, shading(this.cmyk ? 'DeviceCMYK' : 'DeviceRGB', func(colours)));

    if (g.kind === 'radial') { this.save(); this.op(concatTransformationMatrix(g.rx, 0, 0, g.ry, g.cx, g.cy)); }
    if (fade) {
      // the soft mask: a grey picture of the same gradient where grey = how solid; it lives in the same coordinates
      const grey = ends(g.stops.map((s) => ({ pos: clamp(s.pos), c: [s.color.a] })));
      const gname = `Sh${++this.#shadings}`;
      const form = ctx.register(ctx.stream(`/${gname} sh`, {
        Type: 'XObject', Subtype: 'Form', BBox: [-1e5, -1e5, 1e5, 1e5],
        Group: { S: 'Transparency', CS: 'DeviceGray' },
        Resources: { Shading: { [gname]: shading('DeviceGray', func(grey)) } },
      }));
      const state = this.page.node.newExtGState('GS', ctx.obj({ Type: 'ExtGState', SMask: { Type: 'Mask', S: 'Luminosity', G: form } }));
      this.op(setGraphicsState(state));
    }
    this.op(PDFOperator.of(PDFOperatorNames.ShadingFill, [name]));
    if (g.kind === 'radial') this.restore();
  }
}

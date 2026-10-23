// The "scene": a flat list of drawing operations read from the laid-out page. All numbers are CSS px from the page's
// top-left corner (y grows downward). The writer turns them into PDF drawing commands.
import type { Plan, Seg } from './fonts';

export interface RGBA { r: number; g: number; b: number; a: number }
export type Radii = [number, number, number, number]; // top-left, top-right, bottom-right, bottom-left
export interface Rect { x: number; y: number; w: number; h: number }
/** A 2D transform as in CSS `matrix(a, b, c, d, e, f)`. */
export type Mat = [number, number, number, number, number, number];
export interface Clip extends Rect { r: Radii; /** the transform the clip lives in (undefined = none) */ m?: Mat }

export interface Stop { pos: number; color: RGBA }
/** A linear gradient over `box`; `angle` is the CSS angle in degrees (0 = to top, 90 = to right). */
export interface LinearGradient { kind: 'linear'; box: Rect; angle: number; stops: Stop[] }
/** A radial gradient: an ellipse centred on (cx, cy) with radii rx and ry (a circle when they are equal). */
export interface RadialGradient { kind: 'radial'; cx: number; cy: number; rx: number; ry: number; stops: Stop[] }
export type Gradient = LinearGradient | RadialGradient

export type Fill =
  | { kind: 'color'; color: RGBA }
  | { kind: 'gradient'; gradient: Gradient }
  | { kind: 'image'; url: string; rect: Rect };

export interface Side { width: number; color: RGBA; style: string }
export interface Shadow { dx: number; dy: number; blur: number; spread: number; color: RGBA }

interface Base { clips: Clip[]; opacity: number; /** the part is rotated / scaled / moved by this (its numbers above are before the transform) */ m?: Mat }

export interface BoxOp extends Base {
  t: 'box';
  rect: Rect;
  r: Radii;
  fills: Fill[];
  /** top, right, bottom, left */
  border: [Side, Side, Side, Side] | null;
  shadows: Shadow[];
  /** Covers the whole page: its fill also runs into the bleed. */
  fullPage: boolean;
}

export interface ImageOp extends Base { t: 'image'; url: string; rect: Rect; clip: Clip }

export interface TextOp extends Base {
  t: 'text';
  /** one line, as drawn on the page */
  text: string;
  /** left edge of every character of `text` (css px) */
  lefts: number[];
  right: number;
  top: number;
  bottom: number;
  plan: Plan;
  segs: Seg[];
  size: number;
  letterSpacing: number;
  color: RGBA;
  /** Gradient text (background-clip: text) */
  gradient: Gradient | null;
  underline: boolean;
  strike: boolean;
}

/** A part of the page the writer cannot draw itself: it is photographed by the browser and placed as a picture. */
export interface RasterOp extends Base {
  t: 'raster';
  id: number;
  rect: Rect;
  dynamic: boolean;
  reason: string;
  /** only the ::before / ::after of the element (their boxes cannot be measured, so the browser draws them), or only the
   * element's own paint (`own`: its background, border and shadow without the children) */
  pseudo?: 'before' | 'after' | 'own';
}

export type Op = BoxOp | ImageOp | TextOp | RasterOp;

export interface Scene {
  width: number;
  height: number;
  ops: Op[];
  /** things worth telling the user (fonts that could not be embedded, parts drawn as pictures…) */
  notes: string[];
}

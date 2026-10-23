// Reads a laid-out page (the hidden frame of a DesignSurface) into a scene. The browser has already done the layout, so
// every box, line and picture is where it should be; this only copies what it finds. Anything it cannot copy faithfully
// (rotation, filters, masks, inner shadows, text in a font we have no file for…) is marked to be drawn as a picture.
import type { PageSize } from '$lib/render/page';
import { parseColor } from './color';
import { parseGradient, parseRadii, parseShadows, px, layersOf } from './css';
import { backgroundFills } from './fills';
import type { FontBook, Plan } from './fonts';
import { naturalSize } from './images';
import { measureLines, transformText } from './measure';
import type { Clip, Gradient, Op, Radii, Scene, Side } from './types';

export interface ExtractInput {
  doc: Document;
  size: PageSize;
  book: FontBook;
  /** true when the element holds a {field}: its picture must be made again for every person */
  isDynamic(el: Element): boolean;
}

interface Ctx { clips: Clip[]; opacity: number; gradient: Gradient | null }
interface Item { node: Node; cs: CSSStyleDeclaration | null; group: number; z: number; i: number }

const SKIP = new Set(['SCRIPT', 'STYLE', 'LINK', 'META', 'TITLE', 'HEAD', 'NOSCRIPT', 'TEMPLATE', 'BASE', 'BR', 'WBR']);
const FLAT = new Set(['svg', 'canvas', 'video', 'iframe', 'input', 'select', 'textarea', 'object', 'embed']);
const SVG_NS = 'http://www.w3.org/2000/svg';
const SIDES = ['Top', 'Right', 'Bottom', 'Left'] as const;

export async function extractScene(inp: ExtractInput): Promise<Scene> {
  const { doc, size, book } = inp;
  const win = doc.defaultView!;
  const W = size.width, H = size.height;
  const ops: Op[] = [];
  const notes = new Set<string>();
  const all = [doc.documentElement, doc.body, ...doc.body.querySelectorAll('*')];

  // 1. the pictures: their sizes (needed to place background images)
  const urls = new Set<string>();
  for (const el of all) {
    for (const m of win.getComputedStyle(el).backgroundImage.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g)) urls.add(m[1]);
  }
  const sizes = new Map<string, { w: number; h: number }>();
  await Promise.all([...urls].map(async (u) => { const s = await naturalSize(u, doc); if (s) sizes.set(u, s); }));

  const clipsTextAbove = (el: Element) => {
    for (let e: Element | null = el; e; e = e.parentElement) {
      const cs = win.getComputedStyle(e);
      if ((cs.getPropertyValue('-webkit-background-clip') || cs.backgroundClip) === 'text') return true;
    }
    return false;
  };

  // 2. the fonts: which text can be written as text, which has to be a picture
  const plans = new Map<Text, Plan>();
  const rasterEls = new Map<Element, string>();
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    const el = node.parentElement;
    if (!el || !node.data.trim() || el.closest('svg,script,style,noscript,template') || !el.getClientRects().length) continue;
    const cs = win.getComputedStyle(el);
    if (cs.display === 'none') continue;
    const italic = /italic|oblique/.test(cs.fontStyle);
    const plan = await book.plan(cs.fontFamily, parseInt(cs.fontWeight, 10) || 400, italic, transformText(cs.textTransform, node.data));
    // outlines (variable fonts) cannot be used as a clip, which gradient text needs
    if (plan?.variable && clipsTextAbove(el)) { rasterEls.set(el, 'font'); notes.add(`Gradient text in “${plan.label}” is drawn as a picture (variable fonts cannot be used as a gradient mask).`); }
    else if (plan) plans.set(node, plan);
    else {
      rasterEls.set(el, 'font');
      notes.add(`Text in “${cs.fontFamily.split(',')[0].replace(/["']/g, '').trim()}” is drawn as a picture (no font file for it). Use a Google font or add the font file to the design for sharp text.`);
    }
  }

  // 3. the page
  let rasterId = 0;

  const rasterReason = (el: Element, cs: CSSStyleDeclaration): string => {
    if (el.namespaceURI === SVG_NS || FLAT.has(el.tagName.toLowerCase())) return 'a drawing or control';
    const t = cs.transform;
    if (t !== 'none' && !/^matrix\(1, 0, 0, 1, [-\d.e]+, [-\d.e]+\)$/.test(t)) return 'a rotated or scaled part';
    if (cs.rotate !== 'none' && cs.rotate !== undefined) return 'a rotated part';
    if (cs.scale !== 'none' && cs.scale !== undefined) return 'a scaled part';
    if (cs.filter !== 'none') return 'a filter effect';
    if ((cs.getPropertyValue('backdrop-filter') || 'none') !== 'none') return 'a filter effect';
    if (cs.mixBlendMode !== 'normal') return 'a blend effect';
    if ((cs.getPropertyValue('mask-image') || cs.getPropertyValue('-webkit-mask-image') || 'none') !== 'none') return 'a mask';
    if (cs.clipPath !== 'none') return 'a clipped shape';
    if (cs.textShadow !== 'none') return 'a text shadow';
    if (px(cs.getPropertyValue('-webkit-text-stroke-width')) > 0) return 'outlined text';
    if (cs.getPropertyValue('border-image-source') !== 'none') return 'a border picture';
    if (cs.writingMode !== 'horizontal-tb') return 'vertical text';
    if (cs.columnCount !== 'auto') return 'text in columns';
    if (cs.display === 'list-item' && cs.listStyleType !== 'none') return 'a list';
    return '';
  };

  /** Which of ::before / ::after the element really has. */
  const pseudosOf = (el: Element): ('before' | 'after')[] => {
    const out: ('before' | 'after')[] = [];
    for (const p of ['before', 'after'] as const) {
      const c = win.getComputedStyle(el, `::${p}`).content;
      if (c && c !== 'none' && c !== 'normal') out.push(p);
    }
    return out;
  };
  const hasOwnText = (el: Element) => Array.from(el.childNodes).some((n) => n.nodeType === 3 && !!n.nodeValue?.trim());

  const queueRaster = (el: Element, ctx: Ctx, reason: string, pseudo?: 'before' | 'after' | 'own') => {
    const rects = (pseudo ? [el] : [el, ...Array.from(el.querySelectorAll('*')).slice(0, 400)]).map((e) => e.getBoundingClientRect()).filter((r) => r.width > 0 && r.height > 0);
    if (!rects.length) return;
    const pad = pseudo || /filter|shadow|rotated|scaled|mask/.test(reason) ? 48 : 4;
    const x0 = Math.max(0, Math.min(...rects.map((r) => r.left)) - pad), y0 = Math.max(0, Math.min(...rects.map((r) => r.top)) - pad);
    const x1 = Math.min(W, Math.max(...rects.map((r) => r.right)) + pad), y1 = Math.min(H, Math.max(...rects.map((r) => r.bottom)) + pad);
    if (x1 <= x0 || y1 <= y0) return;
    const id = ++rasterId;
    el.setAttribute('data-cf-r', `${el.getAttribute('data-cf-r') ?? ''} ${id}`.trim());
    if (reason !== 'font' && pseudo !== 'before' && pseudo !== 'after') notes.add(`${reason[0].toUpperCase()}${reason.slice(1)} is drawn as a picture (the PDF cannot draw it as vector).`);
    ops.push({ t: 'raster', id, rect: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }, dynamic: !pseudo && inp.isDynamic(el), reason, pseudo, clips: ctx.clips, opacity: ctx.opacity });
  };

  /** Children in the order the browser paints them: below the flow, the flow, positioned layers, then higher z-index. */
  const ordered = (el: Element): Item[] => {
    const items: Item[] = [];
    let i = 0;
    for (const node of el.childNodes) {
      i++;
      if (node.nodeType === 3) { if (plans.has(node as Text)) items.push({ node, cs: null, group: 0, z: 0, i }); continue; }
      if (node.nodeType !== 1 || SKIP.has((node as Element).tagName)) continue;
      const cs = win.getComputedStyle(node as Element);
      if (cs.display === 'none') continue;
      const z = cs.zIndex === 'auto' ? null : parseInt(cs.zIndex, 10);
      const layer = cs.position !== 'static' || Number(cs.opacity) < 1 || cs.transform !== 'none';
      const group = z !== null && z < 0 ? -1 : z !== null && z > 0 ? 2 : layer ? 1 : 0;
      items.push({ node, cs, group, z: z ?? 0, i });
    }
    return items.sort((a, b) => a.group - b.group || (a.group === -1 || a.group === 2 ? a.z - b.z : 0) || a.i - b.i);
  };

  const decorations = (el: Element) => {
    let underline = false, strike = false;
    for (let e: Element | null = el; e && e !== doc.body; e = e.parentElement) {
      const cs = win.getComputedStyle(e);
      underline ||= cs.textDecorationLine.includes('underline');
      strike ||= cs.textDecorationLine.includes('line-through');
      if (cs.display !== 'inline') break;
    }
    return { underline, strike };
  };

  const emitText = (node: Text, el: Element, cs: CSSStyleDeclaration, ctx: Ctx) => {
    const plan = plans.get(node)!;
    if (cs.visibility !== 'visible') return;
    const size = px(cs.fontSize) || 16;
    const color = parseColor(cs.getPropertyValue('-webkit-text-fill-color') || cs.color);
    const { underline, strike } = decorations(el);
    for (const line of measureLines(node, cs.textTransform, W, H)) {
      ops.push({
        t: 'text', text: line.text, lefts: line.lefts, right: line.right, top: line.top, bottom: line.bottom,
        plan, segs: book.segments(plan, line.text), size, letterSpacing: px(cs.letterSpacing), color,
        gradient: ctx.gradient, underline, strike, clips: ctx.clips, opacity: ctx.opacity,
      });
    }
  };

  const visit = (el: Element, cs: CSSStyleDeclaration, parent: Ctx) => {
    const op = Number(cs.opacity);
    const opacity = parent.opacity * (Number.isNaN(op) ? 1 : op);
    if (opacity < 0.005) return;
    const reason = rasterEls.get(el) ?? rasterReason(el, cs);
    if (reason) { queueRaster(el, { ...parent, opacity }, reason); return; }

    const pseudos = pseudosOf(el);
    if (pseudos.length && hasOwnText(el)) { queueRaster(el, { ...parent, opacity }, 'generated content'); return; }

    const visible = cs.visibility === 'visible';
    const rects = (cs.display === 'inline' ? [...el.getClientRects()] : [el.getBoundingClientRect()]).filter((r) => r.width > 0 && r.height > 0);
    const widths = SIDES.map((s) => px(cs[`border${s}Width`]));
    const ctx: Ctx = { clips: parent.clips, opacity, gradient: parent.gradient };

    const clipsText = (cs.getPropertyValue('-webkit-background-clip') || cs.backgroundClip) === 'text';
    const { shadows, inset } = parseShadows(cs.boxShadow);
    // an effect on the box's OWN paint (inner shadow, radial/repeating background…): only that box is a picture
    let ownReason = inset ? 'an inner shadow' : '';
    const firstOp = ops.length;

    if (visible && !ownReason) {
      for (const r of rects) {
        const rect = { x: r.left, y: r.top, w: r.width, h: r.height };
        if (rect.x >= W || rect.y >= H || rect.x + rect.w <= 0 || rect.y + rect.h <= 0) continue;
        let fills: ReturnType<typeof backgroundFills>['fills'] = [];
        if (clipsText) {
          const pad = { x: rect.x + widths[3], y: rect.y + widths[0], w: rect.w - widths[1] - widths[3], h: rect.h - widths[0] - widths[2] };
          const g = layersOf(cs.backgroundImage)[0] ? parseGradient(layersOf(cs.backgroundImage)[0], pad) : null;
          if (!g) { queueRaster(el, { ...parent, opacity }, 'text filled with a picture'); return; }
          ctx.gradient = g;
        } else {
          const fr = backgroundFills(cs, rect, (u) => sizes.get(u) ?? null);
          if (fr.raster) { ownReason = fr.raster; break; }
          fills = fr.fills;
        }
        const side = (i: number): Side => ({ width: widths[i], color: parseColor(cs[`border${SIDES[i]}Color`]), style: cs[`border${SIDES[i]}Style`] });
        const border = widths.some((w) => w > 0) ? ([side(0), side(1), side(2), side(3)] as [Side, Side, Side, Side]) : null;
        if (!fills.length && !border && !shadows.length) continue;
        ops.push({
          t: 'box', rect, r: parseRadii(cs, rect.w, rect.h), fills, border, shadows,
          fullPage: rect.x <= 1 && rect.y <= 1 && rect.w >= W - 1 && rect.h >= H - 1, clips: ctx.clips, opacity,
        });
      }
    }

    if (ownReason) {
      ops.length = firstOp; // whatever was already drawn for this box is replaced by the picture
      if (hasOwnText(el)) { queueRaster(el, { ...parent, opacity }, ownReason); return; }
      if (visible) queueRaster(el, ctx, ownReason, 'own');
    }

    const first = rects[0];
    if (el.tagName === 'IMG' && first && visible) {
      const img = el as HTMLImageElement;
      const url = img.currentSrc || img.src;
      if (url && img.naturalWidth) emitImage(img, url, cs, first, widths, ctx);
      return;
    }

    let clips = ctx.clips;
    if (first && (cs.overflowX !== 'visible' || cs.overflowY !== 'visible')) {
      const r = parseRadii(cs, first.width, first.height);
      const inner: Radii = [Math.max(0, r[0] - Math.max(widths[3], widths[0])), Math.max(0, r[1] - Math.max(widths[1], widths[0])), Math.max(0, r[2] - Math.max(widths[1], widths[2])), Math.max(0, r[3] - Math.max(widths[3], widths[2]))];
      clips = [...clips, { x: first.left + widths[3], y: first.top + widths[0], w: first.width - widths[1] - widths[3], h: first.height - widths[0] - widths[2], r: inner }];
    }
    const childCtx: Ctx = { ...ctx, clips };
    if (visible && pseudos.includes('before')) queueRaster(el, childCtx, 'generated content', 'before');
    for (const item of ordered(el)) {
      if (item.cs) visit(item.node as Element, item.cs, childCtx);
      else emitText(item.node as Text, el, cs, childCtx);
    }
    if (visible && pseudos.includes('after')) queueRaster(el, childCtx, 'generated content', 'after');
  };

  const emitImage = (img: HTMLImageElement, url: string, cs: CSSStyleDeclaration, r: DOMRect, widths: number[], ctx: Ctx) => {
    const pads = SIDES.map((s) => px(cs[`padding${s}`]));
    const box = { x: r.left + widths[3] + pads[3], y: r.top + widths[0] + pads[0], w: r.width - widths[1] - widths[3] - pads[1] - pads[3], h: r.height - widths[0] - widths[2] - pads[0] - pads[2] };
    if (box.w <= 0 || box.h <= 0) return;
    const nw = img.naturalWidth, nh = img.naturalHeight;
    const fit = cs.objectFit;
    let w = box.w, h = box.h;
    if (fit === 'contain' || fit === 'scale-down') { const s = Math.min(box.w / nw, box.h / nh, fit === 'scale-down' ? 1 : Infinity); w = nw * s; h = nh * s; }
    else if (fit === 'cover') { const s = Math.max(box.w / nw, box.h / nh); w = nw * s; h = nh * s; }
    else if (fit === 'none') { w = nw; h = nh; }
    const [px0 = '50%', py0 = '50%'] = cs.objectPosition.trim().split(/\s+/);
    const at = (t: string, free: number) => (t.endsWith('%') ? (parseFloat(t) / 100) * free : px(t));
    const rad = parseRadii(cs, r.width, r.height);
    ops.push({
      t: 'image', url, rect: { x: box.x + at(px0, box.w - w), y: box.y + at(py0, box.h - h), w, h },
      clip: { ...box, r: rad }, clips: ctx.clips, opacity: ctx.opacity,
    });
  };

  visit(doc.documentElement, win.getComputedStyle(doc.documentElement), { clips: [], opacity: 1, gradient: null });
  return { width: W, height: H, ops, notes: [...notes] };
}

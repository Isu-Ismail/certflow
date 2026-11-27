import type { WorkFile } from '$lib/workspace/types';

// Blob URLs for files/ assets, one per Blob (so an unchanged file keeps its URL between renders).
const urls = new WeakMap<Blob, string>();

export function blobUrl(blob: Blob): string {
  let url = urls.get(blob);
  if (!url) {
    url = URL.createObjectURL(blob);
    urls.set(blob, url);
  }
  return url;
}

// `files/x.png`, `./files/x.png`, and (lenient) a bare `./x.png` / `x.png` when files/ has a file of that name
const ASSET_URL = /^(?:\.\/)?(?:files\/)?([^/:?#]+)$/;
const CSS_URL = /url\(\s*(['"]?)([^'")]+)\1\s*\)/g;
const CSS_ASSET_URL = /url\(\s*(['"]?)(?:\.\/)?(?:files\/)?([^'")/:]+)\1\s*\)/g;

export const URL_ATTRS = ['src', 'href', 'poster'] as const;
export const TEXT_ATTRS = ['alt', 'title', 'aria-label'] as const;

const decode = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };

/** Maps `files/x.png`, `./files/x.png`, `./x.png`, or `x.png` to its blob URL if present in `urls`. */
export function resolveAssetUrl(raw: string, urls: Map<string, string>): string {
  const m = raw.match(ASSET_URL);
  return (m && urls.get(decode(m[1]))) || raw;
}

/** Rewrites `url(...)` asset references inside a CSS string to their blob URLs. */
export function rewriteCssAssets(css: string, urls: Map<string, string>): string {
  return css.replace(CSS_ASSET_URL, (m, q, name) => {
    const url = urls.get(decode(name));
    return url ? `url(${q}${url}${q})` : m;
  });
}

/** Replaces `{tokens}` only inside CSS `url(...)` expressions, leaving CSS `{ ... }` rule blocks untouched. */
export function fillCssUrls(css: string, replace: (s: string) => string): string {
  return css.replace(CSS_URL, (_m, q: string, inner: string) => {
    const filled = inner.includes('{') ? replace(inner).replace(/['"()\r\n]/g, '') : inner;
    return `url(${q}${filled}${q})`;
  });
}

/** file name under files/ -> blob URL */
export function assetUrls(files: WorkFile[]): Map<string, string> {
  return new Map(files.map((f) => [f.name, blobUrl(f.blob)]));
}

/** Names referenced as `files/<name>` (or `./files/<name>`) in a design. */
export function fileRefs(html: string): string[] {
  const found = new Set<string>();
  // `&quot;` appears when a style attribute is serialised (url(&quot;files/x.png&quot;)): it ends the name too
  for (const m of html.matchAll(/(?:^|[^\w/])(?:\.\/)?files\/((?:(?!&quot;|&#39;)[^"'()\s<>?#])+)/g)) {
    try { found.add(decodeURIComponent(m[1])); } catch { found.add(m[1]); }
  }
  return [...found];
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Rewrites `files/old`, `./old` and quoted `"old"` references in a design after a file is renamed. */
export function renameFileRefs(html: string, from: string, to: string): string {
  let out = html;
  for (const variant of new Set([from, encodeURIComponent(from), encodeURI(from)])) {
    const re = new RegExp(String.raw`(?<=files/|\./|["'(])` + escapeRe(variant) + String.raw`(?=["')\s?#>&]|$)`, 'g');
    out = out.replace(re, () => (variant === from ? to : encodeURIComponent(to)));
  }
  return out;
}

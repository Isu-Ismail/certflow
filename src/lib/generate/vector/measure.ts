// Where the browser put each line of a text: per-letter boxes -> lines (text, left edge of every letter, top, bottom).
export interface Line { text: string; lefts: number[]; right: number; top: number; bottom: number }

export function transformText(transform: string, text: string): string {
  if (transform === 'uppercase') return text.toUpperCase();
  if (transform === 'lowercase') return text.toLowerCase();
  if (transform === 'capitalize') return text.replace(/(^|[\s"'(\[{-])(\p{L})/gu, (_, a: string, c: string) => a + c.toUpperCase());
  return text;
}

/** The lines of one text node. `transform` is the CSS text-transform (the line text comes out transformed). */
export function measureLines(node: Text, transform: string, W: number, H: number): Line[] {
  const doc = node.ownerDocument;
  const range = doc.createRange();
  const out: Line[] = [];
  let cur: { chars: string[]; lefts: number[]; right: number; top: number; bottom: number } | null = null;

  const flush = () => {
    if (!cur) return;
    // trailing spaces are not drawn
    while (cur.chars.length && /\s/.test(cur.chars[cur.chars.length - 1])) { cur.chars.pop(); cur.lefts.pop(); }
    if (cur.chars.length && cur.right > 0 && cur.chars[0] !== undefined && Math.min(...cur.lefts) < W && cur.bottom > 0 && cur.top < H) {
      const text: string[] = [];
      const lefts: number[] = [];
      cur.chars.forEach((ch, i) => {
        const t = transformText(transform, ch);
        text.push(t);
        for (let k = 0; k < t.length; k++) lefts.push(cur!.lefts[i]);
      });
      out.push({ text: text.join(''), lefts, right: cur.right, top: cur.top, bottom: cur.bottom });
    }
    cur = null;
  };

  const data = node.data;
  for (let i = 0; i < data.length;) {
    const cp = data.codePointAt(i)!;
    const len = cp > 0xffff ? 2 : 1;
    range.setStart(node, i);
    range.setEnd(node, i + len);
    const r = range.getClientRects()[0];
    const ch = data.slice(i, i + len);
    i += len;
    if (!r || r.width === 0) continue; // collapsed white space and zero-width marks
    if (cur && Math.abs(r.top - cur.top) > r.height * 0.5) flush(); // the next line of a wrapped paragraph
    if (!cur) cur = { chars: [], lefts: [], right: r.right, top: r.top, bottom: r.bottom };
    cur.lefts.push(r.left);
    cur.chars.push(ch);
    cur.right = Math.max(cur.right, r.right);
  }
  flush();
  return out;
}

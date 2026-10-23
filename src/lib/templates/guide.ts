// What a certificate design may contain, in words for people and for an AI assistant. The rules match what the PDF
// writer (lib/generate/vector) and the preview really do: keep both in step when the engine changes.
import type { PageSize } from '$lib/render/page';

export interface GuideSection { title: string; good?: string[]; avoid?: string[]; note?: string }

export const GUIDE: GuideSection[] = [
  {
    title: 'The page',
    good: [
      'One root element (for example <div class="cert">) with the exact page size in px, position: relative, and everything else inside it.',
      'Use px for sizes. Put position: absolute with top / left / right / bottom on parts to place them exactly.',
      'Flexbox and grid are fine: the browser lays them out and the PDF copies the result.',
      'Body margin 0. Nothing may scroll or overflow outside the page.',
    ],
    avoid: ['Sizes in vh / vw or % of the screen: the page is a fixed size, not a screen.'],
  },
  {
    title: 'Fields (the data)',
    good: [
      'Write {Column Name} anywhere in the text, exactly like the column in your data (capitals and spaces too). Example: <div class="name">{Name}</div>.',
      '{fields} also work inside attributes such as alt and title.',
      'Mixed text is fine: Reg.No: {Roll Number} · {Department}.',
    ],
    avoid: ['Computing values with a script. Put the value in a data column instead.'],
    note: 'In the Design step, "Fields" shows the {names} and "Real data" shows the chosen row.',
  },
  {
    title: 'Styles that stay sharp in the PDF',
    good: [
      'Colours (hex, rgb, rgba, hsl), backgrounds, borders, border-radius, opacity, overflow: hidden.',
      'linear-gradient and radial-gradient with solid colours (also as gradient text: background-clip: text).',
      'box-shadow with an offset and blur (not inset).',
      'Text: font-family, size, weight, italic, letter-spacing, line-height, text-align (also justify), text-transform, underline and line-through.',
      'Images: <img> and background-image from the files list, with object-fit, background-size and background-position.',
      'Print colour: set a colour as CMYK in the Design panel (colour field) and it prints with exactly those inks.',
    ],
  },
  {
    title: 'Styles that become a small picture',
    avoid: [
      'transform, rotate, scale (use plain positions instead; for a diamond use a circle or an image).',
      'filter, backdrop-filter, mix-blend-mode, mask, clip-path.',
      'text-shadow, -webkit-text-stroke, inset box-shadow.',
      '::before and ::after (use real elements instead).',
      'Repeating backgrounds, conic or repeating gradients, gradients with transparent stops (use a solid colour or an image).',
      'Inline <svg> and <canvas> (save it as a PNG file and use <img>).',
      'Vertical text, columns, lists with bullets.',
    ],
    note: 'These still work, but that one part is a picture in the PDF (its text cannot be selected). Generate lists them as notes.',
  },
  {
    title: 'Fonts',
    good: [
      'Google Fonts: add <link href="https://fonts.googleapis.com/css2?family=Montserrat:wght@400;700&display=swap" rel="stylesheet"> in <head>, then font-family: "Montserrat". They are downloaded and embedded in the PDF, so the text stays real text.',
      'Built in, always fine: Arial / Helvetica, Times New Roman, Courier New, and the generic serif, sans-serif, monospace.',
      'Your own font file: add it to the files list and declare it with @font-face { font-family: "MyFont"; src: url("files/MyFont.woff2") }. TTF, OTF, WOFF and WOFF2 work.',
    ],
    avoid: ['Other fonts that only exist on your computer (Georgia, Calibri…): they look right on screen but become a picture in the PDF, and look different on other computers.'],
    note: 'Only fonts.googleapis.com and fonts.gstatic.com are allowed for web fonts. Give every font a fallback: font-family: "Montserrat", Arial, sans-serif.',
  },
  {
    title: 'Images and files',
    good: [
      'Put logos, signatures and backgrounds in the files list, then use src="files/logo.png" (or url("files/bg.jpg") in CSS).',
      'PNG and JPG are embedded as they are (best quality and size). SVG, WebP and GIF are converted.',
      'Web pictures (https://…) and data: images also work, but a file in the files list is safer and works offline.',
    ],
  },
  {
    title: 'Scripts',
    good: [
      'Scripts are off by default. A script runs only after you press "Allow scripts" for that design.',
      'Use a script only to position or size things once when the page loads (for example fit a long name to the width).',
      'The result is baked in: the PDF gets the page as it looks after the script has run.',
    ],
    avoid: [
      'Reading the data, fetching from the internet, timers, animations, clicks and anything that changes after the page loaded.',
      'External script files (only inline <script> is allowed). Prefer plain CSS whenever it can do the same job.',
    ],
  },
  {
    title: 'Page size and print',
    good: [
      'The page size is stored as <meta name="certflow:page" content="1123x794"> (A4 landscape). The New design dialog sets it for you.',
      'A4 is 1123 x 794 px landscape, Letter is 1056 x 816 px.',
      'Keep important text at least 20 px from the edge. For a print shop, use Generate → Bleed and Crop marks, and keep text 5 mm (about 19 px) inside the trim.',
    ],
  },
];

const list = (items: string[] | undefined) => (items ?? []).map((t) => `- ${t}`).join('\n');

/** A ready prompt to paste into an AI assistant: the rules above plus this design's page size and field names. */
export function aiPrompt(size: PageSize, columns: string[]): string {
  const fields = columns.length ? columns.map((c) => `{${c}}`).join(', ') : '{Name}';
  const sections = GUIDE.map((s) => [`## ${s.title}`, s.good ? `Do:\n${list(s.good)}` : '', s.avoid ? `Avoid:\n${list(s.avoid)}` : '', s.note ?? ''].filter(Boolean).join('\n')).join('\n\n');
  return `Write one complete HTML file for a certificate that I will open in CertFlow, a tool that turns it into one PDF per person.

Page: ${size.width} x ${size.height} px. Put <meta name="certflow:page" content="${size.width}x${size.height}"> in <head>.
Fields I can fill from my data (write them exactly like this, with the braces): ${fields}
Design I want: [DESCRIBE THE LOOK HERE: colours, fonts, logo, text, borders, where the name goes]

Return only the HTML file (one code block), with the CSS in a <style> in <head>. Follow these rules:

${sections}

Check before you answer: the root element is exactly ${size.width}x${size.height} px, every field is written like {Field}, no rotate/transform/filter/::before/svg is used, and every font has a fallback.`;
}

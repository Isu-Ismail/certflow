# Vector PDF engine (Generate step)

HTML stays the design format (`.cert.html`, edited by the visual/code editor). Generate no longer photographs the page by
default: `lib/generate/vector/` reads the laid-out page and writes real PDF drawing commands.

```
DesignSurface (hidden iframe, fields filled per row)
  -> extract.ts   DOM -> Scene (ops: box / image / text / raster), in paint order
  -> raster.ts    only the parts the writer cannot draw -> pictures (cached when they hold no {field})
  -> write.ts     Scene -> one-page PDF with pdf-lib (pen.ts, box.ts, embed.ts, type3.ts)
```

Entry points: `DesignSurface.toVectorPdf(opts)` -> `renderVector()` (`vector/index.ts`); `gen.svelte.ts #render` calls it when
`settings.renderer === 'vector'` (default) and falls back to the picture path (`toJpeg` + `pdfFromJpeg`) if it throws.

## What is vector, what is a picture
- **Vector:** boxes (fill, per-side borders solid/dashed/dotted, radius, opacity), linear + radial gradients (PDF shadings),
  hard and blurred box-shadows (blur = a canvas-made PNG, cached), `overflow` clips (rounded), `<img>` (object-fit),
  background images (cover/contain/size/position, no tiling), text (word by word at the browser's own x, so justified text and
  letter-spacing match), underline/strike, gradient text (`background-clip:text` with a gradient = text clip + shading),
  CMYK colours, bleed (root background runs into it), crop marks.
- **Picture, per part (never the whole page):** rotate/scale, filter, mask, clip-path, blend modes, text-shadow, text-stroke,
  inline `<svg>`/canvas/video/form controls, list bullets, repeating backgrounds, conic/repeating gradients, gradients with
  transparent stops, inner shadows, `::before/::after` (their boxes cannot be measured: the browser draws just those pseudo
  boxes, `RasterOp.pseudo`), text in a font we have no file for (system fonts such as Georgia), variable-font gradient text.
  A part's picture is made by hiding everything else with injected CSS (`visibility`), rendering the page with
  `modern-screenshot`, and cropping. Static parts are cached per surface and stored as ready-made deflated pixels (`raw`
  Embeddable) so putting them into each certificate costs nothing; opaque parts are JPEG.
- Notes about pictures/fonts are collected in `scene.notes` -> `gen.notes` -> shown as yellow checks ("Before you start").

## Fonts (`fonts.ts`, `woff2.ts`, `type3.ts`)
- `FontBook.fromDocument` reads `@font-face` from the design's `<style>`s and fetches linked stylesheets (Google Fonts CSS) with
  `fetch` (CSP `connect-src https:` allows it). `plan()` picks faces by family/weight/italic and checks every letter exists.
- Google serves WOFF2. `woff2.ts` converts WOFF2/WOFF to plain TTF in plain JS (brotli from the `brotli` package + the WOFF2
  glyf/loca/hmtx transforms). **Do not use wasm WOFF2 decoders (`wawoff2`, `woff2-encoder`): embind uses `new Function`, which the
  CSP (no `unsafe-eval`) blocks.** Verified against Google fonts with fontTools.
- Static fonts -> `pdf.embedFont(ttf, {subset:true})` (real text, ToUnicode by pdf-lib). **Variable fonts** (Google serves
  Montserrat etc. as variable: pdf-lib would embed the default Thin instance) -> `Type3Font`: the used letters of the requested
  weight are written as outlines (fontkit `getVariation`), with a ToUnicode table so text is still selectable.
- Arial/Helvetica, Times New Roman, Courier New (and serif/sans-serif/monospace) -> PDF standard fonts. Any other named system
  font -> that text is drawn as a picture + a note.
- Not supported: RTL/complex scripts with mark positioning (kerning is ignored too; word width is forced to the browser's).

## Print options (settings: `colorMode`, `cropMarks`, `bleed` in `GenSettings`; UI: Generate -> "Quality and names")
- Page = trim size + bleed (+ crop-mark margin). `TrimBox`/`BleedBox` are set. Content is clipped to the bleed box.
- Marks are hairlines in registration colour (all four inks) in CMYK mode.
- **CMYK:** all drawing in DeviceCMYK. Colours the designer set as CMYK in the Design inspector print with exactly those inks;
  the rest are converted with the plain formula (no ICC profile). Pictures are converted pixel by pixel (DeviceCMYK, flate).
  The exact values live in the design HTML: `<meta name="certflow:cmyk" content="#rrggbb=C,M,Y,K;...">` (`lib/render/cmyk.ts`).
  The inspector `ColorField.svelte` (text colour, fill, border colour, page background) edits both the screen colour and the
  inks (typing CMYK sets the screen colour to the converted RGB); `visual.commit` prunes entries no longer used.

## Settings / config
`renderer: 'vector' | 'browser' | 'html2canvas'` (default vector; `browser` = old picture path), `quality` (1-3) = scale of the
pictures (1x/2x/3x of 96 dpi), `colorMode`, `cropMarks`, `bleed` (mm). Validated in `lib/workspace/inspect.ts`.

## Performance (sample certificate with many effects)
First certificate ~3 s (fonts + the static pictures), then ~0.2 s each (old picture path ~0.35 s). A design without effects makes ~30-80 KB
PDFs; effect-heavy ones are bigger because of the pictures (sample: ~400 KB at Standard).

## Testing
No test suite. Throwaway scripts (puppeteer-core against `pnpm dev`, PyMuPDF to render/inspect the PDFs) were used; see the
handoff for how.

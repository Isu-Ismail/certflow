// Puts pictures into the PDF. In RGB mode PNG and JPEG go in as they are. In CMYK mode the pixels are converted to ink
// values first (plain conversion, no colour profile) and stored as a DeviceCMYK picture.
import { PDFDocument, PDFName, PDFPage, PDFRawStream } from 'pdf-lib';
import type { Embeddable } from './images';

export async function deflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function pixelsOf(e: Embeddable & { kind: 'png' | 'jpg' }): Promise<ImageData> {
  const bmp = await createImageBitmap(new Blob([e.bytes as BlobPart], { type: e.kind === 'png' ? 'image/png' : 'image/jpeg' }));
  const canvas = document.createElement('canvas');
  canvas.width = bmp.width; canvas.height = bmp.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(bmp, 0, 0);
  const data = ctx.getImageData(0, 0, bmp.width, bmp.height);
  canvas.width = canvas.height = 0;
  return data;
}

async function cmykStream(pdf: PDFDocument, e: Embeddable & { kind: 'png' | 'jpg' }) {
  const { data, width, height } = await pixelsOf(e);
  const ink = new Uint8Array(width * height * 4);
  const alpha = new Uint8Array(width * height);
  let translucent = false;
  for (let i = 0, j = 0, p = 0; p < width * height; p++, i += 4, j += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const k = 255 - Math.max(r, g, b);
    if (k === 255) { ink[j + 3] = 255; } else {
      const f = 255 / (255 - k);
      ink[j] = (255 - r - k) * f; ink[j + 1] = (255 - g - k) * f; ink[j + 2] = (255 - b - k) * f; ink[j + 3] = k;
    }
    alpha[p] = data[i + 3];
    if (data[i + 3] < 255) translucent = true;
  }
  const ctx = pdf.context;
  let smask;
  if (translucent) {
    smask = ctx.register(PDFRawStream.of(ctx.obj({ Type: 'XObject', Subtype: 'Image', Width: width, Height: height, ColorSpace: PDFName.of('DeviceGray'), BitsPerComponent: 8, Filter: PDFName.of('FlateDecode') }), await deflate(alpha)));
  }
  return ctx.register(PDFRawStream.of(
    ctx.obj({ Type: 'XObject', Subtype: 'Image', Width: width, Height: height, ColorSpace: PDFName.of('DeviceCMYK'), BitsPerComponent: 8, Filter: PDFName.of('FlateDecode'), ...(smask ? { SMask: smask } : {}) }),
    await deflate(ink),
  ));
}

/** The picture as a named resource of the page, ready for the `Do` command. */
export async function addPicture(pdf: PDFDocument, page: PDFPage, e: Embeddable, cmyk: boolean): Promise<PDFName> {
  if (e.kind === 'raw') {
    const ctx = pdf.context;
    const smask = e.alpha
      ? ctx.register(PDFRawStream.of(ctx.obj({ Type: 'XObject', Subtype: 'Image', Width: e.width, Height: e.height, ColorSpace: PDFName.of('DeviceGray'), BitsPerComponent: 8, Filter: PDFName.of('FlateDecode') }), e.alpha))
      : null;
    return page.node.newXObject('Img', ctx.register(PDFRawStream.of(
      ctx.obj({ Type: 'XObject', Subtype: 'Image', Width: e.width, Height: e.height, ColorSpace: PDFName.of(e.space === 'cmyk' ? 'DeviceCMYK' : 'DeviceRGB'), BitsPerComponent: 8, Filter: PDFName.of('FlateDecode'), ...(smask ? { SMask: smask } : {}) }),
      e.color,
    )));
  }
  if (cmyk) return page.node.newXObject('Img', await cmykStream(pdf, e));
  const image = e.kind === 'png' ? await pdf.embedPng(e.bytes) : await pdf.embedJpg(e.bytes);
  return page.node.newXObject('Img', image.ref);
}

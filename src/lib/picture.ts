// Pictures from files, ready to go into a PDF.

import type { ImageInput } from "./pdf/ops";

/** How a JPEG says it should be turned (EXIF 1-8; 1 = as it is). Phones save photos on their side this way; PDF ignores it. */
export function jpegOrientation(b: Uint8Array): number {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b.length < 4 || v.getUint16(0) !== 0xffd8) return 1;
  for (let at = 2; at + 4 <= b.length && b[at] === 0xff && b[at + 1] !== 0xda; at += 2 + v.getUint16(at + 2)) {
    // APP1 "Exif\0\0", then a small TIFF file.
    if (b[at + 1] !== 0xe1 || at + 18 > b.length || v.getUint32(at + 4) !== 0x45786966) continue;
    const tiff = at + 10;
    const le = v.getUint16(tiff) === 0x4949;
    const dir = tiff + v.getUint32(tiff + 4, le);
    if (dir + 2 > b.length) return 1;
    for (let i = 0, e = dir + 2; i < v.getUint16(dir, le) && e + 12 <= b.length; i++, e += 12) {
      if (v.getUint16(e, le) === 0x0112) return v.getUint16(e + 8, le);
    }
    return 1;
  }
  return 1;
}

/** PNG and upright JPEG pass through; anything else is redrawn. */
export async function asPdfImage(bytes: Uint8Array, name: string): Promise<ImageInput> {
  const jpeg = /\.jpe?g$/i.test(name);
  if (/\.png$/i.test(name)) return { bytes, type: "image/png" };
  if (jpeg && jpegOrientation(bytes) === 1) return { bytes, type: "image/jpeg" };
  const type = jpeg ? "image/jpeg" : "image/png";
  const bmp = await createImageBitmap(new Blob([bytes as BlobPart], jpeg ? { type } : undefined)).catch(() => {
    throw new Error(`${name} couldn't be read as a picture.`);
  });
  const canvas = document.createElement("canvas");
  canvas.width = bmp.width;
  canvas.height = bmp.height;
  canvas.getContext("2d")?.drawImage(bmp, 0, 0);
  bmp.close();
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, type, 0.92));
  if (!blob) throw new Error(`${name} couldn't be read as a picture.`);
  return { bytes: new Uint8Array(await blob.arrayBuffer()), type };
}

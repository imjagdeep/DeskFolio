import { describe, expect, it } from "vitest";
import { jpegOrientation } from "./picture";

/** The start of a JPEG whose EXIF block says how to turn it. */
function jpeg(orientation: number, le: boolean): Uint8Array {
  const u16 = (n: number) => (le ? [n & 255, n >> 8] : [n >> 8, n & 255]);
  const u32 = (n: number) => (le ? [...u16(n), 0, 0] : [0, 0, ...u16(n)]);
  const tiff = [...(le ? [0x49, 0x49] : [0x4d, 0x4d]), ...u16(42), ...u32(8), ...u16(1), ...u16(0x0112), ...u16(3), ...u32(1), ...u16(orientation), 0, 0, ...u32(0)];
  const app1 = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff];
  return new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xe1, 0, app1.length + 2, ...app1, 0xff, 0xda, 0, 2]);
}

describe("photos on their side", () => {
  it("reads how a JPEG should be turned", () => {
    expect(jpegOrientation(jpeg(6, true))).toBe(6);
    expect(jpegOrientation(jpeg(8, false))).toBe(8);
  });
  it("takes anything else as upright", () => {
    expect(jpegOrientation(new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0, 2]))).toBe(1);
    expect(jpegOrientation(new Uint8Array([1, 2, 3]))).toBe(1);
    expect(jpegOrientation(jpeg(6, true).slice(0, 30))).toBe(1);
  });
});

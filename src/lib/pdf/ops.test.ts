import { PDFDict, PDFDocument, PDFName, PDFRawStream, StandardFonts } from "@cantoo/pdf-lib";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { describe, expect, it } from "vitest";
import { arrange, everyN, imagesToPdf, insertPdf, merge, pageCount, parseRanges, rebuild, rotatePages, split } from "./ops";
import { listFields } from "./forms";
import { writeBookmarks } from "./pagetools";

/** A PDF whose page i (0-based) is (101 + i) points wide: order is visible. */
async function sample(pages: number, offset = 0): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage([101 + offset + i, 200]);
  return doc.save();
}

async function widths(bytes: Uint8Array): Promise<number[]> {
  const doc = await PDFDocument.load(bytes);
  return doc.getPages().map((p) => Math.round(p.getWidth()));
}

async function rotations(bytes: Uint8Array): Promise<number[]> {
  const doc = await PDFDocument.load(bytes);
  return doc.getPages().map((p) => p.getRotation().angle);
}

// A 1x1 PNG (red) and JPEG, for images to PDF.
const PNG = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=="),
  (c) => c.charCodeAt(0),
);

describe("rebuild", () => {
  it("reorders, drops and rotates in one go", async () => {
    const out = await rebuild(await sample(4), [{ index: 3 }, { index: 0, rotate: 90 }, { index: 2, rotate: -90 }]);
    expect(await widths(out)).toEqual([104, 101, 103]);
    expect(await rotations(out)).toEqual([0, 90, 270]);
  });

  it("refuses empty results, missing pages and odd angles", async () => {
    const s = await sample(2);
    await expect(rebuild(s, [])).rejects.toThrow("at least one page");
    await expect(rebuild(s, [{ index: 5 }])).rejects.toThrow("no page 6");
    await expect(rebuild(s, [{ index: 0, rotate: 45 }])).rejects.toThrow("90");
  });
});

describe("arrange", () => {
  /** Three pages with text, a form field on each, and a bookmark to each. */
  async function full(): Promise<Uint8Array> {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    for (let i = 0; i < 3; i++) {
      const page = doc.addPage([101 + i, 200]);
      page.drawText(`Secret ${i + 1}`, { x: 10, y: 150, size: 10, font });
      doc.getForm().createTextField(`field${i + 1}`).addToPage(page, { x: 10, y: 50, width: 60, height: 14 });
    }
    return writeBookmarks(await doc.save(), [0, 1, 2].map((page) => ({ title: `To ${page + 1}`, page, children: [] })));
  }

  it("moves pages and keeps bookmarks and form fields on them", async () => {
    const out = await arrange(await full(), [2, 0, 1]);
    expect(await widths(out)).toEqual([103, 101, 102]);
    expect((await listFields(out)).map((f) => [f.name, f.widgets[0].page])).toEqual([["field1", 1], ["field2", 2], ["field3", 0]]);
    const pdf = await getDocument({ data: out }).promise;
    const outline = await pdf.getOutline();
    const at = await Promise.all(outline.map(async (o) => pdf.getPageIndex((o.dest as [{ num: number; gen: number }])[0])));
    expect(at).toEqual([1, 2, 0]);
    await pdf.loadingTask.destroy();
  });

  it("really removes a deleted page, with its text and fields", async () => {
    const out = await arrange(await full(), [0, 2]);
    expect(await widths(out)).toEqual([101, 103]);
    expect((await listFields(out)).map((f) => f.name)).toEqual(["field1", "field3"]);
    const doc = await PDFDocument.load(out);
    // The page itself and what it was drawn with are gone from the file.
    const objects = doc.context.enumerateIndirectObjects().map(([, o]) => o);
    expect(objects.filter((o) => o instanceof PDFDict && o.get(PDFName.of("Type")) === PDFName.of("Page"))).toHaveLength(2);
    const before = (await PDFDocument.load(await full())).context.enumerateIndirectObjects().filter(([, o]) => o instanceof PDFRawStream).length;
    expect(objects.filter((o) => o instanceof PDFRawStream).length).toBeLessThan(before);
  });

  it("refuses nothing, missing and repeated pages", async () => {
    await expect(arrange(await full(), [])).rejects.toThrow("at least one page");
    await expect(arrange(await full(), [7])).rejects.toThrow("no page 8");
    await expect(arrange(await full(), [0, 0])).rejects.toThrow("only once");
  });
});

describe("rotatePages", () => {
  it("adds to the existing rotation and wraps around", async () => {
    let b = await rotatePages(await sample(3), [0, 2], 90);
    b = await rotatePages(b, [0], 270);
    expect(await rotations(b)).toEqual([0, 0, 90]);
  });
});

describe("insertPdf", () => {
  it("inserts at the start, middle and end", async () => {
    const base = await sample(2);
    const other = await sample(1, 50);
    expect(await widths(await insertPdf(base, other, 0))).toEqual([151, 101, 102]);
    expect(await widths(await insertPdf(base, other, 1))).toEqual([101, 151, 102]);
    expect(await widths(await insertPdf(base, other, 2))).toEqual([101, 102, 151]);
    await expect(insertPdf(base, other, 3)).rejects.toThrow("outside");
  });
});

describe("merge", () => {
  it("keeps the order and can take some pages only", async () => {
    const out = await merge([{ bytes: await sample(2) }, { bytes: await sample(3, 10), pages: [2, 0] }]);
    expect(await widths(out)).toEqual([101, 102, 113, 111]);
  });
});

describe("parseRanges", () => {
  it("reads what people type", () => {
    expect(parseRanges("1-3, 5, 8-", 9)).toEqual([[0, 1, 2], [4], [7, 8]]);
    expect(parseRanges("-2; 4–4", 5)).toEqual([[0, 1], [3]]);
  });
  it("says what's wrong", () => {
    expect(() => parseRanges("", 5)).toThrow("Type pages");
    expect(() => parseRanges("7", 5)).toThrow("past the last page");
    expect(() => parseRanges("4-2", 5)).toThrow("backwards");
    expect(() => parseRanges("abc", 5)).toThrow("isn't a page");
  });
});

describe("split", () => {
  it("splits every N pages, last part shorter", async () => {
    expect(everyN(5, 2)).toEqual([[0, 1], [2, 3], [4]]);
    const parts = await split(await sample(5), everyN(5, 2));
    expect(await Promise.all(parts.map(widths))).toEqual([[101, 102], [103, 104], [105]]);
    expect(() => everyN(5, 0)).toThrow();
  });
});

describe("imagesToPdf", () => {
  it("one page per image, sized to the image or to A4", async () => {
    const fit = await imagesToPdf([{ bytes: PNG, type: "image/png" }, { bytes: PNG, type: "image/png" }]);
    expect(await pageCount(fit)).toBe(2);
    expect(await widths(fit)).toEqual([1, 1]);
    const a4 = await imagesToPdf([{ bytes: PNG, type: "image/png" }], "a4");
    expect(await widths(a4)).toEqual([595]);
  });
});

// pdf.js set up for offline use: the worker and every asset (character maps,
// standard fonts, image decoders) come from the app itself, never a CDN.

import * as pdfjs from "pdfjs-dist";
import type { PDFDocumentProxy } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

export const ASSETS = "/pdfjs/";

export type { PDFDocumentProxy };

export class PasswordNeeded extends Error {
  constructor(public readonly wrong: boolean) {
    super(wrong ? "That password is not right." : "This PDF is password-protected.");
  }
}

/**
 * Open PDF bytes for viewing. pdf.js takes ownership of the buffer it is
 * given, so it gets a copy: the caller keeps its bytes for editing.
 */
export async function loadPdf(bytes: Uint8Array, password?: string): Promise<PDFDocumentProxy> {
  const task = pdfjs.getDocument({
    data: bytes.slice(),
    password,
    cMapUrl: `${ASSETS}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${ASSETS}standard_fonts/`,
    wasmUrl: `${ASSETS}wasm/`,
    iccUrl: `${ASSETS}iccs/`,
  });
  try {
    return await task.promise;
  } catch (e) {
    if (e && typeof e === "object" && "name" in e && (e as { name: string }).name === "PasswordException") {
      const code = (e as { code?: number }).code;
      // 1 = needs a password, 2 = wrong password.
      throw new PasswordNeeded(code === 2);
    }
    if (!bytes.length) throw new Error("This file is empty (0 bytes). It may not have finished downloading or copying.");
    if (e instanceof Error && e.name === "InvalidPDFException") throw new Error("This isn't a PDF, or the file is damaged.");
    throw e;
  }
}

/** Free a document and its worker resources. */
export function closePdf(doc: PDFDocumentProxy) {
  void doc.loadingTask.destroy();
}

/** The drawing under way on each canvas, and whose turn it is. */
const drawing = new WeakMap<HTMLCanvasElement, { task: { cancel(): void; promise: Promise<void> } | null; turn: number }>();

/**
 * Render one page (1-based) to a canvas at `scale` (CSS px per PDF pt).
 * pdf.js allows one drawing per canvas, so a newer call (quick page turning)
 * stops the one before it.
 */
export async function renderPage(
  doc: PDFDocumentProxy,
  pageNo: number,
  canvas: HTMLCanvasElement,
  scale: number,
  rotation = 0,
): Promise<void> {
  const mine = drawing.get(canvas) ?? { task: null, turn: 0 };
  drawing.set(canvas, mine);
  const turn = ++mine.turn;
  const page = await doc.getPage(pageNo);
  if (mine.task) {
    mine.task.cancel();
    await mine.task.promise.catch(() => undefined);
  }
  if (mine.turn !== turn) return;
  const ratio = window.devicePixelRatio || 1;
  const viewport = page.getViewport({ scale: scale * ratio, rotation: (page.rotate + rotation) % 360 });
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  canvas.style.width = `${Math.ceil(viewport.width / ratio)}px`;
  canvas.style.height = `${Math.ceil(viewport.height / ratio)}px`;
  const task = page.render({ canvas, viewport });
  mine.task = task;
  try {
    await task.promise;
  } catch (e) {
    if (mine.turn === turn || !(e instanceof Error && e.name === "RenderingCancelledException")) throw e;
  } finally {
    if (mine.task === task) mine.task = null;
  }
}

/** Page size in PDF points, after the page's own rotation. */
export async function pageSize(doc: PDFDocumentProxy, pageNo: number) {
  const page = await doc.getPage(pageNo);
  const v = page.getViewport({ scale: 1 });
  return { width: v.width, height: v.height };
}

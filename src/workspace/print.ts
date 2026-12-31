// Print: the pages (with their comments and marks) are drawn as pictures
// into a print-only area and the system print dialog opens over it. Works
// the same on Windows, macOS and Linux (window.print in the webview).

import { currentDoc, flushPending, type OpenDoc } from "../lib/doc";
import { renderPage } from "../lib/pdfjs";
import { isMac } from "../shell/menu";
import { toast, toastError } from "../lib/store";

/** About 150 dpi: sharp on paper without huge memory use. */
const DPI_SCALE = 150 / 72;
let printing = false;
/** Takes the pages of the last print away again. */
let clearLast: () => void = () => undefined;

export async function printDocument(opened: OpenDoc, pages?: number[]): Promise<void> {
  if (printing) return;
  printing = true;
  clearLast();
  const root = document.createElement("div");
  root.id = "print-root";
  const urls: string[] = [];
  const clear = () => {
    if (root.isConnected) document.body.classList.remove("printing");
    root.remove();
    urls.splice(0).forEach((u) => URL.revokeObjectURL(u));
  };
  try {
    await flushPending();
    // Writing the marks made a new version of the document.
    const now = currentDoc();
    const doc = now?.id === opened.id ? now : opened;
    const list = pages?.length ? pages : Array.from({ length: doc.pages }, (_, i) => i);
    if (list.length > 20) toast(`Preparing ${list.length} pages to print…`);
    const canvas = document.createElement("canvas");
    for (const i of list) {
      // renderPage scales by the screen's pixel ratio; undo that so print size is the same on every screen.
      await renderPage(doc.pdf, i + 1, canvas, DPI_SCALE / (window.devicePixelRatio || 1));
      const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", 0.92));
      if (!blob) throw new Error(`Page ${i + 1} couldn't be prepared for printing.`);
      const url = URL.createObjectURL(blob);
      urls.push(url);
      const img = document.createElement("img");
      img.src = url;
      img.alt = "";
      img.className = canvas.width > canvas.height ? "print-page landscape" : "print-page";
      root.appendChild(img);
    }
    document.body.appendChild(root);
    await Promise.all([...root.querySelectorAll("img")].map((img) => img.decode().catch(() => undefined)));
    document.body.classList.add("printing");
    clearLast = clear;
    // On Windows and Linux "afterprint" says when the dialog is closed. On a Mac
    // the dialog is a sheet that keeps reading the pages, so they stay (unseen on
    // screen) until the next print, or for ten minutes.
    if (!isMac) window.addEventListener("afterprint", clear, { once: true });
    window.setTimeout(clear, 600_000);
    // Tauri's version for the Mac answers with a promise, which can fail.
    const asked: unknown = window.print();
    await asked;
  } catch (e) {
    clear();
    toastError(e);
  } finally {
    printing = false;
  }
}

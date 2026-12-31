// The open PDFs (one per tab): their bytes (the source of truth for every
// edit), the pdf.js copy used for drawing, an undo stack each, recent files,
// and saving. Everything that says "the document" means the active tab.
//
// Edits never touch the file on disk until you save, and "Save as" (a new
// file next to the original) is the default.

import { exit } from "@tauri-apps/plugin-process";
import { open, save } from "@tauri-apps/plugin-dialog";
import { useSyncExternalStore } from "react";
import { api, errorText } from "./api";
import { fileName, siblingPath } from "./format";
import { decrypt, encrypt, type Protection } from "./pdf/protect";
import { hasSignatures } from "./sign/pades";
import { closePdf, loadPdf, PasswordNeeded, type PDFDocumentProxy } from "./pdfjs";
import { createStore, toast, toastError } from "./store";

export interface OpenDoc {
  /** Stable for the life of the tab. */
  id: number;
  path: string;
  name: string;
  bytes: Uint8Array;
  pdf: PDFDocumentProxy;
  pages: number;
  /** Set when the bytes still need a password to open (only if they couldn't be decrypted on open). */
  password?: string;
  /**
   * The file's password and permissions. The bytes in memory are decrypted
   * on open; this protection is put back on whenever the file is saved.
   */
  protection: Protection | null;
  /** What the file on disk holds, as far as we know (from opening or saving it). */
  saved: { bytes: Uint8Array; protection: Protection | null };
  /** Different from what's saved. Worked out by putDoc, never set by hand. */
  dirty: boolean;
  /** Saved with "Save as" here, so the file is this edited copy: saving over it needs no warning. */
  ownCopy?: boolean;
  /** Short descriptions of the edits, newest last. */
  edits: string[];
  /** Bumped on every change, so views know to redraw. */
  rev: number;
}

interface Tabs {
  docs: OpenDoc[];
  /** The tab shown; null = the Home tab. */
  active: number | null;
}
const tabsStore = createStore<Tabs>({ docs: [], active: null });
const activeOf = (t: Tabs) => t.docs.find((d) => d.id === t.active) ?? null;

// The active document as its own store, so components that only care about
// it don't redraw when another tab changes.
const docStore = createStore<OpenDoc | null>(null);
tabsStore.subscribe(() => {
  const d = activeOf(tabsStore.get());
  if (d !== docStore.get()) docStore.set(d);
});
export const useDoc = () => useSyncExternalStore(docStore.subscribe, docStore.get);
export const currentDoc = () => docStore.get();
export const useTabs = () => useSyncExternalStore(tabsStore.subscribe, tabsStore.get);

const findDoc = (id: number | null) => tabsStore.get().docs.find((d) => d.id === id) ?? null;

/** Replace one document (by id) with a new version of it. */
function putDoc(doc: OpenDoc) {
  const next = { ...doc, dirty: doc.bytes !== doc.saved.bytes || doc.protection !== doc.saved.protection };
  const t = tabsStore.get();
  tabsStore.set({ ...t, docs: t.docs.map((d) => (d.id === next.id ? next : d)) });
}

/** Earlier versions of each open file, for Undo. */
type UndoEntry = Pick<OpenDoc, "bytes" | "edits" | "protection"> & {
  /** Signing moves the tab to the signed file; undoing it goes back to the file before. */
  file?: Pick<OpenDoc, "path" | "name" | "saved" | "ownCopy">;
};
const undoStacks = new Map<number, UndoEntry[]>();
function stackOf(id: number): UndoEntry[] {
  let st = undoStacks.get(id);
  if (!st) {
    st = [];
    undoStacks.set(id, st);
  }
  return st;
}
const MAX_UNDO = 15;
function pushUndo(d: OpenDoc, file?: UndoEntry["file"]) {
  const stack = stackOf(d.id);
  stack.push({ bytes: d.bytes, edits: d.edits, protection: d.protection, file });
  if (stack.length > MAX_UNDO) stack.shift();
}
/** Signed documents the user already agreed to change. */
const warnedSigned = new Set<number>();
let nextId = 1;

/** Show a tab (null = Home). */
export function activate(id: number | null) {
  const t = tabsStore.get();
  if (id !== null && !t.docs.some((d) => d.id === id)) return;
  if (t.active !== id) tabsStore.set({ ...t, active: id });
}

/** Ctrl+Tab / Ctrl+Shift+Tab: the next or previous tab, Home included. */
export function cycleTab(dir: 1 | -1) {
  const t = tabsStore.get();
  const order: (number | null)[] = [null, ...t.docs.map((d) => d.id)];
  const at = order.indexOf(t.active);
  activate(order[(at + dir + order.length) % order.length]);
}

/** Move a tab to another position (drag and drop in the tab strip). */
export function moveTab(id: number, to: number) {
  const t = tabsStore.get();
  const from = t.docs.findIndex((d) => d.id === id);
  if (from < 0) return;
  const docs = [...t.docs];
  const [d] = docs.splice(from, 1);
  docs.splice(Math.max(0, Math.min(to, docs.length)), 0, d);
  tabsStore.set({ ...t, docs });
}

// ---------- password prompt (answered by the PasswordDialog component) ----------

type PasswordAsk = { name: string; wrong: boolean; answer: (pw: string | null) => void };
const askStore = createStore<PasswordAsk | null>(null);
export const usePasswordAsk = () => useSyncExternalStore(askStore.subscribe, askStore.get);
function askPassword(name: string, wrong: boolean): Promise<string | null> {
  return new Promise((resolve) => {
    askStore.set({
      name,
      wrong,
      answer: (pw) => {
        askStore.set(null);
        resolve(pw);
      },
    });
  });
}

/** Open PDF bytes, asking for a password when the file has one. */
export async function loadWithPassword(
  bytes: Uint8Array,
  name: string,
): Promise<{ pdf: PDFDocumentProxy; password?: string } | null> {
  let password: string | undefined;
  for (;;) {
    try {
      return { pdf: await loadPdf(bytes, password), password };
    } catch (e) {
      // With several files chosen, the message has to say which one.
      if (!(e instanceof PasswordNeeded)) throw new Error(`${name}: ${errorText(e)}`);
      const pw = await askPassword(name, e.wrong);
      if (pw === null) return null;
      password = pw;
    }
  }
}

// ---------- recent files ----------

const RECENT_KEY = "deskfolio-recent";
const recentStore = createStore<string[]>(readRecent());
function readRecent(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, 12) : [];
  } catch {
    // Storage unavailable or damaged: start an empty list.
    return [];
  }
}
export const useRecent = () => useSyncExternalStore(recentStore.subscribe, recentStore.get);
function remember(path: string) {
  const next = [path, ...recentStore.get().filter((p) => p !== path)].slice(0, 12);
  recentStore.set(next);
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    // Not kept across restarts; fine.
  }
}
export function forgetRecent(path: string) {
  const next = recentStore.get().filter((p) => p !== path);
  recentStore.set(next);
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    // Same as above.
  }
}

// ---------- opening and closing ----------

/** True when it is fine to close this document (asks if unsaved). */
async function okToClose(d: OpenDoc): Promise<boolean> {
  if (!d.dirty) return true;
  const { ask } = await import("@tauri-apps/plugin-dialog");
  return ask(`${d.name} has changes that aren't saved. Close it and lose them?`, {
    title: "Unsaved changes",
    kind: "warning",
    okLabel: "Discard changes",
    cancelLabel: "Keep editing",
  });
}

const samePath = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** One at a time: opening the same file twice quickly makes one tab, and password questions wait their turn. */
let opening: Promise<unknown> = Promise.resolve();

/** Open a PDF in a new tab, or show its tab if it is already open. */
export function openPath(path: string): Promise<boolean> {
  const next = opening.then(() => openNow(path));
  opening = next;
  return next;
}

async function openNow(path: string): Promise<boolean> {
  try {
    const same = tabsStore.get().docs.find((d) => samePath(d.path, path));
    if (same) {
      activate(same.id);
      return true;
    }
    const name = fileName(path);
    const raw = await api.readFile(path).catch((e: unknown) => {
      // Moved, renamed or deleted: no use offering it again.
      forgetRecent(path);
      throw e;
    });
    const loaded = await loadWithPassword(raw, name);
    if (!loaded) return false;
    // Decrypt once; every tool then works on plain bytes, and saving puts the protection back.
    let bytes: Uint8Array = raw;
    let pdf = loaded.pdf;
    let password = loaded.password;
    let protection: Protection | null = null;
    try {
      const plain = await decrypt(raw, loaded.password ?? "");
      if (plain.protection) {
        const open = await loadPdf(plain.bytes);
        closePdf(pdf);
        pdf = open;
        bytes = plain.bytes;
        protection = plain.protection;
        password = undefined;
      }
    } catch {
      // An encryption pdf-lib can't undo: the file still opens for reading,
      // tools that change it may refuse it.
      toast(`${name} uses a kind of protection DeskFolio can show but not change.`, true);
    }
    const doc: OpenDoc = {
      id: nextId++,
      path,
      name,
      bytes,
      pdf,
      pages: pdf.numPages,
      password,
      protection,
      saved: { bytes, protection },
      dirty: false,
      edits: [],
      rev: 1,
    };
    const t = tabsStore.get();
    tabsStore.set({ docs: [...t.docs, doc], active: doc.id });
    remember(path);
    return true;
  } catch (e) {
    toastError(e);
    return false;
  }
}

export async function pickPdfs(multiple: boolean, title = "Open PDF"): Promise<string[]> {
  const r = await open({ multiple, title, filters: [{ name: "PDF", extensions: ["pdf"] }] });
  if (!r) return [];
  return Array.isArray(r) ? r : [r];
}

/** File › Open: one or more PDFs, each in its own tab. */
export async function openDialog(): Promise<boolean> {
  try {
    const paths = await pickPdfs(true);
    let any = false;
    for (const p of paths) any = (await openPath(p)) || any;
    return any;
  } catch (e) {
    toastError(e);
    return false;
  }
}

/**
 * Close a tab (the active one by default), asking first if it has unsaved
 * changes. The tab to its left (or Home) becomes active.
 */
export async function closeDoc(id: number | null = tabsStore.get().active): Promise<boolean> {
  if (id === tabsStore.get().active && !(await flushed())) return false;
  const t = tabsStore.get();
  const at = t.docs.findIndex((d) => d.id === id);
  if (at < 0) return false;
  const d = t.docs[at];
  if (!(await okToClose(d))) return false;
  const now = tabsStore.get();
  // Closed meanwhile (a second Ctrl+W while the question was up).
  const last = findDoc(d.id);
  if (!last) return false;
  closePdf(last.pdf);
  undoStacks.delete(d.id);
  warnedSigned.delete(d.id);
  const docs = now.docs.filter((x) => x.id !== d.id);
  let active = now.active;
  if (active === d.id) active = docs[Math.max(0, at - 1)]?.id ?? null;
  tabsStore.set({ docs, active });
  return true;
}

/** Before the app quits: asks when any tab has unsaved changes. */
export async function okToQuit(): Promise<boolean> {
  if (!(await flushed())) return false;
  const dirty = tabsStore.get().docs.filter((d) => d.dirty);
  if (!dirty.length) return true;
  const { ask } = await import("@tauri-apps/plugin-dialog");
  const what = dirty.length === 1 ? `${dirty[0].name} has changes that aren't saved.` : `${dirty.length} documents have changes that aren't saved.`;
  return ask(`${what} Quit and lose them?`, {
    title: "Unsaved changes",
    kind: "warning",
    okLabel: "Quit without saving",
    cancelLabel: "Keep editing",
  });
}

/** Quit from the menu or with Cmd+Q. */
export async function quitApp(): Promise<void> {
  if (await okToQuit()) await exit(0);
}

// ---------- editing ----------

/**
 * Marks drawn in the viewer (highlights, notes, drawings...) live in pdf.js
 * until they are written into the file's bytes. The viewer registers how to
 * do that here, and saving, closing and quitting call it first.
 */
let pendingFlush: (() => Promise<void>) | null = null;
export function setPendingFlush(fn: (() => Promise<void>) | null) {
  pendingFlush = fn;
}
/** Marks still being written after their view was left; saving waits for them too. */
let leaving: Promise<unknown> = Promise.resolve();
export function finishInBackground(work: Promise<unknown>) {
  leaving = Promise.allSettled([leaving, work]);
}
export async function flushPending(): Promise<void> {
  await leaving;
  if (pendingFlush) await pendingFlush();
}
/** Before closing: false (and says why) when something on screen couldn't be put into the document. */
async function flushed(): Promise<boolean> {
  try {
    await flushPending();
    return true;
  } catch (e) {
    toastError(e);
    return false;
  }
}

/** Which version of which document an edit was made from. */
export type EditBase = Pick<OpenDoc, "id" | "bytes">;

/**
 * Replace a document with edited bytes (from a tool). `base` is the document
 * the edit started from: if you switched tabs meanwhile the edit still lands in
 * the right one, and if it was changed meanwhile the edit is refused rather
 * than undoing that change. The previous version goes on its undo stack.
 */
export async function applyEdit(bytes: Uint8Array, what: string, base: EditBase): Promise<boolean> {
  /** The document, if it is still the version this edit was made from. */
  const current = (): OpenDoc | null => {
    const d = findDoc(base.id);
    if (d && d.bytes !== base.bytes) toast(`${d.name} was changed while this was running, so "${what}" wasn't applied. Please try again.`, true);
    return d && d.bytes === base.bytes ? d : null;
  };
  let d = current();
  if (!d) return false;
  // Changing a signed PDF breaks its signatures (except signing it again, which adds).
  if (!what.startsWith("Signed by") && !warnedSigned.has(d.id) && hasSignatures(d.bytes)) {
    const { ask } = await import("@tauri-apps/plugin-dialog");
    const go = await ask("This PDF is digitally signed. Changing it will show the signatures as broken (or as changed after signing). Change it anyway?", {
      title: "Signed document",
      kind: "warning",
      okLabel: "Change it",
      cancelLabel: "Keep it as signed",
    });
    if (!go) return false;
    warnedSigned.add(d.id);
  }
  try {
    const pdf = await loadPdf(bytes, d.password);
    d = current();
    if (!d) {
      closePdf(pdf);
      return false;
    }
    pushUndo(d);
    closePdf(d.pdf);
    putDoc({ ...d, bytes, pdf, pages: pdf.numPages, edits: [...d.edits, what], rev: d.rev + 1 });
    return true;
  } catch (e) {
    toastError(e);
    return false;
  }
}

export function canUndo(): boolean {
  const d = docStore.get();
  return !!d && stackOf(d.id).length > 0;
}

/** One at a time, so pressing Ctrl+Z five times quickly takes back five changes. */
let undoing: Promise<void> = Promise.resolve();
export function undo(): Promise<void> {
  undoing = undoing.then(undoNow);
  return undoing;
}
async function undoNow(): Promise<void> {
  const d = docStore.get();
  if (!d) return;
  const stack = stackOf(d.id);
  const prev = stack[stack.length - 1];
  if (!prev) return;
  try {
    // Only the protection changed: the pages on screen are the same.
    const pdf = prev.bytes === d.bytes ? d.pdf : await loadPdf(prev.bytes, d.password);
    const now = findDoc(d.id);
    if (!now || now.bytes !== d.bytes || stack[stack.length - 1] !== prev) {
      if (pdf !== d.pdf) closePdf(pdf);
      return;
    }
    stack.pop();
    if (pdf !== now.pdf) closePdf(now.pdf);
    putDoc({ ...now, ...prev.file, bytes: prev.bytes, protection: prev.protection, pdf, pages: pdf.numPages, edits: prev.edits, rev: now.rev + 1 });
    toast("Undone");
  } catch (e) {
    toastError(e);
  }
}

// ---------- saving ----------

/** What goes to disk: the document with its protection put back on. */
export async function bytesToSave(d: OpenDoc): Promise<Uint8Array> {
  return d.protection ? encrypt(d.bytes, d.protection) : d.bytes;
}

/** After signing: the document it was made from becomes the signed file just written. */
export async function replaceWithSaved(bytes: Uint8Array, path: string, what: string, id: number): Promise<void> {
  const pdf = await loadPdf(bytes);
  const d = findDoc(id);
  if (!d) return closePdf(pdf);
  pushUndo(d, { path: d.path, name: d.name, saved: d.saved, ownCopy: d.ownCopy });
  closePdf(d.pdf);
  putDoc({ ...d, path, name: fileName(path), bytes, pdf, pages: pdf.numPages, protection: null, saved: { bytes, protection: null }, ownCopy: true, edits: [...d.edits, what], rev: d.rev + 1 });
  remember(path);
}

/** Protect tool: set, change or remove (null) the document's protection. */
export function setProtection(p: Protection | null, what: string) {
  const d = docStore.get();
  if (!d) return;
  pushUndo(d);
  putDoc({ ...d, protection: p, edits: [...d.edits, what] });
}

/** `bytes` were just written to `path`: record it on the document they came from. */
function markSaved(from: OpenDoc, path: string, ownCopy: boolean) {
  // The document may have been edited while it was being written; those edits stay unsaved.
  const now = findDoc(from.id);
  if (now) putDoc({ ...now, path, name: fileName(path), saved: { bytes: from.bytes, protection: from.protection }, ownCopy });
}

/** A file open in another tab was written over: that tab shows the new contents (unless it has edits of its own). */
async function refreshTabs(path: string, bytes: Uint8Array, protection: Protection | null, exceptId?: number) {
  for (const d of tabsStore.get().docs) {
    if (d.id === exceptId || d.dirty || !samePath(d.path, path)) continue;
    let pdf: PDFDocumentProxy;
    try {
      pdf = await loadPdf(bytes);
    } catch {
      // The save itself worked; only the other tab can't show it by itself.
      toast(`${d.name} is also open in another tab, which still shows the earlier version. Close it and open it again.`, true);
      continue;
    }
    const now = findDoc(d.id);
    if (!now || now.dirty) {
      closePdf(pdf);
      continue;
    }
    closePdf(now.pdf);
    undoStacks.delete(d.id);
    putDoc({ ...now, bytes, pdf, pages: pdf.numPages, password: undefined, protection, saved: { bytes, protection }, edits: [], rev: now.rev + 1 });
  }
}

/** Files whose name isn't taken yet: nothing already there is replaced. */
export async function writeNew(path: string, bytes: Uint8Array): Promise<string> {
  const free = await api.batchFreePath(path);
  await api.writeFile(free, bytes);
  return free;
}

/** Ask where to save; defaults to "name (edited).pdf" next to the original. */
export async function pickSavePath(defaultPath: string, kind = "PDF", ext = "pdf"): Promise<string | null> {
  const p = await save({ defaultPath, filters: [{ name: kind, extensions: [ext] }] });
  return p ?? null;
}

export async function saveAs(): Promise<string | null> {
  try {
    await flushPending();
    const d = docStore.get();
    if (!d) return null;
    const target = await pickSavePath(d.ownCopy ? d.path : siblingPath(d.path, "edited"));
    if (!target) return null;
    await api.writeFile(target, await bytesToSave(d));
    markSaved(d, target, true);
    await refreshTabs(target, d.bytes, d.protection, d.id);
    remember(target);
    toast(`Saved ${fileName(target)}`);
    return target;
  } catch (e) {
    toastError(e);
    return null;
  }
}

/** Write over the file it came from (asks first, unless it is the copy you made with Save as). */
export async function saveOver(): Promise<boolean> {
  try {
    await flushPending();
    const d = docStore.get();
    if (!d) return false;
    if (!d.ownCopy) {
      const { ask } = await import("@tauri-apps/plugin-dialog");
      const ok = await ask(`Replace ${d.name} with the edited version? The original can't be brought back.`, {
        title: "Save over the original",
        kind: "warning",
        okLabel: "Replace",
        cancelLabel: "Cancel",
      });
      if (!ok) return false;
    }
    await api.writeFile(d.path, await bytesToSave(d));
    markSaved(d, d.path, !!d.ownCopy);
    await refreshTabs(d.path, d.bytes, d.protection, d.id);
    toast(`Saved ${d.name}`);
    return true;
  } catch (e) {
    toastError(e);
    return false;
  }
}

/** Save output that isn't the open document (merge, split, convert...). */
export async function saveBytes(bytes: Uint8Array, defaultPath: string, kind = "PDF", ext = "pdf"): Promise<string | null> {
  try {
    const target = await pickSavePath(defaultPath, kind, ext);
    if (!target) return null;
    await api.writeFile(target, bytes);
    if (ext === "pdf") await refreshTabs(target, bytes, null);
    toast(`Saved ${fileName(target)}`);
    return target;
  } catch (e) {
    toastError(e);
    return null;
  }
}

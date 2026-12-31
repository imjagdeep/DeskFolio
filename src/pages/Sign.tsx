import { useEffect, useRef, useState } from "react";
import { Empty, PageHeader } from "../components/Common";
import { ChevronLeftIcon, ChevronRightIcon, CloseIcon, SignIcon } from "../components/Icons";
import { deleteSignature, SignaturePad, useSignatures, type Signature } from "../components/SignaturePad";
import { applyEdit, finishInBackground, openDialog, setPendingFlush, useDoc, type OpenDoc } from "../lib/doc";
import { plural } from "../lib/format";
import { fillForm, listFields, type FormField } from "../lib/pdf/forms";
import { applyStamps, unsupportedChars, type Stamp } from "../lib/pdf/stamp";
import { renderPage, type PDFDocumentProxy } from "../lib/pdfjs";
import { toast, toastError } from "../lib/store";
import { errorText } from "../lib/api";
import { setOwnTool } from "../workspace/markup";
import { go } from "../workspace/route";
import { lastPage, notePending } from "../workspace/viewer";

/** A placed item, in page points as seen on screen (top-left origin). */
interface Placed {
  id: number;
  page: number;
  kind: "text" | "check" | "cross" | "image";
  x: number;
  y: number;
  w: number;
  h: number;
  text?: string;
  fontSize?: number;
  dataUrl?: string;
}

type Tool = "text" | "date" | "check" | "cross" | { sig: Signature } | null;
let nextId = 1;

/** A tool or signature being dragged onto the page (follows the pointer). */
interface Ghost {
  tool: Exclude<Tool, null>;
  x: number;
  y: number;
}

function today() {
  return new Date().toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

function dataUrlBytes(url: string): Uint8Array {
  const b64 = url.slice(url.indexOf(",") + 1);
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

/** Size on the page of a text box, as it will be drawn (points). */
function textSize(text: string, fontSize: number): { w: number; h: number } {
  const lines = (text || "Type here").split("\n");
  const ctx = document.createElement("canvas").getContext("2d");
  if (ctx) ctx.font = `${fontSize}px Helvetica, Arial, sans-serif`;
  const w = Math.max(...lines.map((l) => ctx?.measureText(l).width ?? l.length * fontSize * 0.6));
  return { w: w + fontSize * 0.5, h: lines.length * fontSize * LINE };
}
/** Line height, as in applyStamps. */
const LINE = 1.18;

/** What was typed into form fields and placed on pages, not in the document yet. */
interface Draft {
  edits: Record<string, string>;
  placed: Placed[];
}
/** Kept when it couldn't be put into the document as the page was left, by document id. */
const drafts = new Map<number, Draft>();

interface Work extends Draft {
  doc: OpenDoc;
  fields: FormField[];
  flatten: boolean;
}
const changedFields = (w: Pick<Work, "fields" | "edits">) => w.fields.filter((f) => !f.readOnly && f.name in w.edits && w.edits[f.name] !== f.value);
/** Things that would be drawn (an empty text box is nothing). */
const realItems = (w: Pick<Work, "placed" | "doc">) => w.placed.filter((p) => p.page <= w.doc.pages && (p.kind !== "text" || (p.text ?? "").trim()));

/** Put it all into the document. False when the change was refused (applyEdit said why). */
async function applyWork(w: Work): Promise<boolean> {
  const { doc, flatten } = w;
  const items = realItems(w);
  const changed = changedFields(w);
  const bad = items.flatMap((p) => (p.kind === "text" ? unsupportedChars(p.text ?? "") : []));
  if (bad.length) throw new Error(`These characters can't be added yet: ${[...new Set(bad)].join(" ")}`);
  let bytes = doc.bytes;
  if (w.fields.length && (changed.length || flatten)) {
    bytes = await fillForm(bytes, Object.fromEntries(changed.map((f) => [f.name, w.edits[f.name]])), flatten, { password: doc.password });
  }
  if (items.length) {
    const stamps: Stamp[] = [];
    for (const p of items) {
      const page = await doc.pdf.getPage(p.page);
      const v = page.getViewport({ scale: 1 });
      // Visual bottom-left of the item, in PDF user space.
      const [x, y] = v.convertToPdfPoint(p.x, p.y + p.h);
      const base = { page: p.page - 1, x, y, width: p.w, height: p.h, pageRotation: page.rotate };
      if (p.kind === "text") stamps.push({ ...base, kind: "text", text: p.text ?? "", fontSize: p.fontSize ?? 12 });
      else if (p.kind === "image") stamps.push({ ...base, kind: "image", bytes: dataUrlBytes(p.dataUrl ?? ""), type: "image/png" });
      else stamps.push({ ...base, kind: p.kind });
    }
    bytes = await applyStamps(bytes, stamps, { password: doc.password });
  }
  const what = [
    changed.length ? `filled ${plural(changed.length, "field")}` : "",
    items.length ? `added ${plural(items.length, "item")}` : "",
    flatten ? "locked the form" : "",
  ]
    .filter(Boolean)
    .join(", ");
  return applyEdit(bytes, what.charAt(0).toUpperCase() + what.slice(1), doc);
}

export function Sign() {
  const doc = useDoc();
  const sigs = useSignatures();
  const [pageNo, setPageNo] = useState(() => (doc ? Math.min(lastPage(doc.id), doc.pages) : 1));
  const [scale, setScale] = useState(1);
  const [fields, setFields] = useState<FormField[]>([]);
  const [edits, setEdits] = useState<Record<string, string>>(() => (doc && drafts.get(doc.id)?.edits) || {});
  const [placed, setPlaced] = useState<Placed[]>(() => (doc && drafts.get(doc.id)?.placed) || []);
  const [tool, setTool] = useState<Tool>(null);
  const [pad, setPad] = useState(false);
  const [flatten, setFlatten] = useState(false);
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState<{ w: number; h: number } | null>(null);
  const [width, setWidth] = useState(0);
  const [ghost, setGhost] = useState<Ghost | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const area = useRef<HTMLDivElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  /** The item just placed: it gets the keyboard. */
  const fresh = useRef(0);
  // Set when a press turned into a drag, so the click that follows doesn't also pick the tool.
  const dragged = useRef(false);

  // Form fields of this version of the document.
  useEffect(() => {
    if (!doc) return;
    let live = true;
    listFields(doc.bytes, { password: doc.password })
      .then((f) => {
        if (!live) return;
        setFields(f);
        // What is in the document now isn't a change any more; the rest stays typed.
        setEdits((cur) => Object.fromEntries(Object.entries(cur).filter(([k, v]) => f.find((x) => x.name === k)?.value !== v)));
      })
      .catch(() => {
        // Damaged or unusual form: the page still works for text and signatures.
        if (live) setFields([]);
      });
    return () => {
      live = false;
    };
  }, [doc?.bytes]);

  // Saving, printing and closing put what's here into the document first; so does leaving.
  const work = useRef<Work | null>(null);
  work.current = doc ? { doc, fields, edits, placed, flatten } : null;
  const waiting = work.current ? realItems(work.current).length + changedFields(work.current).length : 0;
  const applying = useRef<Promise<boolean> | null>(null);
  const apply = (): Promise<boolean> => {
    if (applying.current) return applying.current;
    const w = work.current;
    if (!w) return Promise.resolve(true);
    setBusy(true);
    applying.current = applyWork(w)
      .then((ok) => {
        if (ok) {
          // Only what went in; anything placed or moved meanwhile stays.
          setPlaced((now) => now.filter((p) => !w.placed.includes(p)));
          setFlatten(false);
        }
        return ok;
      })
      .finally(() => {
        applying.current = null;
        setBusy(false);
      });
    return applying.current;
  };
  const applyRef = useRef(apply);
  applyRef.current = apply;
  useEffect(() => notePending(waiting > 0), [waiting]);
  useEffect(() => {
    const id = work.current?.doc.id;
    if (id === undefined) return;
    drafts.delete(id);
    const pending = () => !!work.current && realItems(work.current).length + changedFields(work.current).length > 0;
    setPendingFlush(async () => {
      if (pending() && !(await applyRef.current())) throw new Error("What you added in Fill & Sign isn't in the document yet. Apply it, or remove it, first.");
    });
    return () => {
      setPendingFlush(null);
      notePending(false);
      const w = work.current;
      if (!w || !pending()) return;
      const keep = () => drafts.set(id, { edits: w.edits, placed: w.placed });
      finishInBackground(
        applyRef.current().then(
          (ok) => void (!ok && keep()),
          (e: unknown) => {
            keep();
            toastError(`${errorText(e)} What you added is still in Fill & Sign.`);
          },
        ),
      );
    };
  }, []);

  // Fit the page again when the window changes size.
  useEffect(() => {
    const el = area.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, [!doc]);
  useEffect(() => {
    if (!tool) return;
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setTool(null);
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [tool]);

  useEffect(() => setPageNo((n) => Math.min(n, doc?.pages ?? 1)), [doc?.pages]);

  // Draw the page at a width that fits.
  useEffect(() => {
    const pdf = doc?.pdf;
    const box = area.current;
    const cv = canvas.current;
    if (!pdf || !box || !cv) return;
    let cancelled = false;
    void (async () => {
      const page = await pdf.getPage(pageNo);
      const v1 = page.getViewport({ scale: 1 });
      const s = Math.min(1.6, Math.max(0.5, (box.clientWidth - 40) / v1.width));
      if (cancelled) return;
      setScale(s);
      setView({ w: v1.width, h: v1.height });
      await renderPage(pdf, pageNo, cv, s);
    })().catch((e: unknown) => {
      if (!cancelled) toastError(e);
    });
    return () => {
      cancelled = true;
    };
  }, [doc?.pdf, pageNo, width]);

  if (!doc) {
    return (
      <div className="page">
        <Empty Icon={SignIcon} title="No PDF open" text="Open a PDF to fill in its form, sign it or add text.">
          <button className="primary" onClick={() => void openDialog()}>
            Open a PDF…
          </button>
        </Empty>
      </div>
    );
  }

  /** Keep an item on the page it is on. */
  const inside = <T extends Placed>(p: T): T =>
    view ? { ...p, x: Math.max(0, Math.min(view.w - p.w, p.x)), y: Math.max(0, Math.min(view.h - p.h, p.y)) } : p;

  // Put `t` on the page where the pointer is (screen coordinates).
  const placeTool = (t: Exclude<Tool, null>, clientX: number, clientY: number) => {
    const el = sheet.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const x = (clientX - r.left) / scale;
    const y = (clientY - r.top) / scale;
    let item: Placed;
    if (t === "text" || t === "date") {
      item = { id: nextId++, page: pageNo, kind: "text", x, y: y - 8, ...textSize(t === "date" ? today() : "", 12), text: t === "date" ? today() : "", fontSize: 12 };
    } else if (t === "check" || t === "cross") {
      item = { id: nextId++, page: pageNo, kind: t, x: x - 7, y: y - 7, w: 14, h: 14 };
    } else {
      const w = 150;
      const h = (w * t.sig.h) / t.sig.w;
      item = { id: nextId++, page: pageNo, kind: "image", x: x - w / 2, y: y - h / 2, w, h, dataUrl: t.sig.dataUrl };
    }
    fresh.current = item.id;
    setPlaced((p) => [...p, inside(item)]);
  };

  const placeAt = (e: React.MouseEvent) => {
    if (!tool || (e.target as HTMLElement).closest(".placed, .field-input")) return;
    placeTool(tool, e.clientX, e.clientY);
    setTool(null);
  };

  // Drag a tool or signature from the toolbar onto the page. Pointer events, not
  // HTML drag and drop: the app window takes those for files dropped from outside.
  // A press without moving stays a normal click (pick the tool, then click the page).
  const dragTool = (t: Exclude<Tool, null>, e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const start = { x: e.clientX, y: e.clientY };
    dragged.current = false;
    const onMove = (ev: PointerEvent) => {
      if (!dragged.current && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) < 5) return;
      dragged.current = true;
      setGhost({ tool: t, x: ev.clientX, y: ev.clientY });
    };
    const onUp = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      setGhost(null);
      if (!dragged.current) return;
      const r = sheet.current?.getBoundingClientRect();
      if (ev.type === "pointerup" && r && ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom) {
        placeTool(t, ev.clientX, ev.clientY);
        setTool(null);
      }
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };
  // The click that ends a drag must not also pick the tool.
  const pick = (t: Tool) => {
    if (dragged.current) {
      dragged.current = false;
      return;
    }
    setTool(t);
  };

  const update = (id: number, patch: Partial<Placed>) => setPlaced((p) => p.map((it) => (it.id === id ? inside({ ...it, ...patch }) : it)));
  const remove = (id: number) => setPlaced((p) => p.filter((it) => it.id !== id));

  // Drag to move, or resize from the corner handle.
  const drag = (it: Placed, mode: "move" | "resize", e: React.PointerEvent) => {
    if ((e.target as HTMLElement).tagName === "TEXTAREA" && mode === "move") return;
    e.preventDefault();
    e.stopPropagation();
    const el = (e.currentTarget as HTMLElement).closest<HTMLElement>(".placed");
    if (!el?.contains(document.activeElement)) el?.focus({ preventScroll: true });
    const start = { x: e.clientX, y: e.clientY, ox: it.x, oy: it.y, ow: it.w, oh: it.h, size: it.fontSize ?? 12 };
    const onMove = (ev: PointerEvent) => {
      const dx = (ev.clientX - start.x) / scale;
      const dy = (ev.clientY - start.y) / scale;
      if (mode === "move") update(it.id, { x: start.ox + dx, y: start.oy + dy });
      else {
        const w = Math.max(8, Math.min((view?.w ?? Infinity) - start.ox, start.ow + dx));
        // Everything keeps its shape; for text that means larger or smaller letters.
        if (it.kind === "text") {
          const fontSize = Math.max(6, Math.min(96, Math.round((start.size * w * 2) / start.ow) / 2));
          update(it.id, { fontSize, ...textSize(it.text ?? "", fontSize) });
        } else update(it.id, { w, h: (w * start.oh) / start.ow });
      }
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  const applyNow = async () => {
    try {
      if (await apply()) toast("Done. Save it with Save as… (top right) when you're happy with it.");
    } catch (e) {
      toastError(e);
    }
  };
  const itemKey = (p: Placed, e: React.KeyboardEvent) => {
    if (e.target !== e.currentTarget) return;
    const step = e.shiftKey ? 10 : 1;
    const by: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    const m = by[e.key];
    if (m) update(p.id, { x: p.x + m[0], y: p.y + m[1] });
    else if (e.key === "Delete" || e.key === "Backspace") remove(p.id);
    else return;
    e.preventDefault();
  };
  const askDelete = async (s: Signature) => {
    try {
      const { ask } = await import("@tauri-apps/plugin-dialog");
      if (await ask("Delete this saved signature? Documents you already signed keep theirs.", { title: "Delete signature", kind: "warning", okLabel: "Delete", cancelLabel: "Keep it" })) {
        deleteSignature(s.id);
        if (sigActive(s)) setTool(null);
      }
    } catch (e) {
      toastError(e);
    }
  };

  const pageFields = fields.flatMap((f) => f.widgets.filter((w) => w.page === pageNo - 1).map((w) => ({ f, w })));
  const toolIs = (t: string) => tool === t;
  const sigActive = (s: Signature) => typeof tool === "object" && tool !== null && tool.sig.id === s.id;

  return (
    <div className="page wide sign-page">
      <PageHeader
        title="Fill & Sign"
        subtitle={fields.length ? `${doc.name} · this PDF has ${plural(fields.length, "form field")}` : doc.name}
      >
        <button className="primary" disabled={busy || (!waiting && !flatten)} onClick={() => void applyNow()}>
          {busy ? "Applying…" : "Apply to document"}
        </button>
      </PageHeader>

      <div className="sign-toolbar">
        <div className="segmented">
          <button className={toolIs("text") ? "active" : ""} aria-pressed={toolIs("text")} onPointerDown={(e) => dragTool("text", e)} onClick={() => pick(toolIs("text") ? null : "text")}>
            Text
          </button>
          <button className={toolIs("date") ? "active" : ""} aria-pressed={toolIs("date")} onPointerDown={(e) => dragTool("date", e)} onClick={() => pick(toolIs("date") ? null : "date")}>
            Date
          </button>
          <button className={toolIs("check") ? "active" : ""} aria-pressed={toolIs("check")} onPointerDown={(e) => dragTool("check", e)} onClick={() => pick(toolIs("check") ? null : "check")} aria-label="Check mark">
            ✓
          </button>
          <button className={toolIs("cross") ? "active" : ""} aria-pressed={toolIs("cross")} onPointerDown={(e) => dragTool("cross", e)} onClick={() => pick(toolIs("cross") ? null : "cross")} aria-label="Cross">
            ✕
          </button>
        </div>
        <div className="sig-strip">
          {sigs.map((s) => (
            <span key={s.id} className={sigActive(s) ? "sig-chip active" : "sig-chip"}>
              <button title="Drag onto the page, or click it and then click the page" onPointerDown={(e) => dragTool({ sig: s }, e)} onClick={() => pick({ sig: s })}>
                <img src={s.dataUrl} alt="Saved signature" />
              </button>
              <button className="sig-del" title="Delete this signature" aria-label="Delete this signature" onClick={() => void askDelete(s)}>
                <CloseIcon size={10} />
              </button>
            </span>
          ))}
          <button onClick={() => setPad(true)}>{sigs.length ? "New signature…" : "Create signature…"}</button>
          <button
            title="Your handwritten signature plus a digital signature from your digital ID, which proves the PDF wasn't changed afterwards. Draw the box on the page, then pick the ID."
            onClick={() => (go("view"), setOwnTool("digisign"))}
          >
            Sign with my ID…
          </button>
        </div>
        {fields.length > 0 && (
          <label className="check-row inline">
            <input type="checkbox" checked={flatten} onChange={(e) => setFlatten(e.target.checked)} />
            <span>Lock the form after filling</span>
          </label>
        )}
        <div className="sign-nav">
          <button className="icon" disabled={pageNo <= 1} onClick={() => setPageNo(pageNo - 1)} title="Previous page" aria-label="Previous page">
            <ChevronLeftIcon size={16} />
          </button>
          <span className="small">
            Page {pageNo} of {doc.pages}
          </span>
          <button className="icon" disabled={pageNo >= doc.pages} onClick={() => setPageNo(pageNo + 1)} title="Next page" aria-label="Next page">
            <ChevronRightIcon size={16} />
          </button>
        </div>
      </div>
      <p className="muted small">
        {tool
          ? "Now click on the page where it goes (Esc to stop)."
          : "Drag Text, Date, a mark or your signature onto the page, or click one and then click the page. Drag to move, use the corner to resize, Delete to remove."}
      </p>

      <div className="sign-area" ref={area}>
        <div
          ref={sheet}
          className={tool || ghost ? "sign-sheet placing" : "sign-sheet"}
          style={view ? { width: view.w * scale, height: view.h * scale } : undefined}
          onClick={placeAt}
        >
          <canvas ref={canvas} />
          {view &&
            pageFields.map(({ f, w }, i) => (
              <FieldInput
                key={`${f.name}-${i}`}
                field={f}
                widget={w}
                value={edits[f.name] ?? f.value}
                scale={scale}
                pdf={doc.pdf}
                pageNo={pageNo}
                onChange={(v) => setEdits((cur) => ({ ...cur, [f.name]: v }))}
              />
            ))}
          {placed
            .filter((p) => p.page === pageNo)
            .map((p) => (
              <div
                key={p.id}
                className={`placed placed-${p.kind}`}
                style={{ left: p.x * scale, top: p.y * scale, width: p.w * scale, height: p.h * scale, fontSize: p.h * scale }}
                tabIndex={0}
                role="group"
                aria-label={p.kind === "image" ? "Signature" : p.kind === "text" ? "Text" : p.kind === "check" ? "Check mark" : "Cross"}
                ref={(el) => {
                  if (!el || fresh.current !== p.id) return;
                  fresh.current = 0;
                  (el.querySelector("textarea") ?? el).focus({ preventScroll: true });
                }}
                onKeyDown={(e) => itemKey(p, e)}
                onPointerDown={(e) => drag(p, "move", e)}
              >
                {p.kind === "text" && (
                  <textarea
                    aria-label="Text"
                    wrap="off"
                    value={p.text}
                    placeholder="Type here"
                    style={{ fontSize: (p.fontSize ?? 12) * scale }}
                    onChange={(e) => update(p.id, { text: e.target.value, ...textSize(e.target.value, p.fontSize ?? 12) })}
                    onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), e.currentTarget.blur())}
                    onBlur={() => {
                      // Left empty: nothing to keep (unless only the window lost focus).
                      if (!(p.text ?? "").trim() && document.hasFocus()) remove(p.id);
                    }}
                  />
                )}
                {p.kind === "image" && <img src={p.dataUrl} alt="" draggable={false} />}
                {p.kind === "check" && <span className="mark">✓</span>}
                {p.kind === "cross" && <span className="mark">✕</span>}
                <button
                  className="placed-del"
                  title="Remove"
                  aria-label="Remove"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => remove(p.id)}
                >
                  <CloseIcon size={10} />
                </button>
                <span className="placed-resize" onPointerDown={(e) => drag(p, "resize", e)} />
              </div>
            ))}
        </div>
      </div>

      {ghost && (
        <div className="sign-ghost" style={{ left: ghost.x, top: ghost.y }} aria-hidden="true">
          {typeof ghost.tool === "object" ? (
            <img src={ghost.tool.sig.dataUrl} alt="" style={{ width: 150 * scale }} />
          ) : ghost.tool === "check" ? (
            "✓"
          ) : ghost.tool === "cross" ? (
            "✕"
          ) : ghost.tool === "date" ? (
            today()
          ) : (
            "Text"
          )}
        </div>
      )}

      {pad && (
        <SignaturePad
          onCancel={() => setPad(false)}
          onDone={(s) => {
            setPad(false);
            setTool({ sig: s });
          }}
        />
      )}
    </div>
  );
}

/** A form field drawn as a real input on top of the page. */
function FieldInput({
  field,
  widget,
  value,
  scale,
  pdf,
  pageNo,
  onChange,
}: {
  field: FormField;
  widget: FormField["widgets"][number];
  value: string;
  scale: number;
  pdf: PDFDocumentProxy;
  pageNo: number;
  onChange: (v: string) => void;
}) {
  const [box, setBox] = useState<{ left: number; top: number; width: number; height: number } | null>(null);
  useEffect(() => {
    let live = true;
    pdf
      .getPage(pageNo)
      .then((page) => {
        const v = page.getViewport({ scale });
        const [x, y, w, h] = widget.rect;
        const [x1, y1] = v.convertToViewportPoint(x, y);
        const [x2, y2] = v.convertToViewportPoint(x + w, y + h);
        if (live) setBox({ left: Math.min(x1, x2), top: Math.min(y1, y2), width: Math.abs(x2 - x1), height: Math.abs(y2 - y1) });
      })
      .catch(() => {
        // Page gone (document replaced): nothing to draw.
      });
    return () => {
      live = false;
    };
  }, [pdf, pageNo, scale, widget]);
  if (!box) return null;
  const style = { ...box, fontSize: Math.max(9, Math.min(14, box.height * 0.62)) };
  const ro = field.readOnly;
  if (field.kind === "checkbox") {
    return (
      <input
        type="checkbox"
        className="field-input field-check"
        style={box}
        disabled={ro}
        checked={value === "true"}
        onChange={(e) => onChange(String(e.target.checked))}
        aria-label={field.name}
      />
    );
  }
  if (field.kind === "radio") {
    return (
      <input
        type="radio"
        className="field-input field-radio"
        style={box}
        disabled={ro}
        checked={value === widget.option}
        onChange={() => onChange(widget.option ?? "")}
        aria-label={`${field.name}: ${widget.option ?? ""}`}
      />
    );
  }
  if (field.kind === "list") {
    return (
      <select
        className="field-input"
        style={style}
        disabled={ro}
        multiple={field.multiple}
        size={Math.max(2, field.options.length)}
        value={field.multiple ? value.split("\n").filter(Boolean) : value}
        onChange={(e) => onChange(Array.from(e.target.selectedOptions, (o) => o.value).join("\n"))}
        aria-label={field.name}
      >
        {field.options.map((o) => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
      </select>
    );
  }
  if (field.kind === "dropdown") {
    return (
      <select className="field-input" style={style} disabled={ro} value={value} onChange={(e) => onChange(e.target.value)} aria-label={field.name}>
        <option value="" />
        {value && !field.options.includes(value) && <option value={value}>{value}</option>}
        {field.options.map((o) => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
      </select>
    );
  }
  return field.multiline ? (
    <textarea className="field-input" style={style} disabled={ro} maxLength={field.maxLength} value={value} onChange={(e) => onChange(e.target.value)} aria-label={field.name} />
  ) : (
    <input className="field-input" style={style} disabled={ro} maxLength={field.maxLength} value={value} onChange={(e) => onChange(e.target.value)} aria-label={field.name} />
  );
}

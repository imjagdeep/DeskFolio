// The ribbon under the tabs, Acrobat/Office style: tool tabs (View, Comment,
// Pages, Fill & Sign, Convert), each a row of labelled buttons in groups.
// Save and Undo stay at the right end whatever the tab.

import { useState } from "react";
import {
  ActualSizeIcon,
  ImageEditIcon,
  LinkIcon,
  TextEditIcon,
  EraserIcon,
  LockIcon,
  RedactIcon,
  BlankPageIcon,
  CropIcon,
  HeaderFooterIcon,
  InfoIcon,
  WatermarkIcon,
  ArrowIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CompareIcon,
  CompressIcon,
  ConvertIcon,
  CursorIcon,
  EllipseIcon,
  ExtractIcon,
  FullScreenIcon,
  HighlightIcon,
  IdCardIcon,
  ImageIcon,
  LineIcon,
  MergeIcon,
  MoonIcon,
  NoteIcon,
  OcrIcon,
  OrganizeIcon,
  PanelLeftIcon,
  PrintIcon,
  PenIcon,
  RectIcon,
  RedoIcon,
  RotateIcon,
  RotateLeftIcon,
  SaveIcon,
  ScrollIcon,
  SearchIcon,
  SendIcon,
  InboxIcon,
  SignIcon,
  SinglePageIcon,
  SplitIcon,
  StampIcon,
  StrikeIcon,
  TextBoxIcon,
  TrashIcon,
  TwoPagesIcon,
  UnderlineIcon,
  UndoIcon,
  type IconType,
} from "../components/Icons";
import { applyEdit, canUndo, currentDoc, flushPending, saveAs, saveOver, undo, useDoc } from "../lib/doc";
import { insertBlank } from "../lib/pdf/pagetools";
import { toastError } from "../lib/store";
import { STAMPS } from "../lib/pdf/markup";
import { accelText } from "../shell/menu";
import { toggleFullscreen, toggleSidebar, useCompactSidebar } from "../shell/shell";
import { clearOwnTool, HEX_RGB, RGB_HEX, setMarkup, setOwnTool, useMarkup, type OwnTool } from "./markup";
import type { Page } from "./pages";
import { focusSearch, setPanel, usePanel } from "./panels";
import { printDocument } from "./print";
import { go, usePage } from "./route";
import {
  commitMarks,
  EDIT,
  editAction,
  HIGHLIGHT_COLORS,
  lastPage,
  PARAM,
  rotateView,
  SCROLL,
  setDark,
  setEditMode,
  setEditorParam,
  setScale,
  setScroll,
  setSpread,
  SPREAD,
  useView,
} from "./viewer";

interface Btn {
  id: string;
  label: string;
  Icon: IconType;
  run: () => void;
  big?: boolean;
  on?: boolean;
  off?: boolean;
  /** Works on the open document: from a tool page, a click goes back to it first. */
  needsView?: boolean;
  tip?: string;
}
interface Group {
  label: string;
  items: Btn[];
  /** Controls that aren't buttons (colours, sizes). */
  extra?: React.ReactNode;
}
type RibbonTab = "view" | "comment" | "edit" | "pages" | "protect" | "sign" | "convert";
const TABS: { id: RibbonTab; label: string }[] = [
  { id: "view", label: "View" },
  { id: "comment", label: "Comment" },
  { id: "edit", label: "Edit" },
  { id: "pages", label: "Pages" },
  { id: "protect", label: "Protect" },
  { id: "sign", label: "Fill & Sign" },
  { id: "convert", label: "Convert" },
];

/** Which ribbon tab belongs to a tool page (so the right one is shown). */
const TAB_OF: Partial<Record<Page, RibbonTab>> = {
  organize: "pages",
  watermark: "pages",
  headerfooter: "pages",
  crop: "pages",
  properties: "pages",
  compare: "pages",
  protect: "protect",
  request: "sign",
  split: "pages",
  merge: "pages",
  compress: "pages",
  sign: "sign",
  convert: "convert",
  ocr: "convert",
};

/** Ink and text colours offered (highlights have their own palette). */
const PALETTE = ["#dc2626", "#ea580c", "#eab308", "#16a34a", "#2563eb", "#7c3aed", "#111111"];
const HIGHLIGHTS = HIGHLIGHT_COLORS.split(",").map((p) => {
  const [name, hex] = p.split("=");
  return { name, hex };
});
const WIDTHS = [1, 2, 3, 5, 8];
/** Tools whose marks have a line width (the Line option shows only for these and Draw). */
const LINE_TOOLS = new Set<string>(["square", "circle", "line", "arrow", "underline", "strikeout"]);
const TEXT_SIZES = [8, 10, 12, 14, 18, 24, 32];

/** Insert a blank page after the page on screen. Quick clicks each add one. */
let adding: Promise<void> = Promise.resolve();
function addBlank() {
  adding = adding.then(async () => {
    try {
      await flushPending();
      const d = currentDoc();
      if (!d) return;
      const at = Math.min(d.pages, lastPage(d.id));
      await applyEdit(await insertBlank(d.bytes, at, 1, { password: d.password }), `Blank page after page ${at}`, d);
    } catch (e) {
      toastError(e);
    }
  });
}

export function Ribbon() {
  const doc = useDoc();
  const page = usePage();
  const view = useView();
  const panel = usePanel();
  const markup = useMarkup();
  const [chosen, setChosen] = useState<RibbonTab>("view");
  // Icons only by default; Ctrl+B or the button at the bottom shows names (remembered).
  const compact = useCompactSidebar();
  const [lastPage, setLastPage] = useState(page);
  const [hl, setHl] = useState(HIGHLIGHTS[0].hex);
  const [textSize, setTextSize] = useState(12);
  // Opening a tool from elsewhere (menu, Home) shows its ribbon tab.
  if (page !== lastPage) {
    setLastPage(page);
    const t = TAB_OF[page];
    if (t && t !== chosen) setChosen(t);
  }
  const reading = page === "view";
  const tool = (p: Page) => () => go(page === p ? "view" : p);

  // pdf.js tools: switch ours off, then hand it the current colour/size.
  const pdfTool = (mode: number) => () => {
    clearOwnTool();
    const turningOn = view.mode !== mode;
    setEditMode(mode);
    if (!turningOn) return;
    window.setTimeout(() => {
      const hex = RGB_HEX(markup.color);
      if (mode === EDIT.highlight) setEditorParam(PARAM.HIGHLIGHT_COLOR, hl);
      if (mode === EDIT.draw) {
        setEditorParam(PARAM.INK_COLOR, hex);
        setEditorParam(PARAM.INK_THICKNESS, markup.width);
      }
      if (mode === EDIT.text) {
        setEditorParam(PARAM.FREETEXT_COLOR, hex);
        setEditorParam(PARAM.FREETEXT_SIZE, textSize);
      }
    }, 60);
  };
  const ownTool = (t: OwnTool) => () => setOwnTool(t);
  const isOwn = (t: OwnTool) => markup.tool === t;
  const pdfOn = (mode: number) => view.mode === mode && !markup.tool;

  // A colour pick goes to whichever tool is active (and the selected mark).
  const pickColor = (hex: string) => {
    setMarkup({ color: HEX_RGB(hex) });
    if (view.mode === EDIT.draw) setEditorParam(PARAM.INK_COLOR, hex);
    if (view.mode === EDIT.text) setEditorParam(PARAM.FREETEXT_COLOR, hex);
  };
  const pickWidth = (w: number) => {
    setMarkup({ width: w });
    if (view.mode === EDIT.draw) setEditorParam(PARAM.INK_THICKNESS, w);
  };

  const styleControls = (() => {
    if (view.mode === EDIT.highlight && !markup.tool) {
      return (
        <div className="swatches" role="radiogroup" aria-label="Highlight colour">
          {HIGHLIGHTS.map((h) => (
            <button
              key={h.hex}
              role="radio"
              aria-checked={hl === h.hex}
              aria-label={h.name}
              title={h.name}
              className={hl === h.hex ? "swatch on" : "swatch"}
              style={{ background: h.hex }}
              onClick={() => {
                setHl(h.hex);
                setEditorParam(PARAM.HIGHLIGHT_COLOR, h.hex);
              }}
            />
          ))}
        </div>
      );
    }
    const current = RGB_HEX(markup.color);
    return (
      <div className="style-controls">
        <div className="swatches" role="radiogroup" aria-label="Colour">
          {PALETTE.map((hex) => (
            <button key={hex} role="radio" aria-checked={current === hex} aria-label={hex} className={current === hex ? "swatch on" : "swatch"} style={{ background: hex }} onClick={() => pickColor(hex)} />
          ))}
          <label className="swatch custom" title="Other colour">
            <input type="color" value={current} aria-label="Other colour" onChange={(e) => pickColor(e.target.value)} />
          </label>
        </div>
        {view.mode === EDIT.text && !markup.tool ? (
          <label className="style-field">
            Size
            <select
              value={textSize}
              onChange={(e) => {
                const v = Number(e.target.value);
                setTextSize(v);
                setEditorParam(PARAM.FREETEXT_SIZE, v);
              }}
            >
              {TEXT_SIZES.map((s) => (
                <option key={s} value={s}>
                  {s} pt
                </option>
              ))}
            </select>
          </label>
        ) : LINE_TOOLS.has(markup.tool ?? "") || view.mode === EDIT.draw ? (
          <label className="style-field">
            Line
            <select value={markup.width} onChange={(e) => pickWidth(Number(e.target.value))}>
              {WIDTHS.map((w) => (
                <option key={w} value={w}>
                  {w} pt
                </option>
              ))}
            </select>
          </label>
        ) : null}
      </div>
    );
  })();

  const groups: Record<RibbonTab, Group[]> = {
    view: [
      // Page number, previous/next, zoom and fit are on the right-hand rail.
      {
        label: "Zoom",
        items: [
          { id: "actual", label: "Actual size", Icon: ActualSizeIcon, run: () => setScale("page-actual"), on: view.preset === "page-actual", needsView: true, tip: `Actual size (${accelText("Mod+1")})` },
        ],
      },
      {
        label: "Layout",
        items: [
          {
            id: "single",
            label: "Single page",
            Icon: SinglePageIcon,
            run: () => (setSpread(SPREAD.none), setScroll(SCROLL.vertical)),
            on: view.spread === SPREAD.none && view.scroll === SCROLL.vertical,
            needsView: true,
          },
          {
            id: "two",
            label: "Two pages",
            Icon: TwoPagesIcon,
            run: () => (setSpread(SPREAD.odd), setScroll(SCROLL.vertical)),
            on: view.spread !== SPREAD.none,
            needsView: true,
          },
          {
            id: "page-by-page",
            label: "Page by page",
            Icon: ScrollIcon,
            run: () => setScroll(view.scroll === SCROLL.page ? SCROLL.vertical : SCROLL.page),
            on: view.scroll === SCROLL.page,
            needsView: true,
          },
          { id: "rot-left", label: "Rotate left", Icon: RotateLeftIcon, run: () => rotateView(-1), needsView: true, tip: "Turn the view (the file is not changed)" },
          { id: "rot-right", label: "Rotate right", Icon: RotateIcon, run: () => rotateView(1), needsView: true, tip: "Turn the view (the file is not changed)" },
        ],
      },
      {
        label: "Show",
        items: [
          { id: "panel", label: "Side panel", Icon: PanelLeftIcon, run: () => setPanel(panel ? null : "pages"), on: panel !== null, needsView: true, tip: "Pages, bookmarks, comments and search (F4)" },
          { id: "find", label: "Find", Icon: SearchIcon, run: () => setPanel("search"), on: panel === "search", needsView: true, tip: `Find text (${accelText("Mod+F")})` },
          { id: "dark", label: "Reading mode", Icon: MoonIcon, run: () => setDark(!view.dark), on: view.dark, needsView: true, tip: "Light text on dark pages, easier at night" },
          { id: "full", label: "Full screen", Icon: FullScreenIcon, run: () => void toggleFullscreen(), tip: "Full screen (F11)" },
          { id: "print", label: "Print", Icon: PrintIcon, run: () => { if (doc) void printDocument(doc).catch(toastError); }, tip: `Print (${accelText("Mod+P")})` },
        ],
      },
    ],
    comment: [
      {
        label: "Mark up",
        items: [
          { id: "select", label: "Select", Icon: CursorIcon, run: () => (clearOwnTool(), setEditMode(EDIT.none)), on: view.mode === EDIT.none && !markup.tool, needsView: true, tip: "Read and select text; click a mark to change it" },
          { id: "highlight", label: "Highlight", Icon: HighlightIcon, run: pdfTool(EDIT.highlight), on: pdfOn(EDIT.highlight), needsView: true, tip: "Select text to highlight it, or drag anywhere" },
          { id: "underline", label: "Underline", Icon: UnderlineIcon, run: ownTool("underline"), on: isOwn("underline"), needsView: true, tip: "Select text to underline it" },
          { id: "strike", label: "Strike out", Icon: StrikeIcon, run: ownTool("strikeout"), on: isOwn("strikeout"), needsView: true, tip: "Select text to cross it out" },
        ],
      },
      {
        label: "Add",
        items: [
          { id: "note", label: "Sticky note", Icon: NoteIcon, run: ownTool("note"), on: isOwn("note"), needsView: true, tip: "Click where the note goes" },
          { id: "textbox", label: "Text box", Icon: TextBoxIcon, run: pdfTool(EDIT.text), on: pdfOn(EDIT.text), needsView: true, tip: "Click and type" },
          { id: "draw", label: "Draw", Icon: PenIcon, run: pdfTool(EDIT.draw), on: pdfOn(EDIT.draw), needsView: true, tip: "Draw freehand" },
          { id: "image", label: "Image", Icon: ImageIcon, run: pdfTool(EDIT.image), on: pdfOn(EDIT.image), needsView: true, tip: "Add a picture to the page" },
        ],
      },
      {
        label: "Shapes",
        items: [
          { id: "rect", label: "Rectangle", Icon: RectIcon, run: ownTool("square"), on: isOwn("square"), needsView: true },
          { id: "ellipse", label: "Ellipse", Icon: EllipseIcon, run: ownTool("circle"), on: isOwn("circle"), needsView: true },
          { id: "line", label: "Line", Icon: LineIcon, run: ownTool("line"), on: isOwn("line"), needsView: true },
          { id: "arrow", label: "Arrow", Icon: ArrowIcon, run: ownTool("arrow"), on: isOwn("arrow"), needsView: true },
        ],
      },
      {
        label: "Stamp",
        items: [{ id: "stamp", label: "Stamp", Icon: StampIcon, run: ownTool("stamp"), on: isOwn("stamp"), needsView: true, tip: "Choose a stamp, then click the page" }],
        extra: (
          <div className="style-controls stamp-controls">
            <select aria-label="Stamp" value={markup.stamp} onChange={(e) => {
                setMarkup({ stamp: Number(e.target.value) });
                if (markup.tool !== "stamp") setOwnTool("stamp");
              }}>
              {STAMPS.map((s, i) => (
                <option key={s.label} value={i}>
                  {s.label}
                </option>
              ))}
            </select>
            <label className="style-field">
              <input type="checkbox" checked={markup.stampDate} onChange={(e) => setMarkup({ stampDate: e.target.checked })} /> Date
            </label>
          </div>
        ),
      },
      { label: "Style", items: [], extra: styleControls },
      {
        label: "Marks",
        items: [
          { id: "mark-undo", label: "Undo", Icon: UndoIcon, run: () => editAction("undo"), off: !reading || !view.marks.canUndo, tip: `Undo the last mark (${accelText("Mod+Z")})` },
          { id: "mark-redo", label: "Redo", Icon: RedoIcon, run: () => editAction("redo"), off: !reading || !view.marks.canRedo, tip: `Redo (${accelText("Mod+Y")})` },
          { id: "mark-delete", label: "Delete", Icon: TrashIcon, run: () => editAction("delete"), off: !reading || !view.marks.selected, tip: "Delete the selected mark (Delete)" },
          {
            id: "mark-done",
            label: "Done",
            Icon: CheckIcon,
            run: () => void commitMarks().then(() => (clearOwnTool(), setEditMode(EDIT.none))),
            off: !reading || (!view.pendingMarks && view.mode === EDIT.none && !markup.tool),
            tip: "Put the marks into the document (they can still be undone)",
          },
        ],
      },
    ],
    edit: [
      {
        label: "Text",
        items: [
          { id: "edit-text", label: "Edit text", Icon: TextEditIcon, run: ownTool("edittext"), on: isOwn("edittext"), needsView: true, big: true, tip: "Click a line to change its words" },
          { id: "add-text", label: "Add text", Icon: TextBoxIcon, run: pdfTool(EDIT.text), on: pdfOn(EDIT.text), needsView: true, tip: "Click anywhere and type" },
        ],
      },
      {
        label: "Images",
        items: [
          { id: "edit-image", label: "Edit images", Icon: ImageEditIcon, run: ownTool("editimage"), on: isOwn("editimage"), needsView: true, big: true, tip: "Click an image to move, resize, replace or delete it" },
          { id: "add-image", label: "Add image", Icon: ImageIcon, run: pdfTool(EDIT.image), on: pdfOn(EDIT.image), needsView: true, tip: "Put a picture on the page" },
        ],
      },
      {
        label: "Links",
        items: [{ id: "link", label: "Link", Icon: LinkIcon, run: ownTool("link"), on: isOwn("link"), needsView: true, big: true, tip: "Drag an area to link it; click a link to remove it" }],
      },
      { label: "Style", items: [], extra: markup.tool === null && view.mode === EDIT.text ? styleControls : null },
    ],
    pages: [
      {
        label: "Arrange",
        items: [
          { id: "organize", label: "Organize pages", Icon: OrganizeIcon, run: tool("organize"), big: true, on: page === "organize", tip: "Reorder, rotate, delete, insert and extract pages" },
          { id: "blank", label: "Blank page", Icon: BlankPageIcon, run: addBlank, needsView: true, tip: "Insert a blank page after this one" },
          { id: "extract", label: "Extract pages", Icon: ExtractIcon, run: () => go("organize"), tip: "Select pages in Organize, then Extract" },
        ],
      },
      {
        label: "Page marks",
        items: [
          { id: "watermark", label: "Watermark", Icon: WatermarkIcon, run: tool("watermark"), on: page === "watermark", tip: "DRAFT, CONFIDENTIAL or a picture across pages" },
          { id: "headerfooter", label: "Header & footer", Icon: HeaderFooterIcon, run: tool("headerfooter"), on: page === "headerfooter", tip: "Page numbers, dates, Bates numbers" },
          { id: "crop", label: "Crop", Icon: CropIcon, run: tool("crop"), on: page === "crop", tip: "Trim page edges" },
        ],
      },
      {
        label: "Document",
        items: [
          { id: "properties", label: "Properties", Icon: InfoIcon, run: tool("properties"), on: page === "properties", tip: "Title, author, keywords" },
          { id: "compare", label: "Compare", Icon: CompareIcon, run: tool("compare"), on: page === "compare", tip: "What changed between two versions" },
        ],
      },
      {
        label: "Files",
        items: [
          { id: "split", label: "Split", Icon: SplitIcon, run: tool("split"), big: true, on: page === "split", tip: "Split into several PDFs" },
          { id: "merge", label: "Merge", Icon: MergeIcon, run: tool("merge"), big: true, on: page === "merge", tip: "Join this PDF with others" },
          { id: "compress", label: "Compress", Icon: CompressIcon, run: tool("compress"), big: true, on: page === "compress", tip: "Make the file smaller" },
        ],
      },
    ],
    protect: [
      {
        label: "Redact",
        items: [
          { id: "redact-mark", label: "Mark area", Icon: RedactIcon, run: () => (setOwnTool("redact"), setPanel("redact")), on: isOwn("redact"), needsView: true, tip: "Drag over what must go" },
          { id: "redact-find", label: "Find & redact", Icon: SearchIcon, run: () => setPanel("redact"), on: panel === "redact", needsView: true, tip: "Words, emails, phone and card numbers" },
        ],
      },
      {
        label: "Security",
        items: [
          { id: "protect", label: "Password & permissions", Icon: LockIcon, run: tool("protect"), big: true, on: page === "protect", tip: "Ask for a password to open; limit printing, copying, editing" },
          { id: "clean", label: "Remove hidden info", Icon: EraserIcon, run: tool("protect"), tip: "Metadata, attached files, scripts, comments" },
        ],
      },
    ],
    sign: [
      {
        label: "Fill & Sign",
        items: [{ id: "sign", label: "Fill & Sign", Icon: SignIcon, run: tool("sign"), big: true, on: page === "sign", tip: "Fill in forms, add text, dates, ticks and your signature" }],
      },
      {
        label: "Send for signature",
        items: [
          { id: "request", label: "Request signatures", Icon: SendIcon, run: tool("request"), big: true, on: page === "request", tip: "Send this PDF to people to sign in their browser" },
          { id: "agreements", label: "Agreements", Icon: InboxIcon, run: () => go("agreements"), tip: "Documents you sent: who signed, the signed copies" },
        ],
      },
      {
        label: "Digital signature",
        items: [
          {
            id: "digisign",
            label: "Sign with digital ID",
            Icon: LockIcon,
            run: () => (go("view"), setOwnTool("digisign")),
            on: isOwn("digisign"),
            big: true,
            tip: "Draw the signature box, then sign with your certificate (proves the PDF wasn't changed)",
          },
          { id: "sig-panel", label: "Check signatures", Icon: CheckIcon, run: () => (go("view"), setPanel("signatures")), tip: "See who signed and whether anything changed since" },
          { id: "ids", label: "Digital IDs", Icon: IdCardIcon, run: () => go("digitalids"), tip: "Create, import or back up the IDs you sign with" },
        ],
      },
    ],
    convert: [
      {
        label: "Export",
        items: [{ id: "convert", label: "Convert", Icon: ConvertIcon, run: tool("convert"), big: true, on: page === "convert", tip: "To Word, Excel, text or images; Office files and images to PDF" }],
      },
      {
        label: "Scans",
        items: [{ id: "ocr", label: "Recognise text", Icon: OcrIcon, run: tool("ocr"), big: true, on: page === "ocr", tip: "OCR: make scanned pages searchable" }],
      },
    ],
  };

  if (!doc) return null;
  // Option controls (colours, sizes, stamps) show above the page only while a
  // tool that uses them is active.
  const drawing = markup.tool !== null || view.mode !== EDIT.none;
  const options = groups[chosen].filter((g) => g.extra && (g.label === "Stamp" ? markup.tool === "stamp" : drawing));
  return (
    <>
      <div className="modebar">
        <div className="mode-tabs" role="tablist" aria-label="Tools">
          {TABS.map((t) => (
            <button
              key={t.id}
              role="tab"
              aria-selected={chosen === t.id}
              className={chosen === t.id ? "mode-tab active" : "mode-tab"}
              onClick={(e) => {
                setChosen(t.id);
                // In a narrow window the last tabs can be half out of sight.
                e.currentTarget.scrollIntoView({ block: "nearest", inline: "nearest" });
                // View is the document itself: leave the tool that covers it.
                if (t.id === "view") go("view");
              }}
            >
              {t.label}
            </button>
          ))}
        </div>
        <div className="mode-end">
          {view.pendingMarks && <span className="pending-note" title="They go into the document when you save, switch tabs or leave this tool">Not added yet</span>}
          {doc.protection && (
            <span className="doc-flag" title={doc.protection.openPassword ? "Opens with a password (kept when you save)" : "Has permission limits (kept when you save)"}>
              <LockIcon size={12} /> {doc.protection.openPassword ? "Password" : "Limited"}
            </span>
          )}
          {doc.dirty && (
            <span className="doc-flag" title={doc.edits.slice(-5).join(" · ")}>
              <span className="status-dot" /> {doc.edits.length} change{doc.edits.length === 1 ? "" : "s"}
            </span>
          )}
          <button className="mode-quick" title={`Find in document (${accelText("Mod+F")})`} aria-label="Find" onClick={() => (go("view"), focusSearch())}>
            <SearchIcon size={16} />
          </button>
          <button className="mode-quick" title={`Undo (${accelText("Mod+Z")})`} aria-label="Undo" disabled={!canUndo()} onClick={() => void undo()}>
            <UndoIcon size={16} />
          </button>
          <button className="mode-quick" title={`Print (${accelText("Mod+P")})`} aria-label="Print" onClick={() => void printDocument(doc).catch(toastError)}>
            <PrintIcon size={16} />
          </button>
          {(doc.dirty || view.pendingMarks) && (
            <button className="mode-quick text" title={`Save over the original file (${accelText("Mod+Shift+S")})`} onClick={() => void saveOver()}>
              Save
            </button>
          )}
          <button className="mode-quick text primary" title={`Save as a new file (${accelText("Mod+S")})`} onClick={() => void saveAs()}>
            <SaveIcon size={14} /> Save as…
          </button>
        </div>
      </div>
      <aside className={compact ? "tool-strip" : "tool-strip wide"} role="toolbar" aria-orientation="vertical" aria-label={`${TABS.find((t) => t.id === chosen)?.label ?? ""} tools`}>
        {groups[chosen]
          .filter((g) => g.items.length)
          .map((g) => (
            <div className="strip-group" key={g.label} aria-label={g.label} role="group">
              {g.items.map((b) => (
                <button
                  key={b.id}
                  className={`strip-btn${b.on && (reading || !b.needsView) ? " on" : ""}`}
                  disabled={b.off}
                  title={b.tip ? `${b.label}: ${b.tip}` : b.label}
                  aria-label={b.label}
                  aria-pressed={b.on && (reading || !b.needsView)}
                  onClick={() => {
                    if (b.needsView && !reading) {
                      // Back to the document first, then the tool (it acts on the page you see).
                      go("view");
                      window.setTimeout(b.run, 0);
                    } else b.run();
                  }}
                >
                  <b.Icon size={19} />
                  {!compact && <span className="strip-label">{b.label}</span>}
                </button>
              ))}
            </div>
          ))}
        <span className="rail-grow" />
        <button
          className="strip-btn strip-toggle"
          title={`${compact ? "Show tool names" : "Icons only"} (${accelText("Mod+B")})`}
          aria-label={compact ? "Show tool names" : "Icons only"}
          aria-expanded={!compact}
          onClick={toggleSidebar}
        >
          {compact ? <ChevronRightIcon size={16} /> : <ChevronLeftIcon size={16} />}
          {!compact && <span className="strip-label">Icons only</span>}
        </button>
      </aside>
      {options.length > 0 && (
        <div className="tool-options" role="toolbar" aria-label="Tool options">
          {options.map((g) => (
            <div className="tool-options-group" key={g.label}>
              {g.extra}
            </div>
          ))}
        </div>
      )}
    </>
  );
}

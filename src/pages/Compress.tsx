import { useState } from "react";
import { Empty, PageHeader, useFileDrop } from "../components/Common";
import { CompressIcon } from "../components/Icons";
import { api } from "../lib/api";
import { applyEdit, bytesToSave, loadWithPassword, pickPdfs, saveBytes, useDoc } from "../lib/doc";
import { fileName, humanSize, siblingPath } from "../lib/format";
import { closePdf } from "../lib/pdfjs";
import { toast, toastError } from "../lib/store";
import { back } from "../workspace/route";

type Preset = "light" | "balanced" | "strong";
const PRESETS: { id: Preset; title: string; text: string }[] = [
  { id: "light", title: "Light", text: "Big images only, hardly any visible change." },
  { id: "balanced", title: "Balanced", text: "Good for email and sharing." },
  { id: "strong", title: "Strong", text: "Smallest file; fine for reading on screen." },
];

interface Source {
  path: string;
  name: string;
  bytes: Uint8Array;
  password?: string;
}

export function Compress() {
  const doc = useDoc();
  const [picked, setPicked] = useState<Source | null>(null);
  const src: Source | null =
    picked ?? (doc ? { path: doc.path, name: doc.name, bytes: doc.bytes, password: doc.password } : null);
  const [preset, setPreset] = useState<Preset>("balanced");
  const [busy, setBusy] = useState(false);
  const [made, setResult] = useState<{ bytes: Uint8Array; from: Uint8Array; before: number; preset: Preset } | null>(null);
  // Only while it still belongs to the PDF shown (Undo, or another one chosen).
  const result = made && src && made.from === src.bytes ? made : null;

  const use = async (path: string) => {
    try {
      const bytes = await api.readFile(path);
      const loaded = await loadWithPassword(bytes, fileName(path));
      if (!loaded) return;
      closePdf(loaded.pdf);
      setPicked({ path, name: fileName(path), bytes, password: loaded.password });
      setResult(null);
    } catch (e) {
      toastError(e);
    }
  };

  const pick = () => pickPdfs(false, "PDF to compress").then(([path]) => (path ? use(path) : undefined)).catch(toastError);
  const over = useFileDrop(["pdf"], ([path]) => !busy && void use(path));

  // The open document keeps its password in the smaller copy.
  const save = async (bytes: Uint8Array, path: string) => {
    try {
      await saveBytes(!picked && doc ? await bytesToSave({ ...doc, bytes }) : bytes, siblingPath(path, "compressed"));
    } catch (e) {
      toastError(e);
    }
  };
  const keep = async (bytes: Uint8Array) => {
    if (doc && (await applyEdit(bytes, `Compressed (${preset})`, doc))) {
      toast("This is the smaller version now. Undo takes it back.");
      back();
    }
  };

  const run = async () => {
    if (!src) return;
    setBusy(true);
    setResult(null);
    try {
      const out = await api.compressPdf(src.bytes, preset, src.password);
      setResult({ bytes: out, from: src.bytes, before: src.bytes.length, preset });
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };

  const saved = result ? result.before - result.bytes.length : 0;
  const pct = result && result.before ? Math.round((saved / result.before) * 100) : 0;

  return (
    <div className={over ? "page drop-over" : "page"}>
      <PageHeader title="Compress" subtitle="Make a PDF smaller. Text and drawings stay sharp; photos are re-saved at a lower size.">
        {src && <button disabled={busy} onClick={() => void pick()}>Choose another PDF…</button>}
      </PageHeader>

      {!src ? (
        <Empty Icon={CompressIcon} title="Choose the PDF to compress" text="Or drop it here.">
          <button className="primary" onClick={() => void pick()}>
            Choose a PDF…
          </button>
        </Empty>
      ) : (
        <>
          <div className="card">
            <div className="ellipsis">
              <strong>{src.name}</strong> <span className="muted">· {humanSize(src.bytes.length)}</span>
            </div>
          </div>
          <div className="preset-grid" role="radiogroup" aria-label="How much">
            {PRESETS.map((p) => (
              <button
                key={p.id}
                role="radio"
                aria-checked={preset === p.id}
                className={preset === p.id ? "preset active" : "preset"}
                onClick={() => {
                  setPreset(p.id);
                  setResult(null);
                }}
              >
                <strong>{p.title}</strong>
                <span className="muted small">{p.text}</span>
              </button>
            ))}
          </div>

          {result && (
            <div className={result.bytes.length < result.before ? "card result good" : "card result"}>
              {result.bytes.length < result.before ? (
                <>
                  <div className="result-big">
                    {humanSize(result.before)} → <strong>{humanSize(result.bytes.length)}</strong>
                  </div>
                  <div className="muted small">
                    {pct}% smaller ({humanSize(saved)} saved). Open the new file and check the pictures before you
                    send it.
                  </div>
                </>
              ) : (
                <div>
                  This PDF is already as small as this setting can make it. {result.preset !== "strong" && "Try Strong, or "}
                  it may be mostly text, which is already compact.
                </div>
              )}
            </div>
          )}

          <div className="action-bar">
            <span className="muted">The original file is not changed.{src.password ? " The smaller copy opens without a password." : ""}</span>
            <div className="page-actions">
              {result && result.bytes.length < result.before ? (
                <>
                  {!picked && doc && (
                    <button disabled={busy} onClick={() => void keep(result.bytes)}>
                      Keep editing the smaller one
                    </button>
                  )}
                  <button
                    className="primary"
                    disabled={busy}
                    onClick={() => void save(result.bytes, src.path)}
                  >
                    Save as…
                  </button>
                </>
              ) : (
                <button className="primary" disabled={busy} onClick={() => void run()}>
                  {busy ? "Compressing…" : "Compress"}
                </button>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

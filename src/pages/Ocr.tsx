import { useState, useSyncExternalStore } from "react";
import { Empty, PageHeader } from "../components/Common";
import { OcrIcon } from "../components/Icons";
import { OcrLanguages } from "../components/OcrLanguages";
import { applyEdit, openDialog, useDoc } from "../lib/doc";
import { plural } from "../lib/format";
import { ocrPdf } from "../lib/ocr";
import { createStore, toast, toastError } from "../lib/store";
import { accelText } from "../shell/menu";

/** Reading under way, by document id: it carries on while you look at something else. */
interface Job {
  status: string;
  pct: number;
  stop: AbortController;
}
const jobs = createStore<Record<number, Job>>({});
const setJob = (id: number, job: Job | null) => {
  const { [id]: _old, ...rest } = jobs.get();
  jobs.set(job ? { ...rest, [id]: job } : rest);
};

export function Ocr() {
  const doc = useDoc();
  const [onlyWithoutText, setOnlyWithoutText] = useState(true);
  const all = useSyncExternalStore(jobs.subscribe, jobs.get);

  if (!doc) {
    return (
      <div className="page">
      <PageHeader
        title="Recognise text"
        subtitle="Read the text in scanned pages so you can search, select and copy it. The pages look exactly the same."
      />
        <Empty Icon={OcrIcon} title="No PDF open" text="Open a scanned PDF to make its text searchable and copyable.">
          <button className="primary" onClick={() => void openDialog()}>
            Open a PDF…
          </button>
        </Empty>
      </div>
    );
  }

  const job = all[doc.id];
  const busy = !!job;
  const { status, pct } = job ?? { status: "", pct: 0 };

  const run = async () => {
    const stop = new AbortController();
    setJob(doc.id, { status: "Checking which pages need reading…", pct: 0, stop });
    try {
      const r = await ocrPdf(doc.pdf, doc.bytes, {
        password: doc.password,
        signal: stop.signal,
        onlyWithoutText,
        onProgress: (page, total, stage) => {
          setJob(doc.id, {
            stop,
            pct: total ? page / total : 0,
            status: stop.signal.aborted ? "Stopping…" : stage === "loading" ? "Starting the text reader…" : `Reading page ${Math.min(page + 1, total)} of ${total}…`,
          });
        },
      });
      if (!r.read) {
        toast("Every page already has text, so there was nothing to read. Untick the option to read them again.");
        return;
      }
      const ok = await applyEdit(r.bytes, `Made ${plural(r.read, "page")} searchable`, doc);
      if (ok) {
        toast(
          r.words
            ? `Found ${plural(r.words, "word")} on ${plural(r.read, "page")}. Go back to the document and try Find (${accelText("Mod+F")}), then save.`
            : `No text was found on ${plural(r.read, "page")}. The pages may be photos, or the scan too faint.`,
        );
      }
    } catch (e) {
      if (stop.signal.aborted) toast("Stopped. Nothing was changed.");
      else toastError(e);
    } finally {
      setJob(doc.id, null);
    }
  };

  return (
    <div className="page">
      <PageHeader
        title="Recognise text"
        subtitle="Read the text in scanned pages so you can search, select and copy it. The pages look exactly the same."
      />
      <div className="card convert-panel">
        <div className="ellipsis wide-ellipsis">
          <strong>{doc.name}</strong> <span className="muted">· {plural(doc.pages, "page")}</span>
        </div>
        <label className="check-row inline">
          <input type="checkbox" checked={onlyWithoutText} disabled={busy} onChange={(e) => setOnlyWithoutText(e.target.checked)} />
          <span>Only pages without text (skip pages that are already searchable)</span>
        </label>
        <OcrLanguages disabled={busy} />
        <p className="muted small">Reading takes a few seconds per page. Handwriting and very faint scans may not be read well.</p>
      </div>
      <div className="action-bar">
        <span className="muted">{busy ? status : "Nothing is saved until you choose Save as… (top right)."}</span>
        <div className="page-actions">
          {job && (
            <button
              onClick={() => {
                job.stop.abort();
                setJob(doc.id, { ...job, status: "Stopping after this page…" });
              }}
            >
              Stop
            </button>
          )}
          <button className="primary" disabled={busy} onClick={() => void run()}>
            {busy ? "Reading…" : "Make searchable"}
          </button>
        </div>
      </div>
      {busy && (
        <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct * 100)}>
          <div style={{ width: `${pct * 100}%` }} />
        </div>
      )}
    </div>
  );
}

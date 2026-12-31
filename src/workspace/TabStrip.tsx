// The tab strip under the menu bar: Home, then one tab per open PDF (drag to
// reorder, middle-click or × to close), then + to open more.

import { useRef, useState } from "react";
import { CloseIcon, HomeIcon, PlusIcon } from "../components/Icons";
import { activate, closeDoc, moveTab, openDialog, useTabs } from "../lib/doc";
import { accelText } from "../shell/menu";
import { go } from "./route";
import { forgetView } from "./viewer";

export function TabStrip() {
  const { docs, active } = useTabs();
  const [drag, setDrag] = useState<number | null>(null);

  const strip = useRef<HTMLDivElement>(null);

  // Drag to reorder with pointer events: the app window keeps HTML drag and
  // drop for files dropped from outside.
  const startDrag = (id: number, e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const x0 = e.clientX;
    let on = false;
    const onMove = (ev: PointerEvent) => {
      if (!on && Math.abs(ev.clientX - x0) < 6) return;
      on = true;
      setDrag(id);
      const tabs = [...(strip.current?.querySelectorAll<HTMLElement>("[data-tab]") ?? [])];
      // Its place: after every other tab whose middle is left of the pointer.
      const to = tabs.filter((t) => {
        const r = t.getBoundingClientRect();
        return Number(t.dataset.tab) !== id && r.left + r.width / 2 < ev.clientX;
      }).length;
      if (tabs.findIndex((t) => Number(t.dataset.tab) === id) !== to) moveTab(id, to);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      setDrag(null);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  const close = (id: number) =>
    void closeDoc(id).then((closed) => {
      if (closed) forgetView(id);
    });

  return (
    <div className="tabstrip" ref={strip} role="tablist" aria-label="Open documents">
      <button
        role="tab"
        aria-selected={active === null}
        className={active === null ? "doc-tab home-tab active" : "doc-tab home-tab"}
        // A second click goes from Settings, Merge... back to the start screen.
        onClick={() => (active === null ? go("home") : activate(null))}
        title="Home: recent files and tools"
      >
        <HomeIcon size={15} />
        <span>Home</span>
      </button>
      {docs.map((d) => (
        <div
          key={d.id}
          role="tab"
          tabIndex={0}
          aria-selected={active === d.id}
          className={`doc-tab${active === d.id ? " active" : ""}${drag === d.id ? " dragging" : ""}`}
          title={d.path}
          data-tab={d.id}
          onPointerDown={(e) => startDrag(d.id, e)}
          onClick={() => activate(d.id)}
          onKeyDown={(e) => {
            if (e.target !== e.currentTarget) return;
            if (e.key === "Enter" || e.key === " ") activate(d.id);
            else if (e.key === "Delete") close(d.id);
          }}
          onAuxClick={(e) => {
            if (e.button === 1) close(d.id);
          }}
        >
          <span className="doc-tab-name">{d.name.replace(/\.pdf$/i, "")}</span>
          {d.dirty && <span className="doc-tab-dirty" title="Unsaved changes" />}
          <button
            className="doc-tab-close"
            onPointerDown={(e) => e.stopPropagation()}
            title={`Close (${accelText("Mod+W")})`}
            aria-label={`Close ${d.name}`}
            onClick={(e) => {
              e.stopPropagation();
              close(d.id);
            }}
          >
            <CloseIcon size={12} />
          </button>
        </div>
      ))}
      <button className="tab-add" title={`Open a PDF (${accelText("Mod+O")})`} aria-label="Open a PDF" onClick={() => void openDialog()}>
        <PlusIcon size={15} />
      </button>
    </div>
  );
}

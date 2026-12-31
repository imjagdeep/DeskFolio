import { getCurrentWebview } from "@tauri-apps/api/webview";
import { useEffect, useRef, useState } from "react";
import { usePasswordAsk } from "../lib/doc";
import { dismissToast, toast, useToasts } from "../lib/store";
import type { IconType } from "./Icons";

/** Keyboard behaviour every sheet shares: Esc closes it, Tab stays inside,
 *  and something in it has the focus from the start. Put the ref on it. */
export function useSheet(onClose: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const inside = () =>
      [...(ref.current?.querySelectorAll<HTMLElement>("button, input, select, textarea") ?? [])].filter((el) => !el.matches(":disabled"));
    if (!ref.current?.contains(document.activeElement)) inside()[0]?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        close.current();
      } else if (e.key === "Tab") {
        const all = inside();
        const at = all.indexOf(document.activeElement as HTMLElement);
        const leaving = e.shiftKey ? at <= 0 : at < 0 || at === all.length - 1;
        if (!all.length || !leaving) return;
        e.preventDefault();
        all[e.shiftKey ? all.length - 1 : 0].focus();
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  return ref;
}

/**
 * Files dropped on the window go to this page (those with one of `exts`)
 * instead of opening in tabs. True while they are held over the window.
 */
export function useFileDrop(exts: string[], onFiles: (paths: string[]) => void): boolean {
  const [over, setOver] = useState(false);
  const latest = useRef({ exts, onFiles });
  latest.current = { exts, onFiles };
  useEffect(() => {
    document.body.dataset.dropTarget = "page";
    const un = getCurrentWebview().onDragDropEvent((e) => {
      if (e.payload.type === "enter") setOver(true);
      else if (e.payload.type === "leave") setOver(false);
      else if (e.payload.type === "drop") {
        setOver(false);
        const want = latest.current;
        const ok = e.payload.paths.filter((p) => want.exts.includes(p.split(".").pop()?.toLowerCase() ?? ""));
        if (ok.length) want.onFiles(ok);
        else if (e.payload.paths.length) toast(`Drop ${want.exts.includes("pdf") ? "a PDF" : want.exts.map((x) => x.toUpperCase()).join(", ")} here.`, true);
      }
    });
    return () => {
      delete document.body.dataset.dropTarget;
      void un.then((f) => f());
    };
  }, []);
  return over;
}

/** A number box you can type in freely: it takes effect when it is a number in range, and is put right when you leave it. */
export function NumberField({ value, min, max, onChange, ...rest }: { value: number; min: number; max: number; onChange: (n: number) => void; "aria-label"?: string }) {
  const [typed, setTyped] = useState<string | null>(null);
  return (
    <input
      type="number"
      {...rest}
      min={min}
      max={max}
      value={typed ?? value}
      onChange={(e) => {
        setTyped(e.target.value);
        const n = Number(e.target.value);
        if (e.target.value !== "" && n >= min && n <= max) onChange(Math.round(n));
      }}
      onBlur={() => {
        if (typed) onChange(Math.round(Math.max(min, Math.min(max, Number(typed)))));
        setTyped(null);
      }}
    />
  );
}

export function Toasts() {
  const toasts = useToasts();
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={t.error ? "toast error" : "toast"}>
          <span>{t.text}</span>
          <button className="toast-close" aria-label="Dismiss" onClick={() => dismissToast(t.id)}>
            ×
          </button>
        </div>
      ))}
    </div>
  );
}

export function PageHeader({ title, subtitle, children }: { title: string; subtitle?: string; children?: React.ReactNode }) {
  return (
    <header className="page-header">
      <div className="page-title">
        <h1>{title}</h1>
        {subtitle && <div className="page-subtitle">{subtitle}</div>}
      </div>
      <div className="page-actions">{children}</div>
    </header>
  );
}

/** Centred empty state with an icon, a line of text and an optional action. */
export function Empty({ Icon, title, text, children }: { Icon: IconType; title: string; text?: string; children?: React.ReactNode }) {
  return (
    <div className="empty empty-big">
      <Icon size={34} />
      <div className="empty-title">{title}</div>
      {text && <div className="muted small">{text}</div>}
      {children && <div className="empty-actions">{children}</div>}
    </div>
  );
}

/** Asks for a PDF's password when doc.ts needs one. */
export function PasswordDialog() {
  const ask = usePasswordAsk();
  return ask ? <PasswordSheet ask={ask} /> : null;
}

function PasswordSheet({ ask }: { ask: NonNullable<ReturnType<typeof usePasswordAsk>> }) {
  const [pw, setPw] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const sheet = useSheet(() => ask.answer(null));
  useEffect(() => {
    setPw("");
    input.current?.focus();
  }, [ask]);
  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="pw-h" ref={sheet}>
      <form
        className="modal"
        onSubmit={(e) => {
          e.preventDefault();
          if (pw) ask.answer(pw);
        }}
      >
        <h2 id="pw-h">Password needed</h2>
        <p className={ask.wrong ? "error-text" : "muted"} role={ask.wrong ? "alert" : undefined}>
          {ask.wrong ? `That password didn't open ${ask.name}. Try again.` : `${ask.name} is protected with a password.`}
        </p>
        <input ref={input} type="password" value={pw} onChange={(e) => setPw(e.target.value)} aria-label="Password" />
        <div className="modal-actions">
          <button type="button" onClick={() => ask.answer(null)}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={!pw}>
            Open
          </button>
        </div>
      </form>
    </div>
  );
}

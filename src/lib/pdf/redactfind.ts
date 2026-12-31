// Finding what to redact in a page's text: words or phrases you type, and
// private details (emails, phone numbers, IP addresses, card numbers; the
// same patterns as DeskShot). Works on pdf.js text runs placed in PDF user
// space; each hit becomes a box in user space.

export type Kind = "email" | "phone" | "ip" | "card";

export interface TextRun {
  str: string;
  /** Baseline start, PDF user space. */
  x: number;
  y: number;
  /** Run width and font height, user space. */
  w: number;
  h: number;
}

export interface Hit {
  text: string;
  kind: Kind | "text";
  rect: [number, number, number, number];
}

const PATTERNS: { kind: Kind; re: RegExp; ok?: (m: string) => boolean }[] = [
  { kind: "email", re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g },
  { kind: "card", re: /\b\d(?:[ -]?\d){12,18}\b/g, ok: (m) => luhn(m.replace(/\D/g, "")) },
  { kind: "ip", re: /\b(?:\d{1,3}\.){3}\d{1,3}\b/g, ok: (m) => m.split(".").every((p) => Number(p) <= 255) },
  { kind: "phone", re: /(?:\+?\d{1,3}[\s.-]?)?(?:\(\d{3}\)|\b\d{3})[\s.-]?\d{3}[\s.-]?\d{4}\b/g },
];

/** The card-number checksum. */
export function luhn(digits: string): boolean {
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
}

/** Width of some text of a run in any unit; only ratios are used. Default: every character equal. */
export type Measure<R extends TextRun = TextRun> = (text: string, run: R) => number;

/**
 * Box for characters [from, to) of a run, from measured text widths scaled to
 * the run's real width, padded so a slightly wrong font guess still covers.
 */
function boxOf<R extends TextRun>(run: R, from: number, to: number, measure: Measure<R>): Hit["rect"] {
  const full = measure(run.str, run) || 1;
  const x0 = run.x + (run.w * measure(run.str.slice(0, from), run)) / full;
  const x1 = run.x + (run.w * measure(run.str.slice(0, to), run)) / full;
  const pad = run.h * 0.3;
  // Descenders below the baseline, ascenders above.
  return [x0 - pad, run.y - run.h * 0.28, x1 + pad, run.y + run.h * 0.95];
}

/** A line of text made of the runs a PDF draws it with (often one per word, or a few letters). */
interface Line<R> {
  text: string;
  parts: { run: R; at: number }[];
}
function linesOf<R extends TextRun>(runs: R[]): Line<R>[] {
  const lines: Line<R>[] = [];
  let last: R | null = null;
  for (const run of runs) {
    if (!run.str) continue;
    const line = lines[lines.length - 1];
    const gap = last ? run.x - (last.x + last.w) : 0;
    const h = last ? Math.min(last.h, run.h) : 0;
    if (line && last && Math.abs(run.y - last.y) < h * 0.4 && gap > -h * 0.5 && gap < h * 2.5) {
      if (gap > h * 0.15 && !/\s$/.test(line.text) && !/^\s/.test(run.str)) line.text += " ";
      line.parts.push({ run, at: line.text.length });
      line.text += run.str;
    } else lines.push({ text: run.str, parts: [{ run, at: 0 }] });
    last = run;
  }
  return lines;
}

/** Every place the query (case-insensitive) or a chosen pattern appears on a line. */
export function findHits<R extends TextRun>(runs: R[], query: string, kinds: Kind[], measure: Measure<R> = (t) => t.length): Hit[] {
  const hits: Hit[] = [];
  const words = query.trim().split(/\s+/).filter(Boolean).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const q = words.length ? new RegExp(words.join("\\s+"), "giu") : null;
  for (const line of linesOf(runs)) {
    const add = (kind: Hit["kind"], m: RegExpExecArray | RegExpMatchArray) => {
      const from = m.index ?? 0;
      const to = from + m[0].length;
      const boxes = line.parts.flatMap(({ run, at }) => {
        const a = Math.max(0, from - at);
        const b = Math.min(run.str.length, to - at);
        return a < b ? [boxOf(run, a, b, measure)] : [];
      });
      if (!boxes.length) return;
      const edge = (i: 0 | 1 | 2 | 3) => boxes.map((b) => b[i]);
      hits.push({ text: m[0], kind, rect: [Math.min(...edge(0)), Math.min(...edge(1)), Math.max(...edge(2)), Math.max(...edge(3))] });
    };
    if (q) for (const m of line.text.matchAll(q)) add("text", m);
    for (const p of PATTERNS) {
      if (!kinds.includes(p.kind)) continue;
      for (const m of line.text.matchAll(p.re)) if (!p.ok || p.ok(m[0])) add(p.kind, m);
    }
  }
  return hits;
}

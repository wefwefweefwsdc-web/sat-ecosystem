/**
 * `number_line` — a horizontal number line with arrowheads at both ends, and what is graphed on
 * it: points (open or closed), segments, rays, or a whole inequality written out
 * (`"inequality": "-2 <= x < 4"`, `"x < -1 or x >= 3"`), plus letters over chosen values.
 */
import { arr, bool, field, isObj, num, obj, optNum, pick, SpecError, str, toNumber, width as readWidth, type Obj } from "../read";
import { arrowhead, el, formatNumber, num as px } from "../svg";
import { repairControls, text, wrap } from "../text";
import { AXIS_TITLE_SIZE, INK, TICK_SIZE, fmt, labelEvery, listSome, readAxis, tickLabel, tickValues, widestTick, type Ctx, type Rendered } from "../common";

/** A closed or open end, or no end (the interval runs off the line). */
interface Interval {
  lo: number;
  loOpen: boolean;
  hi: number;
  hiOpen: boolean;
}

interface Mark {
  at: number;
  open: boolean;
  label: string;
}

const TICK = 7;
const ARROW_GAP = 16;

function isOpen(v: unknown, dflt: boolean): boolean {
  if (typeof v === "string") {
    const s = v.trim().toLowerCase();
    if (s === "open" || s === "hollow" || s === "empty" || s === "unfilled") return true;
    if (s === "closed" || s === "filled" || s === "solid" || s === "dot") return false;
  }
  return bool(v, dflt);
}

/** `open` / `closed` / `filled` / `style` on a point-like object. */
function readOpen(o: Obj, dflt: boolean): boolean {
  if (field(o, "open", "hollow") !== undefined) return isOpen(field(o, "open", "hollow"), dflt);
  if (field(o, "closed", "filled", "solid") !== undefined) return !isOpen(field(o, "closed", "filled", "solid"), !dflt);
  if (field(o, "style", "circle", "endpoint", "kind") !== undefined) return isOpen(field(o, "style", "circle", "endpoint", "kind"), dflt);
  return dflt;
}

/** A pair of end styles: `[true, false]`, `"left"`, `"both"`, `"none"`, or one value for both. */
function readOpenPair(v: unknown, dflt: [boolean, boolean]): [boolean, boolean] {
  if (Array.isArray(v)) return [isOpen(v[0], dflt[0]), isOpen(v[1], dflt[1])];
  if (typeof v === "string") {
    const s = v.trim().toLowerCase();
    if (s === "both" || s === "open") return [true, true];
    if (s === "none" || s === "closed" || s === "neither") return [false, false];
    if (s === "left" || s === "start" || s === "from") return [true, false];
    if (s === "right" || s === "end" || s === "to") return [false, true];
  }
  if (typeof v === "boolean") return [v, v];
  return dflt;
}

/* ------------------------------------------------- inequality → intervals */

function normalizeIneq(raw: string): string {
  return repairControls(raw)
    .replace(/\$/g, "")
    .replace(/\\(?:leq?|leqslant)(?![a-zA-Z])/g, "<=")
    .replace(/\\(?:geq?|geqslant)(?![a-zA-Z])/g, ">=")
    .replace(/\\lt(?![a-zA-Z])/g, "<")
    .replace(/\\gt(?![a-zA-Z])/g, ">")
    .replace(/\\(?:text|mathrm)\{\s*(or|and)\s*\}/g, " $1 ")
    .replace(/\\(?:frac|dfrac|tfrac)\{([^{}]*)\}\{([^{}]*)\}/g, "($1)/($2)")
    .replace(/≤|=</g, "<=")
    .replace(/≥|=>/g, ">=")
    .replace(/[−–]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

function readValue(s: string, path: string): number {
  const t = s.trim().replace(/[()\s]/g, "");
  const n = toNumber(t);
  if (!Number.isFinite(n)) throw new SpecError(`${path}: "${s.trim()}" is not a number`);
  return n;
}

const FLIP: Record<string, string> = { "<": ">", "<=": ">=", ">": "<", ">=": "<=", "=": "=" };

/** One chain like `-2 <= x < 4` or `x > 3` as an interval. */
function chainInterval(part: string, path: string): Interval {
  const bits = part.split(/(<=|>=|<|>|=)/).map((b) => b.trim());
  const isVar = (b: string) => /^[a-zA-Z]$/.test(b);
  const all: Interval = { lo: -Infinity, loOpen: true, hi: Infinity, hiOpen: true };
  const apply = (rel: string, v: number) => {
    // `x rel v`
    if (rel === "=") {
      all.lo = all.hi = v;
      all.loOpen = all.hiOpen = false;
    } else if (rel === ">" || rel === ">=") {
      if (v > all.lo || (v === all.lo && rel === ">")) {
        all.lo = v;
        all.loOpen = rel === ">";
      }
    } else if (v < all.hi || (v === all.hi && rel === "<")) {
      all.hi = v;
      all.hiOpen = rel === "<";
    }
  };
  if (bits.length === 3) {
    const [l, rel, r] = bits as [string, string, string];
    if (isVar(l)) apply(rel, readValue(r, path));
    else if (isVar(r)) apply(FLIP[rel]!, readValue(l, path));
    else throw new SpecError(`${path}: "${part}" has no variable`);
  } else if (bits.length === 5 && isVar(bits[2]!)) {
    const [a, r1, , r2, b] = bits as [string, string, string, string, string];
    apply(FLIP[r1]!, readValue(a, path));
    apply(r2, readValue(b, path));
  } else {
    throw new SpecError(`${path}: cannot read "${part}" — write it like "x > 3" or "-2 <= x < 4"`);
  }
  return all;
}

function intersect(p: Interval, q: Interval): Interval {
  const lo = Math.max(p.lo, q.lo);
  const hi = Math.min(p.hi, q.hi);
  const loOpen = p.lo === q.lo ? p.loOpen || q.loOpen : p.lo > q.lo ? p.loOpen : q.loOpen;
  const hiOpen = p.hi === q.hi ? p.hiOpen || q.hiOpen : p.hi < q.hi ? p.hiOpen : q.hiOpen;
  return { lo, loOpen, hi, hiOpen };
}

export function parseInequality(raw: string, path = "inequality"): Interval[] {
  const s = normalizeIneq(raw);
  if (!s) throw new SpecError(`${path} is empty`);
  const out: Interval[] = [];
  for (const orPart of s.split(/\s+or\s+|\s*\|\|\s*|\s*∪\s*/i)) {
    let iv: Interval = { lo: -Infinity, loOpen: true, hi: Infinity, hiOpen: true };
    for (const andPart of orPart.split(/\s+and\s+|\s*&&?\s*|\s*,\s*(?=[a-zA-Z]\s*[<>=])/i)) {
      if (!andPart.trim()) continue;
      iv = intersect(iv, chainInterval(andPart, path));
    }
    if (iv.lo > iv.hi || (iv.lo === iv.hi && (iv.loOpen || iv.hiOpen))) throw new SpecError(`${path}: "${orPart}" has no solutions`);
    out.push(iv);
  }
  return out;
}

/* ------------------------------------------------------------ the figure */

export function renderNumberLine(o: Obj, _ctx: Ctx, dfltWidth = 440): Rendered {
  const W = readWidth(o, dfltWidth);
  const intervals: Interval[] = [];
  const marks: Mark[] = [];
  const letters: Array<{ at: number; text: string }> = [];

  const ineq = field(o, "inequality", "graph", "solution", "shade");
  if (typeof ineq === "string") intervals.push(...parseInequality(ineq, "inequality"));
  else if (Array.isArray(ineq)) ineq.slice(0, 6).forEach((s, i) => intervals.push(...parseInequality(str(s, 200), `inequality[${i}]`)));

  for (const [k, raw] of [["segments", field(o, "segments", "intervals")] as const, ["rays", field(o, "rays")] as const]) {
    if (raw === undefined) continue;
    arr(raw, k, 12).forEach((v, i) => {
      const s = obj(v, `${k}[${i}]`);
      const path = `${k}[${i}]`;
      const from = optNum(field(s, "from", "start", "at", "min", "lo"), `${path}.from`);
      const to = optNum(field(s, "to", "end", "max", "hi"), `${path}.to`);
      const dir = pick(field(s, "direction", "dir", "toward", "towards"), ["left", "right", "none"], "none", {
        negative: "left", neg: "left", "-": "left", down: "left", positive: "right", pos: "right", "+": "right", up: "right",
      });
      if (from !== undefined && to !== undefined) {
        const [a, b] = from <= to ? [from, to] : [to, from];
        const pair = readOpenPair(field(s, "open", "open_ends", "ends"), [false, false]);
        const closedPair = field(s, "closed") !== undefined ? readOpenPair(field(s, "closed"), [true, true]).map((c) => !c) as [boolean, boolean] : null;
        const [oa, ob] = closedPair ?? pair;
        intervals.push({ lo: a, loOpen: from <= to ? oa : ob, hi: b, hiOpen: from <= to ? ob : oa });
        return;
      }
      const at = from ?? to;
      if (at === undefined) throw new SpecError(`${path} needs "from" (and "to", or a "direction")`);
      if (dir === "none") throw new SpecError(`${path} needs "to" or a "direction" of left or right`);
      const open = readOpen(s, false);
      intervals.push(dir === "right" ? { lo: at, loOpen: open, hi: Infinity, hiOpen: true } : { lo: -Infinity, loOpen: true, hi: at, hiOpen: open });
    });
  }

  const ptsRaw = field(o, "points", "dots", "marks");
  if (ptsRaw !== undefined) {
    arr(ptsRaw, "points", 40).forEach((v, i) => {
      if (isObj(v)) marks.push({ at: num(field(v, "at", "value", "x"), `points[${i}].at`), open: readOpen(v, false), label: str(field(v, "label", "name", "text")) });
      else marks.push({ at: num(v, `points[${i}]`), open: false, label: "" });
    });
  }
  const lettersRaw = field(o, "labels", "letters", "annotations");
  if (Array.isArray(lettersRaw)) {
    arr(lettersRaw, "labels", 40).forEach((v, i) => {
      const l = obj(v, `labels[${i}]`);
      letters.push({ at: num(field(l, "at", "value", "x"), `labels[${i}].at`), text: str(field(l, "text", "label", "name")) });
    });
  }

  // The axis covers every endpoint, mark and letter, with room either side.
  const data: number[] = [];
  for (const iv of intervals) for (const v of [iv.lo, iv.hi]) if (Number.isFinite(v)) data.push(v);
  for (const m of marks) data.push(m.at);
  for (const l of letters) data.push(l.at);
  if (data.length === 0) data.push(-5, 5);
  const lo = Math.min(...data);
  const hi = Math.max(...data);
  const span = Math.max(hi - lo, 4);
  const axisRaw = field(o, "axis", "x", "x_axis");
  const ao: Obj = isObj(axisRaw) ? { ...axisRaw } : {};
  for (const k of ["min", "max", "step", "label_every", "label_step", "tick_labels", "labels_off"]) if (o[k] !== undefined && ao[k] === undefined) ao[k] = o[k];
  const a = readAxis(ao, "axis", { data: [lo - span * 0.2, hi + span * 0.2], target: 10 });
  const title = str(field(ao, "label", "title", "name")) || str(field(o, "axis_label", "x_label", "variable_label"));

  const x0 = 24;
  const x1 = W - 24;
  const X = (v: number) => x0 + ((v - a.min) / (a.max - a.min)) * (x1 - x0);
  const lineL = x0 - ARROW_GAP;
  const lineR = x1 + ARROW_GAP;
  const hasAbove = marks.some((m) => m.label) || letters.length > 0;
  const y = hasAbove ? 34 : 18;

  let body = "";
  // The line, arrowheads at both ends.
  body += el("path", { d: `M${px(lineL)} ${y}H${px(lineR)}`, stroke: INK, "stroke-width": 1.5, fill: "none" });
  body += arrowhead([lineL + 10, y], [lineL - 2, y], 9, INK) + arrowhead([lineR - 10, y], [lineR + 2, y], 9, INK);
  const ev = labelEvery(a, (x1 - x0) / ((a.max - a.min) / a.step), widestTick(a) + 8);
  let tickD = "";
  for (const v of tickValues(a)) {
    const t = tickLabel(a, v, ev);
    tickD += `M${px(X(v))} ${y - TICK}V${y + TICK}`;
    if (t) body += text(X(v), y + TICK + 4, t, { size: TICK_SIZE, anchor: "middle", valign: "top", auto: false });
  }
  body += el("path", { d: tickD, stroke: INK, "stroke-width": 1.2, fill: "none" });

  // What is graphed: thick strokes, then the end circles over them.
  const R = 5.5;
  const descs: string[] = [];
  let ends = "";
  for (const iv of intervals) {
    for (const v of [iv.lo, iv.hi]) if (Number.isFinite(v) && (v < a.min - 1e-9 || v > a.max + 1e-9)) throw new SpecError(`${formatNumber(v)} is outside the number line (${formatNumber(a.min)} to ${formatNumber(a.max)})`);
    const xa = Number.isFinite(iv.lo) ? X(iv.lo) : lineL - 2;
    const xb = Number.isFinite(iv.hi) ? X(iv.hi) : lineR + 2;
    if (iv.lo === iv.hi) {
      marks.push({ at: iv.lo, open: false, label: "" });
      descs.push(`a closed circle at ${fmt(iv.lo)}`);
      continue;
    }
    const sa = Number.isFinite(iv.lo) ? xa : xa + 12;
    const sb = Number.isFinite(iv.hi) ? xb : xb - 12;
    body += el("path", { d: `M${px(sa)} ${y}H${px(sb)}`, stroke: INK, "stroke-width": 4.5, fill: "none" });
    if (!Number.isFinite(iv.lo)) body += arrowhead([xa + 14, y], [xa, y], 13, INK);
    if (!Number.isFinite(iv.hi)) body += arrowhead([xb - 14, y], [xb, y], 13, INK);
    if (Number.isFinite(iv.lo)) ends += circle(X(iv.lo), y, R, iv.loOpen);
    if (Number.isFinite(iv.hi)) ends += circle(X(iv.hi), y, R, iv.hiOpen);
    const endDesc = (v: number, open: boolean) => `${open ? "an open" : "a closed"} circle at ${fmt(v)}`;
    if (Number.isFinite(iv.lo) && Number.isFinite(iv.hi)) descs.push(`the segment from ${endDesc(iv.lo, iv.loOpen)} to ${endDesc(iv.hi, iv.hiOpen)}`);
    else if (Number.isFinite(iv.lo)) descs.push(`${endDesc(iv.lo, iv.loOpen)} with the ray to the right shaded`);
    else if (Number.isFinite(iv.hi)) descs.push(`${endDesc(iv.hi, iv.hiOpen)} with the ray to the left shaded`);
    else descs.push("the whole line shaded");
  }
  body += ends;
  for (const m of marks) {
    if (m.at < a.min - 1e-9 || m.at > a.max + 1e-9) throw new SpecError(`point ${formatNumber(m.at)} is outside the number line (${formatNumber(a.min)} to ${formatNumber(a.max)})`);
    body += circle(X(m.at), y, R, m.open);
    if (m.label) body += text(X(m.at), y - TICK - 6, m.label, { size: 13, anchor: "middle", valign: "bottom" });
    if (!descs.some((d) => d.includes(`circle at ${fmt(m.at)}`))) descs.push(`${m.open ? "an open" : "a closed"} circle at ${fmt(m.at)}${m.label ? ` labeled ${m.label}` : ""}`);
  }
  for (const l of letters) {
    body += text(X(l.at), y - TICK - 6, l.text, { size: 13, anchor: "middle", valign: "bottom" });
    descs.push(`${l.text} at ${fmt(l.at)}`);
  }

  let h = y + TICK + 4 + TICK_SIZE + 6;
  if (title) {
    for (const line of wrap(title, x1 - x0, AXIS_TITLE_SIZE, false, 2)) {
      body += text(W / 2, h + 2, line, { size: AXIS_TITLE_SIZE, anchor: "middle", valign: "top", auto: false });
      h += 16;
    }
    h += 4;
  }
  const alt = `Number line from ${fmt(a.min)} to ${fmt(a.max)}${descs.length ? `: ${listSome(descs, 8)}` : ""}`;
  return { width: W, height: Math.ceil(h), body, defs: "", alt };
}

function circle(x: number, y: number, r: number, open: boolean): string {
  return el("circle", { cx: x, cy: y, r, fill: open ? "#fff" : INK, stroke: INK, "stroke-width": open ? 2 : 1 });
}

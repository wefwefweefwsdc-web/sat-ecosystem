/**
 * `dot_plot` and `box_plot` — distributions over one horizontal number axis.
 *
 * A dot plot stacks one dot per data value above the axis; several plots (`plots`) share one
 * scale and stack vertically, each under its own name. A box plot draws the five-number summary
 * (given, or worked out from `values`) as one row per box over a shared axis.
 */
import { arr, bool, field, isObj, LIMITS, num, obj, pick, SpecError, str, width as readWidth, type Obj } from "../read";
import { clamp, el, formatNumber, num as px } from "../svg";
import { text, textWidth, wrap } from "../text";
import {
  AXIS_TITLE_SIZE,
  GRID,
  INK,
  MARKERS,
  TICK_SIZE,
  fmt,
  gridValues,
  labelEvery,
  listSome,
  marker,
  niceStep,
  readAxis,
  tickLabel,
  tickValues,
  widestTick,
  type Axis,
  type Ctx,
  type Marker,
  type Rendered,
} from "../common";

const TICK = 6;

/**
 * The axis object from `x`/`axis`, or the top-level min/max/step — except where the top-level
 * min and max are a box plot's own five-number summary, which must not become the axis ends.
 */
function axisSource(o: Obj, bounds = true): Obj {
  const a = field(o, "x", "x_axis", "axis", "number_line");
  if (isObj(a)) return a;
  const out: Obj = {};
  const keys = bounds ? ["min", "max", "step", "label_every", "label_step", "labels", "tick_labels"] : ["step", "label_every", "label_step", "labels", "tick_labels"];
  for (const k of keys) if (o[k] !== undefined) out[k] = o[k];
  return out;
}

function axisTitleOf(o: Obj, a: Obj): string {
  return str(field(a, "label", "title", "name")) || str(field(o, "x_label", "axis_label", "label", "variable"));
}

/**
 * Data values padded so the automatic range leaves a free step at each end: dots on the very
 * edge of the axis read as cut off.
 */
function padded(values: readonly number[]): number[] {
  if (values.length === 0) return [0, 10];
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const s = niceStep(Math.max(hi - lo, 1), 10);
  return [lo - s * 0.5, hi + s * 0.5];
}

/** Draw a horizontal axis line from x0 to x1 at y, ticks below it, labels under the ticks. */
function hAxis(a: Axis, X: (v: number) => number, x0: number, x1: number, y: number): { svg: string; height: number } {
  const n = (a.max - a.min) / a.step;
  const pxPerStep = (x1 - x0) / n;
  const every = labelEvery(a, pxPerStep, widestTick(a) + 10);
  let tickD = "";
  let labels = "";
  for (const v of tickValues(a)) {
    const t = tickLabel(a, v, every);
    tickD += `M${px(X(v))} ${px(y)}v${t ? TICK : TICK * 0.6}`;
    if (t) labels += text(X(v), y + TICK + 3, t, { size: TICK_SIZE, anchor: "middle", valign: "top", auto: false });
  }
  const svg = el("path", { d: `M${px(x0)} ${px(y)}H${px(x1)}`, stroke: INK, "stroke-width": 1.5, fill: "none" }) + el("path", { d: tickD, stroke: INK, "stroke-width": 1, fill: "none" }) + labels;
  return { svg, height: TICK + 3 + TICK_SIZE + 2 };
}

/* ---------------------------------------------------------------- dot plot */

interface DotRow {
  name: string;
  /** value → count, in the order first seen. */
  counts: Map<number, number>;
}

function readCounts(v: unknown, path: string): Map<number, number> {
  const counts = new Map<number, number>();
  const add = (value: number, c: number, p: string) => {
    if (!(c >= 0) || !Number.isInteger(c)) throw new SpecError(`${p}: a count must be a whole number`);
    if (c > 200) throw new SpecError(`${p}: at most 200 dots over one value`);
    counts.set(value, (counts.get(value) ?? 0) + c);
  };
  if (isObj(v)) {
    for (const [k, c] of Object.entries(v).slice(0, LIMITS.categories * 2)) add(num(k, `${path} key`), num(c, `${path}.${k}`), `${path}.${k}`);
    return counts;
  }
  arr(v, path, LIMITS.points).forEach((item, i) => {
    const p = `${path}[${i}]`;
    if (Array.isArray(item)) add(num(item[0], `${p}[0]`), num(item[1], `${p}[1]`), p);
    else if (isObj(item)) add(num(field(item, "value", "x", "at"), `${p}.value`), num(field(item, "count", "frequency", "n", "dots"), `${p}.count`), p);
    else throw new SpecError(`${p} must be [value, count] or {"value": …, "count": …}`);
  });
  return counts;
}

function readDotRow(o: Obj, path: string, top = false): DotRow {
  // At the top level "title" is the figure's and "label" the axis's, so only "name" names the row.
  const name = str(top ? field(o, "name", "group") : field(o, "name", "label", "group", "title"));
  const values = field(o, "values", "data", "raw");
  if (Array.isArray(values) && values.every((v) => !Array.isArray(v) && !isObj(v))) {
    const counts = new Map<number, number>();
    arr(values, `${path}.values`, LIMITS.points).forEach((v, i) => {
      const n = num(v, `${path}.values[${i}]`);
      counts.set(n, (counts.get(n) ?? 0) + 1);
    });
    return { name, counts };
  }
  const c = field(o, "counts", "frequencies", "dots", "data", "values");
  if (c === undefined) throw new SpecError(`${path}: give "values" (one per dot) or "counts" ([value, count] pairs)`);
  return { name, counts: readCounts(c, `${path}.counts`) };
}

export function renderDotPlot(o: Obj, _ctx: Ctx, dfltWidth = 440): Rendered {
  const W = readWidth(o, dfltWidth);
  const plotsRaw = field(o, "plots", "rows", "groups", "datasets");
  const rows: DotRow[] = Array.isArray(plotsRaw)
    ? arr(plotsRaw, "plots", 6).map((p, i) => readDotRow(obj(p, `plots[${i}]`), `plots[${i}]`))
    : [readDotRow(o, "dot_plot", true)];
  if (rows.length === 0) throw new SpecError("plots is empty");
  const all = rows.flatMap((r) => [...r.counts.keys()]);
  const as = axisSource(o);
  const a = readAxis(as, "x", { data: padded(all), target: 12 });
  a.title = axisTitleOf(o, as);
  const mk: Marker = pick(field(o, "marker", "dot", "symbol"), MARKERS, "dot", { cross: "x", circle: "dot", filled: "dot", open_circle: "open" });

  const left = 14;
  const right = 14;
  const x0 = left;
  const x1 = W - right;
  const pad = Math.max(10, (x1 - x0) * 0.02);
  const X = (v: number) => x0 + pad + ((v - a.min) / (a.max - a.min)) * (x1 - x0 - 2 * pad);
  const pxPerStep = (x1 - x0 - 2 * pad) / ((a.max - a.min) / a.step);
  const maxCount = Math.max(1, ...rows.flatMap((r) => [...r.counts.values()]));
  // Dots fit between neighbouring values and the tallest stack stays under ~220 px.
  let r = clamp(pxPerStep * 0.34, 3, 7);
  r = Math.max(2.2, Math.min(r, (220 / maxCount - 2) / 2));
  const pitch = 2 * r + 2;

  let body = "";
  let y = 6;
  const altRows: string[] = [];
  for (const row of rows) {
    if (row.name) {
      body += text((x0 + x1) / 2, y, row.name, { size: AXIS_TITLE_SIZE, anchor: "middle", valign: "top", bold: rows.length > 1, auto: false });
      y += AXIS_TITLE_SIZE + 8;
    }
    const tallest = Math.max(1, ...row.counts.values());
    const base = y + tallest * pitch + 4;
    for (const [v, c] of row.counts) {
      if (v < a.min - 1e-9 || v > a.max + 1e-9) throw new SpecError(`value ${formatNumber(v)} is outside the axis (${formatNumber(a.min)} to ${formatNumber(a.max)})`);
      for (let k = 0; k < c; k++) body += marker([X(v), base - 4 - r - k * pitch], mk, r);
    }
    const ax = hAxis(a, X, x0, x1, base);
    body += ax.svg;
    y = base + ax.height;
    const items = [...row.counts.entries()].sort((p, q) => p[0] - q[0]).map(([v, c]) => `${fmt(v)}: ${c}`);
    altRows.push(`${row.name ? `${row.name}: ` : ""}${listSome(items, 20)}`);
    y += 12;
  }
  y -= 12;
  if (a.title) {
    const lines = wrap(a.title, x1 - x0, AXIS_TITLE_SIZE, false, 2);
    y += 6;
    for (const line of lines) {
      body += text((x0 + x1) / 2, y, line, { size: AXIS_TITLE_SIZE, anchor: "middle", valign: "top", auto: false });
      y += 16;
    }
  }
  const alt = `Dot plot${a.title ? ` of ${a.title}` : ""}, axis from ${fmt(a.min)} to ${fmt(a.max)}, dots per value: ${altRows.join("; ")}`;
  return { width: W, height: Math.ceil(y + 6), body, defs: "", alt };
}

/* ---------------------------------------------------------------- box plot */

interface Box {
  name: string;
  min: number;
  q1: number;
  median: number;
  q3: number;
  max: number;
  outliers: number[];
}

function medianOf(s: readonly number[]): number {
  const n = s.length;
  const m = Math.floor(n / 2);
  return n % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/** Five-number summary the way US textbooks (and the SAT) compute it: quartiles are the medians of the halves, the middle value left out when n is odd. */
function summary(values: readonly number[], path: string): Omit<Box, "name" | "outliers"> {
  if (values.length < 2) throw new SpecError(`${path}: a box plot needs at least 2 values`);
  const s = [...values].sort((p, q) => p - q);
  const n = s.length;
  const lower = s.slice(0, Math.floor(n / 2));
  const upper = s.slice(Math.ceil(n / 2));
  return { min: s[0]!, q1: medianOf(lower), median: medianOf(s), q3: medianOf(upper), max: s[n - 1]! };
}

function readBox(o: Obj, path: string, top = false): Box {
  // At the top level "title" is the figure's and "label" the axis's, so only "name" names the row.
  const name = str(top ? field(o, "name", "group") : field(o, "name", "label", "group", "title"));
  const outliers = field(o, "outliers") !== undefined ? arr(field(o, "outliers"), `${path}.outliers`, 50).map((v, i) => num(v, `${path}.outliers[${i}]`)) : [];
  const values = field(o, "values", "data", "raw");
  let five: Omit<Box, "name" | "outliers">;
  if (Array.isArray(values)) {
    five = summary(arr(values, `${path}.values`, LIMITS.points).map((v, i) => num(v, `${path}.values[${i}]`)), path);
  } else {
    const q = (names: string[], label: string) => num(field(o, ...names), `${path}.${label}`);
    five = {
      min: q(["min", "minimum", "low", "lower_whisker"], "min"),
      q1: q(["q1", "Q1", "first_quartile", "lower_quartile"], "q1"),
      median: q(["median", "q2", "Q2", "med"], "median"),
      q3: q(["q3", "Q3", "third_quartile", "upper_quartile"], "q3"),
      max: q(["max", "maximum", "high", "upper_whisker"], "max"),
    };
  }
  const { min, q1, median, q3, max } = five;
  if (!(min <= q1 && q1 <= median && median <= q3 && q3 <= max)) {
    throw new SpecError(`${path}: needs min ≤ q1 ≤ median ≤ q3 ≤ max (got ${[min, q1, median, q3, max].map(fmt).join(", ")})`);
  }
  return { name, ...five, outliers };
}

export function renderBoxPlot(o: Obj, _ctx: Ctx, dfltWidth = 440): Rendered {
  const W = readWidth(o, dfltWidth);
  const boxesRaw = field(o, "boxes", "plots", "rows", "groups", "datasets");
  const boxes: Box[] = Array.isArray(boxesRaw)
    ? arr(boxesRaw, "boxes", 6).map((b, i) => readBox(obj(b, `boxes[${i}]`), `boxes[${i}]`))
    : [readBox(o, "box_plot", true)];
  if (boxes.length === 0) throw new SpecError("boxes is empty");
  const all = boxes.flatMap((b) => [b.min, b.max, ...b.outliers]);
  const as = axisSource(o, Array.isArray(boxesRaw));
  const a = readAxis(as, "x", { data: padded(all), target: 10 });
  a.title = axisTitleOf(o, as);
  const grid = bool(field(o, "grid", "gridlines"), false);
  const names = boxes.map((b) => b.name);
  const nameW = names.some(Boolean) ? Math.min(W * 0.3, Math.max(...names.map((n) => textWidth(n, TICK_SIZE, false, false)))) + 12 : 0;

  const x0 = 14 + nameW;
  const x1 = W - Math.max(14, widestTick(a) / 2 + 4);
  const X = (v: number) => x0 + ((v - a.min) / (a.max - a.min)) * (x1 - x0);
  const boxH = 26;
  const rowH = boxH + 22;
  const top = 10;
  const plotBottom = top + boxes.length * rowH;

  let body = "";
  if (grid) {
    let d = "";
    for (const v of gridValues(a)) d += `M${px(X(v))} ${top}V${px(plotBottom)}`;
    body += el("path", { d, stroke: GRID, "stroke-width": 1, fill: "none" });
  }
  const alts: string[] = [];
  boxes.forEach((b, i) => {
    for (const v of [b.min, b.max, ...b.outliers]) {
      if (v < a.min - 1e-9 || v > a.max + 1e-9) throw new SpecError(`${b.name || "box"}: ${formatNumber(v)} is outside the axis (${formatNumber(a.min)} to ${formatNumber(a.max)})`);
    }
    const cy = top + i * rowH + rowH / 2;
    const yt = cy - boxH / 2;
    const yb = cy + boxH / 2;
    const cap = boxH * 0.3;
    let d = `M${px(X(b.min))} ${px(cy)}H${px(X(b.q1))}M${px(X(b.q3))} ${px(cy)}H${px(X(b.max))}`;
    d += `M${px(X(b.min))} ${px(cy - cap)}V${px(cy + cap)}M${px(X(b.max))} ${px(cy - cap)}V${px(cy + cap)}`;
    body += el("path", { d, stroke: INK, "stroke-width": 1.5, fill: "none" });
    body += el("rect", { x: X(b.q1), y: yt, width: Math.max(0.5, X(b.q3) - X(b.q1)), height: boxH, fill: "#fff", stroke: INK, "stroke-width": 1.5 });
    body += el("path", { d: `M${px(X(b.median))} ${px(yt)}V${px(yb)}`, stroke: INK, "stroke-width": 2, fill: "none" });
    for (const v of b.outliers) body += marker([X(v), cy], "dot", 3.5);
    if (b.name) body += text(x0 - 10, cy, b.name, { size: TICK_SIZE, anchor: "end", valign: "middle", auto: false });
    alts.push(`${b.name ? `${b.name}: ` : ""}minimum ${fmt(b.min)}, first quartile ${fmt(b.q1)}, median ${fmt(b.median)}, third quartile ${fmt(b.q3)}, maximum ${fmt(b.max)}${b.outliers.length ? `, outliers ${listSome(b.outliers.map(fmt), 8)}` : ""}`);
  });
  const ax = hAxis(a, X, x0, x1, plotBottom + 4);
  body += ax.svg;
  let y = plotBottom + 4 + ax.height;
  if (a.title) {
    y += 6;
    for (const line of wrap(a.title, x1 - x0, AXIS_TITLE_SIZE, false, 2)) {
      body += text((x0 + x1) / 2, y, line, { size: AXIS_TITLE_SIZE, anchor: "middle", valign: "top", auto: false });
      y += 16;
    }
  }
  const alt = `Box plot${boxes.length > 1 ? "s" : ""}${a.title ? ` of ${a.title}` : ""}, axis from ${fmt(a.min)} to ${fmt(a.max)}: ${alts.join("; ")}`;
  return { width: W, height: Math.ceil(y + 6), body, defs: "", alt };
}

/** Exposed for tests: the quartile rule. */
export const _summary = summary;

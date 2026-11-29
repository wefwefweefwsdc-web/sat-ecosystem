/**
 * What the renderers share: the drawn-figure shape, axes (reading, grid values, label
 * thinning), markers, the grayscale fills an exam figure uses, and the legend.
 */
import { field, num, optNum, pick, str, bool, SpecError, isObj, type Obj } from "./read";
import { el, formatNumber, pathD, type XY } from "./svg";
import { text, textWidth, type TextOptions } from "./text";

/** A rendered figure before it is wrapped in the root `<svg>`: markup plus its own defs. */
export interface Drawn {
  width: number;
  height: number;
  body: string;
  defs: string;
}

/** A drawn figure and the sentence that describes it to someone who cannot see it. */
export interface Rendered extends Drawn {
  alt: string;
}

/** A number for a description: at most four significant digits. */
export function fmt(v: number): string {
  return formatNumber(Number(v.toPrecision(4)));
}

export function fmtPoint(p: readonly [number, number]): string {
  return `(${fmt(p[0])}, ${fmt(p[1])})`;
}

/** The first `max` items of a list for a description, with "…" when there are more. */
export function listSome(items: readonly string[], max: number): string {
  return items.slice(0, max).join(", ") + (items.length > max ? ", …" : "");
}

export type Pos = "above" | "below" | "left" | "right" | "above_left" | "above_right" | "below_left" | "below_right" | "center";
export const POSITIONS: readonly Pos[] = ["above", "below", "left", "right", "above_left", "above_right", "below_left", "below_right", "center"];
const POS_ALIASES: Readonly<Record<string, Pos>> = {
  top: "above", up: "above", n: "above", north: "above",
  bottom: "below", down: "below", s: "below", south: "below",
  w: "left", west: "left", e: "right", east: "right",
  ne: "above_right", top_right: "above_right", upper_right: "above_right", right_above: "above_right",
  nw: "above_left", top_left: "above_left", upper_left: "above_left", left_above: "above_left",
  se: "below_right", bottom_right: "below_right", lower_right: "below_right", right_below: "below_right",
  sw: "below_left", bottom_left: "below_left", lower_left: "below_left", left_below: "below_left",
  middle: "center", centre: "center", inside: "center", on: "center",
};

/** A label side; anything unrecognised is the default (a label is never worth failing on). */
export function readPos(v: unknown, dflt: Pos): Pos {
  return pick(v, POSITIONS, dflt, POS_ALIASES);
}

/** A label `gap` px from (x, y) on side `pos`. */
export function placeText(x: number, y: number, label: string, pos: Pos, gap: number, o: TextOptions = {}): string {
  const d = gap * 0.75;
  switch (pos) {
    case "above":
      return text(x, y - gap, label, { ...o, anchor: "middle", valign: "bottom" });
    case "below":
      return text(x, y + gap, label, { ...o, anchor: "middle", valign: "top" });
    case "left":
      return text(x - gap, y, label, { ...o, anchor: "end", valign: "middle" });
    case "right":
      return text(x + gap, y, label, { ...o, anchor: "start", valign: "middle" });
    case "above_left":
      return text(x - d, y - d, label, { ...o, anchor: "end", valign: "bottom" });
    case "above_right":
      return text(x + d, y - d, label, { ...o, anchor: "start", valign: "bottom" });
    case "below_left":
      return text(x - d, y + d, label, { ...o, anchor: "end", valign: "top" });
    case "below_right":
      return text(x + d, y + d, label, { ...o, anchor: "start", valign: "top" });
    default:
      return text(x, y, label, { ...o, anchor: "middle", valign: "middle" });
  }
}

/** Per-render context: an id prefix so two figures (or panel cells) never share a def id. */
export interface Ctx {
  id: string;
}

export const INK = "#1a1a1a";
export const GRID = "#cfcfcf";
export const GRID_MAJOR = "#a8a8a8";
export const TICK_SIZE = 12;
export const TITLE_SIZE = 14;
export const AXIS_TITLE_SIZE = 13;

export interface Axis {
  min: number;
  max: number;
  step: number;
  /** Label every k-th grid value; 0 means no tick labels. */
  labelEvery: number;
  title: string;
  /** Explicit labels for some values (`{"value": 0, "label": "O"}`), replacing the number. */
  tickLabels: Map<number, string>;
  /** Grid values as-is, or anchored at the axis minimum when 0 is out of range. */
  anchor: number;
}

/** A step of 1, 2, 2.5 or 5 × 10ⁿ giving about `target` intervals over `span`. */
export function niceStep(span: number, target: number): number {
  if (!(span > 0)) return 1;
  const raw = span / Math.max(1, target);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  const nice = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10;
  return nice * mag;
}

/** Clean float noise: 0.1 * 3 → 0.3. */
export function clean(v: number): number {
  return Number(v.toPrecision(12));
}

/**
 * Read `{min, max, step, label, label_every, labels}`. Missing bounds come from `data` (with
 * zero included when `zero`), rounded out to whole steps.
 */
export function readAxis(
  v: unknown,
  path: string,
  opts: { data?: readonly number[]; zero?: boolean; title?: string; target?: number } = {},
): Axis {
  const o: Obj = isObj(v) ? v : {};
  let min = optNum(field(o, "min", "from", "start"), `${path}.min`);
  let max = optNum(field(o, "max", "to", "end"), `${path}.max`);
  let step = optNum(field(o, "step", "interval", "tick", "grid_step"), `${path}.step`);
  const data = (opts.data ?? []).filter(Number.isFinite);
  if (min === undefined || max === undefined) {
    let lo = data.length ? Math.min(...data) : 0;
    let hi = data.length ? Math.max(...data) : 10;
    if (opts.zero) {
      lo = Math.min(lo, 0);
      hi = Math.max(hi, 0);
    }
    if (lo === hi) hi = lo + 1;
    const s = step ?? niceStep(hi - lo, opts.target ?? 6);
    if (min === undefined) min = Math.floor(clean(lo / s)) * s;
    if (max === undefined) max = Math.ceil(clean(hi / s)) * s;
    if (max === min) max = min + s;
  }
  if (!(max > min)) throw new SpecError(`${path}: max (${max}) must be greater than min (${min})`);
  if (step === undefined) step = niceStep(max - min, opts.target ?? 8);
  if (!(step > 0)) throw new SpecError(`${path}.step must be greater than 0`);
  if ((max - min) / step > 150) throw new SpecError(`${path}.step ${step} is too small for ${min} to ${max} (over 150 grid lines)`);
  const labelsOff = field(o, "labels", "show_labels") !== undefined && !bool(field(o, "labels", "show_labels"), true);
  const every = optNum(field(o, "label_every", "labelEvery", "label_step_count"), `${path}.label_every`);
  const labelStep = optNum(field(o, "label_step", "labelStep"), `${path}.label_step`);
  let labelEvery = labelsOff ? 0 : every !== undefined ? Math.max(0, Math.round(every)) : -1;
  if (!labelsOff && labelStep !== undefined && labelStep > 0) labelEvery = Math.max(1, Math.round(labelStep / step));
  const tickLabels = new Map<number, string>();
  const rawTicks = field(o, "tick_labels", "ticks");
  if (Array.isArray(rawTicks)) {
    rawTicks.slice(0, 200).forEach((t, i) => {
      if (isObj(t)) tickLabels.set(clean(num(field(t, "value", "at"), `${path}.tick_labels[${i}].value`)), str(field(t, "label", "text")));
    });
  }
  const title = str(field(o, "label", "title", "name")) || opts.title || "";
  const anchor = min <= 0 && max >= 0 ? 0 : min;
  return { min, max, step, labelEvery, title, tickLabels, anchor };
}

/**
 * Should an automatic range reach down to 0? Yes for counts and amounts that sit near it, no
 * for years or temperatures far from it, where 0 would squash the data into a corner.
 */
export function wantsZero(data: readonly number[]): boolean {
  const d = data.filter(Number.isFinite);
  if (d.length === 0) return true;
  const lo = Math.min(...d);
  const hi = Math.max(...d);
  if (lo <= 0 && hi >= 0) return true;
  return lo > 0 ? lo <= hi * 0.35 : hi >= lo * 0.35;
}

/** The grid values of an axis, inside [min, max]. */
export function gridValues(a: Axis): number[] {
  const out: number[] = [];
  const k0 = Math.ceil(clean((a.min - a.anchor) / a.step) - 1e-9);
  const k1 = Math.floor(clean((a.max - a.anchor) / a.step) + 1e-9);
  for (let k = k0; k <= k1 && out.length < 400; k++) out.push(clean(a.anchor + k * a.step));
  return out;
}

/**
 * Where an axis gets a tick: its grid values plus any value given an explicit label, so
 * `{"value": 2.5, "label": "Q"}` shows between grid lines.
 */
export function tickValues(a: Axis): number[] {
  const set = new Set(gridValues(a));
  for (const v of a.tickLabels.keys()) if (v >= a.min - 1e-9 && v <= a.max + 1e-9) set.add(v);
  return [...set].sort((p, q) => p - q);
}

/**
 * The label a tick carries ("" for none). Explicit tick labels replace the automatic numbers
 * unless `label_every` was also given.
 */
export function tickLabel(a: Axis, v: number, every: number): string {
  const explicit = a.tickLabels.get(clean(v));
  if (explicit !== undefined) return explicit;
  if (every <= 0) return "";
  if (a.tickLabels.size > 0 && a.labelEvery < 0) return "";
  // Count from the anchor so 0 is always labelled when it is a labelled position.
  const k = Math.round((v - a.anchor) / a.step);
  if (Math.abs(a.anchor + k * a.step - v) > a.step * 1e-6 || k % every !== 0) return "";
  return formatNumber(v);
}

/**
 * How many grid steps between labels, so that labels `minGap` px apart never collide: 1, 2, 5,
 * 10… of the grid step. An explicit `label_every` wins.
 */
export function labelEvery(a: Axis, pxPerStep: number, minGap: number): number {
  if (a.labelEvery >= 0) return a.labelEvery;
  for (const k of [1, 2, 4, 5, 10, 20, 25, 50, 100]) if (k * pxPerStep >= minGap) return k;
  return 100;
}

/** Widest tick label an axis can print, in px. */
export function widestTick(a: Axis, size = TICK_SIZE): number {
  let w = 0;
  for (const v of gridValues(a)) w = Math.max(w, textWidth(a.tickLabels.get(v) ?? formatNumber(v), size));
  return w;
}

export function linear(d0: number, d1: number, r0: number, r1: number): (v: number) => number {
  const k = (r1 - r0) / (d1 - d0);
  return (v) => r0 + (v - d0) * k;
}

export type Marker = "dot" | "open" | "square" | "triangle" | "diamond" | "x" | "none";
export const MARKERS: readonly Marker[] = ["dot", "open", "square", "triangle", "diamond", "x", "none"];

/** One marker at screen point `p`; `r` is the radius of the circle it replaces. */
export function marker(p: XY, kind: Marker, r = 4): string {
  const [x, y] = p;
  switch (kind) {
    case "none":
      return "";
    case "open":
      return el("circle", { cx: x, cy: y, r, fill: "#fff", stroke: INK, "stroke-width": 1.6 });
    case "square":
      return el("rect", { x: x - r, y: y - r, width: 2 * r, height: 2 * r, fill: INK });
    case "triangle": {
      const h = r * 1.25;
      return el("path", { d: pathD([[x, y - h], [x + h, y + h * 0.75], [x - h, y + h * 0.75]], true), fill: INK });
    }
    case "diamond": {
      const h = r * 1.3;
      return el("path", { d: pathD([[x, y - h], [x + h, y], [x, y + h], [x - h, y]], true), fill: INK });
    }
    case "x":
      return el("path", { d: pathD([[x - r, y - r], [x + r, y + r]]) + pathD([[x - r, y + r], [x + r, y - r]]), stroke: INK, "stroke-width": 2 });
    default:
      return el("circle", { cx: x, cy: y, r, fill: INK });
  }
}

/**
 * Fills for series, in order: dark gray, light gray, diagonal hatch, white, dots, cross-hatch,
 * then two more grays. An exam figure is printed in black and white, so series differ by
 * shade and texture, never by hue.
 */
export function seriesFill(ctx: Ctx, i: number, single = false): string {
  if (single) return "#8c8c8c";
  const fills = ["#555", "#c8c8c8", `url(#${ctx.id}hatch)`, "#fff", `url(#${ctx.id}dots)`, `url(#${ctx.id}cross)`, "#8c8c8c", "#e6e6e6"];
  return fills[i % fills.length]!;
}

export function patternDefs(ctx: Ctx): string {
  return (
    `<pattern id="${ctx.id}hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">` +
    `<rect width="6" height="6" fill="#fff"/><path d="M0 0V6" stroke="${INK}" stroke-width="1.6"/></pattern>` +
    `<pattern id="${ctx.id}dots" width="5" height="5" patternUnits="userSpaceOnUse">` +
    `<rect width="5" height="5" fill="#fff"/><circle cx="2.5" cy="2.5" r="1.1" fill="${INK}"/></pattern>` +
    `<pattern id="${ctx.id}cross" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">` +
    `<rect width="6" height="6" fill="#fff"/><path d="M0 0V6M0 3H6" stroke="${INK}" stroke-width="1"/></pattern>`
  );
}

export interface LegendItem {
  label: string;
  kind: "box" | "line" | "marker";
  fill?: string;
  dash?: string;
  marker?: Marker;
}

/**
 * A legend laid out in rows centred in `width`, starting at `y`. Returns its markup and height
 * (0 when there is nothing to show).
 */
export function legend(items: readonly LegendItem[], width: number, y: number): { svg: string; height: number } {
  if (items.length === 0) return { svg: "", height: 0 };
  const size = 12;
  const gap = 18;
  const sw = 22;
  const measured = items.map((it) => ({ it, w: sw + 6 + textWidth(it.label, size, false, false) }));
  const rows: Array<typeof measured> = [];
  let row: typeof measured = [];
  let rowW = 0;
  for (const m of measured) {
    if (row.length > 0 && rowW + gap + m.w > width - 16) {
      rows.push(row);
      row = [];
      rowW = 0;
    }
    rowW += (row.length ? gap : 0) + m.w;
    row.push(m);
  }
  if (row.length) rows.push(row);
  const lh = 20;
  let svg = "";
  rows.forEach((r, ri) => {
    const total = r.reduce((s, m, i) => s + m.w + (i ? gap : 0), 0);
    let x = (width - total) / 2;
    const cy = y + ri * lh + lh / 2;
    for (const { it, w } of r) {
      if (it.kind === "box") {
        svg += el("rect", { x, y: cy - 6, width: sw - 6, height: 12, fill: it.fill ?? "#8c8c8c", stroke: INK, "stroke-width": 1 });
      } else if (it.kind === "line") {
        svg += el("path", { d: `M${x} ${cy}H${x + sw}`, stroke: INK, "stroke-width": 2, "stroke-dasharray": it.dash, fill: "none" });
        if (it.marker && it.marker !== "none") svg += marker([x + sw / 2, cy], it.marker, 3.5);
      } else {
        svg += marker([x + sw / 2 - 4, cy], it.marker ?? "dot", 4);
      }
      svg += text(x + sw + 6, cy, it.label, { size, valign: "middle", auto: false });
      x += w + gap;
    }
  });
  return { svg, height: rows.length * lh + 4 };
}

/** The axis title for a value axis: the explicit one, else nothing. */
export function axisTitle(o: Obj, ...names: string[]): string {
  return str(field(o, ...names));
}

/**
 * `bar_chart` and `histogram` — bars against a value axis.
 *
 * A bar chart has named categories and one or more series (grouped side by side, or `stacked`),
 * vertical unless `horizontal`. A histogram is one series of adjacent bars, labelled under each
 * bar (`labels`) or at the bin boundaries (`edges`, or bins given as `from`/`to`).
 */
import { arr, bool, field, isObj, LIMITS, num, obj, optNum, pick, SpecError, str, width as readWidth, type Obj } from "../read";
import { clamp, el, formatNumber, num as px } from "../svg";
import { text, textWidth, wrap } from "../text";
import {
  AXIS_TITLE_SIZE,
  GRID,
  INK,
  TICK_SIZE,
  fmt,
  gridValues,
  labelEvery,
  legend,
  patternDefs,
  readAxis,
  seriesFill,
  tickLabel,
  tickValues,
  widestTick,
  type Axis,
  type Ctx,
  type LegendItem,
  type Rendered,
} from "../common";

interface Series {
  name: string;
  values: Array<number | null>;
}

interface Bars {
  categories: string[];
  series: Series[];
  horizontal: boolean;
  stacked: boolean;
  /** Histogram: bars touch. */
  adjacent: boolean;
  /** Histogram with numeric bins: labels at the n + 1 boundaries instead of under the bars. */
  edges: number[] | null;
  valueLabels: boolean;
  valueAxis: unknown;
  valueTitle: string;
  categoryTitle: string;
  showLegend: boolean;
  /** For the description: "Bar graph" or "Histogram". */
  noun: string;
}

const HIST_FILL = "#b8b8b8";

function value(v: unknown, path: string): number | null {
  if (v === undefined || v === null || v === "") return null;
  return num(v, path);
}

function strList(v: unknown, path: string, max: number): string[] {
  return arr(v, path, max).map((x) => (isObj(x) ? str(field(x, "label", "name", "text")) : str(x)));
}

/** Values aligned to `categories`: a list, or an object keyed by category. */
function alignedValues(v: unknown, categories: string[] | undefined, path: string): { values: Array<number | null>; keys?: string[] } {
  if (isObj(v)) {
    const keys = Object.keys(v).slice(0, LIMITS.categories);
    if (categories) return { values: categories.map((c) => value(v[c], `${path}.${c}`)) };
    return { values: keys.map((k) => value(v[k], `${path}.${k}`)), keys };
  }
  return { values: arr(v, path, LIMITS.categories).map((x, i) => value(x, `${path}[${i}]`)) };
}

function readBarData(o: Obj): { categories: string[]; series: Series[] } {
  let categories: string[] | undefined;
  const catRaw = field(o, "categories", "labels", "x_labels", "category_labels", "groups");
  if (Array.isArray(catRaw)) categories = strList(catRaw, "categories", LIMITS.categories);
  const series: Series[] = [];
  const sRaw = field(o, "series", "datasets", "data_sets");
  const namesRaw = field(o, "series_names", "legend", "keys");
  const names = Array.isArray(namesRaw) ? strList(namesRaw, "series_names", LIMITS.series) : Array.isArray(sRaw) && sRaw.every((s) => typeof s === "string") ? strList(sRaw, "series", LIMITS.series) : [];
  if (Array.isArray(sRaw) && sRaw.some((s) => isObj(s) || Array.isArray(s))) {
    arr(sRaw, "series", LIMITS.series).forEach((s, i) => {
      const path = `series[${i}]`;
      if (Array.isArray(s)) {
        series.push({ name: names[i] ?? "", values: alignedValues(s, categories, path).values });
        return;
      }
      const so = obj(s, path);
      const got = alignedValues(field(so, "values", "data", "counts", "y"), categories, `${path}.values`);
      if (!categories && got.keys) categories = got.keys;
      series.push({ name: str(field(so, "name", "label", "legend", "title")) || (names[i] ?? ""), values: got.values });
    });
  } else {
    const vRaw = field(o, "values", "counts", "frequencies", "y");
    if (vRaw !== undefined) {
      const got = alignedValues(vRaw, categories, "values");
      if (!categories && got.keys) categories = got.keys;
      series.push({ name: str(field(o, "series_name")) || (names[0] ?? ""), values: got.values });
    } else {
      // Rows: [{"label": "July", "value": 200}], [{"label": "July", "values": [200, 100]}] or [["July", 200, 100]].
      const rows = arr(field(o, "data", "bars", "rows", "items"), "data", LIMITS.categories);
      const cats: string[] = [];
      const cols: Array<Array<number | null>> = [];
      rows.forEach((r, i) => {
        const path = `data[${i}]`;
        let label: string;
        let vals: Array<number | null>;
        if (Array.isArray(r)) {
          label = str(r[0]);
          vals = r.slice(1).map((x, j) => value(x, `${path}[${j + 1}]`));
        } else {
          const ro = obj(r, path);
          label = str(field(ro, "label", "category", "name", "x", "group"));
          const many = field(ro, "values", "counts");
          vals = Array.isArray(many) ? many.map((x, j) => value(x, `${path}.values[${j}]`)) : [value(field(ro, "value", "count", "y", "frequency", "amount"), `${path}.value`)];
        }
        cats.push(label);
        vals.forEach((v, j) => {
          (cols[j] ??= []).push(v);
        });
      });
      if (cols.length > LIMITS.series) throw new SpecError(`data rows have ${cols.length} values each; at most ${LIMITS.series}`);
      categories ??= cats;
      cols.forEach((c, j) => series.push({ name: names[j] ?? "", values: c }));
    }
  }
  if (!categories || categories.length === 0) throw new SpecError(`categories is missing (the label under each bar)`);
  if (series.length === 0) throw new SpecError(`series is missing (the bar heights)`);
  series.forEach((s, i) => {
    if (s.values.length !== categories!.length) {
      throw new SpecError(`${series.length > 1 ? `series[${i}]` : "values"} has ${s.values.length} values for ${categories!.length} categories`);
    }
  });
  return { categories, series };
}

function axisObj(o: Obj, ...names: string[]): unknown {
  return field(o, ...names);
}

function titleFrom(axis: unknown, o: Obj, ...topNames: string[]): string {
  if (isObj(axis)) {
    const t = str(field(axis, "label", "title", "name"));
    if (t) return t;
  }
  return str(field(o, ...topNames));
}

export function renderBarChart(o: Obj, ctx: Ctx, dfltWidth = 440): Rendered {
  const { categories, series } = readBarData(o);
  const horizontal =
    bool(field(o, "horizontal"), false) || pick(field(o, "orientation", "direction"), ["vertical", "horizontal"], "vertical", { h: "horizontal", sideways: "horizontal", v: "vertical", columns: "vertical" }) === "horizontal";
  const valueAxis = horizontal ? axisObj(o, "x", "x_axis", "value_axis", "y", "y_axis") : axisObj(o, "y", "y_axis", "value_axis");
  const catAxis = horizontal ? axisObj(o, "y", "y_axis", "category_axis") : axisObj(o, "x", "x_axis", "category_axis");
  return drawBars(
    o,
    ctx,
    {
      categories,
      series,
      horizontal,
      stacked: bool(field(o, "stacked", "stack"), false),
      adjacent: false,
      edges: null,
      valueLabels: bool(field(o, "value_labels", "show_values", "labels_on_bars", "data_labels"), false),
      valueAxis,
      valueTitle: titleFrom(valueAxis, o, horizontal ? "x_label" : "y_label", "value_label"),
      categoryTitle: titleFrom(catAxis, o, horizontal ? "y_label" : "x_label", "category_label"),
      showLegend: bool(field(o, "show_legend"), series.length > 1 && series.some((s) => s.name)),
      noun: "Bar graph",
    },
    dfltWidth,
  );
}

export function renderHistogram(o: Obj, ctx: Ctx, dfltWidth = 440): Rendered {
  let categories: string[] = [];
  let counts: number[] = [];
  let edges: number[] | null = null;
  const binsRaw = field(o, "bins", "intervals", "data", "bars");
  if (Array.isArray(binsRaw)) {
    const bins = arr(binsRaw, "bins", LIMITS.categories).map((b, i) => obj(b, `bins[${i}]`));
    const ranged = bins.every((b) => field(b, "from", "start", "min", "low") !== undefined && field(b, "to", "end", "max", "high") !== undefined);
    counts = bins.map((b, i) => num(field(b, "count", "frequency", "value", "y", "height"), `bins[${i}].count`));
    if (ranged) {
      const from = bins.map((b, i) => num(field(b, "from", "start", "min", "low"), `bins[${i}].from`));
      const to = bins.map((b, i) => num(field(b, "to", "end", "max", "high"), `bins[${i}].to`));
      edges = [...from, to[to.length - 1]!];
      for (let i = 0; i < from.length; i++) {
        if (!(to[i]! > from[i]!)) throw new SpecError(`bins[${i}]: "to" must be greater than "from"`);
        if (i > 0 && Math.abs(from[i]! - to[i - 1]!) > 1e-9) throw new SpecError(`bins[${i}].from must equal bins[${i - 1}].to (histogram bins touch)`);
      }
      categories = from.map((f, i) => `${formatNumber(f)}–${formatNumber(to[i]!)}`);
    } else {
      categories = bins.map((b) => str(field(b, "label", "name", "bin", "x", "value_label")));
    }
  } else {
    counts = arr(field(o, "counts", "frequencies", "values", "heights"), "counts", LIMITS.categories).map((c, i) => num(c, `counts[${i}]`));
    const edgesRaw = field(o, "edges", "boundaries", "bin_edges");
    if (Array.isArray(edgesRaw)) {
      edges = arr(edgesRaw, "edges", LIMITS.categories + 1).map((e, i) => num(e, `edges[${i}]`));
      if (edges.length !== counts.length + 1) throw new SpecError(`edges has ${edges.length} values; ${counts.length} bars need ${counts.length + 1}`);
      for (let i = 1; i < edges.length; i++) if (!(edges[i]! > edges[i - 1]!)) throw new SpecError(`edges must increase`);
      categories = counts.map((_, i) => `${formatNumber(edges![i]!)}–${formatNumber(edges![i + 1]!)}`);
    } else {
      const labelsRaw = field(o, "labels", "categories", "bin_labels", "x_labels");
      categories = Array.isArray(labelsRaw) ? strList(labelsRaw, "labels", LIMITS.categories) : counts.map(() => "");
      if (categories.length !== counts.length) throw new SpecError(`labels has ${categories.length} items for ${counts.length} counts`);
    }
  }
  if (counts.length === 0) throw new SpecError(`a histogram needs at least one bin`);
  const valueAxis = axisObj(o, "y", "y_axis", "value_axis");
  const catAxis = axisObj(o, "x", "x_axis");
  return drawBars(
    o,
    ctx,
    {
      categories,
      series: [{ name: "", values: counts }],
      horizontal: false,
      stacked: false,
      adjacent: true,
      edges,
      valueLabels: bool(field(o, "value_labels", "show_values", "data_labels"), false),
      valueAxis,
      valueTitle: titleFrom(valueAxis, o, "y_label", "value_label"),
      categoryTitle: titleFrom(catAxis, o, "x_label", "category_label"),
      showLegend: false,
      noun: "Histogram",
    },
    dfltWidth,
  );
}

function drawBars(o: Obj, ctx: Ctx, b: Bars, dfltWidth: number): Rendered {
  const W = readWidth(o, dfltWidth);
  const n = b.categories.length;
  const k = b.series.length;
  const TICK = 5;

  // The value axis covers every bar (every stack, when stacked) and 0.
  const vals: number[] = [];
  if (b.stacked) {
    for (let i = 0; i < n; i++) {
      let pos = 0;
      let neg = 0;
      for (const s of b.series) {
        const v = s.values[i] ?? 0;
        if (v >= 0) pos += v;
        else neg += v;
      }
      vals.push(pos, neg);
    }
  } else {
    for (const s of b.series) for (const v of s.values) if (v !== null) vals.push(v);
  }
  const va: Axis = readAxis(b.valueAxis, "value axis", { data: vals.length ? vals : [0, 10], zero: true, target: 6 });
  va.title = b.valueTitle;
  const nv = (va.max - va.min) / va.step;
  const base = clamp(0, va.min, va.max);
  const fills = b.series.map((_, j) => (b.adjacent ? HIST_FILL : seriesFill(ctx, j, k === 1)));
  const usesPatterns = fills.some((f) => f.startsWith("url("));
  const wV = widestTick(va);
  const valueLabelSize = 11;

  let body = "";
  let height: number;
  const grid: string[] = [];
  let bars = "";
  let labels = "";
  let axes = "";

  if (!b.horizontal) {
    const yTitleLines = va.title ? wrap(va.title, 240, AXIS_TITLE_SIZE, false, 2) : [];
    const left = 6 + yTitleLines.length * 16 + (yTitleLines.length ? 4 : 0) + wV + TICK + 6;
    const right = b.edges ? Math.max(12, textWidth(formatNumber(b.edges[b.edges.length - 1]!), TICK_SIZE) / 2 + 4) : 12;
    const plotW = Math.max(80, W - left - right);
    const band = plotW / n;
    // Category labels: wrapped under each bar; tilted when a single word is wider than its bar.
    let catLines = b.categories.map((c) => wrap(c, Math.max(20, band - 6), TICK_SIZE, false, 3));
    const widest = Math.max(0, ...catLines.flat().map((l) => textWidth(l, TICK_SIZE, false, false)));
    const tilt = !b.edges && widest > band - 2;
    if (tilt) catLines = b.categories.map((c) => [c]);
    const tiltW = tilt ? Math.max(...b.categories.map((c) => textWidth(c, TICK_SIZE, false, false))) : 0;
    const catH = b.edges ? TICK_SIZE + 2 : tilt ? tiltW * Math.sin(Math.PI / 4) + 10 : Math.max(1, ...catLines.map((l) => l.length)) * 15;
    const xTitleLines = b.categoryTitle ? wrap(b.categoryTitle, plotW, AXIS_TITLE_SIZE, false, 2) : [];
    const top = b.valueLabels ? 18 : 12;
    const hRaw = optNum(field(o, "height"), "height");
    const bottom = TICK + 4 + catH + (xTitleLines.length ? 8 + xTitleLines.length * 16 : 0) + 6;
    const plotH = hRaw !== undefined ? clamp(hRaw - top - bottom, 80, 900) : Math.round(clamp(plotW * 0.62, 150, 420));
    const x0 = left;
    const x1 = left + plotW;
    const y0 = top;
    const y1 = top + plotH;
    const V = (v: number) => y1 - ((clamp(v, va.min, va.max) - va.min) / (va.max - va.min)) * plotH;
    const yb = V(base);

    for (const v of gridValues(va)) if (Math.abs(V(v) - y1) > 0.5) grid.push(`M${px(x0)} ${px(V(v))}H${px(x1)}`);

    const groupW = b.adjacent ? band : b.stacked || k === 1 ? band * 0.6 : band * 0.8;
    const barW = b.stacked || b.adjacent ? groupW : groupW / k;
    for (let i = 0; i < n; i++) {
      const gx = x0 + i * band + (band - groupW) / 2;
      let pos = 0;
      let neg = 0;
      for (let j = 0; j < k; j++) {
        const v = b.series[j]!.values[i];
        if (v === null || v === undefined) continue;
        let from: number;
        let to: number;
        let bx: number;
        if (b.stacked) {
          from = v >= 0 ? pos : neg;
          to = from + v;
          if (v >= 0) pos = to;
          else neg = to;
          bx = gx;
        } else {
          from = base;
          to = v;
          bx = gx + j * barW;
        }
        const ya = V(from);
        const yz = V(to);
        const top_ = Math.min(ya, yz);
        const h = Math.abs(ya - yz);
        if (h > 0.01) bars += el("rect", { x: bx, y: top_, width: barW, height: h, fill: fills[j], stroke: INK, "stroke-width": 1 });
        if (b.valueLabels && !b.stacked) {
          const t = formatNumber(v);
          labels += v >= 0 ? text(bx + barW / 2, yz - 3, t, { size: valueLabelSize, anchor: "middle", valign: "bottom", auto: false }) : text(bx + barW / 2, yz + 3, t, { size: valueLabelSize, anchor: "middle", valign: "top", auto: false });
        }
      }
      if (b.valueLabels && b.stacked && pos > 0) labels += text(gx + groupW / 2, V(pos) - 3, formatNumber(pos), { size: valueLabelSize, anchor: "middle", valign: "bottom", auto: false });
    }

    // Axes and the value ticks.
    let d = `M${px(x0)} ${px(y0)}V${px(y1)}H${px(x1)}`;
    if (va.min < 0 && va.max > 0) d += `M${px(x0)} ${px(yb)}H${px(x1)}`;
    const ev = labelEvery(va, plotH / nv, TICK_SIZE + 6);
    let tickD = "";
    for (const v of tickValues(va)) {
      const t = tickLabel(va, v, ev);
      tickD += `M${px(x0)} ${px(V(v))}h${-(t ? TICK : TICK / 2)}`;
      if (t) axes += text(x0 - TICK - 4, V(v), t, { size: TICK_SIZE, anchor: "end", valign: "middle", auto: false });
    }
    // Category labels (or bin edges).
    if (b.edges) {
      const edges = b.edges;
      const wE = Math.max(...edges.map((e) => textWidth(formatNumber(e), TICK_SIZE)));
      let every = 1;
      while (every < edges.length && every * band < wE + 8) every++;
      edges.forEach((e, i) => {
        const x = x0 + i * band;
        const labelled = i % every === 0;
        tickD += `M${px(x)} ${px(y1)}v${labelled ? TICK : TICK / 2}`;
        if (labelled) axes += text(x, y1 + TICK + 4, formatNumber(e), { size: TICK_SIZE, anchor: "middle", valign: "top", auto: false });
      });
    } else {
      b.categories.forEach((_, i) => {
        const cx = x0 + (i + 0.5) * band;
        if (tilt) {
          const ty = y1 + TICK + 6;
          axes += text(cx + 3, ty, b.categories[i]!, { size: TICK_SIZE, anchor: "end", valign: "top", rotate: -45, auto: false });
        } else {
          catLines[i]!.forEach((line, li) => {
            axes += text(cx, y1 + TICK + 2 + li * 15, line, { size: TICK_SIZE, anchor: "middle", valign: "top", auto: false });
          });
        }
      });
    }
    axes = el("path", { d, stroke: INK, "stroke-width": 1.5, fill: "none" }) + el("path", { d: tickD, stroke: INK, "stroke-width": 1, fill: "none" }) + axes;
    let ty = y1 + TICK + 4 + catH + 8;
    for (const line of xTitleLines) {
      axes += text((x0 + x1) / 2, ty, line, { size: AXIS_TITLE_SIZE, anchor: "middle", valign: "top", auto: false });
      ty += 16;
    }
    yTitleLines.forEach((line, i) => {
      axes += text(6 + AXIS_TITLE_SIZE * 0.8 + i * 16, (y0 + y1) / 2, line, { size: AXIS_TITLE_SIZE, anchor: "middle", rotate: -90, auto: false });
    });
    height = y1 + bottom;
  } else {
    const catW = Math.min(Math.max(60, W * 0.32), 200);
    const catLines = b.categories.map((c) => wrap(c, catW, TICK_SIZE, false, 3));
    const widestCat = Math.max(0, ...catLines.flat().map((l) => textWidth(l, TICK_SIZE, false, false)));
    const yTitleLines = b.categoryTitle ? wrap(b.categoryTitle, 200, AXIS_TITLE_SIZE, false, 2) : [];
    const left = 6 + yTitleLines.length * 16 + (yTitleLines.length ? 4 : 0) + widestCat + 8;
    const right = Math.max(14, widestTick(va) / 2 + 4) + (b.valueLabels ? 26 : 0);
    const plotW = Math.max(80, W - left - right);
    const bandH = clamp(k * 16 + 14, 28, 72);
    const plotH = Math.max(bandH * n, Math.max(...catLines.map((l) => l.length)) * 15 * n);
    const band = plotH / n;
    const xTitleLines = va.title ? wrap(va.title, plotW, AXIS_TITLE_SIZE, false, 2) : [];
    const top = 10;
    const x0 = left;
    const x1 = left + plotW;
    const y0 = top;
    const y1 = top + plotH;
    const V = (v: number) => x0 + ((clamp(v, va.min, va.max) - va.min) / (va.max - va.min)) * plotW;
    const xb = V(base);
    for (const v of gridValues(va)) if (Math.abs(V(v) - x0) > 0.5) grid.push(`M${px(V(v))} ${px(y0)}V${px(y1)}`);
    const groupH = b.stacked || k === 1 ? band * 0.6 : band * 0.8;
    const barH = b.stacked ? groupH : groupH / k;
    for (let i = 0; i < n; i++) {
      const gy = y0 + i * band + (band - groupH) / 2;
      let pos = 0;
      let neg = 0;
      for (let j = 0; j < k; j++) {
        const v = b.series[j]!.values[i];
        if (v === null || v === undefined) continue;
        let from: number;
        let to: number;
        let by: number;
        if (b.stacked) {
          from = v >= 0 ? pos : neg;
          to = from + v;
          if (v >= 0) pos = to;
          else neg = to;
          by = gy;
        } else {
          from = base;
          to = v;
          by = gy + j * barH;
        }
        const xa = V(from);
        const xz = V(to);
        const w = Math.abs(xz - xa);
        if (w > 0.01) bars += el("rect", { x: Math.min(xa, xz), y: by, width: w, height: barH, fill: fills[j], stroke: INK, "stroke-width": 1 });
        if (b.valueLabels && !b.stacked) {
          const t = formatNumber(v);
          labels += v >= 0 ? text(xz + 4, by + barH / 2, t, { size: valueLabelSize, valign: "middle", auto: false }) : text(xz - 4, by + barH / 2, t, { size: valueLabelSize, anchor: "end", valign: "middle", auto: false });
        }
      }
      if (b.valueLabels && b.stacked && pos > 0) labels += text(V(pos) + 4, gy + groupH / 2, formatNumber(pos), { size: valueLabelSize, valign: "middle", auto: false });
    }
    let d = `M${px(x0)} ${px(y0)}V${px(y1)}H${px(x1)}`;
    if (va.min < 0 && va.max > 0) d += `M${px(xb)} ${px(y0)}V${px(y1)}`;
    const ev = labelEvery(va, plotW / nv, widestTick(va) + 10);
    let tickD = "";
    for (const v of tickValues(va)) {
      const t = tickLabel(va, v, ev);
      tickD += `M${px(V(v))} ${px(y1)}v${t ? TICK : TICK / 2}`;
      if (t) axes += text(V(v), y1 + TICK + 4, t, { size: TICK_SIZE, anchor: "middle", valign: "top", auto: false });
    }
    b.categories.forEach((_, i) => {
      const lines = catLines[i]!;
      const cy = y0 + (i + 0.5) * band - ((lines.length - 1) * 15) / 2;
      lines.forEach((line, li) => {
        axes += text(x0 - 8, cy + li * 15, line, { size: TICK_SIZE, anchor: "end", valign: "middle", auto: false });
      });
    });
    axes = el("path", { d, stroke: INK, "stroke-width": 1.5, fill: "none" }) + el("path", { d: tickD, stroke: INK, "stroke-width": 1, fill: "none" }) + axes;
    let ty = y1 + TICK + 4 + TICK_SIZE + 8;
    for (const line of xTitleLines) {
      axes += text((x0 + x1) / 2, ty, line, { size: AXIS_TITLE_SIZE, anchor: "middle", valign: "top", auto: false });
      ty += 16;
    }
    yTitleLines.forEach((line, i) => {
      axes += text(6 + AXIS_TITLE_SIZE * 0.8 + i * 16, (y0 + y1) / 2, line, { size: AXIS_TITLE_SIZE, anchor: "middle", rotate: -90, auto: false });
    });
    height = y1 + TICK + 4 + TICK_SIZE + (xTitleLines.length ? 8 + xTitleLines.length * 16 : 0) + 8;
  }

  body = (grid.length ? el("path", { d: grid.join(""), stroke: GRID, "stroke-width": 1, fill: "none" }) : "") + bars + axes + labels;
  if (b.showLegend) {
    const items: LegendItem[] = b.series.map((s, j) => ({ label: s.name || `Series ${j + 1}`, kind: "box", fill: fills[j] }));
    const lg = legend(items, W, height + 2);
    body += lg.svg;
    if (lg.height) height += lg.height + 4;
  }

  const catNoun = b.categoryTitle ? ` by ${b.categoryTitle}` : "";
  const valNoun = va.title ? ` of ${va.title}` : "";
  const rows = b.categories.map((c, i) => {
    const vs = b.series.map((s) => {
      const v = s.values[i];
      return `${k > 1 && s.name ? `${s.name} ` : ""}${v === null || v === undefined ? "none" : fmt(v)}`;
    });
    return `${c || `bar ${i + 1}`}: ${vs.join(", ")}`;
  });
  // With several series each row has commas of its own, so rows are kept apart with semicolons.
  const sep = k > 1 ? "; " : ", ";
  const listed = rows.slice(0, 16).join(sep) + (rows.length > 16 ? `${sep}…` : "");
  const noun = b.stacked && k > 1 ? `Segmented ${b.noun.toLowerCase()}` : b.noun;
  const alt = `${noun}${valNoun}${catNoun}, axis from ${fmt(va.min)} to ${fmt(va.max)}: ${listed}`;
  return { width: W, height: Math.ceil(height), body, defs: usesPatterns ? patternDefs(ctx) : "", alt };
}

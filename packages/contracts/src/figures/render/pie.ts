/**
 * `pie_chart` (a circle graph) — slices clockwise from twelve o'clock in grayscale fills and
 * textures, each named outside the circle on a leader line, with its percent (or value) inside
 * when it fits and beside the name when it does not. `"legend": true` names them below instead.
 */
import { arr, bool, field, isObj, LIMITS, num, obj, SpecError, str, width as readWidth, type Obj } from "../read";
import { clamp, el, formatNumber, num as px } from "../svg";
import { text, textWidth } from "../text";
import { INK, fmt, legend, listSome, patternDefs, seriesFill, type Ctx, type LegendItem, type Rendered } from "../common";

interface Slice {
  label: string;
  value: number;
}

function readSlices(o: Obj): Slice[] {
  const raw = field(o, "slices", "data", "sectors", "items", "segments");
  if (Array.isArray(raw)) {
    return arr(raw, "slices", LIMITS.slices).map((s, i) => {
      if (Array.isArray(s)) return { label: str(s[0]), value: num(s[1], `slices[${i}][1]`) };
      const so = obj(s, `slices[${i}]`);
      return { label: str(field(so, "label", "name", "category")), value: num(field(so, "value", "percent", "count", "amount", "size"), `slices[${i}].value`) };
    });
  }
  if (isObj(raw)) return Object.entries(raw).slice(0, LIMITS.slices).map(([k, v]) => ({ label: k, value: num(v, `slices.${k}`) }));
  const values = arr(field(o, "values", "percents"), "values", LIMITS.slices).map((v, i) => num(v, `values[${i}]`));
  const labelsRaw = field(o, "labels", "categories");
  const labels = Array.isArray(labelsRaw) ? labelsRaw.map((l) => str(l)) : [];
  return values.map((value, i) => ({ label: labels[i] ?? "", value }));
}

type Show = "none" | "percent" | "value";

export function renderPieChart(o: Obj, ctx: Ctx, dfltWidth = 400): Rendered {
  const W = readWidth(o, dfltWidth);
  const slices = readSlices(o);
  if (slices.length === 0) throw new SpecError("slices is empty");
  for (const s of slices) if (s.value < 0) throw new SpecError(`slice "${s.label}" has a negative value`);
  const total = slices.reduce((t, s) => t + s.value, 0);
  if (!(total > 0)) throw new SpecError("the slices add up to 0");
  const showRaw = field(o, "show_values", "values_shown", "show_percent", "show_percents", "value_labels");
  const looksPercent = Math.abs(total - 100) < 0.6;
  let show: Show = "none";
  if (typeof showRaw === "string") {
    const s = showRaw.trim().toLowerCase();
    show = s.startsWith("percent") || s === "%" ? "percent" : s === "value" || s === "values" || s === "count" || s === "raw" ? "value" : bool(s, false) ? (looksPercent ? "percent" : "value") : "none";
  } else if (bool(showRaw, false)) show = looksPercent ? "percent" : "value";
  const asLegend = bool(field(o, "legend", "show_legend"), false);
  const valueText = (s: Slice) => {
    if (show === "percent") return `${formatNumber(Number(((s.value / total) * 100).toFixed(looksPercent ? 2 : 1)))}%`;
    if (show === "value") return formatNumber(s.value);
    return "";
  };

  const LABEL = 12;
  const outside = slices.map((s) => s.label);
  const widest = asLegend ? 0 : Math.max(0, ...outside.map((l) => textWidth(l, LABEL, false, false) + 40));
  const r = clamp((W - 2 * widest - 16) / 2, 56, 150);
  const cx = W / 2;
  const cy = r + 26;
  const fills = slices.map((_, i) => seriesFill(ctx, i));
  const usesPatterns = fills.some((f) => f.startsWith("url("));

  let wedges = "";
  let inner = "";
  type Lab = { side: 1 | -1; y: number; ax: number; ay: number; text: string };
  const labs: Lab[] = [];
  let a0 = -Math.PI / 2;
  slices.forEach((s, i) => {
    const sweep = (s.value / total) * Math.PI * 2;
    const a1 = a0 + sweep;
    const mid = (a0 + a1) / 2;
    if (sweep >= Math.PI * 2 - 1e-9) {
      wedges += el("circle", { cx, cy, r, fill: fills[i], stroke: INK, "stroke-width": 1.2 });
    } else if (sweep > 0) {
      const p0 = [cx + r * Math.cos(a0), cy + r * Math.sin(a0)] as const;
      const p1 = [cx + r * Math.cos(a1), cy + r * Math.sin(a1)] as const;
      const d = `M${px(cx)} ${px(cy)}L${px(p0[0])} ${px(p0[1])}A${px(r)} ${px(r)} 0 ${sweep > Math.PI ? 1 : 0} 1 ${px(p1[0])} ${px(p1[1])}Z`;
      wedges += el("path", { d, fill: fills[i], stroke: INK, "stroke-width": 1.2, "stroke-linejoin": "round" });
    }
    const v = valueText(s);
    const roomy = sweep * r * 0.62 > textWidth(v, LABEL) + 6 && sweep > 0.32;
    if (v && roomy) inner += text(cx + r * 0.62 * Math.cos(mid), cy + r * 0.62 * Math.sin(mid), v, { size: LABEL, anchor: "middle", valign: "middle", halo: true, bold: true, auto: false });
    const name = s.label + (v && !roomy ? ` (${v})` : "");
    if (!asLegend && name) {
      labs.push({ side: Math.cos(mid) >= 0 ? 1 : -1, y: cy + (r + 16) * Math.sin(mid), ax: cx + r * Math.cos(mid), ay: cy + r * Math.sin(mid), text: name });
    }
    a0 = a1;
  });

  // Names outside, pushed apart on each side so neighbours never overlap.
  let outer = "";
  let bottom = cy + r;
  for (const side of [1, -1] as const) {
    const group = labs.filter((l) => l.side === side).sort((p, q) => p.y - q.y);
    for (let i = 1; i < group.length; i++) group[i]!.y = Math.max(group[i]!.y, group[i - 1]!.y + 16);
    for (const l of group) {
      const dy = l.y - cy;
      const lx = cx + side * Math.sqrt(Math.max(0, (r + 18) ** 2 - Math.min(dy * dy, (r + 18) ** 2))) + side * 4;
      const ex = lx + side * 6;
      outer += el("path", { d: `M${px(l.ax)} ${px(l.ay)}L${px(lx)} ${px(l.y)}H${px(ex)}`, stroke: INK, "stroke-width": 1, fill: "none" });
      outer += text(ex + side * 3, l.y, l.text, { size: LABEL, anchor: side === 1 ? "start" : "end", valign: "middle", auto: false });
      bottom = Math.max(bottom, l.y + 8);
    }
  }
  let height = Math.max(bottom, cy + r) + 14;
  let body = wedges + inner + outer;
  if (asLegend) {
    const items: LegendItem[] = slices.map((s, i) => ({ label: s.label + (valueText(s) && !inner.includes(valueText(s)) ? ` (${valueText(s)})` : ""), kind: "box", fill: fills[i] }));
    const lg = legend(items, W, height);
    body += lg.svg;
    height += lg.height + 4;
  }
  const alt = `Circle graph: ${listSome(
    slices.map((s) => `${s.label || "slice"} ${show === "value" ? fmt(s.value) : `${fmt((s.value / total) * 100)}%`}`),
    LIMITS.slices,
  )}`;
  return { width: W, height: Math.ceil(height), body, defs: usesPatterns ? patternDefs(ctx) : "", alt };
}

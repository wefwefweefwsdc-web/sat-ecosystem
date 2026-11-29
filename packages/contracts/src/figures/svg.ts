/**
 * The few SVG primitives every renderer shares. Nothing here knows what a chart is.
 *
 * Every string that reaches the output goes through `xml()`, and every number through `num()`,
 * so a label can never close an element and a NaN can never reach an attribute.
 */

/** Escape text for XML content and attribute values alike. */
export function xml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** A coordinate or length: two decimals, never `-0`, `NaN` or `Infinity`. */
export function num(v: number): string {
  if (!Number.isFinite(v)) return "0";
  const r = Math.round(v * 100) / 100;
  return Object.is(r, -0) ? "0" : String(r);
}

export type AttrValue = string | number | undefined | null | false;

export function attrs(a: Readonly<Record<string, AttrValue>>): string {
  let out = "";
  for (const [k, v] of Object.entries(a)) {
    if (v === undefined || v === null || v === false) continue;
    out += ` ${k}="${typeof v === "number" ? num(v) : xml(v)}"`;
  }
  return out;
}

/** `<tag a="1"/>`, or `<tag a="1">children</tag>` when children are given (already markup). */
export function el(tag: string, a: Readonly<Record<string, AttrValue>>, children?: string): string {
  return children === undefined ? `<${tag}${attrs(a)}/>` : `<${tag}${attrs(a)}>${children}</${tag}>`;
}

export type XY = readonly [number, number];

/** A path through screen points; `close` joins the last back to the first. */
export function pathD(points: readonly XY[], close = false): string {
  if (points.length === 0) return "";
  let d = "";
  points.forEach(([x, y], i) => {
    d += `${i === 0 ? "M" : "L"}${num(x)} ${num(y)}`;
  });
  return close ? d + "Z" : d;
}

/** Dash patterns, in screen pixels, by name. */
export const DASHES = { solid: undefined, dashed: "7 5", dotted: "2 4" } as const;
export type Dash = keyof typeof DASHES;

/**
 * Format a number the way an exam prints it: no float noise, a real minus sign, and thousands
 * grouped once a number reaches five digits (so a year stays `2010`).
 */
export function formatNumber(v: number): string {
  if (!Number.isFinite(v)) return "";
  let r = Number(v.toPrecision(10));
  if (Object.is(r, -0)) r = 0;
  const abs = Math.abs(r);
  let s: string;
  if (abs !== 0 && (abs >= 1e15 || abs < 1e-6)) {
    s = abs.toExponential(3).replace(/\.?0+e/, "e");
  } else {
    s = String(abs);
    if (abs >= 10000 && !s.includes("e")) {
      const [int = "", frac] = s.split(".");
      s = int.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (frac ? "." + frac : "");
    }
  }
  return (r < 0 ? "−" : "") + s;
}

/** Clamp `v` into [lo, hi]. */
export function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

/** The arrowhead at `tip`, pointing away from `from`: a filled triangle `size` px long. */
export function arrowhead(from: XY, tip: XY, size = 9, fill = "#000"): string {
  const dx = tip[0] - from[0];
  const dy = tip[1] - from[1];
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const bx = tip[0] - ux * size;
  const by = tip[1] - uy * size;
  const w = size * 0.42;
  const pts: XY[] = [tip, [bx - uy * w, by + ux * w], [bx + uy * w, by - ux * w]];
  return el("path", { d: pathD(pts, true), fill });
}

/**
 * Clip the infinite line through `a` and `b` (screen coordinates) to a rectangle, or null when
 * it misses. Liang–Barsky on the parametric line, unbounded in both directions.
 */
export function clipLine(
  a: XY,
  b: XY,
  box: { x0: number; y0: number; x1: number; y1: number },
  bounded = false,
): [XY, XY] | null {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  let t0 = bounded ? 0 : -Infinity;
  let t1 = bounded ? 1 : Infinity;
  const edges: Array<[number, number]> = [
    [-dx, a[0] - box.x0],
    [dx, box.x1 - a[0]],
    [-dy, a[1] - box.y0],
    [dy, box.y1 - a[1]],
  ];
  for (const [p, q] of edges) {
    if (p === 0) {
      if (q < 0) return null;
      continue;
    }
    const t = q / p;
    if (p < 0) {
      if (t > t1) return null;
      if (t > t0) t0 = t;
    } else {
      if (t < t0) return null;
      if (t < t1) t1 = t;
    }
  }
  if (!Number.isFinite(t0) || !Number.isFinite(t1)) return null;
  return [
    [a[0] + t0 * dx, a[1] + t0 * dy],
    [a[0] + t1 * dx, a[1] + t1 * dy],
  ];
}

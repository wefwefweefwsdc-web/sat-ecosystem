/**
 * Lenient readers for figure specs. The JSON came from a language model reading a picture, or
 * from an admin typing, so `"12"` is 12, `"−3/8"` is -0.375, `{"x":1,"y":2}` and `"(1, 2)"`
 * are both the point [1, 2], and `"true"` is true. What cannot be read throws `SpecError` with
 * the path of the field, which is what the reviewer sees in place of the figure.
 */

export class SpecError extends Error {}

export type Obj = Record<string, unknown>;

/** Hard ceilings, so a runaway spec costs a clear error rather than a megabyte of SVG. */
export const LIMITS = {
  points: 1000,
  elements: 60,
  categories: 40,
  series: 8,
  slices: 16,
  panelItems: 9,
  label: 160,
  title: 240,
  magnitude: 1e9,
} as const;

export function isObj(v: unknown): v is Obj {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function obj(v: unknown, path: string): Obj {
  if (!isObj(v)) throw new SpecError(`${path} must be an object`);
  return v;
}

/** A field under any of several spellings (`x_label` / `xLabel` / `xlabel`). */
export function field(o: Obj, ...names: string[]): unknown {
  for (const n of names) if (Object.prototype.hasOwnProperty.call(o, n) && o[n] !== undefined && o[n] !== null) return o[n];
  return undefined;
}

function parseNumberString(s: string): number {
  const t = s
    .trim()
    .replace(/[−–]/g, "-")
    .replace(/^\+/, "")
    .replace(/(\d),(?=\d{3}(?:\D|$))/g, "$1")
    .replace(/\$|%/g, "");
  if (/^-?\d+(?:\.\d+)?\s*\/\s*-?\d+(?:\.\d+)?$/.test(t)) {
    const [a = "", b = ""] = t.split("/");
    return Number(a) / Number(b);
  }
  if (t === "" || !/^-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?$/i.test(t)) return NaN;
  return Number(t);
}

export function toNumber(v: unknown): number {
  if (typeof v === "number") return v;
  if (typeof v === "string") return parseNumberString(v);
  return NaN;
}

export function num(v: unknown, path: string): number {
  const n = toNumber(v);
  if (!Number.isFinite(n)) throw new SpecError(`${path} must be a number${v === undefined ? "" : ` (got ${JSON.stringify(v)?.slice(0, 40)})`}`);
  if (Math.abs(n) > LIMITS.magnitude) throw new SpecError(`${path} is too large`);
  return n;
}

export function optNum(v: unknown, path: string): number | undefined {
  if (v === undefined || v === null || v === "") return undefined;
  return num(v, path);
}

export function str(v: unknown, max: number = LIMITS.label): string {
  if (v === undefined || v === null) return "";
  if (typeof v === "string") return v.trim().slice(0, max);
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  return "";
}

export function bool(v: unknown, dflt: boolean): boolean {
  if (typeof v === "boolean") return v;
  if (v === "true" || v === 1 || v === "yes") return true;
  if (v === "false" || v === 0 || v === "no") return false;
  return dflt;
}

export function arr(v: unknown, path: string, max: number): unknown[] {
  if (!Array.isArray(v)) throw new SpecError(`${path} must be a list`);
  if (v.length > max) throw new SpecError(`${path} has ${v.length} items; at most ${max}`);
  return v;
}

export function optArr(v: unknown, path: string, max: number): unknown[] {
  if (v === undefined || v === null) return [];
  return arr(v, path, max);
}

/** `[x, y]`, `{x, y}` or `"(x, y)"`. */
export function point(v: unknown, path: string): [number, number] {
  if (Array.isArray(v) && v.length >= 2) return [num(v[0], `${path}[0]`), num(v[1], `${path}[1]`)];
  if (isObj(v) && "x" in v && "y" in v) return [num(v["x"], `${path}.x`), num(v["y"], `${path}.y`)];
  if (typeof v === "string") {
    const m = /^\s*\(?\s*([^,()]+?)\s*,\s*([^,()]+?)\s*\)?\s*$/.exec(v);
    if (m) return [num(m[1], `${path}[0]`), num(m[2], `${path}[1]`)];
  }
  throw new SpecError(`${path} must be a point like [x, y]`);
}

export function points(v: unknown, path: string, max: number = LIMITS.points): Array<[number, number]> {
  return arr(v, path, max).map((p, i) => point(p, `${path}[${i}]`));
}

export function oneOf<T extends string>(v: unknown, options: readonly T[], dflt: T, path: string): T {
  if (v === undefined || v === null || v === "") return dflt;
  const s = String(v).trim().toLowerCase().replace(/[\s-]+/g, "_");
  const hit = options.find((o) => o === s);
  if (!hit) throw new SpecError(`${path} must be one of ${options.join(", ")}`);
  return hit;
}

/**
 * Like `oneOf`, for a cosmetic choice (a marker shape, a label side): an unknown value falls
 * back to the default instead of failing the figure.
 */
export function pick<T extends string>(v: unknown, options: readonly T[], dflt: T, aliases: Readonly<Record<string, T>> = {}): T {
  if (typeof v !== "string" || !v.trim()) return dflt;
  const s = v.trim().toLowerCase().replace(/[\s-]+/g, "_");
  return options.find((o) => o === s) ?? aliases[s] ?? dflt;
}

/** Figure width in px, from the spec or the type's default. */
export function width(o: Obj, dflt: number, lo = 160, hi = 760): number {
  const w = optNum(field(o, "width"), "width");
  return w === undefined ? dflt : Math.min(hi, Math.max(lo, Math.round(w)));
}

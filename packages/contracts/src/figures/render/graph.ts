/**
 * `graph` — the xy-plane: scatterplots and lines of best fit, linear and non-linear functions,
 * piecewise and broken-line graphs, inequalities with their shaded half-planes, circles,
 * polygons and free labels.
 *
 * Two looks, picked from the axis titles unless `style` says: `plane` — axes through the
 * origin with arrowheads, italic `x` and `y` at their ends and `O` at the origin — when the
 * titles are single variables or absent, and `chart` — a left-and-bottom frame with centred
 * titles such as "Time (hours)" — when either title is words. Grid cells are square unless
 * `aspect` says otherwise, as on the exam.
 */
import { arr, bool, field, isObj, LIMITS, obj, oneOf, optNum, pick, point, SpecError, str, toNumber, width as readWidth, type Obj } from "../read";
import { arrowhead, clamp, clipLine, DASHES, el, num as px, pathD, type Dash, type XY } from "../svg";
import { latexToPlain, text, textWidth, wrap } from "../text";
import { compileExpr, linearForm, splitRelation, type Fn2, type Relation } from "../expr";
import {
  AXIS_TITLE_SIZE,
  GRID,
  INK,
  MARKERS,
  TICK_SIZE,
  fmt,
  fmtPoint,
  gridValues,
  labelEvery,
  legend,
  listSome,
  marker,
  placeText,
  readAxis,
  readPos,
  tickLabel,
  tickValues,
  wantsZero,
  widestTick,
  type Ctx,
  type LegendItem,
  type Marker,
  type Pos,
  type Rendered,
} from "../common";

type P = [number, number];
type End = "closed" | "open" | "none";
type Fill = "gray" | "hatch" | "none";

interface Lin {
  a: number;
  b: number;
  c: number;
}

interface Look {
  label: string;
  name: string;
  dash: Dash;
  pos: Pos | undefined;
  /** Where along the element its label sits: an x value on it, or a point of its own. */
  at: number | P | undefined;
}

type Shape =
  | { k: "points"; pts: Array<{ p: P; label: string }>; mk: Marker; r: number; pos: Pos; look: Look; desc: string }
  | { k: "line"; lin: Lin; via: P[]; look: Look; desc: string }
  | { k: "path"; pts: P[]; ends: [End, End]; vertex: Marker | null; look: Look; desc: string }
  | { k: "fn"; f: (x: number) => number; lo: number; hi: number; straight: boolean; ends: [End, End] | null; look: Look; desc: string }
  | { k: "region"; lin: Lin | null; g: ((x: number) => number) | null; via: P[]; rel: Relation; edge: boolean; fill: Fill; look: Look; desc: string }
  | { k: "circle"; c: P; r: number; shaded: boolean; look: Look; desc: string }
  | { k: "polygon"; pts: P[]; shaded: boolean; look: Look; desc: string }
  | { k: "label"; at: P; text: string; pos: Pos; size: number; desc: string };

const SHADE = { fill: "#000", "fill-opacity": 0.17 } as const;
const SHADE_SWATCH = "#d4d4d4";
const STROKE = 2;

/* ───────────────────────────── reading ───────────────────────────── */

function fail(path: string, e: unknown): never {
  throw new SpecError(`${path}: ${e instanceof Error ? e.message : String(e)}`);
}

function compile(src: string, path: string): Fn2 {
  try {
    return compileExpr(src);
  } catch (e) {
    return fail(path, e);
  }
}

const HAS_RELATION = /[<>=≤≥]|\\(?:le|ge|lt|gt|leq|geq|leqslant|geqslant)(?![a-zA-Z])/;
const HAS_INEQUALITY = /[<>≤≥]|\\(?:le|ge|lt|gt|leq|geq|leqslant|geqslant)(?![a-zA-Z])/;
const FN_OF_X = /^\s*[a-zA-Z]\s*\(\s*x\s*\)\s*$/;
const FLIP: Readonly<Record<Relation, Relation>> = { "<": ">", "<=": ">=", ">": "<", ">=": "<=", "=": "=" };

/** `lhs (rel) rhs` as `h = lhs − rhs`; a bare expression is `y = expression`. */
function parseRelation(src: string, path: string): { h: Fn2; rel: Relation | null } {
  let lhs = "y";
  let rhs = src;
  let rel: Relation | null = null;
  if (HAS_RELATION.test(src)) {
    try {
      const r = splitRelation(src);
      lhs = r.lhs;
      rhs = r.rhs;
      rel = r.rel;
    } catch (e) {
      fail(path, e);
    }
  }
  if (FN_OF_X.test(lhs)) lhs = "y";
  if (FN_OF_X.test(rhs)) rhs = "y";
  const L = compile(lhs, path);
  const R = compile(rhs, path);
  return { h: (x, y) => L(x, y) - R(x, y), rel };
}

/**
 * What `h(x, y) = 0` draws: a straight line, and/or `y = g(x)` when h is linear in y. `q` is
 * the sign of y's coefficient (0 when it changes sign) — which way a relation turns once
 * solved for y.
 */
function solve(h: Fn2): { lin: Lin | null; g: ((x: number) => number) | null; q: number } {
  const lin = linearForm(h, () => 0);
  if (lin) {
    const { a, b, c } = lin;
    if (Math.abs(a) < 1e-12 && Math.abs(b) < 1e-12) return { lin: null, g: null, q: 0 };
    return { lin, g: Math.abs(b) > 1e-12 ? (x) => -(a * x + c) / b : null, q: Math.sign(b) };
  }
  let pos = false;
  let neg = false;
  for (const x of [-7.3, -2.3, -0.6, 0.7, 1.9, 3.1, 5.9, 11.2]) {
    const h0 = h(x, 0);
    const d1 = h(x, 1) - h0;
    const d2 = h(x, -2.5) - h0;
    if (!Number.isFinite(h0) || !Number.isFinite(d1) || !Number.isFinite(d2)) continue;
    if (Math.abs(d2 + 2.5 * d1) > 1e-7 * (1 + Math.abs(d2))) return { lin: null, g: null, q: 0 };
    if (d1 > 1e-12) pos = true;
    else if (d1 < -1e-12) neg = true;
  }
  if (!pos && !neg) return { lin: null, g: null, q: 0 };
  const g = (x: number) => {
    const h0 = h(x, 0);
    const k = h(x, 1) - h0;
    return k === 0 ? NaN : -h0 / k;
  };
  return { lin: null, g, q: pos && neg ? 0 : pos ? 1 : -1 };
}

function through(p: P, q: P, path: string): Lin {
  if (p[0] === q[0] && p[1] === q[1]) throw new SpecError(`${path}: the two points are the same`);
  return { a: p[1] - q[1], b: q[0] - p[0], c: p[0] * q[1] - q[0] * p[1] };
}

/** Where a line crosses the axes — points the automatic window should include. */
function intercepts(l: Lin): P[] {
  const out: P[] = [];
  if (Math.abs(l.b) > 1e-12) out.push([0, -l.c / l.b]);
  if (Math.abs(l.a) > 1e-12) out.push([-l.c / l.a, 0]);
  return out;
}

/** `y = 2x − 3`, `x = 4` — a line as an exam would write it. */
function linText(l: Lin): string {
  if (Math.abs(l.b) < 1e-12) return `x = ${fmt(-l.c / l.a)}`;
  const m = -l.a / l.b;
  const k = -l.c / l.b;
  if (Math.abs(m) < 1e-12) return `y = ${fmt(k)}`;
  const coef = Math.abs(m - 1) < 1e-9 ? "" : Math.abs(m + 1) < 1e-9 ? "−" : fmt(m);
  if (Math.abs(k) < 1e-12) return `y = ${coef}x`;
  return `y = ${coef}x ${k < 0 ? "−" : "+"} ${fmt(Math.abs(k))}`;
}

function plainSrc(src: string): string {
  return latexToPlain(src).replace(/\s+/g, " ").trim();
}

function tryPoint(v: unknown): P | undefined {
  try {
    return point(v, "");
  } catch {
    return undefined;
  }
}

function readDash(e: Obj, dflt: Dash): Dash {
  const flag = field(e, "dashed");
  if (flag !== undefined) return bool(flag, false) ? "dashed" : "solid";
  if (bool(field(e, "dotted"), false)) return "dotted";
  return pick(field(e, "line_style", "dash", "stroke_style", "style"), ["solid", "dashed", "dotted"], dflt, {
    broken: "dashed",
    dash: "dashed",
    dot: "dotted",
    dots: "dotted",
  });
}

function readLook(e: Obj, dfltDash: Dash): Look {
  const atRaw = field(e, "label_at", "labelAt", "label_x");
  let at: number | P | undefined;
  if (atRaw !== undefined) {
    const n = toNumber(atRaw);
    at = Number.isFinite(n) ? n : tryPoint(atRaw);
  }
  const posRaw = field(e, "label_position", "label_side", "label_pos", "label_placement");
  return {
    label: str(field(e, "label")),
    name: str(field(e, "name", "legend", "series")),
    dash: readDash(e, dfltDash),
    pos: typeof posRaw === "string" ? readPos(posRaw, "center") : undefined,
    at,
  };
}

function readEnd(v: unknown): End {
  if (v === true) return "closed";
  if (v === false) return "none";
  return pick(v, ["closed", "open", "none"], "none", {
    filled: "closed",
    solid: "closed",
    dot: "closed",
    closed_circle: "closed",
    filled_circle: "closed",
    included: "closed",
    hollow: "open",
    empty: "open",
    open_circle: "open",
    excluded: "open",
  });
}

function readEnds(v: unknown, dflt: End): [End, End] {
  if (Array.isArray(v)) return [v.length > 0 ? readEnd(v[0]) : dflt, v.length > 1 ? readEnd(v[1]) : dflt];
  if (v === undefined) return [dflt, dflt];
  const one = readEnd(v);
  return [one, one];
}

const SIDES = ["above", "below", "left", "right"] as const;
type Side = (typeof SIDES)[number];
const SIDE_ALIASES: Readonly<Record<string, Side>> = {
  up: "above", top: "above", over: "above", greater: "above",
  down: "below", bottom: "below", under: "below", beneath: "below", less: "below",
};

function readSide(v: unknown, path: string): Side {
  if (v === undefined || v === "") throw new SpecError(`${path} is missing: say which side of the boundary is shaded (above, below, left or right)`);
  const s = typeof v === "string" ? v.trim().toLowerCase() : v;
  return oneOf(typeof s === "string" ? (SIDE_ALIASES[s] ?? s) : s, SIDES, "above", path);
}

type Kind = "points" | "line" | "segment" | "function" | "inequality" | "circle" | "polygon" | "label";

const KINDS: Readonly<Record<string, Kind>> = {
  points: "points", point: "points", scatter: "points", scatterplot: "points", scatter_plot: "points", dots: "points",
  dot: "points", data: "points", data_points: "points",
  line: "line", lines: "line", best_fit: "line", line_of_best_fit: "line", best_fit_line: "line", trend_line: "line",
  trendline: "line", regression_line: "line", asymptote: "line", vertical_line: "line", horizontal_line: "line",
  straight_line: "line",
  segment: "segment", segments: "segment", line_segment: "segment", polyline: "segment", path: "segment",
  piecewise: "segment", piecewise_linear: "segment", broken_line: "segment", line_graph: "segment", connected: "segment",
  function: "function", curve: "function", fn: "function", graph: "function", parabola: "function", quadratic: "function",
  exponential: "function", polynomial: "function", absolute_value: "function", equation: "function",
  inequality: "inequality", region: "inequality", shade: "inequality", shaded_region: "inequality", half_plane: "inequality",
  circle: "circle",
  polygon: "polygon", triangle: "polygon", rectangle: "polygon", quadrilateral: "polygon",
  label: "label", text: "label", annotation: "label", note: "label",
};

function kindOf(e: Obj, path: string): { kind: Kind; raw: string } {
  const raw = field(e, "type", "kind", "element");
  if (typeof raw === "string" && raw.trim()) {
    const s = raw.trim().toLowerCase().replace(/[\s-]+/g, "_");
    const kind = KINDS[s];
    if (!kind) {
      throw new SpecError(
        `${path}.type "${raw.slice(0, 30)}" is not a graph element; use points, line, segment, function, inequality, circle, polygon or label`,
      );
    }
    return { kind, raw: s };
  }
  if (field(e, "inequality", "relation", "shade") !== undefined) return { kind: "inequality", raw: "" };
  if (field(e, "center", "centre") !== undefined) return { kind: "circle", raw: "" };
  if (field(e, "expr", "expression", "function", "fn", "f") !== undefined) return { kind: "function", raw: "" };
  if (field(e, "equation", "slope") !== undefined) return { kind: "line", raw: "" };
  if (field(e, "at") !== undefined && field(e, "text") !== undefined) return { kind: "label", raw: "" };
  if (field(e, "points") !== undefined) return { kind: "points", raw: "" };
  throw new SpecError(`${path} needs a "type" (points, line, segment, function, inequality, circle, polygon or label)`);
}

type LineLike = { lin: Lin; desc: string; via: P[] } | { curve: (x: number) => number; desc: string };

/** A straight line from any of the ways one is written, or a curve when the equation is one. */
function readLineLike(e: Obj, path: string): LineLike | null {
  const eq = field(e, "equation", "expr", "expression", "formula", "boundary");
  if (typeof eq === "string" && eq.trim()) {
    const { h, rel } = parseRelation(eq, `${path}.equation`);
    if (rel !== null && rel !== "=") throw new SpecError(`${path}.equation "${eq.slice(0, 40)}" is an inequality; use an inequality element`);
    const shown = plainSrc(rel === "=" ? eq : `y = ${eq}`);
    const s = solve(h);
    if (s.lin) return { lin: s.lin, desc: shown, via: intercepts(s.lin) };
    if (s.g) return { curve: s.g, desc: shown };
    throw new SpecError(`${path}.equation "${eq.slice(0, 40)}" cannot be drawn; write it as y = f(x) (a circle is {"type": "circle"})`);
  }
  const pts = field(e, "points", "through", "passes_through", "boundary");
  if (Array.isArray(pts) && pts.length >= 2 && looksLikePoint(pts[0])) {
    const p = point(pts[0], `${path}.points[0]`);
    const q = point(pts[1], `${path}.points[1]`);
    return { lin: through(p, q, path), desc: `through ${fmtPoint(p)} and ${fmtPoint(q)}`, via: [p, q] };
  }
  const slope = optNum(field(e, "slope", "m"), `${path}.slope`);
  if (slope !== undefined) {
    const at = field(e, "point", "through", "at");
    if (at !== undefined) {
      const p = point(at, `${path}.point`);
      return { lin: { a: slope, b: -1, c: p[1] - slope * p[0] }, desc: `with slope ${fmt(slope)} through ${fmtPoint(p)}`, via: [p] };
    }
    const k = optNum(field(e, "intercept", "y_intercept", "b"), `${path}.intercept`) ?? 0;
    const lin = { a: slope, b: -1, c: k };
    return { lin, desc: linText(lin), via: [[0, k]] };
  }
  const xi = optNum(field(e, "x_intercept"), `${path}.x_intercept`);
  const yi = optNum(field(e, "y_intercept"), `${path}.y_intercept`);
  if (xi !== undefined && yi !== undefined) {
    const lin = through([xi, 0], [0, yi], path);
    return { lin, desc: linText(lin), via: [[xi, 0], [0, yi]] };
  }
  const vx = optNum(field(e, "x"), `${path}.x`);
  if (vx !== undefined) return { lin: { a: 1, b: 0, c: -vx }, desc: `x = ${fmt(vx)}`, via: [[vx, NaN]] };
  const hy = optNum(field(e, "y"), `${path}.y`);
  if (hy !== undefined) return { lin: { a: 0, b: 1, c: -hy }, desc: `y = ${fmt(hy)}`, via: [[NaN, hy]] };
  return null;
}

function readLabeled(e: Obj, path: string): Array<{ p: P; label: string }> {
  const raw = field(e, "points", "coordinates", "coords", "values", "data");
  let list: unknown[];
  if (raw !== undefined) {
    list = arr(raw, `${path}.points`, LIMITS.points);
  } else {
    const xv = field(e, "x");
    const yv = field(e, "y");
    if (Array.isArray(xv) && Array.isArray(yv)) {
      // Columns: {"x": [1, 2, 3], "y": [4, 5, 6]}.
      if (xv.length !== yv.length) throw new SpecError(`${path}: "x" has ${xv.length} values but "y" has ${yv.length}`);
      list = arr(xv, `${path}.x`, LIMITS.points).map((x, i) => [x, yv[i]]);
    } else {
      const single = field(e, "at", "point") ?? (xv !== undefined && yv !== undefined ? [xv, yv] : undefined);
      if (single === undefined) throw new SpecError(`${path}.points is missing`);
      list = [single];
    }
  }
  const labelsRaw = field(e, "labels", "point_labels");
  const labels = Array.isArray(labelsRaw) ? labelsRaw : [];
  return list.map((item, i) => {
    const pp = `${path}.points[${i}]`;
    const nested = isObj(item) ? field(item, "at", "point") : undefined;
    const p = point(nested ?? item, pp);
    let label = str(labels[i]);
    if (!label && Array.isArray(item) && item.length >= 3) label = str(item[2]);
    if (!label && isObj(item)) label = str(field(item, "label", "name", "text"));
    return { p, label };
  });
}

function readShape(e: Obj, path: string): Shape[] {
  const { kind, raw } = kindOf(e, path);
  switch (kind) {
    case "points": {
      const pts = readLabeled(e, path);
      if (pts.length === 1 && !pts[0]!.label) pts[0]!.label = str(field(e, "label"));
      const mk = pick(field(e, "marker", "symbol", "shape"), MARKERS, bool(field(e, "open", "hollow"), false) ? "open" : "dot", {
        circle: "dot", filled: "dot", closed: "dot", solid: "dot", filled_circle: "dot",
        hollow: "open", empty: "open", open_circle: "open", cross: "x", plus: "x",
      });
      const r = clamp(optNum(field(e, "size", "radius", "r"), `${path}.size`) ?? 4, 2, 9);
      const look = readLook(e, "solid");
      const out: Shape[] = [];
      if (bool(field(e, "connect", "connected", "join"), false) && pts.length >= 2) {
        out.push({ k: "path", pts: pts.map((q) => q.p), ends: ["none", "none"], vertex: null, look: { ...look, name: "", label: "" }, desc: "" });
      }
      // "P at (1, 2)"; a label that already spells out its coordinates is said once.
      const bare = (s: string) => s.replace(/\s+/g, "").replace(/[−–]/g, "-").toLowerCase();
      const said = (q: { p: P; label: string }) => {
        const at = fmtPoint(q.p);
        if (!q.label) return at;
        return bare(q.label).includes(bare(at)) ? q.label : `${q.label} at ${at}`;
      };
      const desc = `${pts.length === 1 ? "point" : `${pts.length} points`} ${listSome(pts.map(said), 8)}`;
      out.push({ k: "points", pts, mk, r, pos: readPos(field(e, "label_position", "label_side", "position"), "above_right"), look, desc });
      return out;
    }
    case "line": {
      const got = readLineLike(e, path);
      if (!got) throw new SpecError(`${path}: a line needs "points" (two of them), "slope" and "intercept", "x", "y" or an "equation"`);
      const look = readLook(e, raw === "asymptote" ? "dashed" : "solid");
      const dashWord = look.dash === "solid" ? "" : `${look.dash} `;
      if ("lin" in got) return [{ k: "line", lin: got.lin, via: got.via, look, desc: `${dashWord}line ${got.desc}` }];
      return [{ k: "fn", f: got.curve, lo: -Infinity, hi: Infinity, straight: false, ends: null, look, desc: `${dashWord}graph of ${got.desc}` }];
    }
    case "segment": {
      const pts = arr(field(e, "points", "vertices", "through"), `${path}.points`, LIMITS.points).map((q, i) => point(q, `${path}.points[${i}]`));
      if (pts.length < 2) throw new SpecError(`${path}.points needs at least two points`);
      const vRaw = field(e, "markers", "show_points", "vertex_markers", "dots", "marker");
      const vertex: Marker | null =
        vRaw === undefined || vRaw === false || vRaw === "none" || vRaw === "false" ? null : typeof vRaw === "string" ? pick(vRaw, MARKERS, "dot") : "dot";
      const ends = readEnds(field(e, "ends", "endpoints", "end_points"), "none");
      const look = readLook(e, "solid");
      return [{ k: "path", pts, ends, vertex, look, desc: `${pts.length === 2 ? "segment" : "connected segments"} through ${listSome(pts.map(fmtPoint), 6)}` }];
    }
    case "function": {
      const rawSrc = field(e, "expr", "expression", "function", "fn", "f", "equation", "y");
      const src = typeof rawSrc === "number" ? String(rawSrc) : rawSrc;
      if (typeof src !== "string" || !src.trim()) throw new SpecError(`${path}.expr is missing (for example "x^2 - 4")`);
      const { h, rel } = parseRelation(src, `${path}.expr`);
      if (rel !== null && rel !== "=") throw new SpecError(`${path}.expr "${src.slice(0, 40)}" is an inequality; use an inequality element`);
      const s = solve(h);
      const look = readLook(e, "solid");
      const shown = plainSrc(rel === "=" ? src : `y = ${src}`);
      if (s.lin && !s.g) return [{ k: "line", lin: s.lin, via: intercepts(s.lin), look, desc: `line ${shown}` }];
      const g = s.g;
      if (!g) throw new SpecError(`${path}.expr "${src.slice(0, 40)}" cannot be drawn as a curve; write it as y = f(x) (a circle is {"type": "circle"})`);
      const dom = field(e, "domain", "x_range", "interval");
      let lo: number;
      let hi: number;
      if (Array.isArray(dom)) {
        lo = optNum(dom[0], `${path}.domain[0]`) ?? -Infinity;
        hi = optNum(dom[1], `${path}.domain[1]`) ?? Infinity;
      } else {
        lo = optNum(field(e, "x_min", "from", "start"), `${path}.x_min`) ?? -Infinity;
        hi = optNum(field(e, "x_max", "to", "end"), `${path}.x_max`) ?? Infinity;
      }
      if (lo >= hi) throw new SpecError(`${path}.domain must run from a smaller x to a larger one`);
      const bounded = Number.isFinite(lo) || Number.isFinite(hi);
      const ends = bounded ? readEnds(field(e, "ends", "endpoints", "end_points"), "none") : null;
      const range = bounded ? ` for ${Number.isFinite(lo) ? fmt(lo) : "−∞"} ≤ x ≤ ${Number.isFinite(hi) ? fmt(hi) : "∞"}` : "";
      return [{ k: "fn", f: g, lo, hi, straight: s.lin !== null, ends, look, desc: `graph of ${shown}${range}` }];
    }
    case "inequality": {
      const fillRaw = field(e, "fill", "pattern", "shading", "shade_style");
      const fill: Fill = fillRaw === false || fillRaw === 0 ? "none" : pick(fillRaw, ["gray", "hatch", "none"], "gray", {
        grey: "gray", solid: "gray", shaded: "gray", lines: "hatch", striped: "hatch", stripes: "hatch", hatched: "hatch",
        diagonal: "hatch", empty: "none", no: "none", false: "none", off: "none",
      });
      const edge = bool(field(e, "boundary_line", "show_boundary", "edge"), true);
      const src = field(e, "inequality", "relation", "condition", "expr", "equation");
      if (typeof src === "string" && HAS_INEQUALITY.test(src)) {
        const { h, rel } = parseRelation(src, `${path}.inequality`);
        if (rel === null || rel === "=") throw new SpecError(`${path}.inequality needs <, >, ≤ or ≥`);
        const strict = rel === "<" || rel === ">";
        const look = readLook(e, strict ? "dashed" : "solid");
        const s = solve(h);
        const desc = `the ${strict ? "dashed " : ""}boundary of ${plainSrc(src)} with the region where it holds shaded`;
        if (s.lin) return [{ k: "region", lin: s.lin, g: null, via: intercepts(s.lin), rel, edge, fill, look, desc }];
        if (s.g && s.q !== 0) return [{ k: "region", lin: null, g: s.g, via: [], rel: s.q > 0 ? rel : FLIP[rel], edge, fill, look, desc }];
        throw new SpecError(`${path}.inequality "${src.slice(0, 40)}" cannot be shaded; write it as y < f(x) or as a linear inequality`);
      }
      const side = readSide(field(e, "shade", "side", "shade_side", "shaded_side"), `${path}.shade`);
      const strict = bool(field(e, "strict"), bool(field(e, "dashed"), false));
      const look = readLook(e, strict ? "dashed" : "solid");
      const got = readLineLike(e, path);
      if (!got) throw new SpecError(`${path}: an inequality needs "inequality" (like "y < 2x + 1") or a boundary ("points", "slope", "equation") with "shade"`);
      const desc = `the ${strict ? "dashed " : ""}${"lin" in got ? "line" : "curve"} ${got.desc} with the region ${side} it shaded`;
      if ("curve" in got) {
        if (side === "left" || side === "right") throw new SpecError(`${path}.shade: a curve is shaded "above" or "below"`);
        const rel: Relation = side === "above" ? (strict ? ">" : ">=") : strict ? "<" : "<=";
        return [{ k: "region", lin: null, g: got.curve, via: [], rel, edge, fill, look, desc }];
      }
      const { lin, via } = got;
      const vertical = side === "above" || side === "below";
      const coef = vertical ? lin.b : lin.a;
      if (Math.abs(coef) < 1e-12) {
        throw new SpecError(`${path}.shade "${side}" does not fit a ${vertical ? "vertical" : "horizontal"} line; use ${vertical ? "left or right" : "above or below"}`);
      }
      const positive = (side === "above" || side === "right") === coef > 0;
      const rel: Relation = positive ? (strict ? ">" : ">=") : strict ? "<" : "<=";
      return [{ k: "region", lin, g: null, via, rel, edge, fill, look, desc }];
    }
    case "circle": {
      const c = point(field(e, "center", "centre"), `${path}.center`);
      let r = optNum(field(e, "radius", "r"), `${path}.radius`);
      if (r === undefined) {
        const d = optNum(field(e, "diameter"), `${path}.diameter`);
        if (d !== undefined) r = d / 2;
      }
      if (r === undefined) {
        const t = field(e, "through", "point");
        if (t !== undefined) {
          const q = point(t, `${path}.through`);
          r = Math.hypot(q[0] - c[0], q[1] - c[1]);
        }
      }
      if (r === undefined || !(r > 0)) throw new SpecError(`${path}.radius must be a number greater than 0`);
      const look = readLook(e, "solid");
      return [{ k: "circle", c, r, shaded: bool(field(e, "shaded", "filled", "fill"), false), look, desc: `circle with center ${fmtPoint(c)} and radius ${fmt(r)}` }];
    }
    case "polygon": {
      const pts = arr(field(e, "points", "vertices"), `${path}.points`, LIMITS.points).map((q, i) => point(q, `${path}.points[${i}]`));
      if (pts.length < 3) throw new SpecError(`${path}.points needs at least three vertices`);
      const look = readLook(e, "solid");
      return [{ k: "polygon", pts, shaded: bool(field(e, "shaded", "filled", "fill"), false), look, desc: `polygon with vertices ${listSome(pts.map(fmtPoint), 6)}` }];
    }
    case "label": {
      const posRaw = field(e, "position");
      const atRaw = field(e, "at", "point", "location") ?? (typeof posRaw === "string" ? undefined : posRaw);
      let at: P;
      if (atRaw !== undefined) at = point(atRaw, `${path}.at`);
      else {
        const x = optNum(field(e, "x"), `${path}.x`);
        const y = optNum(field(e, "y"), `${path}.y`);
        if (x === undefined || y === undefined) throw new SpecError(`${path}.at is missing (the point [x, y] the label sits at)`);
        at = [x, y];
      }
      const t = str(field(e, "text", "label", "content"));
      if (!t) throw new SpecError(`${path}.text is missing`);
      const side = field(e, "align", "side", "label_position", "anchor") ?? (typeof posRaw === "string" ? posRaw : undefined);
      const size = clamp(optNum(field(e, "size", "font_size"), `${path}.size`) ?? 13, 9, 22);
      return [{ k: "label", at, text: t, pos: readPos(side, "center"), size, desc: `label ${t}` }];
    }
  }
}

function looksLikePoint(v: unknown): boolean {
  if (Array.isArray(v)) return v.length >= 2 && (typeof v[0] === "number" || typeof v[0] === "string");
  if (typeof v === "string") return /^\s*\(.*,.*\)\s*$/.test(v);
  return isObj(v) && "x" in v && "y" in v && !("type" in v);
}

/** Keys a model writes at the top of a graph instead of inside `elements`, and the element each is. */
const SHORTHANDS: ReadonlyArray<readonly [readonly string[], Kind, string]> = [
  [["lines", "line", "best_fit", "line_of_best_fit", "best_fit_line", "trend_line", "regression_line"], "line", "equation"],
  [["functions", "function", "curves", "curve", "equations"], "function", "expr"],
  [["inequalities", "inequality", "regions", "region"], "inequality", "inequality"],
  [["segments", "segment", "path", "polyline", "piecewise"], "segment", ""],
  [["circles", "circle"], "circle", ""],
  [["polygons", "polygon"], "polygon", ""],
  [["annotations", "texts"], "label", ""],
];

/** Every element of the graph: `elements` plus the shorthands, each as an object. */
function gatherElements(o: Obj): Array<{ e: unknown; path: string }> {
  const out: Array<{ e: unknown; path: string }> = [];
  const listed = field(o, "elements", "items", "objects", "shapes", "layers");
  if (listed !== undefined) arr(listed, "elements", LIMITS.elements).forEach((e, i) => out.push({ e, path: `elements[${i}]` }));
  const pts = field(o, "points", "data", "data_points");
  if (Array.isArray(pts)) out.push({ e: { type: "points", points: pts, labels: field(o, "labels", "point_labels") }, path: "points" });
  for (const [keys, kind, strKey] of SHORTHANDS) {
    for (const key of keys) {
      const v = field(o, key);
      if (v === undefined) continue;
      const one = (x: unknown): unknown => {
        if (typeof x === "string" && strKey) return { type: kind, [strKey]: x };
        if (isObj(x)) return { type: kind, ...x };
        if (Array.isArray(x) && x.length > 0 && looksLikePoint(x[0])) return { type: kind, points: x };
        return x;
      };
      if (Array.isArray(v) && v.length > 0 && looksLikePoint(v[0])) out.push({ e: { type: kind, points: v }, path: key });
      else if (Array.isArray(v)) arr(v, key, LIMITS.elements).forEach((x, i) => out.push({ e: one(x), path: `${key}[${i}]` }));
      else out.push({ e: one(v), path: key });
    }
  }
  if (out.length > LIMITS.elements) throw new SpecError(`a graph has ${out.length} elements; at most ${LIMITS.elements}`);
  return out;
}

/** A bare string element: `"y = 2x + 1"`, `"y > x^2"`. */
function fromString(s: string): Obj {
  return HAS_INEQUALITY.test(s) ? { type: "inequality", inequality: s } : { type: "function", expr: s };
}

/* ───────────────────────────── geometry ───────────────────────────── */

/** Sutherland–Hodgman against one half-plane: the part of `poly` where `f ≥ 0` (or `≤ 0`). */
function halfPlane(poly: readonly P[], f: (p: P) => number, keepPositive: boolean): P[] {
  const out: P[] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    const fa = keepPositive ? f(a) : -f(a);
    const fb = keepPositive ? f(b) : -f(b);
    if (fa >= 0) out.push(a);
    if (fa >= 0 !== fb >= 0) {
      const t = fa / (fa - fb);
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  }
  return out;
}

/* ───────────────────────────── drawing ───────────────────────────── */

function titleOf(axis: unknown, o: Obj, which: "x" | "y"): { text: string; explicit: boolean } {
  if (isObj(axis)) {
    const t = field(axis, "label", "title", "name");
    if (t !== undefined) return { text: str(t), explicit: true };
    if (Object.prototype.hasOwnProperty.call(axis, "label") || Object.prototype.hasOwnProperty.call(axis, "title")) return { text: "", explicit: true };
  }
  const top = field(o, `${which}_label`, `${which}label`, `${which}Label`, `${which}_title`);
  if (top !== undefined) return { text: str(top), explicit: true };
  return { text: "", explicit: false };
}

function sorted(seg: [XY, XY]): [XY, XY] {
  return seg[1][0] >= seg[0][0] ? seg : [seg[1], seg[0]];
}

export function renderGraph(o: Obj, ctx: Ctx, dfltWidth = 400): Rendered {
  const shapes: Shape[] = [];
  for (const { e, path } of gatherElements(o)) shapes.push(...readShape(typeof e === "string" ? fromString(e) : obj(e, path), path));

  const xs: number[] = [];
  const ys: number[] = [];
  const addExtent = (p: readonly [number, number]) => {
    xs.push(p[0]);
    ys.push(p[1]);
  };
  for (const s of shapes) {
    if (s.k === "points") s.pts.forEach((q) => addExtent(q.p));
    else if (s.k === "path" || s.k === "polygon") s.pts.forEach(addExtent);
    else if (s.k === "line" || s.k === "region") s.via.forEach(addExtent);
    else if (s.k === "circle") {
      addExtent([s.c[0] - s.r, s.c[1] - s.r]);
      addExtent([s.c[0] + s.r, s.c[1] + s.r]);
    } else if (s.k === "label") addExtent(s.at);
    else if (s.k === "fn") {
      if (Number.isFinite(s.lo)) xs.push(s.lo);
      if (Number.isFinite(s.hi)) xs.push(s.hi);
    }
  }

  const xo = field(o, "x", "x_axis", "xAxis", "xaxis");
  const yo = field(o, "y", "y_axis", "yAxis", "yaxis");
  const xt = titleOf(xo, o, "x");
  const yt = titleOf(yo, o, "y");
  const wordy = (t: string) => latexToPlain(t).replace(/\s/g, "").length > 2;
  const style = pick(field(o, "style", "look", "axes_style"), ["plane", "chart"] as const, wordy(xt.text) || wordy(yt.text) ? "chart" : "plane", {
    xy: "plane", xy_plane: "plane", coordinate_plane: "plane", cartesian: "plane", grid: "plane",
    frame: "chart", box: "chart", data: "chart", graph: "chart",
  });
  const plane = style === "plane";
  const fx = xs.filter(Number.isFinite);
  const fy = ys.filter(Number.isFinite);
  const xa = readAxis(xo, "x", { data: fx.length ? fx : [-10, 10], zero: plane || wantsZero(fx), target: plane ? 20 : 8 });
  const ya = readAxis(yo, "y", { data: fy.length ? fy : [-10, 10], zero: plane || wantsZero(fy), target: plane ? 20 : 8 });
  xa.title = xt.explicit ? xt.text : plane ? "x" : "";
  ya.title = yt.explicit ? yt.text : plane ? "y" : "";

  const W = readWidth(o, dfltWidth);
  const showGrid = bool(field(o, "grid", "gridlines", "show_grid"), true);
  const aspect = optNum(field(o, "aspect", "aspect_ratio"), "aspect");
  const nx = (xa.max - xa.min) / xa.step;
  const ny = (ya.max - ya.min) / ya.step;
  const ratio = aspect !== undefined ? clamp(aspect, 0.3, 2) : clamp(ny / nx, 0.45, 1.3);
  const wX = widestTick(xa);
  const wY = widestTick(ya);

  // Margins, then the plot box.
  const EXT = 16; // how far a plane axis runs past the grid, arrowhead included
  const TICK = 4;
  const yAxisAt = clamp(0, xa.min, xa.max);
  const xAxisAt = clamp(0, ya.min, ya.max);
  let left: number;
  let right: number;
  let top: number;
  let bottom: number;
  let xTitleLines: string[] = [];
  let yTitleLines: string[] = [];
  if (plane) {
    const xTitleW = xa.title ? textWidth(xa.title, AXIS_TITLE_SIZE) : 0;
    left = Math.max(xa.min < 0 ? EXT + 4 : 8, yAxisAt === xa.min ? wY + 12 : 0, wX / 2 + 4);
    right = Math.max(EXT + 6 + (xTitleW ? xTitleW + 4 : 0), wX / 2 + 4);
    top = EXT + 6 + (ya.title ? AXIS_TITLE_SIZE + 4 : 0);
    bottom = Math.max(ya.min < 0 ? EXT + 4 : 8, xAxisAt === ya.min ? TICK_SIZE + 12 : 8);
  } else {
    top = 10;
    right = Math.max(14, wX / 2 + 4);
    const plotW0 = W - right - (wY + 40);
    yTitleLines = ya.title ? wrap(ya.title, Math.max(80, plotW0 * ratio), AXIS_TITLE_SIZE, false, 2) : [];
    left = 6 + yTitleLines.length * 16 + (yTitleLines.length ? 6 : 0) + wY + TICK + 6;
    xTitleLines = xa.title ? wrap(xa.title, Math.max(80, W - left - right), AXIS_TITLE_SIZE, false, 2) : [];
    bottom = TICK + 5 + TICK_SIZE + (xTitleLines.length ? 8 + xTitleLines.length * 16 : 0) + 4;
  }
  const plotW = Math.max(60, W - left - right);
  const heightRaw = optNum(field(o, "height"), "height");
  const plotH = heightRaw !== undefined ? clamp(heightRaw - top - bottom, 60, 900) : Math.round(plotW * ratio);
  const x0 = left;
  const x1 = left + plotW;
  const y0 = top;
  const y1 = top + plotH;
  const X = (v: number) => x0 + ((v - xa.min) / (xa.max - xa.min)) * plotW;
  const Y = (v: number) => y1 - ((v - ya.min) / (ya.max - ya.min)) * plotH;
  const S = (p: readonly [number, number]): XY => [X(p[0]), Y(p[1])];
  const box = { x0, y0, x1, y1 };
  const inBox = (p: XY, tol = 0.5) => p[0] >= x0 - tol && p[0] <= x1 + tol && p[1] >= y0 - tol && p[1] <= y1 + tol;
  const ySpan = ya.max - ya.min;

  const clipId = `${ctx.id}clip`;
  let defs = `<clipPath id="${clipId}">${el("rect", { x: x0 - 1, y: y0 - 1, width: plotW + 2, height: plotH + 2 })}</clipPath>`;
  let usesHatch = false;
  const clipped = (inner: string) => (inner ? `<g clip-path="url(#${clipId})">${inner}</g>` : "");
  const stroke = (dash: Dash) => ({
    stroke: INK,
    "stroke-width": STROKE,
    "stroke-dasharray": DASHES[dash],
    fill: "none",
    "stroke-linejoin": "round",
    "stroke-linecap": dash === "solid" ? "round" : "butt",
  });

  // ── grid
  let grid = "";
  if (showGrid) {
    let d = "";
    for (const v of gridValues(xa)) d += `M${px(X(v))} ${px(y0)}V${px(y1)}`;
    for (const v of gridValues(ya)) d += `M${px(x0)} ${px(Y(v))}H${px(x1)}`;
    if (plane) d += `M${px(x0)} ${px(y0)}H${px(x1)}V${px(y1)}H${px(x0)}Z`;
    grid = el("path", { d, stroke: GRID, "stroke-width": 1, fill: "none" });
  }

  // ── curves in screen space
  const linSeg = (l: Lin): [XY, XY] | null => {
    if (Math.abs(l.b) > 1e-12) {
      const yAt = (x: number) => -(l.a * x + l.c) / l.b;
      return clipLine(S([xa.min, yAt(xa.min)]), S([xa.max, yAt(xa.max)]), box);
    }
    const x = -l.c / l.a;
    return clipLine(S([x, ya.min]), S([x, ya.max]), box);
  };
  const sample = (f: (x: number) => number, lo: number, hi: number, straight: boolean): XY[][] => {
    const from = Math.max(lo, xa.min);
    const to = Math.min(hi, xa.max);
    if (!(to > from)) return [];
    if (straight) {
      const a = f(from);
      const b = f(to);
      if (!Number.isFinite(a) || !Number.isFinite(b)) return [];
      const seg = clipLine(S([from, a]), S([to, b]), box, true);
      return seg ? [[seg[0], seg[1]]] : [];
    }
    const n = Math.round(clamp(plotW * 1.25, 120, 600));
    const runs: XY[][] = [];
    let cur: XY[] = [];
    let prev: number | undefined;
    for (let i = 0; i <= n; i++) {
      const x = from + ((to - from) * i) / n;
      const y = f(x);
      if (!Number.isFinite(y)) {
        if (cur.length > 1) runs.push(cur);
        cur = [];
        prev = undefined;
        continue;
      }
      // A jump across the whole plot in one step is an asymptote, not a steep stretch.
      if (prev !== undefined && ((prev < ya.min && y > ya.max) || (prev > ya.max && y < ya.min)) && Math.abs(y - prev) > 2 * ySpan) {
        if (cur.length > 1) runs.push(cur);
        cur = [];
      }
      cur.push(S([x, clamp(y, ya.min - ySpan, ya.max + ySpan)]));
      prev = y;
    }
    if (cur.length > 1) runs.push(cur);
    return runs;
  };
  const runsD = (runs: XY[][]) => runs.map((r) => pathD(r)).join("");

  // ── element labels (collected, drawn last)
  let labels = "";
  const labelOpts = { size: 13, halo: true } as const;
  /** A label beside a run of screen points, near `b` (or at `look.at`), on its upper side. */
  const lineLabel = (look: Look, a: XY, b: XY, onLine?: XY) => {
    if (!look.label) return;
    if (Array.isArray(look.at)) {
      const [lx, ly] = S(look.at);
      labels += placeText(lx, ly, look.label, look.pos ?? "center", 8, labelOpts);
      return;
    }
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len;
    const uy = dy / len;
    const pull = onLine ? 0 : Math.min(24, len * 0.18);
    const p: XY = onLine ?? [b[0] - ux * pull, b[1] - uy * pull];
    if (look.pos) {
      labels += placeText(p[0], p[1], look.label, look.pos, 8, labelOpts);
      return;
    }
    let nX = uy;
    let nY = -ux;
    if (nY > 0 || (Math.abs(nY) < 1e-9 && nX < 0)) {
      nX = -nX;
      nY = -nY;
    }
    const w = textWidth(look.label, 13);
    const off = 7 + (Math.abs(nX) * w) / 2 + Math.abs(nY) * 7;
    const cx = clamp(p[0] + nX * off, x0 + w / 2 + 2, x1 - w / 2 - 2);
    const cy = clamp(p[1] + nY * off, y0 + 9, y1 - 9);
    labels += text(cx, cy, look.label, { ...labelOpts, anchor: "middle", valign: "middle" });
  };
  /** The visible end of a sampled curve: its last in-box point and one a little before it. */
  const visibleEnd = (runs: XY[][]): [XY, XY] | null => {
    for (let r = runs.length - 1; r >= 0; r--) {
      const run = runs[r]!;
      for (let i = run.length - 1; i >= 1; i--) if (inBox(run[i]!)) return [run[Math.max(0, i - 3)]!, run[i]!];
    }
    return null;
  };
  const fnLabel = (look: Look, f: (x: number) => number, runs: XY[][]) => {
    if (!look.label) return;
    if (typeof look.at === "number") {
      const x = look.at;
      const y = f(x);
      const h = (xa.max - xa.min) / 200;
      if (Number.isFinite(y)) {
        lineLabel(look, S([x - h, f(x - h)]), S([x + h, f(x + h)]), S([x, y]));
        return;
      }
    }
    const end = visibleEnd(runs);
    if (end) lineLabel(look, end[0], end[1]);
    else if (Array.isArray(look.at)) lineLabel(look, [0, 0], [1, 0]);
  };

  // ── shapes, by layer
  let regions = "";
  let strokes = "";
  let marks = "";
  const legendItems: LegendItem[] = [];
  const endMark = (p: P, kind: End) => {
    if (kind === "none") return;
    const s = S(p);
    if (inBox(s, 1)) marks += marker(s, kind === "open" ? "open" : "dot", 4.5);
  };
  for (const s of shapes) {
    switch (s.k) {
      case "points": {
        for (const q of s.pts) {
          const sp = S(q.p);
          if (!inBox(sp, 1)) continue;
          marks += marker(sp, s.mk, s.r);
          if (q.label) labels += placeText(sp[0], sp[1], q.label, s.pos, s.r + 3, labelOpts);
        }
        if (s.look.name) legendItems.push({ label: s.look.name, kind: "marker", marker: s.mk });
        break;
      }
      case "line": {
        const seg = linSeg(s.lin);
        if (seg) {
          strokes += el("path", { d: pathD(seg), ...stroke(s.look.dash) });
          const onLine = typeof s.look.at === "number" && Math.abs(s.lin.b) > 1e-12 ? S([s.look.at, -(s.lin.a * s.look.at + s.lin.c) / s.lin.b]) : undefined;
          const [a, b] = sorted(seg);
          lineLabel(s.look, a, b, onLine);
        }
        if (s.look.name) legendItems.push({ label: s.look.name, kind: "line", dash: DASHES[s.look.dash] });
        break;
      }
      case "path": {
        const scr = s.pts.map(S);
        strokes += el("path", { d: pathD(scr), ...stroke(s.look.dash) });
        if (s.vertex) for (const q of scr) if (inBox(q, 1)) marks += marker(q, s.vertex, 4);
        endMark(s.pts[0]!, s.ends[0]);
        endMark(s.pts[s.pts.length - 1]!, s.ends[1]);
        if (s.look.label) {
          const mid = Math.max(0, Math.floor((s.pts.length - 2) / 2));
          const a = scr[mid]!;
          const b = scr[mid + 1]!;
          lineLabel(s.look, a, b, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
        }
        if (s.look.name) {
          const item: LegendItem = { label: s.look.name, kind: "line", dash: DASHES[s.look.dash] };
          if (s.vertex) item.marker = s.vertex;
          legendItems.push(item);
        }
        break;
      }
      case "fn": {
        const runs = sample(s.f, s.lo, s.hi, s.straight);
        if (runs.length) strokes += el("path", { d: runsD(runs), ...stroke(s.look.dash) });
        if (s.ends) {
          if (Number.isFinite(s.lo)) endMark([s.lo, s.f(s.lo)], s.ends[0]);
          if (Number.isFinite(s.hi)) endMark([s.hi, s.f(s.hi)], s.ends[1]);
        }
        fnLabel(s.look, s.f, runs);
        if (s.look.name) legendItems.push({ label: s.look.name, kind: "line", dash: DASHES[s.look.dash] });
        break;
      }
      case "region": {
        const fillAttrs = s.fill === "gray" ? SHADE : s.fill === "hatch" ? { fill: `url(#${ctx.id}rhatch)` } : null;
        if (s.fill === "hatch") usesHatch = true;
        const above = s.rel === ">" || s.rel === ">=";
        if (s.lin) {
          const { a, b, c } = s.lin;
          const dx = (xa.max - xa.min) * 0.02;
          const dy = ySpan * 0.02;
          const rect: P[] = [
            [xa.min - dx, ya.min - dy],
            [xa.max + dx, ya.min - dy],
            [xa.max + dx, ya.max + dy],
            [xa.min - dx, ya.max + dy],
          ];
          const poly = halfPlane(rect, (p) => a * p[0] + b * p[1] + c, above);
          if (fillAttrs && poly.length >= 3) regions += el("path", { d: pathD(poly.map(S), true), ...fillAttrs });
          const seg = linSeg(s.lin);
          if (seg && s.edge) strokes += el("path", { d: pathD(seg), ...stroke(s.look.dash) });
          if (seg && !Array.isArray(s.look.at)) {
            const [p0, p1] = sorted(seg);
            lineLabel(s.look, p0, p1);
          }
        } else if (s.g) {
          const runs = sample(s.g, -Infinity, Infinity, false);
          const edgeY = above ? Y(ya.max + ySpan) : Y(ya.min - ySpan);
          if (fillAttrs) {
            let d = "";
            for (const run of runs) {
              const first = run[0]!;
              const last = run[run.length - 1]!;
              d += pathD([...run, [last[0], edgeY], [first[0], edgeY]], true);
            }
            if (d) regions += el("path", { d, ...fillAttrs });
          }
          if (s.edge && runs.length) strokes += el("path", { d: runsD(runs), ...stroke(s.look.dash) });
          if (!Array.isArray(s.look.at)) fnLabel(s.look, s.g, runs);
        }
        if (Array.isArray(s.look.at) && s.look.label) {
          const [lx, ly] = S(s.look.at);
          labels += placeText(lx, ly, s.look.label, s.look.pos ?? "center", 8, labelOpts);
        }
        if (s.look.name) legendItems.push({ label: s.look.name, kind: "box", fill: s.fill === "hatch" ? `url(#${ctx.id}rhatch)` : SHADE_SWATCH });
        break;
      }
      case "circle": {
        const [cx, cy] = S(s.c);
        const rx = (s.r / (xa.max - xa.min)) * plotW;
        const ry = (s.r / ySpan) * plotH;
        const attrs = { ...stroke(s.look.dash), ...(s.shaded ? SHADE : {}) };
        strokes += Math.abs(rx - ry) < 0.5 ? el("circle", { cx, cy, r: rx, ...attrs }) : el("ellipse", { cx, cy, rx, ry, ...attrs });
        if (s.look.label) {
          const ang = Math.PI / 4;
          const lp: XY = Array.isArray(s.look.at) ? S(s.look.at) : [cx + rx * Math.cos(ang), cy - ry * Math.sin(ang)];
          labels += placeText(lp[0], lp[1], s.look.label, s.look.pos ?? "above_right", 6, labelOpts);
        }
        if (s.look.name) legendItems.push({ label: s.look.name, kind: "line", dash: DASHES[s.look.dash] });
        break;
      }
      case "polygon": {
        strokes += el("path", { d: pathD(s.pts.map(S), true), ...stroke(s.look.dash), ...(s.shaded ? SHADE : {}) });
        if (s.look.label) {
          const cx = s.pts.reduce((t, q) => t + q[0], 0) / s.pts.length;
          const cy = s.pts.reduce((t, q) => t + q[1], 0) / s.pts.length;
          const lp = S(Array.isArray(s.look.at) ? s.look.at : [cx, cy]);
          labels += placeText(lp[0], lp[1], s.look.label, s.look.pos ?? "center", 8, labelOpts);
        }
        if (s.look.name) legendItems.push({ label: s.look.name, kind: "box", fill: s.shaded ? SHADE_SWATCH : "#fff" });
        break;
      }
      case "label": {
        const [lx, ly] = S(s.at);
        labels += placeText(lx, ly, s.text, s.pos, 6, { size: s.size, halo: true });
        break;
      }
    }
  }
  if (usesHatch) {
    defs +=
      `<pattern id="${ctx.id}rhatch" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">` +
      `<path d="M0 0V7" stroke="${INK}" stroke-width="1.2" stroke-opacity="0.75"/></pattern>`;
  }

  // ── axes, ticks and their labels
  let axes = "";
  let ticks = "";
  const xTicks = tickValues(xa);
  const yTicks = tickValues(ya);
  if (plane) {
    const ax = X(yAxisAt);
    const ay = Y(xAxisAt);
    const xs0 = xa.min < 0 ? x0 - EXT : x0;
    const xs1 = x1 + EXT;
    const ys0 = y0 - EXT;
    const ys1 = ya.min < 0 ? y1 + EXT : y1;
    axes += el("path", {
      d: `M${px(xs0 + (xa.min < 0 ? 3 : 0))} ${px(ay)}H${px(xs1 - 3)}M${px(ax)} ${px(ys1 - (ya.min < 0 ? 3 : 0))}V${px(ys0 + 3)}`,
      stroke: INK,
      "stroke-width": 1.5,
      fill: "none",
    });
    axes += arrowhead([x1, ay], [xs1, ay], 9, INK) + arrowhead([ax, y1], [ax, ys0], 9, INK);
    if (xa.min < 0) axes += arrowhead([x0, ay], [xs0, ay], 9, INK);
    if (ya.min < 0) axes += arrowhead([ax, y0], [ax, ys1], 9, INK);
    const origin = xa.min <= 0 && xa.max >= 0 && ya.min <= 0 && ya.max >= 0;
    // The "O" sits in the corner below-left of the origin, so the first negative label on each
    // axis must also clear it; on a small graph that means labelling every other grid line.
    const oW = textWidth("O", TICK_SIZE + 1);
    const ex = labelEvery(xa, plotW / nx, Math.max(wX + 8, origin && xa.min < 0 ? wX / 2 + oW + 8 : 0));
    const ey = labelEvery(ya, plotH / ny, Math.max(TICK_SIZE + 5, origin && ya.min < 0 ? 2 * TICK_SIZE : 0));
    let tickD = "";
    for (const v of xTicks) {
      const sx = X(v);
      if (Math.abs(sx - ax) < 0.5) continue;
      tickD += `M${px(sx)} ${px(ay - 3)}V${px(ay + 3)}`;
      const t = tickLabel(xa, v, ex);
      if (t) ticks += text(sx, ay + 5, t, { size: TICK_SIZE, anchor: "middle", valign: "top", halo: true, auto: xa.tickLabels.has(v) });
    }
    for (const v of yTicks) {
      const sy = Y(v);
      if (Math.abs(sy - ay) < 0.5) continue;
      tickD += `M${px(ax - 3)} ${px(sy)}H${px(ax + 3)}`;
      const t = tickLabel(ya, v, ey);
      if (t) ticks += text(ax - 6, sy, t, { size: TICK_SIZE, anchor: "end", valign: "middle", halo: true, auto: ya.tickLabels.has(v) });
    }
    if (origin) {
      ticks += text(ax - 4, ay + 4, "O", { size: TICK_SIZE + 1, anchor: "end", valign: "top", italic: true, halo: true, auto: false });
    } else {
      // Where the axes cross away from the origin, the crossing values still get their labels.
      const tx = tickLabel(xa, yAxisAt, ex);
      const ty = tickLabel(ya, xAxisAt, ey);
      if (tx) ticks += text(ax, ay + 5, tx, { size: TICK_SIZE, anchor: "middle", valign: "top", halo: true });
      if (ty) ticks += text(ax - 6, ay, ty, { size: TICK_SIZE, anchor: "end", valign: "middle", halo: true });
    }
    if (tickD) axes += el("path", { d: tickD, stroke: INK, "stroke-width": 1, fill: "none" });
    if (xa.title) ticks += text(xs1 + 5, ay, xa.title, { size: AXIS_TITLE_SIZE, valign: "middle" });
    if (ya.title) ticks += text(ax, ys0 - 4, ya.title, { size: AXIS_TITLE_SIZE, anchor: "middle", valign: "bottom" });
  } else {
    let d = `M${px(x0)} ${px(y0)}V${px(y1)}H${px(x1)}`;
    if (ya.min < 0 && ya.max > 0) d += `M${px(x0)} ${px(Y(0))}H${px(x1)}`;
    if (xa.min < 0 && xa.max > 0) d += `M${px(X(0))} ${px(y0)}V${px(y1)}`;
    axes += el("path", { d, stroke: INK, "stroke-width": 1.5, fill: "none" });
    const ex = labelEvery(xa, plotW / nx, wX + 10);
    const ey = labelEvery(ya, plotH / ny, TICK_SIZE + 6);
    let tickD = "";
    for (const v of xTicks) {
      const t = tickLabel(xa, v, ex);
      tickD += `M${px(X(v))} ${px(y1)}v${t ? TICK : TICK / 2}`;
      if (t) ticks += text(X(v), y1 + TICK + 4, t, { size: TICK_SIZE, anchor: "middle", valign: "top", auto: xa.tickLabels.has(v) });
    }
    for (const v of yTicks) {
      const t = tickLabel(ya, v, ey);
      tickD += `M${px(x0)} ${px(Y(v))}h${-(t ? TICK : TICK / 2)}`;
      if (t) ticks += text(x0 - TICK - 4, Y(v), t, { size: TICK_SIZE, anchor: "end", valign: "middle", auto: ya.tickLabels.has(v) });
    }
    axes += el("path", { d: tickD, stroke: INK, "stroke-width": 1, fill: "none" });
    let ty = y1 + TICK + 5 + TICK_SIZE + 8;
    for (const line of xTitleLines) {
      ticks += text((x0 + x1) / 2, ty, line, { size: AXIS_TITLE_SIZE, anchor: "middle", valign: "top" });
      ty += 16;
    }
    yTitleLines.forEach((line, i) => {
      ticks += text(6 + AXIS_TITLE_SIZE * 0.8 + i * 16, (y0 + y1) / 2, line, { size: AXIS_TITLE_SIZE, anchor: "middle", rotate: -90 });
    });
  }

  let H = y1 + bottom;
  const lg = legend(legendItems, W, H + 2);
  if (lg.height) H += lg.height + 4;

  const body = grid + clipped(regions) + axes + clipped(strokes) + marks + ticks + labels + lg.svg;

  const xName = plainSrc(xa.title) || "x";
  const yName = plainSrc(ya.title) || "y";
  const descs = shapes.map((s) => s.desc).filter(Boolean);
  const alt =
    `${plane ? "Graph in the xy-plane" : "Graph"}, ${xName} from ${fmt(xa.min)} to ${fmt(xa.max)} and ${yName} from ${fmt(ya.min)} to ${fmt(ya.max)}` +
    (descs.length ? `: ${descs.join("; ")}` : "");
  return { width: W, height: Math.ceil(H), body, defs, alt };
}

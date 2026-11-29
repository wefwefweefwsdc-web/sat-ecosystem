/**
 * `solid` — a three-dimensional figure: a rectangular prism (box) or cube, a triangular prism, a
 * square or rectangular pyramid, a cylinder, a cone, a sphere or a hemisphere.
 *
 * Flat-faced solids are drawn in oblique projection (depth runs up and to the right at half
 * scale), and an edge is dashed when neither face beside it can be seen. Round solids are seen
 * from a little above, with the hidden half of each base dashed. The dimensions set the
 * proportions and label the edge they measure: a number gets the unit ("8 cm"), anything else
 * ("h", "2x") is written as given. A tank can be filled to a level, and a box's corners can be
 * named and joined (a space diagonal, say).
 */
import { bool, field, isObj, SpecError, str, toNumber, width as readWidth, type Obj } from "../read";
import { clamp, DASHES, el, num as px, pathD, type XY } from "../svg";
import { text, textWidth } from "../text";
import { INK, fmt, listSome, type Ctx, type Rendered } from "../common";

export type Shape = "box" | "cube" | "cylinder" | "cone" | "sphere" | "hemisphere" | "pyramid" | "triangular_prism";
export const SHAPES: readonly Shape[] = ["box", "cube", "cylinder", "cone", "sphere", "hemisphere", "pyramid", "triangular_prism"];
export const SHAPE_ALIASES: Readonly<Record<string, Shape>> = {
  rectangular_prism: "box", rectangular_solid: "box", right_rectangular_prism: "box", cuboid: "box", rectangular_box: "box",
  prism: "box", tank: "box", rectangular_tank: "box", aquarium: "box",
  square_pyramid: "pyramid", rectangular_pyramid: "pyramid", right_square_pyramid: "pyramid", right_rectangular_pyramid: "pyramid", right_pyramid: "pyramid",
  right_circular_cylinder: "cylinder", circular_cylinder: "cylinder", cylindrical_tank: "cylinder",
  right_circular_cone: "cone", circular_cone: "cone",
  ball: "sphere", half_sphere: "hemisphere", hemi_sphere: "hemisphere",
  triangle_prism: "triangular_prism", right_triangular_prism: "triangular_prism", wedge: "triangular_prism",
};

type DimKey = "length" | "width" | "height" | "radius" | "diameter" | "side" | "slant" | "base";
const DIM_NAMES: Readonly<Record<DimKey, readonly string[]>> = {
  length: ["length", "l", "len", "base_length"],
  width: ["width", "w", "depth", "base_width", "breadth"],
  height: ["height", "h"],
  radius: ["radius", "r"],
  diameter: ["diameter", "d"],
  side: ["side", "edge", "s", "edge_length", "side_length"],
  slant: ["slant", "slant_height"],
  base: ["base", "b", "triangle_base"],
};
const DIM_KEYS = Object.keys(DIM_NAMES) as DimKey[];

interface Dim {
  value: number | null;
  label: string;
}

type V3 = readonly [number, number, number];

/** Depth recedes at half scale, 35° above the horizontal. */
const DX = 0.5 * Math.cos((35 * Math.PI) / 180);
const DY = 0.5 * Math.sin((35 * Math.PI) / 180);
/** Ellipse height over width for a circle seen from a little above. */
const TILT = 0.3;

const proj = (p: V3): XY => [p[0] + p[2] * DX, p[1] + p[2] * DY];

function readShape(o: Obj): Shape {
  const raw = str(field(o, "shape", "solid", "kind", "object"));
  if (!raw) throw new SpecError(`a solid needs "shape" (${SHAPES.join(", ")})`);
  const s = raw.toLowerCase().replace(/[\s-]+/g, "_");
  const hit = SHAPES.find((x) => x === s) ?? SHAPE_ALIASES[s];
  if (!hit) throw new SpecError(`unknown shape "${raw}" (use ${SHAPES.join(", ")})`);
  return hit;
}

/** A dimension's size (for proportions) and its label (for the figure). */
function readDims(o: Obj): { dims: Record<DimKey, Dim>; widthIsDim: boolean } {
  const nestedRaw = field(o, "dimensions", "dims", "measurements", "size");
  const nested = isObj(nestedRaw);
  const wRaw = o["width"];
  const wNum = toNumber(wRaw);
  // Without a "dimensions" object, a small or lettered top-level "width" is the solid's, not the figure's.
  const widthIsDim = !nested && wRaw !== undefined && wRaw !== null && (!Number.isFinite(wNum) || wNum < 60);
  const labelsRaw = field(o, "labels", "dimension_labels", "edge_labels");
  const labels: Obj = isObj(labelsRaw) ? labelsRaw : {};
  const showLabels = bool(field(o, "show_labels", "label_dimensions"), true);
  const unit = str(field(o, "unit", "units"), 12);
  const out = {} as Record<DimKey, Dim>;
  for (const key of DIM_KEYS) {
    const names = DIM_NAMES[key];
    const raw = nested ? field(nestedRaw, ...names) : field(o, ...(key === "width" && !widthIsDim ? names.filter((n) => n !== "width") : names));
    let value: number | null = null;
    const n = toNumber(raw);
    if (Number.isFinite(n)) value = n;
    else if (typeof raw === "string") {
      const lead = /^\s*(\d+(?:\.\d+)?)\s+[A-Za-z]/.exec(raw);
      if (lead) value = Number(lead[1]);
    }
    if (value !== null && !(value > 0 && value < 1e9)) value = null;
    const lab = field(labels, ...names) ?? field(o, ...names.map((x) => `${x}_label`));
    let label = "";
    if (lab === false) label = "";
    else if (lab !== undefined) label = str(lab, 40);
    else if (typeof raw === "string" && !Number.isFinite(n)) label = raw.trim().slice(0, 40);
    else if (Number.isFinite(n)) label = `${fmt(n)}${unit ? ` ${unit}` : ""}`;
    out[key] = { value, label: showLabels ? label : "" };
  }
  return { dims: out, widthIsDim };
}

/** Sizes for the given dimensions, the missing ones scaled from the defaults to match. */
function sizes(pairs: ReadonlyArray<readonly [number | null, number]>, minRatio = 0.2): number[] {
  const known = pairs.filter((p): p is readonly [number, number] => p[0] !== null);
  const k = known.length ? Math.exp(known.reduce((s, [v, d]) => s + Math.log(v / d), 0) / known.length) : 1;
  const out = pairs.map(([v, d]) => v ?? d * k);
  const max = Math.max(...out);
  return out.map((x) => Math.max(x, max * minRatio));
}

function sub3(a: V3, b: V3): V3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}
function dot3(a: V3, b: V3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}
function cross3(a: V3, b: V3): V3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function mean3(ps: readonly V3[]): V3 {
  const n = ps.length || 1;
  return [ps.reduce((s, p) => s + p[0], 0) / n, ps.reduce((s, p) => s + p[1], 0) / n, ps.reduce((s, p) => s + p[2], 0) / n];
}

/** Each edge of a convex solid, and whether a face beside it faces the viewer. */
function edgesOf(v: readonly V3[], faces: readonly number[][]): Array<{ a: number; b: number; visible: boolean }> {
  const toViewer: V3 = [DX, DY, -1];
  const centre = mean3(v);
  const seen = faces.map((f) => {
    const p0 = v[f[0]!]!;
    const n = cross3(sub3(v[f[1]!]!, p0), sub3(v[f[2]!]!, p0));
    const out = dot3(n, sub3(mean3(f.map((i) => v[i]!)), centre)) < 0 ? -1 : 1;
    return out * dot3(n, toViewer) > 1e-9;
  });
  const edges = new Map<string, { a: number; b: number; visible: boolean }>();
  faces.forEach((f, fi) => {
    f.forEach((i, j) => {
      const k = f[(j + 1) % f.length]!;
      const key = i < k ? `${i}-${k}` : `${k}-${i}`;
      const e = edges.get(key) ?? { a: Math.min(i, k), b: Math.max(i, k), visible: false };
      e.visible = e.visible || seen[fi]!;
      edges.set(key, e);
    });
  });
  return [...edges.values()];
}

/** How far the box centred on (cx, cy) with half-sizes hw, hh stays from segment p-q, in px. */
function boxGap(cx: number, cy: number, hw: number, hh: number, p: XY, q: XY): number {
  const n = Math.max(1, Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1]) / 2));
  let m = Infinity;
  for (let i = 0; i <= n; i++) {
    const x = p[0] + ((q[0] - p[0]) * i) / n;
    const y = p[1] + ((q[1] - p[1]) * i) / n;
    m = Math.min(m, Math.hypot(Math.max(Math.abs(x - cx) - hw, 0), Math.max(Math.abs(y - cy) - hh, 0)));
  }
  return m;
}

/**
 * Where a label beside the inner line a-b goes: its middle, on the right, when that is clear of
 * every edge; otherwise the first spot along the line, on either side, that is; otherwise the
 * roomiest. A pyramid's height runs close to a slant edge at its middle, wider lower down.
 */
function innerSpot(a: XY, b: XY, t: string, size: number, gap: number, edges: ReadonlyArray<readonly [XY, XY]>): { x: number; y: number; dx: number; dy: number } {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  let nx = -(b[1] - a[1]) / len;
  let ny = (b[0] - a[0]) / len;
  if (nx < 0) {
    nx = -nx;
    ny = -ny;
  }
  const hw = textWidth(t, size) / 2;
  const hh = (size * 0.8) / 2;
  let best = { x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2, dx: nx, dy: ny, room: -Infinity };
  for (const f of [0.5, 0.6, 0.4, 0.7, 0.3]) {
    for (const side of [1, -1]) {
      const x = a[0] + (b[0] - a[0]) * f;
      const y = a[1] + (b[1] - a[1]) * f;
      const dx = nx * side;
      const dy = ny * side;
      const ext = Math.abs(dx) * hw + Math.abs(dy) * hh;
      const cx = x + dx * (gap + ext);
      const cy = y + dy * (gap + ext);
      let room = Infinity;
      for (const [p, q] of edges) room = Math.min(room, boxGap(cx, cy, hw, hh, p, q));
      if (room >= 3) return { x, y, dx, dy };
      if (room > best.room) best = { x, y, dx, dy, room };
    }
  }
  return best;
}

/** Collects the markup of one layout pass and how far it reaches, in px. */
class Pen {
  water = "";
  hidden = "";
  lines = "";
  marks = "";
  labels = "";
  x0 = Infinity;
  y0 = Infinity;
  x1 = -Infinity;
  y1 = -Infinity;

  track(x: number, y: number): void {
    this.x0 = Math.min(this.x0, x);
    this.y0 = Math.min(this.y0, y);
    this.x1 = Math.max(this.x1, x);
    this.y1 = Math.max(this.y1, y);
  }

  stroke(d: string, dashed: boolean, width = 1.6): void {
    const s = el("path", { d, stroke: INK, "stroke-width": width, fill: "none", "stroke-dasharray": dashed ? DASHES.dashed : undefined, "stroke-linejoin": "round", "stroke-linecap": dashed ? "butt" : "round" });
    if (dashed) this.hidden += s;
    else this.lines += s;
  }

  seg(a: XY, b: XY, dashed: boolean, width = 1.6): void {
    this.track(a[0], a[1]);
    this.track(b[0], b[1]);
    this.stroke(`M${px(a[0])} ${px(a[1])}L${px(b[0])} ${px(b[1])}`, dashed, width);
  }

  dot(p: XY): void {
    this.marks += el("circle", { cx: p[0], cy: p[1], r: 2.8, fill: INK });
  }

  /** A square corner mark at `at`, its sides along the screen directions `u` and `v`. */
  right(at: XY, u: XY, v: XY, k = 9): void {
    const lu = Math.hypot(u[0], u[1]) || 1;
    const lv = Math.hypot(v[0], v[1]) || 1;
    const a: XY = [at[0] + (u[0] / lu) * k, at[1] + (u[1] / lu) * k];
    const c: XY = [at[0] + (v[0] / lv) * k, at[1] + (v[1] / lv) * k];
    const b: XY = [a[0] + c[0] - at[0], a[1] + c[1] - at[1]];
    this.marks += el("path", { d: pathD([a, b, c]), stroke: INK, "stroke-width": 1.2, fill: "none" });
  }

  /** Text whose nearest edge sits `gap` px from (x, y) in the direction (dx, dy). */
  label(x: number, y: number, dx: number, dy: number, gap: number, t: string, size = 13): void {
    if (!t) return;
    const w = textWidth(t, size);
    const h = size * 0.8;
    const ext = Math.abs(dx) * (w / 2) + Math.abs(dy) * (h / 2);
    const cx = x + dx * (gap + ext);
    const cy = y + dy * (gap + ext);
    this.labels += text(cx, cy, t, { size, anchor: "middle", valign: "middle", halo: true });
    this.track(cx - w / 2, cy - h / 2 - 2);
    this.track(cx + w / 2, cy + h / 2 + 2);
  }

  /** Text beside the middle of a-b, on the side away from `away` (above, failing that). */
  edgeLabel(a: XY, b: XY, t: string, away: XY | null, gap = 5): void {
    if (!t) return;
    const mx = (a[0] + b[0]) / 2;
    const my = (a[1] + b[1]) / 2;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    let nx = -(b[1] - a[1]) / len;
    let ny = (b[0] - a[0]) / len;
    let toward = away ? (away[0] - mx) * nx + (away[1] - my) * ny : 0;
    if (Math.abs(toward) < 0.5) toward = ny > 0 ? 1 : ny < 0 ? -1 : nx < 0 ? 1 : -1;
    if (toward > 0) {
      nx = -nx;
      ny = -ny;
    }
    this.label(mx, my, nx, ny, gap, t, 13);
  }
}

/** A labelled edge or line of a flat-faced solid, in model coordinates. */
interface EdgeLabel {
  a: V3;
  b: V3;
  text: string;
}

interface Flat {
  v: V3[];
  faces: number[][];
  edgeLabels: EdgeLabel[];
  /** Dashed inner lines (a pyramid's height, a triangle's altitude), with a label and a square at `b`. */
  inner: Array<{ a: V3; b: V3; text: string; square: boolean }>;
  /** Square corner marks on the front face: [corner, toward, toward]. */
  squares: Array<[V3, V3, V3]>;
  /** The water polygon and its surface outline, when filled to a level. */
  water: { poly: V3[]; surface: V3[] } | null;
}

export function renderSolid(o: Obj, _ctx: Ctx, dfltWidth = 320): Rendered {
  let shape = readShape(o);
  const { dims, widthIsDim } = readDims(o);
  const W = widthIsDim ? readWidth({ width: field(o, "figure_width", "image_width") }, dfltWidth) : readWidth(o, dfltWidth);
  const unit = str(field(o, "unit", "units"), 12);

  const levelRaw = field(o, "fill_level", "water_level", "filled_to", "liquid_level", "level");
  const fracRaw = field(o, "fill_fraction", "filled_fraction", "fraction_filled");
  const levelLabel = str(field(o, "level_label", "fill_label", "water_label"), 40);

  const vertexNames = (() => {
    const raw = field(o, "vertices", "vertex_labels", "corners", "points");
    if (raw === undefined) return [] as string[];
    if (typeof raw === "string") return raw.match(/[A-Za-z](?:\d+|['′’]+)?/g) ?? [];
    if (!Array.isArray(raw)) throw new SpecError(`vertices must be a list of names, e.g. ["A", "B", "C", "D", "E", "F", "G", "H"]`);
    return raw.map((x) => str(x, 12));
  })();

  if (shape === "box" && dims.side.value !== null && dims.length.value === null && dims.width.value === null && dims.height.value === null) shape = "cube";

  const descParts: string[] = [];
  const said = (name: string, d: Dim) => {
    if (d.label) descParts.push(`${name} ${d.label}`);
  };

  /* ------------------------------------------------- flat-faced solids */
  let flat: Flat | null = null;
  let level: number | null = null;
  const readLevel = (top: number, valueTop: number | null) => {
    const f = toNumber(fracRaw);
    if (Number.isFinite(f) && f > 0) return clamp(f > 1 ? f / 100 : f, 0.02, 1) * top;
    const l = toNumber(levelRaw);
    if (!Number.isFinite(l) || l <= 0) return null;
    // A level in the height's own units; if the height has none, read it as a fraction.
    return valueTop !== null ? clamp((l / valueTop) * top, 0.02 * top, top) : l <= 1 ? clamp(l, 0.02, 1) * top : null;
  };

  let word = "";
  if (shape === "box" || shape === "cube") {
    let L: number;
    let Wd: number;
    let H: number;
    if (shape === "cube") {
      const s = dims.side.value ?? dims.length.value ?? dims.width.value ?? dims.height.value ?? 4;
      L = Wd = H = s;
      word = "Cube";
      said("with edge length", dims.side.label ? dims.side : dims.length);
    } else {
      [L = 6, Wd = 4, H = 3] = sizes([
        [dims.length.value, 6],
        [dims.width.value, 4],
        [dims.height.value, 3],
      ]);
      word = "Rectangular prism";
      said("length", dims.length);
      said("width", dims.width);
      said("height", dims.height);
    }
    const v: V3[] = [
      [0, 0, 0], [L, 0, 0], [L, H, 0], [0, H, 0],
      [0, 0, Wd], [L, 0, Wd], [L, H, Wd], [0, H, Wd],
    ];
    const edgeLabels: EdgeLabel[] = [];
    const lenText = shape === "cube" ? dims.side.label || dims.length.label : dims.length.label;
    if (lenText) edgeLabels.push({ a: v[0]!, b: v[1]!, text: lenText });
    if (dims.height.label && !(shape === "cube" && !dims.side.label && lenText === dims.height.label)) edgeLabels.push({ a: v[0]!, b: v[3]!, text: dims.height.label });
    if (dims.width.label) edgeLabels.push({ a: v[1]!, b: v[5]!, text: dims.width.label });
    level = readLevel(H, shape === "cube" ? dims.side.value ?? dims.height.value : dims.height.value);
    flat = {
      v,
      faces: [[0, 1, 2, 3], [4, 5, 6, 7], [0, 1, 5, 4], [3, 2, 6, 7], [0, 3, 7, 4], [1, 2, 6, 5]],
      edgeLabels,
      inner: [],
      squares: [],
      water:
        level === null
          ? null
          : {
              poly: [[0, 0, 0], [L, 0, 0], [L, 0, Wd], [L, level, Wd], [0, level, Wd], [0, level, 0]],
              surface: [[0, level, 0], [L, level, 0], [L, level, Wd], [0, level, Wd]],
            },
    };
  } else if (shape === "pyramid") {
    const sideV = dims.side.value ?? dims.base.value;
    const [L = 6, Wd = 6, H = 5] = sizes([
      [dims.length.value ?? sideV, 6],
      [dims.width.value ?? sideV ?? dims.length.value, 6],
      [dims.height.value, 5],
    ]);
    const square = dims.width.value === null && !dims.width.label;
    word = square ? "Square pyramid" : "Rectangular pyramid";
    const baseText = dims.length.label || dims.side.label || dims.base.label;
    if (square) said("with base edge", { value: null, label: baseText });
    else {
      said("with base length", { value: null, label: baseText });
      said("width", dims.width);
    }
    said("height", dims.height);
    said("slant height", dims.slant);
    const v: V3[] = [[0, 0, 0], [L, 0, 0], [L, 0, Wd], [0, 0, Wd], [L / 2, H, Wd / 2]];
    const edgeLabels: EdgeLabel[] = [];
    if (baseText) edgeLabels.push({ a: v[0]!, b: v[1]!, text: baseText });
    if (dims.width.label) edgeLabels.push({ a: v[1]!, b: v[2]!, text: dims.width.label });
    const inner: Flat["inner"] = [];
    if (dims.height.label || bool(field(o, "show_height"), false)) inner.push({ a: v[4]!, b: [L / 2, 0, Wd / 2], text: dims.height.label, square: true });
    if (dims.slant.label) inner.push({ a: v[4]!, b: [L / 2, 0, 0], text: dims.slant.label, square: true });
    flat = { v, faces: [[0, 1, 2, 3], [0, 1, 4], [1, 2, 4], [2, 3, 4], [3, 0, 4]], edgeLabels, inner, squares: [], water: null };
  } else if (shape === "triangular_prism") {
    const [B = 6, Ht = 4, Lp = 8] = sizes([
      [dims.base.value ?? dims.width.value, 6],
      [dims.height.value, 4],
      [dims.length.value, 8],
    ]);
    const apexRaw = field(o, "apex", "apex_position", "peak");
    let frac = 0.5;
    if (typeof apexRaw === "string") {
      const s = apexRaw.trim().toLowerCase();
      frac = s === "left" || s === "right_angle_left" ? 0 : s === "right" || s === "right_angle_right" ? 1 : Number.isFinite(toNumber(s)) ? clamp(toNumber(s), 0, 1) : 0.5;
    } else if (typeof apexRaw === "number") frac = clamp(apexRaw, 0, 1);
    if (bool(field(o, "right_triangle", "right_angle"), false) && apexRaw === undefined) frac = 0;
    const a = frac * B;
    word = "Triangular prism";
    const baseText = dims.base.label || dims.width.label;
    said("with triangle base", { value: null, label: baseText });
    said("triangle height", dims.height);
    said("length", dims.length);
    const v: V3[] = [[0, 0, 0], [B, 0, 0], [a, Ht, 0], [0, 0, Lp], [B, 0, Lp], [a, Ht, Lp]];
    const edgeLabels: EdgeLabel[] = [];
    if (baseText) edgeLabels.push({ a: v[0]!, b: v[1]!, text: baseText });
    if (dims.length.label) edgeLabels.push({ a: v[1]!, b: v[4]!, text: dims.length.label });
    const inner: Flat["inner"] = [];
    const squares: Flat["squares"] = [];
    if (frac <= 0.02) {
      if (dims.height.label) edgeLabels.push({ a: v[0]!, b: v[2]!, text: dims.height.label });
      squares.push([v[0]!, v[1]!, v[2]!]);
    } else if (frac >= 0.98) {
      if (dims.height.label) edgeLabels.push({ a: v[1]!, b: v[2]!, text: dims.height.label });
      squares.push([v[1]!, v[0]!, v[2]!]);
    } else if (dims.height.label || bool(field(o, "show_height"), false)) {
      inner.push({ a: v[2]!, b: [a, 0, 0], text: dims.height.label, square: true });
    }
    if (dims.slant.label) edgeLabels.push(frac < 0.5 ? { a: v[1]!, b: v[2]!, text: dims.slant.label } : { a: v[0]!, b: v[2]!, text: dims.slant.label });
    flat = { v, faces: [[0, 1, 2], [3, 4, 5], [0, 1, 4, 3], [1, 2, 5, 4], [0, 2, 5, 3]], edgeLabels, inner, squares, water: null };
  }

  /* ------------------------------------------------------ round solids */
  let r = 1;
  let h = 0;
  const radiusD: Dim = dims.diameter.label && !dims.radius.label ? dims.diameter : dims.radius;
  const useDiameter = radiusD === dims.diameter;
  if (!flat) {
    const rv = dims.radius.value ?? (dims.diameter.value !== null ? dims.diameter.value / 2 : null);
    if (shape === "cylinder" || shape === "cone") {
      const [rr = 3, hh = 6] = sizes(
        [
          [rv, 3],
          [dims.height.value, shape === "cone" ? 5 : 6],
        ],
        0.25,
      );
      r = rr;
      h = hh;
    } else r = rv ?? 4;
    word = shape === "cylinder" ? "Cylinder" : shape === "cone" ? "Cone" : shape === "sphere" ? "Sphere" : "Hemisphere";
    said(useDiameter ? "with diameter" : "with radius", radiusD);
    if (shape === "cylinder" || shape === "cone") said("height", dims.height);
    if (shape === "cone") said("slant height", dims.slant);
    if (shape === "cylinder") level = readLevel(h, dims.height.value);
  }
  const showRadius = !!radiusD.label || bool(field(o, "show_radius"), false);
  const showHeight = !!dims.height.label || bool(field(o, "show_height"), false);
  const ry = r * TILT;

  /* ------------------------------------------- extent in model units */
  let bx0 = Infinity;
  let by0 = Infinity;
  let bx1 = -Infinity;
  let by1 = -Infinity;
  const grow = (p: XY) => {
    bx0 = Math.min(bx0, p[0]);
    by0 = Math.min(by0, p[1]);
    bx1 = Math.max(bx1, p[0]);
    by1 = Math.max(by1, p[1]);
  };
  if (flat) flat.v.forEach((p) => grow(proj(p)));
  else if (shape === "cylinder") {
    grow([-r, -ry]);
    grow([r, h + ry]);
  } else if (shape === "cone") {
    grow([-r, -ry]);
    grow([r, h]);
  } else if (shape === "sphere") {
    grow([-r, -r]);
    grow([r, r]);
  } else {
    grow([-r, -ry]);
    grow([r, r]);
  }
  const bw = bx1 - bx0;
  const bh = by1 - by0;
  const hCap = clamp(W * 1.05, 180, 520);
  const PAD = 6;

  const layout = (s: number): Pen => {
    const pen = new Pen();
    const T = (p: XY): XY => [(p[0] - bx0) * s, (by1 - p[1]) * s];
    if (flat) {
      const f = flat;
      const P = f.v.map((p) => T(proj(p)));
      const centre = T(proj(mean3(f.v)));
      if (f.water) {
        const poly = f.water.poly.map((p) => T(proj(p)));
        pen.water += el("path", { d: pathD(poly, true), fill: "#d9d9d9", stroke: "none" });
        const sf = f.water.surface.map((p) => T(proj(p)));
        pen.marks += el("path", { d: pathD(sf, true), stroke: INK, "stroke-width": 1.1, fill: "none" });
        if (levelLabel) {
          const a = T(proj(f.water.surface[0]!));
          pen.label(a[0], a[1], -1, 0, 6, levelLabel, 13);
        }
      }
      const edges = edgesOf(f.v, f.faces);
      for (const e of edges) pen.seg(P[e.a]!, P[e.b]!, !e.visible);
      for (const l of f.edgeLabels) pen.edgeLabel(T(proj(l.a)), T(proj(l.b)), l.text, centre);
      const outline = edges.map((e) => [P[e.a]!, P[e.b]!] as const);
      for (const l of f.inner) {
        const a = T(proj(l.a));
        const b = T(proj(l.b));
        pen.seg(a, b, true, 1.3);
        if (l.square) {
          // At the foot: one side back up the line, the other along the base (screen-horizontal).
          pen.right(b, [a[0] - b[0], a[1] - b[1]], [1, 0], 8);
        }
        if (l.text) {
          const s = innerSpot(a, b, l.text, 13, 5, outline);
          pen.label(s.x, s.y, s.dx, s.dy, 5, l.text, 13);
        }
      }
      for (const [at, u, w] of f.squares) {
        const c = T(proj(at));
        const pu = T(proj(u));
        const pw = T(proj(w));
        pen.right(c, [pu[0] - c[0], pu[1] - c[1]], [pw[0] - c[0], pw[1] - c[1]], 9);
      }
      vertexNames.forEach((name, i) => {
        const p = P[i];
        if (!name || !p) return;
        let dx = p[0] - centre[0];
        let dy = p[1] - centre[1];
        const len = Math.hypot(dx, dy) || 1;
        dx /= len;
        dy /= len;
        pen.label(p[0], p[1], dx, dy, 4, name, 14);
      });
      for (const sgm of segments) {
        const a = P[sgm.a];
        const b = P[sgm.b];
        if (!a || !b) continue;
        pen.seg(a, b, sgm.dashed, 1.4);
        if (sgm.text) pen.edgeLabel(a, b, sgm.text, null);
      }
      return pen;
    }

    const rx = r * s;
    const rys = ry * s;
    const ell = (c: XY, t0: number, t1: number, move = true) => {
      const p0: XY = [c[0] + rx * Math.cos(t0), c[1] - rys * Math.sin(t0)];
      const p1: XY = [c[0] + rx * Math.cos(t1), c[1] - rys * Math.sin(t1)];
      return `${move ? `M${px(p0[0])} ${px(p0[1])}` : ""}A${px(rx)} ${px(rys)} 0 ${t1 - t0 > Math.PI + 1e-9 ? 1 : 0} 0 ${px(p1[0])} ${px(p1[1])}`;
    };
    const base = T([0, 0]);
    pen.track(base[0] - rx, base[1] - rys);
    pen.track(base[0] + rx, base[1] + rys);

    if (shape === "cylinder") {
      const top = T([0, h]);
      pen.track(top[0] - rx, top[1] - rys);
      if (level !== null) {
        const lv = T([0, level]);
        pen.water += el("path", { d: `M${px(base[0] - rx)} ${px(base[1])}${ell(base, Math.PI, 2 * Math.PI, false)}L${px(lv[0] + rx)} ${px(lv[1])}${ell(lv, 0, Math.PI, false)}Z`, fill: "#d9d9d9", stroke: "none" });
        pen.marks += el("ellipse", { cx: lv[0], cy: lv[1], rx, ry: rys, stroke: INK, "stroke-width": 1.1, fill: "none" });
        if (levelLabel) pen.label(lv[0] - rx, lv[1], -1, 0, 6, levelLabel, 13);
      }
      pen.stroke(ell(base, 0, Math.PI), true);
      pen.stroke(ell(base, Math.PI, 2 * Math.PI), false);
      pen.seg([base[0] - rx, base[1]], [top[0] - rx, top[1]], false);
      pen.seg([base[0] + rx, base[1]], [top[0] + rx, top[1]], false);
      pen.lines += el("ellipse", { cx: top[0], cy: top[1], rx, ry: rys, stroke: INK, "stroke-width": 1.6, fill: "#fff" });
      if (showRadius) {
        const from: XY = useDiameter ? [top[0] - rx, top[1]] : top;
        pen.seg(from, [top[0] + rx, top[1]], false, 1.3);
        pen.dot(top);
        pen.label((from[0] + top[0] + rx) / 2, top[1], 0, -1, 3, radiusD.label, 13);
      }
      if (showHeight) pen.label(base[0] + rx, (base[1] + top[1]) / 2, 1, 0, 6, dims.height.label, 13);
      return pen;
    }

    if (shape === "cone") {
      const apex = T([0, h]);
      pen.track(apex[0], apex[1]);
      const alpha = Math.asin(Math.min(0.95, ry / h));
      const left: XY = [base[0] - rx * Math.cos(alpha), base[1] - rys * Math.sin(alpha)];
      const right: XY = [base[0] + rx * Math.cos(alpha), base[1] - rys * Math.sin(alpha)];
      pen.stroke(ell(base, alpha, Math.PI - alpha), true);
      pen.stroke(ell(base, Math.PI - alpha, 2 * Math.PI + alpha), false);
      pen.seg(apex, left, false);
      pen.seg(apex, right, false);
      if (showHeight) {
        pen.seg(apex, base, true, 1.3);
        pen.right(base, [0, -1], [-1, 0], 8);
        pen.label(base[0], (apex[1] + base[1]) / 2, -1, 0, 5, dims.height.label, 13);
      }
      if (showRadius) {
        const from: XY = useDiameter ? [base[0] - rx, base[1]] : base;
        pen.seg(from, [base[0] + rx, base[1]], true, 1.3);
        pen.dot(base);
        const mid = (from[0] + base[0] + rx) / 2;
        if (rys >= 16) pen.label(mid, base[1], 0, 1, 3, radiusD.label, 13);
        else pen.label(mid, base[1], 0, -1, 3, radiusD.label, 13);
      }
      if (dims.slant.label) pen.edgeLabel(apex, right, dims.slant.label, base);
      return pen;
    }

    if (shape === "sphere") {
      pen.track(base[0] - rx, base[1] - rx);
      pen.track(base[0] + rx, base[1] + rx);
      pen.lines += el("circle", { cx: base[0], cy: base[1], r: rx, stroke: INK, "stroke-width": 1.6, fill: "none" });
      pen.stroke(ell(base, 0, Math.PI), true, 1.3);
      pen.stroke(ell(base, Math.PI, 2 * Math.PI), false, 1.3);
    } else {
      pen.track(base[0] - rx, base[1] - rx);
      pen.stroke(`M${px(base[0] - rx)} ${px(base[1])}A${px(rx)} ${px(rx)} 0 0 1 ${px(base[0] + rx)} ${px(base[1])}`, false);
      pen.stroke(ell(base, 0, Math.PI), true);
      pen.stroke(ell(base, Math.PI, 2 * Math.PI), false);
    }
    if (showRadius) {
      const from: XY = useDiameter ? [base[0] - rx, base[1]] : base;
      pen.seg(from, [base[0] + rx, base[1]], false, 1.3);
      pen.dot(base);
      pen.label((from[0] + base[0] + rx) / 2, base[1], 0, -1, 3, radiusD.label, 13);
    } else if (bool(field(o, "show_center", "center_dot"), shape === "sphere")) pen.dot(base);
    return pen;
  };

  // Segments between named corners of a flat-faced solid (a box's space diagonal, say).
  const segments: Array<{ a: number; b: number; text: string; dashed: boolean }> = [];
  const segRaw = field(o, "segments", "diagonals", "lines");
  if (segRaw !== undefined) {
    if (!flat) throw new SpecError(`segments need a flat-faced solid with named "vertices"`);
    if (!Array.isArray(segRaw)) throw new SpecError(`segments must be a list, e.g. [{"from": "A", "to": "G", "label": "d"}]`);
    const at = (x: unknown, path: string): number => {
      if (typeof x === "number" && Number.isInteger(x) && x >= 0 && x < flat!.v.length) return x;
      const i = typeof x === "string" ? vertexNames.indexOf(x.trim()) : -1;
      if (i < 0 || i >= flat!.v.length) throw new SpecError(`${path}: "${String(x)}" is not one of the named vertices`);
      return i;
    };
    segRaw.slice(0, 12).forEach((x, i) => {
      const path = `segments[${i}]`;
      let a: unknown;
      let b: unknown;
      let t = "";
      let dashed = true;
      if (Array.isArray(x)) [a, b] = x;
      else if (typeof x === "string") [a, b] = x.match(/[A-Za-z](?:\d+|['′’]+)?/g) ?? [];
      else if (isObj(x)) {
        a = field(x, "from", "start", "a");
        b = field(x, "to", "end", "b");
        if (a === undefined || b === undefined) [a, b] = (str(field(x, "name", "between")).match(/[A-Za-z](?:\d+|['′’]+)?/g) ?? []) as unknown[];
        t = str(field(x, "label", "text", "length"), 40);
        dashed = !bool(field(x, "solid"), false) && bool(field(x, "dashed"), true);
      }
      segments.push({ a: at(a, `${path}.from`), b: at(b, `${path}.to`), text: t, dashed });
    });
  }

  const fit = (overW: number, overH: number) => {
    const sx = bw > 0 ? (W - 2 * PAD - overW) / bw : Infinity;
    const sy = bh > 0 ? (hCap - 2 * PAD - overH) / bh : Infinity;
    const s = Math.min(sx, sy);
    return Number.isFinite(s) && s > 0 ? s : 10;
  };
  let s = fit(60, 40);
  let pen = layout(s);
  s = fit(Math.max(0, pen.x1 - pen.x0 - bw * s), Math.max(0, pen.y1 - pen.y0 - bh * s));
  pen = layout(s);
  const contentW = pen.x1 - pen.x0;
  const contentH = pen.y1 - pen.y0;
  const width = Math.max(W, Math.ceil(contentW + 2 * PAD));
  const height = Math.ceil(contentH + 2 * PAD);
  const tx = (width - contentW) / 2 - pen.x0;
  const ty = PAD - pen.y0;
  const body = `<g transform="translate(${px(tx)} ${px(ty)})">${pen.water}${pen.hidden}${pen.lines}${pen.marks}${pen.labels}</g>`;

  let alt = word;
  if (descParts.length) alt += ` ${descParts.join(", ")}`;
  if (level !== null) alt += `, filled ${levelLabel ? `to ${levelLabel}` : "partway"}`;
  if (vertexNames.some(Boolean)) alt += `; corners ${listSome(vertexNames.filter(Boolean), 10)}`;
  if (segments.length) alt += `; ${segments.map((g) => `segment ${vertexNames[g.a] ?? ""}${vertexNames[g.b] ?? ""}${g.text ? ` labeled ${g.text}` : ""}`).join(", ")}`;
  if (unit && !descParts.length) alt += ` (${unit})`;
  return { width, height, body, defs: "", alt };
}

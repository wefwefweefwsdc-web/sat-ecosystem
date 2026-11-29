/**
 * `geometry` — a figure drawn from named points: polygons, segments (with lengths, congruence
 * ticks and parallel marks), lines and rays (arrowheads, a letter at one end), circles, arcs and
 * sectors, angle marks (arcs, right-angle squares, measures) and free labels.
 *
 * Coordinates are math coordinates (x right, y up) in any unit; the figure is scaled to fit
 * with x and y at the same scale, so a right angle looks like one. A point may also be worked
 * out from others — the midpoint of two points, where two lines meet, a fraction of the way
 * along a segment, the foot of a perpendicular, or a point on a circle at a given angle — so
 * the model does not have to compute coordinates it would get slightly wrong.
 *
 * Every point name is drawn beside its point, in the widest empty gap between the lines that
 * leave it, so labels land outside a triangle, beside a line, and away from an angle mark.
 */
import { arr, bool, field, isObj, LIMITS, num, obj, optNum, pick, point as readPoint, SpecError, str, width as readWidth, type Obj } from "../read";
import { arrowhead, clamp, clipLine, DASHES, el, num as px, pathD, type Dash, type XY } from "../svg";
import { text, textWidth } from "../text";
import { INK, listSome, patternDefs, readPos, type Ctx, type Pos, type Rendered } from "../common";

type P = [number, number];

interface PtInfo {
  p: P;
  label: string;
  pos: Pos | null;
  dot: boolean | null;
  hidden: boolean;
}

type Side = "auto" | "inside" | "outside" | Pos;

type GEl =
  | { k: "poly"; v: P[]; names: Array<string | null>; fill: string | null; dash: Dash; sides: string[]; ticks: number[]; desc: string }
  | { k: "seg"; a: P; b: P; an: string | null; bn: string | null; label: string; side: Side; ticks: number; par: number; arrows: 0 | 1 | 2; dash: Dash; desc: string }
  | { k: "line"; a: P; b: P; label: string; labelAt: string; arrows: boolean; ray: boolean; dash: Dash; desc: string }
  | { k: "circle"; c: P; r: number; fill: string | null; dash: Dash; label: string; desc: string }
  | { k: "arc"; c: P; r: number; t0: number; t1: number; sector: boolean; fill: string | null; dash: Dash; label: string; desc: string }
  | { k: "angle"; v: P; a: P; b: P; label: string; right: boolean; arcs: number; fill: string | null; reflex: boolean; radius: number | null; desc: string }
  | { k: "text"; at: P; text: string; pos: Pos | null; size: number; desc: string };

/** A line, ray or segment with a name a reader can see; `rank` orders the choice (lower first). */
interface Carrier {
  a: P;
  b: P;
  kind: "line" | "ray" | "segment";
  name: string;
  rank: number;
}

/** Raised while a derived point waits on one not yet known; never escapes `readPoints`. */
class Pending extends Error {}

const KIND_ALIASES: Readonly<Record<string, string>> = {
  polygon: "polygon", triangle: "polygon", rectangle: "polygon", square: "polygon", quadrilateral: "polygon", parallelogram: "polygon",
  trapezoid: "polygon", trapezium: "polygon", rhombus: "polygon", kite: "polygon", pentagon: "polygon", hexagon: "polygon", octagon: "polygon", shape: "polygon",
  segment: "segment", side: "segment", edge: "segment", chord: "segment", radius: "segment", diameter: "segment", altitude: "segment",
  height: "segment", median: "segment", diagonal: "segment", dimension: "segment", line_segment: "segment", tangent_segment: "segment",
  line: "line", transversal: "line", tangent: "line", tangent_line: "line",
  ray: "ray",
  circle: "circle",
  arc: "arc",
  sector: "sector", wedge: "sector",
  angle: "angle", angle_mark: "angle", right_angle: "right_angle", angle_marker: "angle",
  label: "label", text: "label", annotation: "label", note: "label",
  point: "point", dot: "point", vertex: "point",
};

function kindOf(e: Obj): string {
  const t = str(field(e, "type", "kind", "shape", "element"));
  const k = t.toLowerCase().replace(/[\s-]+/g, "_");
  if (KIND_ALIASES[k]) return KIND_ALIASES[k]!;
  if (t) throw new SpecError(`unknown element type "${t}" (use polygon, segment, line, ray, circle, arc, sector, angle, label or point)`);
  if (field(e, "vertex") !== undefined) return "angle";
  if (field(e, "center", "centre") !== undefined) return field(e, "from", "start_angle") !== undefined ? "arc" : "circle";
  if (field(e, "through") !== undefined) return "line";
  if (field(e, "from") !== undefined && field(e, "to") !== undefined) return "segment";
  if (field(e, "text") !== undefined) return "label";
  if (field(e, "points", "vertices") !== undefined) return "polygon";
  throw new SpecError(`an element has no "type"`);
}

/** `["A","B","C"]`, `"ABC"`, `"A'B'C'"`, `"A, B, C"` or `"P1P2"` as a list of point names. */
function nameList(v: unknown, known: ReadonlyMap<string, unknown>): unknown[] {
  if (Array.isArray(v)) return v;
  if (typeof v !== "string") return v === undefined ? [] : [v];
  const s = v.trim();
  if (known.has(s) || /^\s*\(/.test(s)) return [s];
  if (/[\s,;]/.test(s)) return s.split(/[\s,;]+/).filter(Boolean);
  const parts = s.match(/[A-Za-z](?:\d+|['′’]+)?/g) ?? [];
  return parts.join("") === s ? parts : [s];
}

function dashOf(e: Obj, dflt: Dash = "solid"): Dash {
  const d = field(e, "dash", "style", "line_style");
  if (bool(field(e, "dashed"), false)) return "dashed";
  if (bool(field(e, "dotted"), false)) return "dotted";
  return pick(d, ["solid", "dashed", "dotted"], dflt, { dash: "dashed", dashes: "dashed", dot: "dotted", dots: "dotted", hidden: "dashed" });
}

const FILLS: Readonly<Record<string, string>> = { gray: "#d4d4d4", grey: "#d4d4d4", shaded: "#d4d4d4", light: "#ebebeb", light_gray: "#ebebeb", dark: "#9a9a9a", dark_gray: "#9a9a9a", white: "#fff", black: INK };

function lineIntersection(a1: P, a2: P, b1: P, b2: P): P | null {
  const d1x = a2[0] - a1[0];
  const d1y = a2[1] - a1[1];
  const d2x = b2[0] - b1[0];
  const d2y = b2[1] - b1[1];
  const den = d1x * d2y - d1y * d2x;
  const scale = Math.hypot(d1x, d1y) * Math.hypot(d2x, d2y);
  if (scale === 0 || Math.abs(den) < 1e-9 * scale) return null;
  const t = ((b1[0] - a1[0]) * d2y - (b1[1] - a1[1]) * d2x) / den;
  return [a1[0] + t * d1x, a1[1] + t * d1y];
}

const DIRS: Readonly<Record<Pos, XY>> = {
  above: [0, -1],
  below: [0, 1],
  left: [-1, 0],
  right: [1, 0],
  above_left: [-Math.SQRT1_2, -Math.SQRT1_2],
  above_right: [Math.SQRT1_2, -Math.SQRT1_2],
  below_left: [-Math.SQRT1_2, Math.SQRT1_2],
  below_right: [Math.SQRT1_2, Math.SQRT1_2],
  center: [0, 0],
};

function normAngle(t: number): number {
  let a = t % (2 * Math.PI);
  if (a <= -Math.PI) a += 2 * Math.PI;
  if (a > Math.PI) a -= 2 * Math.PI;
  return a;
}

export function renderGeometry(o: Obj, ctx: Ctx, dfltWidth = 360): Rendered {
  const W = readWidth(o, dfltWidth);
  const rawEls = field(o, "elements", "shapes", "objects", "items");
  const elements: Obj[] = rawEls === undefined ? [] : arr(rawEls, "elements", LIMITS.elements).map((e, i) => obj(e, `elements[${i}]`));

  /* ------------------------------------------------------------ points */
  const pts = new Map<string, PtInfo>();
  const entries: Array<[string, unknown, string]> = [];
  const rawPts = field(o, "points", "vertices", "named_points", "coordinates");
  if (isObj(rawPts)) {
    for (const [k, v] of Object.entries(rawPts).slice(0, 80)) entries.push([k.trim(), v, `points.${k}`]);
  } else if (Array.isArray(rawPts)) {
    rawPts.slice(0, 80).forEach((v, i) => {
      const po = obj(v, `points[${i}]`);
      const name = str(field(po, "name", "label", "id"));
      if (!name) throw new SpecError(`points[${i}] needs a "name"`);
      entries.push([name, po, `points[${i}]`]);
    });
  }
  elements.forEach((e, i) => {
    if (kindOf(e) !== "point") return;
    const name = str(field(e, "name", "id")) || str(field(e, "label")) || `#${i}`;
    entries.push([name, { ...e, dot: field(e, "dot") ?? true }, `elements[${i}]`]);
  });
  for (const [name] of entries) if (!name) throw new SpecError(`a point has an empty name`);

  const byId = new Map<string, Obj>();
  for (const e of elements) {
    const id = str(field(e, "id", "name"));
    if (id && kindOf(e) !== "point") byId.set(id, e);
  }

  /** A point name or literal coordinates; `Pending` while the named point is still unknown. */
  const ref = (v: unknown, path: string, pending: boolean): P => {
    if (typeof v === "string") {
      const t = v.trim();
      const hit = pts.get(t);
      if (hit) return hit.p;
      if (!/^\s*\(/.test(t)) {
        if (pending && entries.some(([n]) => n === t)) throw new Pending(t);
        throw new SpecError(`${path}: there is no point named "${t}"`);
      }
    }
    if (isObj(v) && !("x" in v && "y" in v)) {
      const at = field(v, "at", "point", "coords");
      if (at !== undefined) return ref(at, path, pending);
    }
    return readPoint(v, path);
  };

  /** The two points that define a line: an element id, `["A","B"]`, or `"AB"`. */
  const lineRef = (v: unknown, path: string): [P, P] => {
    if (typeof v === "string" && byId.has(v.trim())) {
      const e = byId.get(v.trim())!;
      const two = nameList(field(e, "through", "points", "between", "ends"), pts);
      if (two.length >= 2) return [ref(two[0], `${path}.through[0]`, true), ref(two[1], `${path}.through[1]`, true)];
      const from = field(e, "from", "start");
      const to = field(e, "to", "end");
      if (from !== undefined && to !== undefined) return [ref(from, `${path}.from`, true), ref(to, `${path}.to`, true)];
      throw new SpecError(`${path}: element "${v}" is not a line or segment`);
    }
    const two = nameList(v, pts);
    if (two.length < 2) throw new SpecError(`${path} must name a line: an element id, ["A", "B"] or "AB"`);
    return [ref(two[0], `${path}[0]`, true), ref(two[1], `${path}[1]`, true)];
  };

  const derive = (v: unknown, path: string): P => {
    if (!isObj(v) || ("x" in v && "y" in v)) return ref(v, path, true);
    const at = field(v, "at", "coords", "position", "xy");
    if (at !== undefined) return ref(at, `${path}.at`, true);
    const mid = field(v, "midpoint", "mid", "midpoint_of");
    if (mid !== undefined) {
      const [a, b] = lineRef(mid, `${path}.midpoint`);
      return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    }
    const meet = field(v, "intersection", "intersect", "meet", "intersection_of");
    if (meet !== undefined) {
      const pair = Array.isArray(meet) ? meet : nameList(meet, pts);
      if (pair.length !== 2) throw new SpecError(`${path}.intersection must list two lines`);
      const [a1, a2] = lineRef(pair[0], `${path}.intersection[0]`);
      const [b1, b2] = lineRef(pair[1], `${path}.intersection[1]`);
      const hit = lineIntersection(a1, a2, b1, b2);
      if (!hit) throw new SpecError(`${path}: those two lines are parallel and never meet`);
      return hit;
    }
    const foot = field(v, "foot", "foot_of", "perpendicular_from", "projection_of");
    if (foot !== undefined) {
      const p = ref(foot, `${path}.foot`, true);
      const [a, b] = lineRef(field(v, "on", "line", "to", "onto"), `${path}.on`);
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const len2 = dx * dx + dy * dy;
      if (len2 === 0) throw new SpecError(`${path}.on: the two points are the same`);
      const t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2;
      return [a[0] + t * dx, a[1] + t * dy];
    }
    const on = field(v, "on", "along", "between");
    if (on !== undefined) {
      const [a, b] = lineRef(on, `${path}.on`);
      const t = optNum(field(v, "t", "ratio", "fraction"), `${path}.t`) ?? 0.5;
      return [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
    }
    const center = field(v, "center", "centre");
    if (center !== undefined) {
      const c = ref(center, `${path}.center`, true);
      const deg = num(field(v, "angle", "degrees", "theta"), `${path}.angle`);
      const rv = field(v, "radius", "r");
      const r = typeof rv === "string" && !/^[-\d.]/.test(rv.trim()) ? Math.hypot(...sub(ref(rv, `${path}.radius`, true), c)) : num(rv, `${path}.radius`);
      const t = (deg * Math.PI) / 180;
      return [c[0] + r * Math.cos(t), c[1] + r * Math.sin(t)];
    }
    throw new SpecError(`${path} must be [x, y], or say how to find it: "midpoint", "intersection", "on", "foot" or "center" + "angle"`);
  };

  let waiting = entries.slice();
  for (let pass = 0; pass < 8 && waiting.length; pass++) {
    const next: typeof waiting = [];
    for (const entry of waiting) {
      const [name, v, path] = entry;
      try {
        const p = derive(v, path);
        if (!Number.isFinite(p[0]) || !Number.isFinite(p[1])) throw new SpecError(`${path} works out to no point`);
        const vo: Obj = isObj(v) ? v : {};
        const labelRaw = field(vo, "label", "text");
        const hidden = name.startsWith("_") || name.startsWith("#") || labelRaw === false || bool(field(vo, "hidden", "hide"), false);
        pts.set(name, {
          p,
          label: hidden ? "" : typeof labelRaw === "string" ? labelRaw.trim().slice(0, 40) : name,
          pos: field(vo, "pos", "label_pos", "position") !== undefined ? readPos(field(vo, "pos", "label_pos", "position"), "above") : null,
          dot: field(vo, "dot") === undefined ? null : bool(field(vo, "dot"), false),
          hidden,
        });
      } catch (err) {
        if (err instanceof Pending) next.push(entry);
        else throw err;
      }
    }
    if (next.length === waiting.length) {
      throw new SpecError(`${next.map(([, , p]) => p).join(", ")}: cannot be worked out (each waits on another)`);
    }
    waiting = next;
  }

  /* ---------------------------------------------------------- elements */
  const usesPattern = { on: false };
  const fillOf = (e: Obj, dflt: string | null): string | null => {
    const v = field(e, "shaded", "fill", "shade", "filled", "shading");
    if (v === undefined) return dflt;
    if (v === true) return FILLS["gray"]!;
    if (v === false) return null;
    if (typeof v !== "string") return dflt;
    const s = v.trim().toLowerCase().replace(/[\s-]+/g, "_");
    if (s === "true" || s === "yes") return FILLS["gray"]!;
    if (s === "false" || s === "no" || s === "none") return null;
    if (s === "hatch" || s === "hatched" || s === "striped" || s === "lines" || s === "stripes") {
      usesPattern.on = true;
      return `url(#${ctx.id}hatch)`;
    }
    if (s === "dots" || s === "dotted") {
      usesPattern.on = true;
      return `url(#${ctx.id}dots)`;
    }
    return FILLS[s] ?? FILLS["gray"]!;
  };
  const nameOf = (v: unknown): string | null => (typeof v === "string" && pts.has(v.trim()) ? v.trim() : null);
  /**
   * The name a point is printed with, or "" when it has none on the figure. Never coordinates:
   * a geometry figure's coordinates are made up to draw with, and mean nothing to a reader.
   */
  const shownName = (v: unknown): string => {
    const n = nameOf(v);
    const info = n ? pts.get(n) : undefined;
    return info && !info.hidden ? info.label : "";
  };
  /** Angles whose vertex has no printed name, placed afterwards by the lines they sit between. */
  const unplaced: Array<{ i: number; v: P; a: P; b: P }> = [];
  /** The lines, rays and segments a reader can name ("line t", "segment AB"), to place them by. */
  const carriers: Carrier[] = [];
  const labelOf = (e: Obj): string => str(field(e, "label", "text", "length", "measure", "value"), 60);

  const els: GEl[] = [];
  elements.forEach((e, i) => {
    const path = `elements[${i}]`;
    const k = kindOf(e);
    switch (k) {
      case "point":
        return;
      case "polygon": {
        const list = nameList(field(e, "points", "vertices", "corners", "name"), pts);
        if (list.length < 3) throw new SpecError(`${path} needs at least 3 points`);
        if (list.length > 40) throw new SpecError(`${path} has more than 40 points`);
        const v = list.map((p, j) => ref(p, `${path}.points[${j}]`, false));
        const sidesRaw = field(e, "side_labels", "sides", "lengths", "labels");
        const sides = Array.isArray(sidesRaw) ? sidesRaw.map((s) => str(s, 40)) : [];
        const ticksRaw = field(e, "ticks", "side_ticks", "tick_marks");
        const ticks = Array.isArray(ticksRaw) ? ticksRaw.map((t) => clamp(Math.round(Number(t) || 0), 0, 3)) : [];
        const names = list.map(nameOf);
        const shown = list.map(shownName);
        const word = v.length === 3 ? "triangle" : v.length === 4 ? "quadrilateral" : `polygon with ${v.length} vertices`;
        const id = shown.every(Boolean) ? ` ${shown.join("")}` : "";
        const fill = fillOf(e, null);
        const sideDesc = sides.some(Boolean) ? `, sides labeled ${sides.filter(Boolean).join(", ")}` : "";
        els.push({ k: "poly", v, names, fill, dash: dashOf(e), sides, ticks, desc: `${word}${id}${fill ? " (shaded)" : ""}${sideDesc}` });

        // Interior angle measures and right-angle squares, by vertex (index or name).
        const angRaw = field(e, "angle_labels", "angles", "interior_angles");
        const angLabels = Array.isArray(angRaw) ? angRaw.map((s) => str(s, 40)) : [];
        const rightRaw = field(e, "right_angle", "right_angles", "right_angle_at");
        const rights = new Set<number>();
        for (const r of Array.isArray(rightRaw) ? rightRaw : rightRaw === undefined || rightRaw === false || rightRaw === null ? [] : [rightRaw]) {
          if (typeof r === "number" && Number.isInteger(r) && r >= 0 && r < v.length) rights.add(r);
          else if (typeof r === "string" && r.trim()) {
            const j = list.findIndex((p) => typeof p === "string" && p.trim() === r.trim());
            if (j < 0) throw new SpecError(`${path}.right_angle: "${r}" is not a vertex of this polygon`);
            rights.add(j);
          } else throw new SpecError(`${path}.right_angle must name vertices, e.g. "C" or ["C"]`);
        }
        const arcs = bool(field(e, "angle_arcs", "arcs"), false) ? 1 : 0;
        let area = 0;
        v.forEach((p, j) => {
          const q = v[(j + 1) % v.length]!;
          area += p[0] * q[1] - q[0] * p[1];
        });
        v.forEach((p, j) => {
          const lab = angLabels[j] ?? "";
          const right = rights.has(j);
          if (!lab && !right) return;
          const prev = v[(j - 1 + v.length) % v.length]!;
          const next = v[(j + 1) % v.length]!;
          const turn = (p[0] - prev[0]) * (next[1] - p[1]) - (p[1] - prev[1]) * (next[0] - p[0]);
          const at = shown[j] ?? "";
          els.push({
            k: "angle", v: p, a: prev, b: next, label: lab, right, arcs, fill: null, reflex: turn * area < 0, radius: null,
            desc: `${right ? "right angle" : "angle"}${at ? ` at ${at}` : ""}${lab ? ` labeled ${lab}` : ""}`,
          });
        });
        return;
      }
      case "segment": {
        const two = nameList(field(e, "points", "between", "ends", "segment", "name"), pts);
        const fromV = field(e, "from", "start", "a") ?? two[0];
        const toV = field(e, "to", "end", "b") ?? two[1];
        if (fromV === undefined || toV === undefined) throw new SpecError(`${path} needs "from" and "to"`);
        const a = ref(fromV, `${path}.from`, false);
        const b = ref(toV, `${path}.to`, false);
        const label = labelOf(e);
        const sideRaw = field(e, "label_side", "side", "pos", "label_pos");
        const sideS = typeof sideRaw === "string" ? sideRaw.trim().toLowerCase() : "";
        const side: Side = sideS === "inside" || sideS === "in" ? "inside" : sideS === "outside" || sideS === "out" ? "outside" : sideS ? readPos(sideS, "above") : "auto";
        const arrowsRaw = field(e, "arrows", "arrow", "arrowheads");
        const arrows: 0 | 1 | 2 = arrowsRaw === "both" || arrowsRaw === 2 ? 2 : arrowsRaw === "end" || arrowsRaw === true || arrowsRaw === 1 ? 1 : 0;
        const ticks = clamp(Math.round(optNum(field(e, "ticks", "tick_marks", "congruent"), `${path}.ticks`) ?? 0), 0, 3);
        const par = clamp(Math.round(optNum(field(e, "parallel", "parallel_marks", "arrows_marks"), `${path}.parallel`) ?? 0), 0, 3);
        const word = str(field(e, "type", "kind")).toLowerCase().replace(/[\s_-]+/g, " ") || "segment";
        const ends = shownName(fromV) && shownName(toV) ? ` ${shownName(fromV)}${shownName(toV)}` : "";
        if (ends) carriers.push({ a, b, kind: "segment", name: ends.trim(), rank: 3 });
        els.push({
          k: "seg", a, b, an: nameOf(fromV), bn: nameOf(toV), label, side, ticks, par, arrows, dash: dashOf(e),
          desc: `${word === "dimension" || word === "line segment" ? "segment" : word}${ends}${label ? ` labeled ${label}` : ""}`,
        });
        return;
      }
      case "line":
      case "ray": {
        const isRay = k === "ray";
        let aV: unknown;
        let bV: unknown;
        if (isRay) {
          aV = field(e, "from", "start", "origin", "vertex");
          bV = field(e, "through", "toward", "towards", "to");
          if (aV === undefined || bV === undefined) {
            const two = nameList(field(e, "points", "name"), pts);
            aV ??= two[0];
            bV ??= two[1];
          }
        } else {
          const two = nameList(field(e, "through", "points", "between"), pts);
          aV = two[0] ?? field(e, "from");
          bV = two[1] ?? field(e, "to");
        }
        if (aV === undefined || bV === undefined) throw new SpecError(`${path} needs two points (${isRay ? '"from" and "through"' : '"through": ["A", "B"]'})`);
        const a = ref(aV, `${path}.${isRay ? "from" : "through[0]"}`, false);
        const b = ref(bV, `${path}.${isRay ? "through" : "through[1]"}`, false);
        if (a[0] === b[0] && a[1] === b[1]) throw new SpecError(`${path}: the two points are the same`);
        const label = labelOf(e);
        const at = str(field(e, "label_at", "label_end", "label_pos")).toLowerCase();
        const labelAt = at === "first" || at === "from" ? "start" : at === "last" || at === "to" ? "end" : at === "top" ? "above" : at === "bottom" ? "below" : at;
        const arrows = bool(field(e, "arrows", "arrowheads", "arrow"), true);
        const an = shownName(aV);
        const bn = shownName(bV);
        if (isRay ? an && bn : label || (an && bn)) {
          carriers.push({ a, b, kind: isRay ? "ray" : "line", name: isRay ? `${an}${bn}` : label || `${an}${bn}`, rank: isRay ? 2 : label ? 0 : 1 });
        }
        els.push({
          k: "line", a, b, label, labelAt, arrows, ray: isRay, dash: dashOf(e),
          desc: `${isRay ? "ray" : "line"}${label ? ` ${label}` : ""}${an && bn ? ` ${isRay ? "from" : "through"} ${an} ${isRay ? "through" : "and"} ${bn}` : ""}`,
        });
        return;
      }
      case "circle": {
        const cV = field(e, "center", "centre");
        if (cV === undefined) throw new SpecError(`${path} needs a "center"`);
        const c = ref(cV, `${path}.center`, false);
        const throughV = field(e, "through", "passes_through");
        const rv = field(e, "radius", "r");
        let r: number;
        if (throughV !== undefined) r = Math.hypot(...sub(ref(throughV, `${path}.through`, false), c));
        else if (typeof rv === "string" && pts.has(rv.trim())) r = Math.hypot(...sub(ref(rv, `${path}.radius`, false), c));
        else r = num(rv, `${path}.radius`);
        if (!(r > 0)) throw new SpecError(`${path}.radius must be greater than 0`);
        const fill = fillOf(e, null);
        const label = labelOf(e);
        const cn = shownName(cV);
        els.push({ k: "circle", c, r, fill, dash: dashOf(e), label, desc: `circle${label ? ` ${label}` : ""}${cn ? ` with center ${cn}` : ""}${fill ? " (shaded)" : ""}` });
        return;
      }
      case "arc":
      case "sector": {
        const cV = field(e, "center", "centre");
        if (cV === undefined) throw new SpecError(`${path} needs a "center"`);
        const c = ref(cV, `${path}.center`, false);
        let t0: number;
        let t1: number;
        let r = optNum(field(e, "radius", "r"), `${path}.radius`);
        const fromV = field(e, "from", "start");
        const toV = field(e, "to", "end");
        if (fromV !== undefined && toV !== undefined) {
          const a = ref(fromV, `${path}.from`, false);
          const b = ref(toV, `${path}.to`, false);
          t0 = Math.atan2(a[1] - c[1], a[0] - c[0]);
          t1 = Math.atan2(b[1] - c[1], b[0] - c[0]);
          r ??= Math.hypot(...sub(a, c));
        } else {
          t0 = (num(field(e, "start_angle", "from_angle", "angle_from"), `${path}.start_angle`) * Math.PI) / 180;
          t1 = (num(field(e, "end_angle", "to_angle", "angle_to"), `${path}.end_angle`) * Math.PI) / 180;
          if (r === undefined) throw new SpecError(`${path} needs a "radius"`);
        }
        if (!(r > 0)) throw new SpecError(`${path}.radius must be greater than 0`);
        if (bool(field(e, "clockwise", "cw"), false)) [t0, t1] = [t1, t0];
        while (t1 <= t0) t1 += 2 * Math.PI;
        if (bool(field(e, "major", "reflex", "long"), false) !== t1 - t0 > Math.PI && field(e, "major", "reflex", "long") !== undefined) {
          [t0, t1] = [t1, t0 + 2 * Math.PI];
        }
        const sector = k === "sector";
        const label = labelOf(e);
        const fill = fillOf(e, null);
        const cn = shownName(cV);
        const ends = fromV !== undefined && toV !== undefined && shownName(fromV) && shownName(toV) ? ` ${shownName(fromV)}${shownName(toV)}` : "";
        els.push({
          k: "arc", c, r, t0, t1, sector, fill, dash: dashOf(e), label,
          desc: `${fill ? "shaded " : ""}${sector ? "sector" : "arc"}${ends}${label ? ` labeled ${label}` : ""}${cn ? ` of the circle with center ${cn}` : ""}`,
        });
        return;
      }
      case "angle":
      case "right_angle": {
        const three = nameList(field(e, "points", "angle", "name"), pts);
        const vV = field(e, "vertex", "at", "corner") ?? (three.length === 3 ? three[1] : undefined);
        const aV = field(e, "from", "start", "side1", "a") ?? (three.length === 3 ? three[0] : undefined);
        const bV = field(e, "to", "end", "side2", "b") ?? (three.length === 3 ? three[2] : undefined);
        if (vV === undefined || aV === undefined || bV === undefined) throw new SpecError(`${path} needs "vertex", "from" and "to" (points on the two sides)`);
        const v = ref(vV, `${path}.vertex`, false);
        const a = ref(aV, `${path}.from`, false);
        const b = ref(bV, `${path}.to`, false);
        const right = k === "right_angle" || bool(field(e, "right", "is_right", "square"), false);
        const label = labelOf(e);
        const arcs = clamp(Math.round(optNum(field(e, "arcs", "marks", "arc_count"), `${path}.arcs`) ?? 1), 0, 3);
        const radius = optNum(field(e, "radius", "size"), `${path}.radius`) ?? null;
        const vn = shownName(vV);
        const an = shownName(aV);
        const bn = shownName(bV);
        const nm = vn && an && bn ? ` ${an}${vn}${bn}` : vn ? ` at ${vn}` : "";
        if (!vn) unplaced.push({ i: els.length, v, a, b });
        els.push({
          k: "angle", v, a, b, label, right, arcs, fill: fillOf(e, null), reflex: bool(field(e, "reflex", "major"), false), radius: radius === null ? null : clamp(radius, 6, 80),
          desc: `${right ? "right angle" : "angle"}${nm}${label ? ` labeled ${label}` : ""}`,
        });
        return;
      }
      case "label": {
        const at = field(e, "at", "position", "point", "near");
        if (at === undefined) throw new SpecError(`${path} needs "at"`);
        const t = str(field(e, "text", "label", "value"), 80);
        if (!t) return;
        const p = ref(at, `${path}.at`, false);
        const posRaw = field(e, "pos", "side", "label_pos");
        els.push({ k: "text", at: p, text: t, pos: posRaw === undefined ? (nameOf(at) ? "above_right" : null) : readPos(posRaw, "center"), size: clamp(optNum(field(e, "size", "font_size"), `${path}.size`) ?? 13, 9, 22), desc: `label ${t}` });
        return;
      }
      default:
        throw new SpecError(`${path}: unknown element type "${k}"`);
    }
  });
  if (els.length === 0 && pts.size === 0) throw new SpecError(`a geometry figure needs "points" and "elements"`);
  if (unplaced.length && carriers.length) placeAngles(els, unplaced, carriers, [...pts.values()].map((i) => i.p));

  /* --------------------------------------------- extent in figure units */
  let bx0 = Infinity;
  let by0 = Infinity;
  let bx1 = -Infinity;
  let by1 = -Infinity;
  const grow = (p: readonly [number, number]) => {
    bx0 = Math.min(bx0, p[0]);
    by0 = Math.min(by0, p[1]);
    bx1 = Math.max(bx1, p[0]);
    by1 = Math.max(by1, p[1]);
  };
  for (const info of pts.values()) grow(info.p);
  for (const g of els) {
    if (g.k === "poly") g.v.forEach(grow);
    else if (g.k === "seg" || g.k === "line") {
      grow(g.a);
      grow(g.b);
    } else if (g.k === "circle") {
      grow([g.c[0] - g.r, g.c[1] - g.r]);
      grow([g.c[0] + g.r, g.c[1] + g.r]);
    } else if (g.k === "arc") {
      for (let j = 0; j <= 24; j++) {
        const t = g.t0 + ((g.t1 - g.t0) * j) / 24;
        grow([g.c[0] + g.r * Math.cos(t), g.c[1] + g.r * Math.sin(t)]);
      }
      if (g.sector) grow(g.c);
    } else if (g.k === "angle") grow(g.v);
    else grow(g.at);
  }
  if (!Number.isFinite(bx0)) throw new SpecError("the figure has nothing to draw");
  // Lines and rays run past the points that define them, to the edge of a slightly larger box.
  const span0 = Math.max(bx1 - bx0, by1 - by0) || 1;
  const reach = span0 * 0.16;
  const box = { x0: bx0 - reach, y0: by0 - reach, x1: bx1 + reach, y1: by1 + reach };
  const lineEnds = new Map<GEl, [P, P]>();
  for (const g of els) {
    if (g.k !== "line") continue;
    const hit = clipLine(g.a, g.b, box);
    if (!hit) continue;
    let [p, q] = hit;
    if (g.ray) {
      const toward = (q[0] - g.a[0]) * (g.b[0] - g.a[0]) + (q[1] - g.a[1]) * (g.b[1] - g.a[1]) > 0 ? q : p;
      p = g.a;
      q = toward;
    } else if ((q[0] - p[0]) * (g.b[0] - g.a[0]) + (q[1] - p[1]) * (g.b[1] - g.a[1]) < 0) {
      [p, q] = [q, p];
    }
    lineEnds.set(g, [[p[0], p[1]], [q[0], q[1]]]);
    grow(p);
    grow(q);
  }
  const bw = bx1 - bx0;
  const bh = by1 - by0;

  const allNamed = [...pts.values()].map((i) => i.p);
  const centroid: P = allNamed.length ? [allNamed.reduce((s, p) => s + p[0], 0) / allNamed.length, allNamed.reduce((s, p) => s + p[1], 0) / allNamed.length] : [(bx0 + bx1) / 2, (by0 + by1) / 2];

  // Which named points get a dot: circle centres, points on a circle, points nothing else uses.
  const used = new Set<string>();
  const centres = new Set<string>();
  const near = (p: P, q: P) => Math.hypot(p[0] - q[0], p[1] - q[1]) < span0 * 1e-6;
  const nameAt = (p: P): string | null => {
    for (const [n, info] of pts) if (near(info.p, p)) return n;
    return null;
  };
  for (const g of els) {
    const mark = (p: P) => {
      const n = nameAt(p);
      if (n) used.add(n);
    };
    if (g.k === "poly") g.v.forEach(mark);
    else if (g.k === "seg" || g.k === "line") {
      mark(g.a);
      mark(g.b);
    } else if (g.k === "angle") mark(g.v);
    else if (g.k === "circle" || g.k === "arc") {
      const n = nameAt(g.c);
      if (n) centres.add(n);
    }
  }
  const onCircle = (p: P) => els.some((g) => (g.k === "circle" || g.k === "arc") && Math.abs(Math.hypot(p[0] - g.c[0], p[1] - g.c[1]) - g.r) < g.r * 1e-3);
  const dotsAll = field(o, "dots", "show_dots", "point_dots");

  /* -------------------------------------------------- layout at scale s */
  const hRaw = optNum(field(o, "height"), "height");
  const hCap = hRaw !== undefined ? clamp(hRaw, 120, 900) : clamp(W * 1.1, 200, 760);
  const PAD = 6;

  const layout = (s: number) => {
    const T = (p: readonly [number, number]): XY => [(p[0] - bx0) * s, (by1 - p[1]) * s];
    let mx0 = Infinity;
    let my0 = Infinity;
    let mx1 = -Infinity;
    let my1 = -Infinity;
    const track = (x: number, y: number) => {
      mx0 = Math.min(mx0, x);
      my0 = Math.min(my0, y);
      mx1 = Math.max(mx1, x);
      my1 = Math.max(my1, y);
    };
    let fills = "";
    let strokes = "";
    let marks = "";
    let dots = "";
    let labels = "";
    // Directions (screen angles) of what leaves each named point, for placing its name.
    const spokes = new Map<string, number[]>();
    const spoke = (n: string | null, from: XY, to: XY) => {
      if (!n) return;
      const d = Math.hypot(to[0] - from[0], to[1] - from[1]);
      if (d < 0.5) return;
      const list = spokes.get(n) ?? [];
      list.push(Math.atan2(to[1] - from[1], to[0] - from[0]));
      spokes.set(n, list);
    };
    /** Named points within ~1 px of a segment from `a` to `b` (screen), with whether they are interior. */
    const along = (a: XY, b: XY, cb: (n: string, q: XY, interior: boolean) => void) => {
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const len2 = dx * dx + dy * dy;
      if (len2 === 0) return;
      for (const [n, info] of pts) {
        const q = T(info.p);
        const t = ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / len2;
        if (t < -1e-6 || t > 1 + 1e-6) continue;
        const dist = Math.abs((q[0] - a[0]) * dy - (q[1] - a[1]) * dx) / Math.sqrt(len2);
        if (dist > 1) continue;
        cb(n, q, t > 1e-6 && t < 1 - 1e-6);
      }
    };
    const label = (x: number, y: number, dx: number, dy: number, gap: number, t: string, size: number) => {
      if (!t) return;
      const w = textWidth(t, size);
      const h = size * 0.8;
      const ext = Math.abs(dx) * (w / 2) + Math.abs(dy) * (h / 2);
      const cx = x + dx * (gap + ext);
      const cy = y + dy * (gap + ext);
      labels += text(cx, cy, t, { size, anchor: "middle", valign: "middle", halo: true });
      track(cx - w / 2, cy - h / 2 - 2);
      track(cx + w / 2, cy + h / 2 + 2);
    };
    const stroke = (d: string, dash: Dash, width = 1.6) => {
      strokes += el("path", { d, stroke: INK, "stroke-width": width, fill: "none", "stroke-dasharray": DASHES[dash], "stroke-linejoin": "round", "stroke-linecap": dash === "solid" ? "round" : "butt" });
    };
    /** Name a segment `a`-`b` on the side away from `ref` (or toward it, or a fixed side). */
    const sideLabel = (a: XY, b: XY, t: string, side: Side, ref: XY | null) => {
      if (!t) return;
      const mx = (a[0] + b[0]) / 2;
      const my = (a[1] + b[1]) / 2;
      if (side !== "auto" && side !== "inside" && side !== "outside") {
        const [dx, dy] = DIRS[side];
        label(mx, my, dx, dy, 6, t, 13);
        return;
      }
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      let nx = -(b[1] - a[1]) / len;
      let ny = (b[0] - a[0]) / len;
      const r = ref ?? [mx, my - 1];
      let toward = (r[0] - mx) * nx + (r[1] - my) * ny;
      if (Math.abs(toward) < 0.5) toward = ny > 0 ? 1 : ny < 0 ? -1 : nx < 0 ? 1 : -1; // no side: prefer above, then right
      if ((toward > 0) !== (side === "inside")) {
        nx = -nx;
        ny = -ny;
      }
      label(mx, my, nx, ny, 5, t, 13);
    };
    const tickMarks = (a: XY, b: XY, n: number) => {
      if (n <= 0) return;
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      const ux = (b[0] - a[0]) / len;
      const uy = (b[1] - a[1]) / len;
      const mx = (a[0] + b[0]) / 2;
      const my = (a[1] + b[1]) / 2;
      let d = "";
      for (let i = 0; i < n; i++) {
        const off = (i - (n - 1) / 2) * 4;
        const cx = mx + ux * off;
        const cy = my + uy * off;
        d += `M${px(cx - uy * 6)} ${px(cy + ux * 6)}L${px(cx + uy * 6)} ${px(cy - ux * 6)}`;
      }
      marks += el("path", { d, stroke: INK, "stroke-width": 1.4, fill: "none" });
    };
    const parallelMarks = (a: XY, b: XY, n: number) => {
      if (n <= 0) return;
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      const ux = (b[0] - a[0]) / len;
      const uy = (b[1] - a[1]) / len;
      const mx = (a[0] + b[0]) / 2;
      const my = (a[1] + b[1]) / 2;
      let d = "";
      for (let i = 0; i < n; i++) {
        const off = (i - (n - 1) / 2) * 5 + 3;
        const tx = mx + ux * off;
        const ty = my + uy * off;
        d += `M${px(tx - ux * 6 - uy * 4.5)} ${px(ty - uy * 6 + ux * 4.5)}L${px(tx)} ${px(ty)}L${px(tx - ux * 6 + uy * 4.5)} ${px(ty - uy * 6 - ux * 4.5)}`;
      }
      marks += el("path", { d, stroke: INK, "stroke-width": 1.4, fill: "none", "stroke-linejoin": "miter" });
    };

    const anglePlaces: Array<{ n: string | null; dir: number }> = [];
    for (const g of els) {
      switch (g.k) {
        case "poly": {
          const v = g.v.map(T);
          v.forEach((p) => track(p[0], p[1]));
          const d = pathD(v, true);
          if (g.fill) fills += el("path", { d, fill: g.fill, stroke: "none" });
          stroke(d, g.dash);
          const cx = v.reduce((s, p) => s + p[0], 0) / v.length;
          const cy = v.reduce((s, p) => s + p[1], 0) / v.length;
          v.forEach((p, i) => {
            const q = v[(i + 1) % v.length]!;
            along(p, q, (n, z, interior) => {
              if (interior) {
                spoke(n, z, p);
                spoke(n, z, q);
              } else spoke(n, z, Math.hypot(z[0] - p[0], z[1] - p[1]) < 1 ? q : p);
            });
            tickMarks(p, q, g.ticks[i] ?? 0);
            sideLabel(p, q, g.sides[i] ?? "", "outside", [cx, cy]);
          });
          break;
        }
        case "seg": {
          const a = T(g.a);
          const b = T(g.b);
          track(a[0], a[1]);
          track(b[0], b[1]);
          stroke(`M${px(a[0])} ${px(a[1])}L${px(b[0])} ${px(b[1])}`, g.dash);
          if (g.arrows >= 1) strokes += arrowhead(a, b, 9, INK);
          if (g.arrows === 2) strokes += arrowhead(b, a, 9, INK);
          along(a, b, (n, q, interior) => {
            if (interior) {
              spoke(n, q, a);
              spoke(n, q, b);
            } else spoke(n, q, Math.hypot(q[0] - a[0], q[1] - a[1]) < 1 ? b : a);
          });
          tickMarks(a, b, g.ticks);
          parallelMarks(a, b, g.par);
          // The polygon this segment is a side of decides which side is "outside".
          let ref: XY | null = null;
          for (const h of els) {
            if (h.k !== "poly") continue;
            const n = h.v.length;
            for (let i = 0; i < n; i++) {
              const p = h.v[i]!;
              const q = h.v[(i + 1) % n]!;
              if ((near(p, g.a) && near(q, g.b)) || (near(p, g.b) && near(q, g.a))) {
                const vv = h.v.map(T);
                ref = [vv.reduce((s, z) => s + z[0], 0) / n, vv.reduce((s, z) => s + z[1], 0) / n];
              }
            }
          }
          sideLabel(a, b, g.label, g.side, ref ?? T(centroid));
          break;
        }
        case "line": {
          const ends = lineEnds.get(g);
          if (!ends) break;
          const p = T(ends[0]);
          const q = T(ends[1]);
          track(p[0], p[1]);
          track(q[0], q[1]);
          stroke(`M${px(p[0])} ${px(p[1])}L${px(q[0])} ${px(q[1])}`, g.dash);
          if (g.arrows) {
            strokes += arrowhead(p, q, 9, INK);
            if (!g.ray) strokes += arrowhead(q, p, 9, INK);
          }
          along(p, q, (n, z) => {
            const isStart = g.ray && Math.hypot(z[0] - p[0], z[1] - p[1]) < 1;
            spoke(n, z, q);
            if (!isStart) spoke(n, z, p);
          });
          if (g.label) {
            // The end asked for; else the right-hand end, or the top one when the line is upright.
            const w = g.labelAt;
            const first =
              g.ray ? false
              : w === "start" ? true
              : w === "end" ? false
              : w === "left" ? p[0] <= q[0]
              : w === "right" ? p[0] > q[0]
              : w === "above" ? p[1] <= q[1]
              : w === "below" ? p[1] > q[1]
              : Math.abs(q[0] - p[0]) < 1 ? p[1] <= q[1] : p[0] > q[0];
            const [e0, e1] = first ? [q, p] : [p, q];
            const len = Math.hypot(e1[0] - e0[0], e1[1] - e0[1]) || 1;
            label(e1[0], e1[1], (e1[0] - e0[0]) / len, (e1[1] - e0[1]) / len, 4, g.label, 14);
          }
          break;
        }
        case "circle": {
          const c = T(g.c);
          const r = g.r * s;
          track(c[0] - r, c[1] - r);
          track(c[0] + r, c[1] + r);
          if (g.fill) fills += el("circle", { cx: c[0], cy: c[1], r, fill: g.fill, stroke: "none" });
          strokes += el("circle", { cx: c[0], cy: c[1], r, fill: "none", stroke: INK, "stroke-width": 1.6, "stroke-dasharray": DASHES[g.dash] });
          for (const [n, info] of pts) {
            const q = T(info.p);
            if (Math.abs(Math.hypot(q[0] - c[0], q[1] - c[1]) - r) > 1) continue;
            const t = Math.atan2(q[1] - c[1], q[0] - c[0]);
            const list = spokes.get(n) ?? [];
            list.push(t + Math.PI, t + Math.PI / 2, t - Math.PI / 2);
            spokes.set(n, list);
          }
          if (g.label) label(c[0] + r * Math.SQRT1_2, c[1] - r * Math.SQRT1_2, Math.SQRT1_2, -Math.SQRT1_2, 5, g.label, 14);
          break;
        }
        case "arc": {
          const c = T(g.c);
          const r = g.r * s;
          const at = (t: number): XY => [c[0] + r * Math.cos(t), c[1] - r * Math.sin(t)];
          const p0 = at(g.t0);
          const p1 = at(g.t1);
          for (let j = 0; j <= 24; j++) {
            const q = at(g.t0 + ((g.t1 - g.t0) * j) / 24);
            track(q[0], q[1]);
          }
          const large = g.t1 - g.t0 > Math.PI ? 1 : 0;
          const arcD = `A${px(r)} ${px(r)} 0 ${large} 0 ${px(p1[0])} ${px(p1[1])}`;
          if (g.sector) {
            track(c[0], c[1]);
            const d = `M${px(c[0])} ${px(c[1])}L${px(p0[0])} ${px(p0[1])}${arcD}Z`;
            if (g.fill) fills += el("path", { d, fill: g.fill, stroke: "none" });
            stroke(d, g.dash);
          } else {
            if (g.fill) fills += el("path", { d: `M${px(p0[0])} ${px(p0[1])}${arcD}Z`, fill: g.fill, stroke: "none" });
            stroke(`M${px(p0[0])} ${px(p0[1])}${arcD}`, g.dash);
          }
          for (const [n, info] of pts) {
            const q = T(info.p);
            if (Math.abs(Math.hypot(q[0] - c[0], q[1] - c[1]) - r) > 1) continue;
            const t = Math.atan2(q[1] - c[1], q[0] - c[0]);
            const list = spokes.get(n) ?? [];
            list.push(t + Math.PI, t + Math.PI / 2, t - Math.PI / 2);
            spokes.set(n, list);
          }
          if (g.label) {
            const tm = (g.t0 + g.t1) / 2;
            const m = at(tm);
            label(m[0], m[1], Math.cos(tm), -Math.sin(tm), 5, g.label, 13);
          }
          break;
        }
        case "angle": {
          const v = T(g.v);
          const a = T(g.a);
          const b = T(g.b);
          const ta = Math.atan2(a[1] - v[1], a[0] - v[0]);
          const tb = Math.atan2(b[1] - v[1], b[0] - v[0]);
          let delta = normAngle(tb - ta);
          if (g.reflex) delta = delta > 0 ? delta - 2 * Math.PI : delta + 2 * Math.PI;
          const mid = ta + delta / 2;
          const size = Math.abs(delta);
          const n = nameAt(g.v);
          anglePlaces.push({ n, dir: mid });
          if (g.right) {
            const k = g.radius ?? 11;
            const ua: XY = [Math.cos(ta), Math.sin(ta)];
            const ub: XY = [Math.cos(tb), Math.sin(tb)];
            const sq: XY[] = [
              [v[0] + ua[0] * k, v[1] + ua[1] * k],
              [v[0] + (ua[0] + ub[0]) * k, v[1] + (ua[1] + ub[1]) * k],
              [v[0] + ub[0] * k, v[1] + ub[1] * k],
            ];
            if (g.fill) fills += el("path", { d: pathD([v, ...sq], true), fill: g.fill, stroke: "none" });
            marks += el("path", { d: pathD(sq), stroke: INK, "stroke-width": 1.3, fill: "none" });
            if (g.label) label(v[0], v[1], Math.cos(mid), Math.sin(mid), k * 1.5 + 4, g.label, 13);
            break;
          }
          const base = g.radius ?? clamp(20 * Math.sqrt(0.9 / Math.max(size, 0.05)), 16, 44);
          const sweep = delta > 0 ? 1 : 0;
          const large = size > Math.PI ? 1 : 0;
          const point = (r: number, t: number): XY => [v[0] + r * Math.cos(t), v[1] + r * Math.sin(t)];
          if (g.fill) {
            const p0 = point(base, ta);
            const p1 = point(base, ta + delta);
            fills += el("path", { d: `M${px(v[0])} ${px(v[1])}L${px(p0[0])} ${px(p0[1])}A${px(base)} ${px(base)} 0 ${large} ${sweep} ${px(p1[0])} ${px(p1[1])}Z`, fill: g.fill, stroke: "none" });
          }
          let d = "";
          for (let i = 0; i < Math.max(g.arcs, g.fill ? 1 : 0); i++) {
            const r = base + i * 4;
            const p0 = point(r, ta);
            const p1 = point(r, ta + delta);
            d += `M${px(p0[0])} ${px(p0[1])}A${px(r)} ${px(r)} 0 ${large} ${sweep} ${px(p1[0])} ${px(p1[1])}`;
          }
          if (d) marks += el("path", { d, stroke: INK, "stroke-width": 1.3, fill: "none" });
          if (g.label) label(v[0], v[1], Math.cos(mid), Math.sin(mid), base + (Math.max(g.arcs, 1) - 1) * 4 + 4, g.label, 13);
          break;
        }
        case "text": {
          const p = T(g.at);
          if (g.pos === null || g.pos === "center") {
            const w = textWidth(g.text, g.size);
            labels += text(p[0], p[1], g.text, { size: g.size, anchor: "middle", valign: "middle", halo: true });
            track(p[0] - w / 2, p[1] - g.size / 2);
            track(p[0] + w / 2, p[1] + g.size / 2);
          } else {
            const [dx, dy] = DIRS[g.pos];
            label(p[0], p[1], dx, dy, 6, g.text, g.size);
          }
          break;
        }
      }
    }

    // Point names, each in the widest gap between what leaves the point (an angle mark counts).
    for (const [n, info] of pts) {
      const q = T(info.p);
      track(q[0], q[1]);
      const wantDot = info.dot ?? (dotsAll !== undefined ? bool(dotsAll, false) && !info.hidden : !info.hidden && (centres.has(n) || !used.has(n) || onCircle(info.p)));
      if (wantDot) dots += el("circle", { cx: q[0], cy: q[1], r: 3.2, fill: INK });
      if (!info.label) continue;
      if (info.pos) {
        const [dx, dy] = DIRS[info.pos];
        label(q[0], q[1], dx, dy, 5, info.label, 14);
        continue;
      }
      const dirs = [...(spokes.get(n) ?? []), ...anglePlaces.filter((a) => a.n === n).map((a) => a.dir)].map((t) => normAngle(t)).sort((p, r) => p - r);
      let best = -Math.PI / 4;
      if (dirs.length === 1) best = dirs[0]! + Math.PI;
      else if (dirs.length > 1) {
        let bestGap = -1;
        for (let i = 0; i < dirs.length; i++) {
          const t0 = dirs[i]!;
          const t1 = i + 1 < dirs.length ? dirs[i + 1]! : dirs[0]! + 2 * Math.PI;
          const gap = t1 - t0;
          const bis = t0 + gap / 2;
          // Ties go to the gap nearest straight up-right, where a reader looks first.
          const pref = -Math.abs(normAngle(bis + Math.PI / 4)) * 1e-3;
          if (gap + pref > bestGap) {
            bestGap = gap + pref;
            best = bis;
          }
        }
      }
      label(q[0], q[1], Math.cos(best), Math.sin(best), 5, info.label, 14);
    }

    return { svg: fills + strokes + marks + dots + labels, mx0, my0, mx1, my1 };
  };

  const fit = (overW: number, overH: number) => {
    const sx = bw > 0 ? (W - 2 * PAD - overW) / bw : Infinity;
    const sy = bh > 0 ? (hCap - 2 * PAD - overH) / bh : Infinity;
    const s = Math.min(sx, sy);
    return Number.isFinite(s) && s > 0 ? s : Math.max(1, (W - 2 * PAD - overW) / 10);
  };
  let s = fit(56, 56);
  let out = layout(s);
  // Labels stick out past the shapes by a fixed number of px; fit again knowing how far.
  const overW = Math.max(0, out.mx1 - out.mx0 - bw * s);
  const overH = Math.max(0, out.my1 - out.my0 - bh * s);
  s = fit(overW, overH);
  out = layout(s);
  const contentW = out.mx1 - out.mx0;
  const contentH = out.my1 - out.my0;
  const width = Math.max(W, Math.ceil(contentW + 2 * PAD));
  const height = Math.ceil(contentH + 2 * PAD);
  const tx = (width - contentW) / 2 - out.mx0;
  const ty = PAD - out.my0;
  const body = `<g transform="translate(${px(tx)} ${px(ty)})">${out.svg}</g>`;

  const named = [...pts.entries()].filter(([, i]) => !i.hidden && i.label).map(([, i]) => i.label);
  const alt = `Figure${named.length ? ` with points ${listSome(named, 12)}` : ""}: ${listSome(
    els.map((g) => g.desc),
    14,
  )}`;
  return { width, height, body, defs: usesPattern.on ? patternDefs(ctx) : "", alt };
}

/**
 * Tells an angle whose vertex has no printed name by the lines it sits between, and on which side
 * of each: "angle labeled x° between lines t and r (above r, left of t)". The more level line of
 * the two takes above/below, the steeper one left/right, the way a transversal is described.
 */
function placeAngles(els: GEl[], unplaced: ReadonlyArray<{ i: number; v: P; a: P; b: P }>, carriers: readonly Carrier[], all: readonly P[]): void {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const p of all) {
    x0 = Math.min(x0, p[0]);
    y0 = Math.min(y0, p[1]);
    x1 = Math.max(x1, p[0]);
    y1 = Math.max(y1, p[1]);
  }
  const tol = (Math.max(x1 - x0, y1 - y0) || 1) * 0.01;
  const sorted = [...carriers].sort((p, q) => p.rank - q.rank);
  /** Whether the side from v toward a runs along c. */
  const along = (c: Carrier, v: P, a: P): boolean => {
    const d = sub(c.b, c.a);
    const len2 = d[0] * d[0] + d[1] * d[1];
    if (!(len2 > 0)) return false;
    const len = Math.sqrt(len2);
    const off = (p: P) => Math.abs(d[0] * (p[1] - c.a[1]) - d[1] * (p[0] - c.a[0])) / len;
    if (off(v) > tol || off(a) > tol || Math.hypot(...sub(a, v)) <= tol) return false;
    if (c.kind === "line") return true;
    const t = (p: P) => ((p[0] - c.a[0]) * d[0] + (p[1] - c.a[1]) * d[1]) / len2;
    const tv = t(v);
    const e = tol / len;
    if (tv < -e || (c.kind === "segment" && tv > 1 + e)) return false;
    return t(a) > tv ? c.kind === "ray" || tv < 1 - e : tv > e;
  };
  /** Which side of c the point p is on, in words; "" when it is on the line. */
  const side = (c: Carrier, p: P, level: boolean): string => {
    let [dx, dy] = sub(c.b, c.a);
    if (level ? dx < 0 : dy < 0) {
      dx = -dx;
      dy = -dy;
    }
    const cross = (dx * (p[1] - c.a[1]) - dy * (p[0] - c.a[0])) / (Math.hypot(dx, dy) || 1);
    if (Math.abs(cross) <= tol) return "";
    return level ? (cross > 0 ? "above" : "below") : cross > 0 ? "left of" : "right of";
  };
  const slope = (c: Carrier) => {
    const [dx, dy] = sub(c.b, c.a);
    return Math.abs(Math.atan2(Math.abs(dy), Math.abs(dx)));
  };
  for (const u of unplaced) {
    const g = els[u.i];
    if (!g || g.k !== "angle") continue;
    const c1 = sorted.find((c) => along(c, u.v, u.a));
    const c2 = sorted.find((c) => c !== c1 && along(c, u.v, u.b));
    if (!c1 || !c2 || c1.name === c2.name) continue;
    const pair =
      c1.kind === c2.kind ? `${c1.kind}s ${c1.name} and ${c2.name}` : `${c1.kind} ${c1.name} and ${c2.kind} ${c2.name}`;
    // The angle opens on b's side of c1 and on a's side of c2; a reflex one is told by its lines only.
    let where = "";
    if (!g.reflex && !g.right) {
      const level1 = slope(c1) <= slope(c2);
      const s1 = side(c1, u.b, level1);
      const s2 = side(c2, u.a, !level1);
      if (s1 && s2) where = ` (${s1} ${c1.name}, ${s2} ${c2.name})`;
    }
    g.desc += ` between ${pair}${where}`;
  }
}

function sub(a: P, b: P): [number, number] {
  return [a[0] - b[0], a[1] - b[1]];
}

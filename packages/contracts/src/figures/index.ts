/**
 * Figures — graphs, charts, plots, geometry and solids drawn from a small JSON spec into a
 * self-contained SVG, the way a markdown table becomes an HTML table. The JSON import turns the
 * AI's `figures` into `<img>` tags; the admin editor draws, previews and re-opens them.
 *
 * A figure is stored as `<img src="data:image/svg+xml;base64,…" alt="…">` in the question's
 * HTML (or an option's `image_url`), with the spec it was drawn from embedded in the SVG, so it
 * can be opened and edited again. Nothing new in the database, nothing for the clients to learn.
 *
 * Dependency-free: the same code runs in Bun (the import) and in the browser (the editor). The
 * web app reaches it through its `@figures` path alias, not through `@sat/contracts`.
 */
import { field, isObj, SpecError, type Obj } from "./read";
import { ExprError } from "./expr";
import { type Ctx, type Rendered } from "./common";
import { cleanAlt, framed, readNote, readTitle, svgDataUrl, svgDocument } from "./frame";
import { renderGraph } from "./render/graph";
import { renderBarChart, renderHistogram } from "./render/bars";
import { renderBoxPlot, renderDotPlot } from "./render/dist";
import { renderNumberLine } from "./render/numberLine";
import { renderPieChart } from "./render/pie";
import { renderGeometry } from "./render/geometry";
import { renderSolid, SHAPE_ALIASES, SHAPES } from "./render/solid";
import { renderPanel, type CellRenderer } from "./render/panel";

export { SpecError } from "./read";
export { decodeFigureSpec, isSvgDataUrl, NOT_TO_SCALE } from "./frame";
export { FIGURE_TEMPLATES, FIGURE_GROUPS, type FigureGroup, type FigureTemplate } from "./templates";
export { FIGURE_PROMPT } from "./prompt";

export const FIGURE_TYPES = [
  "graph",
  "bar_chart",
  "histogram",
  "dot_plot",
  "box_plot",
  "number_line",
  "pie_chart",
  "geometry",
  "solid",
  "panel",
] as const;
export type FigureType = (typeof FIGURE_TYPES)[number];

/** The width an answer choice's figure is drawn at: four of them stack in the options list. */
export const OPTION_FIGURE_WIDTH = 280;

/** Longest spec accepted as JSON text, and longest once re-serialized. */
const MAX_INPUT = 500_000;
const MAX_SPEC = 200_000;

/** Other names for the types, as a model or a person is likely to write them. */
const TYPE_ALIASES: Readonly<Record<string, FigureType>> = {
  coordinate_plane: "graph", xy_plane: "graph", coordinate_graph: "graph", coordinate_grid: "graph",
  scatterplot: "graph", scatter_plot: "graph", scatter: "graph", scatter_graph: "graph",
  line_graph: "graph", line_chart: "graph", line_plot_graph: "graph", plot: "graph",
  function_graph: "graph", graph_of_function: "graph", inequality_graph: "graph", xy_graph: "graph",
  bar: "bar_chart", bars: "bar_chart", bar_graph: "bar_chart", column_chart: "bar_chart",
  grouped_bar_chart: "bar_chart", grouped_bar_graph: "bar_chart", double_bar_graph: "bar_chart",
  frequency_histogram: "histogram", relative_frequency_histogram: "histogram",
  dotplot: "dot_plot", line_plot: "dot_plot", dot_chart: "dot_plot",
  boxplot: "box_plot", box_and_whisker: "box_plot", box_and_whisker_plot: "box_plot", box_whisker: "box_plot",
  numberline: "number_line", number_line_graph: "number_line",
  pie: "pie_chart", pie_graph: "pie_chart", circle_graph: "pie_chart", circle_chart: "pie_chart",
  geometric_figure: "geometry", geometry_figure: "geometry", diagram: "geometry", geometric_diagram: "geometry",
  triangle: "geometry", triangles: "geometry", polygon: "geometry", quadrilateral: "geometry",
  angle: "geometry", angles: "geometry", parallel_lines: "geometry", transversal: "geometry",
  similar_triangles: "geometry", right_triangle: "geometry", plane_geometry: "geometry",
  "3d": "solid", "3d_figure": "solid", solid_figure: "solid", three_dimensional: "solid", three_dimensional_figure: "solid",
  figures: "panel", multi: "panel", multiple: "panel", figure_grid: "panel", small_multiples: "panel", grid_of_figures: "panel",
};
// "circle" is deliberately absent: a circle in the xy-plane and a circle diagram are different types.

/** Type names that also say something about the figure ("stacked bar chart"). */
const TYPE_IMPLIES: Readonly<Record<string, { type: FigureType; set: Obj }>> = {
  stacked_bar_chart: { type: "bar_chart", set: { stacked: true } },
  stacked_bar_graph: { type: "bar_chart", set: { stacked: true } },
  segmented_bar_chart: { type: "bar_chart", set: { stacked: true } },
  segmented_bar_graph: { type: "bar_chart", set: { stacked: true } },
  horizontal_bar_chart: { type: "bar_chart", set: { horizontal: true } },
  horizontal_bar_graph: { type: "bar_chart", set: { horizontal: true } },
};

const NOT_FIGURES = new Set(["table", "data_table", "two_way_table", "frequency_table", "markdown_table"]);

function normType(s: string): string {
  return s.trim().toLowerCase().replace(/[\s-]+/g, "_");
}

function has(o: Obj, ...names: string[]): boolean {
  return field(o, ...names) !== undefined;
}

/** The figure's type, and its spec with anything the type's name implied filled in. */
function resolveType(o: Obj): { type: FigureType; spec: Obj } {
  const raw = field(o, "type", "figure_type", "kind");
  if (raw === undefined || raw === "") {
    // No type: guess from fields only one type has, and otherwise ask for one.
    if (has(o, "slices", "sectors")) return { type: "pie_chart", spec: o };
    if (has(o, "bins", "edges", "bin_edges")) return { type: "histogram", spec: o };
    if (has(o, "boxes", "q1", "quartiles")) return { type: "box_plot", spec: o };
    if (has(o, "shape", "solid")) return { type: "solid", spec: o };
    if (has(o, "series", "categories")) return { type: "bar_chart", spec: o };
    if (has(o, "functions", "inequalities", "x_axis", "y_axis")) return { type: "graph", spec: o };
    if (isObj(field(o, "points")) && has(o, "elements")) return { type: "geometry", spec: o };
    throw new SpecError(`the figure needs a "type": one of ${FIGURE_TYPES.join(", ")}`);
  }
  if (typeof raw !== "string") throw new SpecError(`"type" must be one of ${FIGURE_TYPES.join(", ")}`);
  const k = normType(raw);
  const direct = FIGURE_TYPES.find((t) => t === k);
  if (direct) return { type: direct, spec: o };
  const alias = TYPE_ALIASES[k];
  if (alias) return { type: alias, spec: o };
  const implied = TYPE_IMPLIES[k];
  if (implied) return { type: implied.type, spec: { ...implied.set, ...o } };
  const shape = SHAPES.find((s) => s === k) ?? SHAPE_ALIASES[k];
  if (shape) return { type: "solid", spec: has(o, "shape", "solid") ? o : { ...o, shape } };
  if (NOT_FIGURES.has(k)) {
    throw new SpecError(`a table is not a figure: put it in the question's "tables" list or write it as a markdown table`);
  }
  throw new SpecError(`unknown figure type "${raw.slice(0, 40)}"; use one of ${FIGURE_TYPES.join(", ")}`);
}

function draw(type: FigureType, o: Obj, ctx: Ctx, width: number | undefined): Rendered {
  switch (type) {
    case "graph":
      return renderGraph(o, ctx, width);
    case "bar_chart":
      return renderBarChart(o, ctx, width);
    case "histogram":
      return renderHistogram(o, ctx, width);
    case "dot_plot":
      return renderDotPlot(o, ctx, width);
    case "box_plot":
      return renderBoxPlot(o, ctx, width);
    case "number_line":
      return renderNumberLine(o, ctx, width);
    case "pie_chart":
      return renderPieChart(o, ctx, width);
    case "geometry":
      return renderGeometry(o, ctx, width);
    case "solid":
      return renderSolid(o, ctx, width);
    case "panel":
      return renderPanel(o, ctx, width, cell);
  }
}

/** Parts of an alt text joined as sentences. */
function sentences(...parts: string[]): string {
  return parts
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => (/[.!?…:]$/.test(p) ? p : `${p}.`))
    .join(" ");
}

/** One figure drawn and framed: its title above, its note below. */
function finish(o: Obj, ctx: Ctx, width: number | undefined, inPanel: boolean): { type: FigureType; r: Rendered } {
  const { type, spec } = resolveType(o);
  if (inPanel && type === "panel") throw new SpecError("a panel cannot hold another panel");
  const d = draw(type, spec, ctx, width);
  const title = readTitle(spec);
  const note = readNote(spec);
  return { type, r: { ...framed(d, title, note), alt: sentences(title, d.alt, note) } };
}

const cell: CellRenderer = (spec, ctx, width) => finish(spec, ctx, width, true).r;

export interface FigureOk {
  ok: true;
  type: FigureType;
  /** The SVG document, spec embedded. */
  svg: string;
  /** `data:image/svg+xml;base64,…` — what an `<img src>` carries. */
  dataUrl: string;
  /** Plain-words description for `alt`: no quotes, `<`, `&`, `$` or `|`. */
  alt: string;
  width: number;
  height: number;
}
export interface FigureFail {
  ok: false;
  /** What is wrong with the spec, written for whoever wrote it (a person or a model). */
  error: string;
}
export type FigureResult = FigureOk | FigureFail;

export interface RenderOptions {
  /** Width when the spec gives none; each type has its own default otherwise. */
  defaultWidth?: number;
}

/**
 * Draws a figure from its spec — an object, or JSON text. Never throws: a spec that cannot be
 * drawn comes back as `{ ok: false, error }` naming the field at fault.
 */
export function renderFigure(input: unknown, opts: RenderOptions = {}): FigureResult {
  try {
    let value = input;
    if (typeof value === "string") {
      if (value.length > MAX_INPUT) throw new SpecError("the figure spec is too large");
      try {
        value = JSON.parse(value);
      } catch (e) {
        throw new SpecError(`the figure is not valid JSON (${e instanceof Error ? e.message : "parse error"})`);
      }
    }
    if (!isObj(value)) throw new SpecError(`a figure must be a JSON object with a "type", e.g. {"type": "graph", ...}`);
    // Serialized first and drawn from a copy: what is embedded is exactly what was given.
    const specJson = JSON.stringify(value);
    if (specJson.length > MAX_SPEC) throw new SpecError("the figure spec is too large");
    const spec = JSON.parse(specJson) as Obj;
    const { type, r } = finish(spec, { id: "sf" }, opts.defaultWidth, false);
    const alt = cleanAlt(r.alt);
    const svg = svgDocument(r, specJson, alt);
    return { ok: true, type, svg, dataUrl: svgDataUrl(svg), alt, width: Math.max(1, Math.ceil(r.width)), height: Math.max(1, Math.ceil(r.height)) };
  } catch (e) {
    if (e instanceof SpecError || e instanceof ExprError) return { ok: false, error: e.message };
    return { ok: false, error: `could not draw the figure (${e instanceof Error ? e.message : String(e)})` };
  }
}

/**
 * The `<img>` tag a drawn figure is stored as in question HTML. `alt` is already attribute-safe
 * (see `cleanAlt`), and a base64 data URL has nothing to escape.
 */
export function figureImgTag(f: FigureOk): string {
  return `<img src="${f.dataUrl}" alt="${f.alt}" width="${f.width}" height="${f.height}">`;
}

/**
 * Ready-made figures, one or more for every type, modelled on real SAT questions. The admin
 * editor offers them as starting points; the tests draw every one of them.
 */
export type FigureGroup = "Graphs" | "Charts" | "Statistics" | "Geometry" | "Solids" | "Panels";
export const FIGURE_GROUPS: readonly FigureGroup[] = ["Graphs", "Charts", "Statistics", "Geometry", "Solids", "Panels"];

export interface FigureTemplate {
  id: string;
  group: FigureGroup;
  name: string;
  /** One line on when to use it. */
  hint: string;
  spec: Readonly<Record<string, unknown>>;
}

export const FIGURE_TEMPLATES: readonly FigureTemplate[] = [
  /* ───────────── graphs ───────────── */
  {
    id: "scatterplot",
    group: "Graphs",
    name: "Scatterplot with line of best fit",
    hint: "Data points read off the grid, and the line of best fit through two points on it.",
    spec: {
      type: "graph",
      x: { min: 0, max: 14, step: 2, label: "x" },
      y: { min: 0, max: 14, step: 2, label: "y" },
      points: [[1.2, 13], [1.2, 11], [3.4, 8], [4, 8], [6.2, 12], [6.2, 8], [7, 4], [8.7, 6], [11.7, 3], [13, 2]],
      lines: [{ points: [[0, 12.5], [14, 1]] }],
    },
  },
  {
    id: "linear-inequality",
    group: "Graphs",
    name: "Linear inequality",
    hint: "A shaded half-plane; < and > draw the boundary dashed, <= and >= solid.",
    spec: {
      type: "graph",
      x: { min: -6, max: 6, step: 1 },
      y: { min: 0, max: 18, step: 2 },
      inequalities: ["y < 8x + 11"],
    },
  },
  {
    id: "line-word-axes",
    group: "Graphs",
    name: "Line with labelled axes",
    hint: "A line in a word problem; the axis titles are printed along the axes.",
    spec: {
      type: "graph",
      x: { min: 0, max: 160, step: 20, label: "Number of M-type stars" },
      y: { min: 0, max: 160, step: 20, label: "Number of K-type stars" },
      lines: [{ points: [[0, 120], [140, 0]] }],
    },
  },
  {
    id: "piecewise",
    group: "Graphs",
    name: "Piecewise (connected segments)",
    hint: "Segments joined end to end: distance over time, a trip with a stop.",
    spec: {
      type: "graph",
      x: { min: 0, max: 8, step: 1, label: "Time (hours)" },
      y: { min: 0, max: 80, step: 10, label: "Distance (miles)" },
      segments: [{ points: [[0, 0], [1, 20], [5, 20], [6, 0]] }],
    },
  },
  {
    id: "line-graph",
    group: "Graphs",
    name: "Line graph (data over time)",
    hint: "Data points joined in order, each marked.",
    spec: {
      type: "graph",
      title: "Population of Town T",
      x: { min: 2000, max: 2010, step: 2, label: "Year" },
      y: { min: 0, max: 50, step: 10, label: "Population (thousands)" },
      elements: [{ type: "points", points: [[2000, 12], [2002, 18], [2004, 22], [2006, 30], [2008, 35], [2010, 44]], connect: true }],
    },
  },
  {
    id: "parabola",
    group: "Graphs",
    name: "Parabola",
    hint: "Any function of x as an expression: x^2, sqrt(x), 2^x, abs(x), 1/x.",
    spec: {
      type: "graph",
      x: { min: -2, max: 6, step: 1 },
      y: { min: -2, max: 6, step: 1 },
      functions: [{ expr: "x^2 - 4x + 3", label: "y = f(x)" }],
    },
  },
  {
    id: "exponential",
    group: "Graphs",
    name: "Exponential growth",
    hint: "A function drawn over part of the axis only, with \"domain\".",
    spec: {
      type: "graph",
      x: { min: 0, max: 5, step: 1, label: "Time (years)" },
      y: { min: 0, max: 70, step: 10, label: "Value (dollars)" },
      functions: [{ expr: "2 * 2^x", domain: [0, 5] }],
    },
  },
  {
    id: "system-of-lines",
    group: "Graphs",
    name: "System of two lines",
    hint: "Lines written as equations, and the point where they meet.",
    spec: {
      type: "graph",
      x: { min: -5, max: 5, step: 1 },
      y: { min: -5, max: 5, step: 1 },
      lines: ["y = 2x - 1", "y = -x + 2"],
      points: [[1, 1]],
      labels: ["(1, 1)"],
    },
  },
  {
    id: "circle-in-plane",
    group: "Graphs",
    name: "Circle in the xy-plane",
    hint: "A circle from its center and radius, with the center marked.",
    spec: {
      type: "graph",
      x: { min: -6, max: 6, step: 1 },
      y: { min: -6, max: 6, step: 1 },
      circles: [{ center: [1, -1], radius: 4 }],
      points: [[1, -1]],
    },
  },

  /* ───────────── charts ───────────── */
  {
    id: "grouped-bar",
    group: "Charts",
    name: "Grouped bar chart",
    hint: "Two or more series side by side, with a legend.",
    spec: {
      type: "bar_chart",
      title: "Orientation of Leaf Pairs in Grapevines",
      categories: ["July grape", "Amur grape", "summer grape"],
      series: [
        { name: "Opposite side", values: [200, 150, 70] },
        { name: "Same side", values: [100, 60, 25] },
      ],
      y: { min: 0, max: 250, step: 50, label: "Number of pairs" },
      x_label: "Species",
    },
  },
  {
    id: "bar",
    group: "Charts",
    name: "Bar chart",
    hint: "One series: \"values\" in place of \"series\".",
    spec: {
      type: "bar_chart",
      categories: ["Mon", "Tue", "Wed", "Thu", "Fri"],
      values: [12, 18, 9, 22, 15],
      y: { min: 0, max: 25, step: 5, label: "Number of visitors" },
      x_label: "Day",
    },
  },
  {
    id: "stacked-bar",
    group: "Charts",
    name: "Segmented bar chart",
    hint: "Series stacked in each bar.",
    spec: {
      type: "bar_chart",
      stacked: true,
      categories: ["Group A", "Group B", "Group C"],
      series: [
        { name: "Yes", values: [30, 45, 25] },
        { name: "No", values: [20, 15, 35] },
      ],
      y: { min: 0, max: 70, step: 10, label: "Number of people" },
    },
  },
  {
    id: "histogram",
    group: "Charts",
    name: "Histogram",
    hint: "Bars that touch; label each bar, or give \"bins\" with from/to.",
    spec: {
      type: "histogram",
      labels: ["70", "75", "80", "85", "90"],
      counts: [2, 1, 2, 6, 3],
      x_label: "Weight (pounds)",
      y: { min: 0, max: 7, step: 1, label: "Number of salmon" },
    },
  },
  {
    id: "pie",
    group: "Charts",
    name: "Pie chart",
    hint: "Slices with labels; \"show_values\" prints percents.",
    spec: {
      type: "pie_chart",
      title: "How Students Get to School",
      slices: [
        { label: "Bus", value: 45 },
        { label: "Car", value: 25 },
        { label: "Walk", value: 20 },
        { label: "Bike", value: 10 },
      ],
      show_values: "percent",
    },
  },

  /* ───────────── statistics ───────────── */
  {
    id: "dot-plot",
    group: "Statistics",
    name: "Dot plot",
    hint: "[value, number of dots] pairs over a number axis.",
    spec: {
      type: "dot_plot",
      counts: [[3, 1], [4, 3], [5, 4], [6, 2], [7, 1]],
      x: { min: 2, max: 8, step: 1, label: "Number of books read" },
    },
  },
  {
    id: "box-plot",
    group: "Statistics",
    name: "Box plot",
    hint: "The five-number summary over a number axis.",
    spec: {
      type: "box_plot",
      min: 2,
      q1: 5,
      median: 7,
      q3: 9,
      max: 12,
      x: { min: 0, max: 14, step: 1, label: "Number of hours" },
    },
  },
  {
    id: "two-box-plots",
    group: "Statistics",
    name: "Two box plots",
    hint: "Several boxes over one shared axis, each named.",
    spec: {
      type: "box_plot",
      boxes: [
        { name: "Class A", min: 55, q1: 68, median: 75, q3: 84, max: 95 },
        { name: "Class B", min: 60, q1: 70, median: 78, q3: 82, max: 90 },
      ],
      x: { min: 50, max: 100, step: 5, label: "Test score" },
    },
  },
  {
    id: "number-line",
    group: "Statistics",
    name: "Number line",
    hint: "An inequality's solution set: open or closed endpoints, rays.",
    spec: {
      type: "number_line",
      inequality: "-2 <= x < 4",
      min: -5,
      max: 6,
      step: 1,
    },
  },

  /* ───────────── geometry ───────────── */
  {
    id: "parallel-lines",
    group: "Geometry",
    name: "Parallel lines and a transversal",
    hint: "Lines with ids; angles at their intersections. Points named with _ are not labelled.",
    spec: {
      type: "geometry",
      points: {
        _r1: [-3, 2],
        _r2: [3.5, 2],
        _s1: [-3, 0],
        _s2: [3.5, 0],
        _t1: [-1.6, -1.2],
        _t2: [2.6, 2.86],
        _P: { intersection: ["r", "t"] },
        _Q: { intersection: ["s", "t"] },
      },
      elements: [
        { type: "line", id: "r", through: ["_r1", "_r2"], label: "r" },
        { type: "line", id: "s", through: ["_s1", "_s2"], label: "s" },
        { type: "line", id: "t", through: ["_t1", "_t2"], label: "t" },
        { type: "angle", vertex: "_P", from: "_t2", to: "_r1", label: "x°" },
        { type: "angle", vertex: "_Q", from: "_s2", to: "_t2", label: "44°" },
      ],
      not_to_scale: true,
    },
  },
  {
    id: "right-triangle",
    group: "Geometry",
    name: "Right triangle",
    hint: "side_labels run AB, BC, CA; right_angle names the vertex.",
    spec: {
      type: "geometry",
      points: { A: [0, 0], B: [4, 0], C: [0, 3] },
      elements: [{ type: "polygon", points: "ABC", side_labels: ["8", "", "6"], right_angle: "A" }],
    },
  },
  {
    id: "triangle-angles",
    group: "Geometry",
    name: "Triangle with angle measures",
    hint: "angle_labels run by vertex, in the order of points.",
    spec: {
      type: "geometry",
      points: { A: [0, 0], B: [5, 0], C: [1.6, 3] },
      elements: [{ type: "polygon", points: "ABC", angle_labels: ["62°", "41°", "x°"] }],
      not_to_scale: true,
    },
  },
  {
    id: "similar-triangles",
    group: "Geometry",
    name: "Triangle with a parallel segment",
    hint: "Derived points: {\"on\": \"AB\", \"t\": 0.4} lies 40% of the way from A to B.",
    spec: {
      type: "geometry",
      points: {
        A: [2, 4],
        B: [0, 0],
        C: [6, 0],
        D: { on: "AB", t: 0.4 },
        E: { on: "AC", t: 0.4 },
      },
      elements: [
        { type: "polygon", points: "ABC" },
        { type: "segment", from: "A", to: "D", label: "4" },
        { type: "segment", from: "D", to: "B", label: "6" },
        { type: "segment", from: "D", to: "E", label: "5" },
      ],
    },
  },
  {
    id: "circle-sector",
    group: "Geometry",
    name: "Circle with a shaded sector",
    hint: "Points placed on the circle by angle: {\"center\": \"O\", \"angle\": 30, \"radius\": 3}.",
    spec: {
      type: "geometry",
      points: {
        O: [0, 0],
        A: { center: "O", angle: 20, radius: 3 },
        B: { center: "O", angle: 110, radius: 3 },
      },
      elements: [
        { type: "circle", center: "O", radius: 3 },
        { type: "sector", center: "O", from: "A", to: "B", fill: "light" },
        { type: "segment", from: "O", to: "A", label: "6" },
        { type: "segment", from: "O", to: "B" },
        { type: "angle", vertex: "O", from: "A", to: "B", label: "90°" },
      ],
    },
  },
  {
    id: "rectangle-diagonal",
    group: "Geometry",
    name: "Rectangle with a diagonal",
    hint: "A polygon of four points and a segment across it.",
    spec: {
      type: "geometry",
      points: { A: [0, 3], B: [5, 3], C: [5, 0], D: [0, 0] },
      elements: [
        { type: "polygon", points: "ABCD", side_labels: ["10", "6", "", ""] },
        { type: "segment", from: "A", to: "C", label: "d", dashed: true },
      ],
    },
  },

  /* ───────────── solids ───────────── */
  {
    id: "cylinder",
    group: "Solids",
    name: "Cylinder",
    hint: "radius and height; numbers get the unit, letters print as given.",
    spec: { type: "solid", shape: "cylinder", radius: 3, height: 8, unit: "cm" },
  },
  {
    id: "box-tank",
    group: "Solids",
    name: "Rectangular tank with water",
    hint: "A box filled to a level.",
    spec: { type: "solid", shape: "box", length: 10, width: 4, height: 6, unit: "ft", fill_level: 4 },
  },
  {
    id: "cone",
    group: "Solids",
    name: "Cone",
    hint: "radius and height (or slant).",
    spec: { type: "solid", shape: "cone", radius: 5, height: 12, unit: "in" },
  },
  {
    id: "sphere",
    group: "Solids",
    name: "Sphere",
    hint: "radius (or diameter).",
    spec: { type: "solid", shape: "sphere", radius: "r" },
  },
  {
    id: "pyramid",
    group: "Solids",
    name: "Square pyramid",
    hint: "base side and height.",
    spec: { type: "solid", shape: "pyramid", side: 6, height: 4, unit: "m" },
  },

  /* ───────────── panels ───────────── */
  {
    id: "four-graphs",
    group: "Panels",
    name: "Four graphs, A to D",
    hint: "Figures in a grid under captions. Answer choices are not a panel: each option gets its own figure.",
    spec: {
      type: "panel",
      items: [
        { label: "A", figure: { type: "graph", x: { min: -5, max: 5, step: 1 }, y: { min: -5, max: 5, step: 1 }, inequalities: ["x + 4y > 3"] } },
        { label: "B", figure: { type: "graph", x: { min: -5, max: 5, step: 1 }, y: { min: -5, max: 5, step: 1 }, inequalities: ["x + 4y < 3"] } },
        { label: "C", figure: { type: "graph", x: { min: -5, max: 5, step: 1 }, y: { min: -5, max: 5, step: 1 }, inequalities: ["4x + y > 3"] } },
        { label: "D", figure: { type: "graph", x: { min: -5, max: 5, step: 1 }, y: { min: -5, max: 5, step: 1 }, inequalities: ["4x + y < 3"] } },
      ],
    },
  },
];

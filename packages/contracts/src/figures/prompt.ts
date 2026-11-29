/**
 * What the import prompt tells the model about figures: one way to write each type, with the
 * field names the renderers read first. The renderers accept many other spellings, so a model
 * that drifts from this still gets a figure, but this is the shape to ask for.
 *
 * The admin page shows the prompt verbatim and the model reads it verbatim: a reworded sentence
 * is a different instruction. Every example here must still draw (the tests check).
 */
export const FIGURE_PROMPT = `FIGURES
Every graph, chart, plot, diagram and 3-D figure is written as JSON and drawn by the platform. Never describe a figure in words, never write [IMAGE: ...], never leave one out.
- A figure in the passage, the question or the explanation goes in the question's "figures" list, and the marker [[FIGURE 1]] (then [[FIGURE 2]], ... in list order) goes on its own line exactly where the figure is printed.
- An answer choice that is a figure: put the figure in that option's "figure" field, and leave the option's "text" empty unless words are printed with it.
- A table is not a figure: tables stay in "tables".
- Copy every number, label, title and axis exactly as printed, and read plotted points off the grid as exactly as you can. Text is plain: x^2 for powers, x_1 for subscripts, ° for degrees, √ for roots; no $ signs or LaTeX.
- Never add anything the printed figure does not show, least of all the answer.

Every figure is an object with a "type". Any figure may also have "title" (printed above it), "note" (printed below it) and "not_to_scale": true (prints "Note: Figure not drawn to scale.").

graph — the xy-plane: scatterplots, lines, curves, shaded inequalities, line graphs.
  {"type": "graph",
   "x": {"min": 0, "max": 14, "step": 2, "label": "x"},
   "y": {"min": 0, "max": 14, "step": 2, "label": "y"},
   "points": [[1.2, 13], [3.4, 8]],
   "lines": ["y = 2x - 1", {"points": [[0, 12.5], [14, 1]]}],
   "segments": [{"points": [[0, 0], [1, 20], [5, 20], [6, 0]]}],
   "functions": [{"expr": "x^2 - 4x + 3", "domain": [-1, 5]}],
   "inequalities": ["y < 8x + 11"],
   "circles": [{"center": [1, -1], "radius": 4}]}
  Use only the keys the figure needs. "min", "max" and "step" are the axis range and the grid spacing as printed; "label" is the axis title, e.g. "Time (hours)". When only some grid lines are numbered, add "label_every": 2 (or 5, ...) to that axis.
  "points" are dots ("labels": ["P", "Q"] names them in order); "lines" run edge to edge, best-fit lines too; "segments" join their points in order (piecewise graphs, line graphs of data); "functions" are curves in x (2^x, sqrt(x), abs(x)); "inequalities" shade their region, and < or > draws the boundary dashed.
  A line, segment, function or circle may add "dashed": true and "label": "f".

bar_chart — {"type": "bar_chart", "categories": ["July grape", "Amur grape"], "series": [{"name": "Opposite side", "values": [200, 150]}, {"name": "Same side", "values": [100, 60]}], "y": {"min": 0, "max": 250, "step": 50, "label": "Number of pairs"}, "x_label": "Species"}
  One series: "values": [200, 150] in place of "series". "stacked": true for a segmented bar graph, "horizontal": true for horizontal bars.

histogram — {"type": "histogram", "labels": ["70", "75", "80"], "counts": [2, 1, 6], "x_label": "Weight (pounds)", "y": {"min": 0, "max": 7, "step": 1, "label": "Number of salmon"}}
  When the axis numbers the bar edges instead of the bars: "bins": [{"from": 0, "to": 10, "count": 4}, {"from": 10, "to": 20, "count": 7}].

dot_plot — {"type": "dot_plot", "counts": [[3, 1], [4, 3], [5, 4]], "x": {"min": 2, "max": 8, "step": 1, "label": "Number of books read"}}
  Each pair is [value, number of dots]. Plots sharing one scale: "plots": [{"name": "Class A", "counts": [[3, 1]]}, {"name": "Class B", "counts": [[4, 2]]}].

box_plot — {"type": "box_plot", "min": 2, "q1": 5, "median": 7, "q3": 9, "max": 12, "x": {"min": 0, "max": 14, "step": 1, "label": "Number of hours"}}
  Boxes sharing one scale: "boxes": [{"name": "Class A", "min": 55, "q1": 68, "median": 75, "q3": 84, "max": 95}, {"name": "Class B", ...}].

number_line — {"type": "number_line", "inequality": "-2 <= x < 4", "min": -5, "max": 5, "step": 1}
  A compound inequality: "x < -1 or x >= 3". Marked points only: "points": [{"at": 2, "open": true}].

pie_chart — {"type": "pie_chart", "slices": [{"label": "Bus", "value": 45}, {"label": "Walk", "value": 20}], "show_values": "percent"}

geometry — triangles, polygons, circles, angles, parallel lines; no axes.
  {"type": "geometry",
   "points": {"A": [0, 0], "B": [4, 0], "C": [0, 3], "M": {"midpoint": "BC"}},
   "elements": [
     {"type": "polygon", "points": "ABC", "side_labels": ["8", "", "6"], "angle_labels": ["", "x°", ""], "right_angle": "A"},
     {"type": "segment", "from": "A", "to": "M", "label": "5", "dashed": true}]}
  Give each point coordinates that make the figure look as printed; the coordinates are not shown. Every point is labelled with its name; start a name with "_" for a point used only for drawing.
  "side_labels" run AB, BC, CA, ...; "angle_labels" run by vertex in the polygon's order; "right_angle" names a vertex.
  Other elements: {"type": "line", "id": "t", "through": ["P", "Q"], "label": "t"} (a full line with arrows) · {"type": "angle", "vertex": "B", "from": "A", "to": "C", "label": "40°"} · {"type": "circle", "center": "O", "radius": 3} · {"type": "sector", "center": "O", "from": "A", "to": "B", "fill": "light"} · on a segment, "ticks": 1 marks equal sides.
  Derived points: {"midpoint": "AB"}, {"on": "AB", "t": 0.25}, {"foot": "C", "on": "AB"}, {"intersection": ["r", "t"]} (line ids, or "AB" and "CD"), {"center": "O", "angle": 40, "radius": 3}.

solid — {"type": "solid", "shape": "cylinder", "radius": 3, "height": 8, "unit": "cm"}
  "shape" is box, cube, cylinder, cone, sphere, hemisphere, pyramid or triangular_prism. Dimensions as printed: "length", "width", "height", "radius", "diameter", "side", "slant". A number is printed with "unit"; a letter or expression ("h", "2x") is printed as given. A tank filled to a level: "fill_level": 4.

panel — several figures printed side by side and captioned A, B, C, ...: {"type": "panel", "items": [{"label": "A", "figure": {"type": "graph", ...}}, {"label": "B", "figure": {"type": "graph", ...}}]}
  Only for figures printed together in the passage or the question. Answer choices are never a panel: each option gets its own "figure".`;

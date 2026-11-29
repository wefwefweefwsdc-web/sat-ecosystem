/**
 * The figures module on its own: no database, no route. A figure is a JSON spec drawn into a
 * self-contained SVG that carries the spec, stored as an `<img>` data URL. These pin that every
 * template and every example the AI is shown still draws, that a spec survives the round trip
 * through the data URL, and that nothing a model or a person types can make it throw, leak markup
 * into the SVG, or break out of the `alt` attribute.
 */
import { describe, expect, test } from "bun:test";
import {
  decodeFigureSpec,
  FIGURE_GROUPS,
  FIGURE_PROMPT,
  FIGURE_TEMPLATES,
  FIGURE_TYPES,
  figureImgTag,
  isSvgDataUrl,
  NOT_TO_SCALE,
  OPTION_FIGURE_WIDTH,
  renderFigure,
  type FigureOk,
} from "@sat/contracts/figures";

/** Drawn, or the test fails with the reason the module gave. */
function drawn(spec: unknown, opts?: { defaultWidth?: number }): FigureOk {
  const r = renderFigure(spec, opts);
  if (!r.ok) throw new Error(`expected a figure, got: ${r.error}`);
  return r;
}

function failure(spec: unknown): string {
  const r = renderFigure(spec);
  if (r.ok) throw new Error(`expected a failure, got a ${r.type}`);
  return r.error;
}

const CLEAN_ALT = /^[^"<>&$|]*$/;
/** A coordinate or a size that is not a number, in the drawing itself (not the embedded spec). */
const NON_NUMBER = /\s(?:x|y|x1|x2|y1|y2|cx|cy|r|rx|ry|width|height|d|points|transform|viewBox)="[^"]*(?:NaN|Infinity|undefined)/;

const GRAPH = { type: "graph", x: { min: 0, max: 10, step: 1 }, y: { min: 0, max: 10, step: 1 }, points: [[1, 2]] };

describe("templates", () => {
  test("there are templates, with unique ids, in every group", () => {
    expect(FIGURE_TEMPLATES.length).toBeGreaterThanOrEqual(30);
    expect(new Set(FIGURE_TEMPLATES.map((t) => t.id)).size).toBe(FIGURE_TEMPLATES.length);
    for (const g of FIGURE_GROUPS) expect(FIGURE_TEMPLATES.some((t) => t.group === g)).toBe(true);
    for (const t of FIGURE_TEMPLATES) {
      expect(FIGURE_GROUPS as readonly string[]).toContain(t.group);
      expect(t.name.trim()).not.toBe("");
    }
  });

  for (const t of FIGURE_TEMPLATES) {
    test(`${t.id} draws and its spec comes back out of the data URL`, () => {
      const r = drawn(t.spec);
      expect(r.svg.startsWith("<svg")).toBe(true);
      expect(r.svg).toContain('<metadata id="sat-figure">');
      expect(r.svg).not.toMatch(NON_NUMBER);
      expect(Number.isInteger(r.width) && r.width > 0).toBe(true);
      expect(Number.isInteger(r.height) && r.height > 0).toBe(true);
      expect(r.alt.trim()).not.toBe("");
      expect(r.alt).toMatch(CLEAN_ALT);
      expect(r.dataUrl.startsWith("data:image/svg+xml;base64,")).toBe(true);
      expect(isSvgDataUrl(r.dataUrl)).toBe(true);
      expect(decodeFigureSpec(r.dataUrl)).toEqual(t.spec as Record<string, unknown>);
    });
  }

  test("between them the templates draw every type", () => {
    const types = new Set(FIGURE_TEMPLATES.map((t) => drawn(t.spec).type));
    expect([...types].sort()).toEqual([...FIGURE_TYPES].sort());
  });

  test("the same spec draws the same SVG every time", () => {
    for (const t of FIGURE_TEMPLATES.filter((_, i) => i % 5 === 0)) {
      expect(drawn(t.spec).svg).toBe(drawn(structuredClone(t.spec)).svg);
    }
  });
});

describe("the AI prompt", () => {
  /** Each complete figure example in the prompt: a brace-balanced `{"type": …}` that parses. */
  function examples(): Record<string, unknown>[] {
    const found: { start: number; end: number; spec: Record<string, unknown> }[] = [];
    for (let i = FIGURE_PROMPT.indexOf('{"type"'); i >= 0; i = FIGURE_PROMPT.indexOf('{"type"', i + 1)) {
      if (found.some((f) => i > f.start && i < f.end)) continue; // an element inside an example
      let depth = 0;
      let inString = false;
      let j = i;
      for (; j < FIGURE_PROMPT.length; j++) {
        const ch = FIGURE_PROMPT[j];
        if (inString) {
          if (ch === "\\") j++;
          else if (ch === '"') inString = false;
        } else if (ch === '"') inString = true;
        else if (ch === "{") depth++;
        else if (ch === "}" && --depth === 0) break;
      }
      let spec: unknown;
      try {
        spec = JSON.parse(FIGURE_PROMPT.slice(i, j + 1));
      } catch {
        continue; // a sketch with "..." in it
      }
      const type = (spec as { type?: unknown }).type;
      if ((FIGURE_TYPES as readonly unknown[]).includes(type)) {
        found.push({ start: i, end: j + 1, spec: spec as Record<string, unknown> });
      }
    }
    return found.map((f) => f.spec);
  }

  test("every complete example draws, one for each type but the panel", () => {
    const specs = examples();
    // The panel is shown as a sketch ({"type": "graph", ...}), so it is the one type not here.
    expect(specs.map((s) => s["type"])).toEqual(FIGURE_TYPES.filter((t) => t !== "panel"));
    for (const s of specs) expect(renderFigure(s)).toMatchObject({ ok: true, type: s["type"] });
  });

  test("tells the model where figures go and what they are not", () => {
    expect(FIGURE_PROMPT).toContain("[[FIGURE 1]]");
    expect(FIGURE_PROMPT).toContain('"figure" field');
    expect(FIGURE_PROMPT).toContain("A table is not a figure");
    expect(FIGURE_PROMPT).toContain("never write [IMAGE: ...]");
  });
});

describe("rendering", () => {
  test("JSON text draws the same figure as the object", () => {
    expect(drawn(JSON.stringify(GRAPH)).svg).toBe(drawn(GRAPH).svg);
  });

  test("an answer choice's width applies only when the spec gives none", () => {
    const plain = drawn(GRAPH);
    expect(drawn(GRAPH, { defaultWidth: OPTION_FIGURE_WIDTH }).width).toBe(OPTION_FIGURE_WIDTH);
    expect(plain.width).not.toBe(OPTION_FIGURE_WIDTH);
    expect(drawn({ ...GRAPH, width: 400 }, { defaultWidth: OPTION_FIGURE_WIDTH }).width).toBe(400);
  });

  test("not_to_scale prints the note and says it in the alt", () => {
    const r = drawn({ ...GRAPH, not_to_scale: true });
    expect(r.alt.endsWith(NOT_TO_SCALE)).toBe(true);
    expect(r.svg).toContain("Figure not drawn to scale.");
    expect(drawn(GRAPH).alt).not.toContain(NOT_TO_SCALE);
  });

  test("a title and a note are read aloud around the description", () => {
    const r = drawn({ ...GRAPH, title: "Plant growth", note: "Each unit is one week" });
    expect(r.alt.startsWith("Plant growth. ")).toBe(true);
    expect(r.alt.endsWith("Each unit is one week.")).toBe(true);
  });

  test("a point used only for drawing is neither named nor described", () => {
    const r = drawn({
      type: "geometry",
      points: { A: [0, 0], B: [4, 0], C: [0, 3], _P: [2, 2] },
      elements: [
        { type: "polygon", points: "ABC" },
        { type: "segment", from: "A", to: "_P" },
      ],
    });
    expect(r.alt).toContain("triangle ABC");
    expect(r.alt).not.toContain("_P");
    expect(r.alt).not.toMatch(/\(\s*-?\d+(?:\.\d+)?\s*,\s*-?\d+(?:\.\d+)?\s*\)/); // no raw coordinates
    for (const t of FIGURE_TEMPLATES.filter((x) => x.spec["type"] === "geometry")) {
      expect(drawn(t.spec).alt).not.toMatch(/(?:^|[\s,(])_\w/);
    }
  });

  test("a type name a model is likely to write still finds the type", () => {
    expect(renderFigure({ ...GRAPH, type: "scatterplot" })).toMatchObject({ ok: true, type: "graph" });
    expect(renderFigure({ ...GRAPH, type: "Coordinate Plane" })).toMatchObject({ ok: true, type: "graph" });
    expect(
      renderFigure({ type: "stacked bar graph", categories: ["a", "b"], series: [{ name: "s", values: [1, 2] }] }),
    ).toMatchObject({ ok: true, type: "bar_chart" });
    expect(renderFigure({ type: "cylinder", radius: 3, height: 8 })).toMatchObject({ ok: true, type: "solid" });
  });
});

describe("failures", () => {
  test("anything that is not an object with a type says so, and nothing throws", () => {
    for (const v of [null, undefined, 42, true, [], [GRAPH]]) {
      expect(failure(v)).toContain("must be a JSON object");
    }
    for (const v of ["", "not json", "{", '{"type": "graph",}']) expect(failure(v)).toContain("not valid JSON");
    expect(failure({})).toContain('needs a "type"');
    expect(failure({ type: "nope" })).toContain('unknown figure type "nope"');
    expect(failure({ type: 5 })).toContain('"type" must be one of');
  });

  test("a table is sent back to the tables list", () => {
    for (const type of ["table", "two-way table", "Frequency Table"]) {
      expect(failure({ type, headers: ["a"], rows: [["1"]] })).toContain('put it in the question\'s "tables" list');
    }
  });

  test("the error names the field at fault", () => {
    expect(failure({ type: "graph", x: { min: 5, max: 1 }, y: { min: 0, max: 5 } })).toBe(
      "x: max (1) must be greater than min (5)",
    );
    expect(
      failure({ type: "panel", items: [{ label: "A", figure: { type: "panel", items: [] } }] }),
    ).toBe("items[0].figure: a panel cannot hold another panel");
  });

  test("a spec too large to be a figure is refused before it is parsed", () => {
    expect(failure("x".repeat(500_001))).toBe("the figure spec is too large");
    expect(failure({ ...GRAPH, title: "x".repeat(200_001) })).toBe("the figure spec is too large");
  });

  test("junk in any field comes back as a reason, never a throw or a broken drawing", () => {
    const JUNK: unknown[] = [null, -1, 1e308, "x", "", true, [], {}, [null], [{}], ["x"], [[1, 2, 3]]];
    let runs = 0;
    for (const t of FIGURE_TEMPLATES) {
      const spec = t.spec as Record<string, unknown>;
      // Each top-level field, and each field of an object or of a list's first entry below it.
      const paths: (string | number)[][] = [];
      for (const [k, v] of Object.entries(spec)) {
        if (k === "type") continue;
        paths.push([k]);
        const first = Array.isArray(v) ? v[0] : v;
        if (first && typeof first === "object" && !Array.isArray(first)) {
          for (const k2 of Object.keys(first)) paths.push(Array.isArray(v) ? [k, 0, k2] : [k, k2]);
        }
      }
      for (const p of paths) {
        for (const junk of JUNK) {
          const s = structuredClone(spec) as Record<string | number, unknown>;
          let at = s;
          for (const key of p.slice(0, -1)) at = at[key] as Record<string | number, unknown>;
          at[p[p.length - 1]!] = junk;
          runs++;
          const r = renderFigure(s);
          if (r.ok) {
            expect(r.svg).not.toMatch(NON_NUMBER);
            expect(r.alt).toMatch(CLEAN_ALT);
            expect(Number.isFinite(r.width) && Number.isFinite(r.height)).toBe(true);
          } else {
            expect(r.error.length).toBeGreaterThan(0);
            // A crash inside a renderer surfaces as "could not draw the figure (...)".
            expect(r.error).not.toStartWith("could not draw");
          }
        }
      }
    }
    expect(runs).toBeGreaterThan(1000);
  });
});

describe("what a figure carries", () => {
  const NASTY = `<script>alert(1)</script> "quoted" & ]]> </metadata> $5 | x`;

  test("markup in a title is text in the SVG, the alt stays clean, and the spec round-trips", () => {
    const spec = { ...GRAPH, title: NASTY, note: NASTY };
    const r = drawn(spec);
    expect(r.svg).not.toContain("<script");
    expect(r.svg.match(/<\/metadata>/g)).toHaveLength(1);
    expect(r.alt).toMatch(CLEAN_ALT);
    expect(decodeFigureSpec(r.dataUrl)).toEqual(spec);
  });

  test("the img tag is the data URL, the alt and the size, nothing else", () => {
    const r = drawn({ ...GRAPH, title: NASTY });
    expect(figureImgTag(r)).toMatch(
      /^<img src="data:image\/svg\+xml;base64,[A-Za-z0-9+/]+=*" alt="[^"<>]+" width="\d+" height="\d+">$/,
    );
  });

  test("only one of our own figures has a spec to give back", () => {
    const plainSvg = `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>').toString("base64")}`;
    expect(decodeFigureSpec("https://example.com/graph.svg")).toBeNull();
    expect(decodeFigureSpec("data:image/png;base64,iVBORw0KGgo=")).toBeNull();
    expect(decodeFigureSpec(plainSvg)).toBeNull();
    expect(decodeFigureSpec("data:image/svg+xml;base64,!!!not base64***")).toBeNull();
    expect(decodeFigureSpec("")).toBeNull();
    expect(isSvgDataUrl(plainSvg)).toBe(true);
    expect(isSvgDataUrl("data:image/png;base64,iVBORw0KGgo=")).toBe(false);
    expect(isSvgDataUrl("https://example.com/graph.svg")).toBe(false);
  });
});

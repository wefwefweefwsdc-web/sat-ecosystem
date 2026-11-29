/**
 * The text converter behind the JSON importer, on its own: no database, no route. The importer
 * tests prove the converter is wired to every field; these pin what it does to the text a
 * language model copies off an exam page — paragraphs, the formatting tags, math against money,
 * LaTeX the JSON layer mangled, and tables.
 */
import { describe, expect, test } from "bun:test";
import {
  convertBlock,
  convertInline,
  type DrawnFigure,
  figureHtml,
  figureMarkerNumbers,
  escapeText,
  isEmptyTable,
  markerNumbers,
  tableHtml,
  type ImportTable,
} from "../src/modules/importJson/html";

const MONEY = "<span>&#36;</span>";

describe("paragraphs", () => {
  test("a blank line is a paragraph and a single newline a line break", () => {
    expect(convertBlock("One line\nand the next.\n\nA second paragraph.")).toBe(
      "<p>One line<br>and the next.</p><p>A second paragraph.</p>",
    );
  });

  test("blank lines made of spaces still split, and the edges are trimmed", () => {
    expect(convertBlock("  First.  \n   \n  Second.  ")).toBe("<p>First.</p><p>Second.</p>");
  });

  test("blank input is returned as it came", () => {
    expect(convertBlock("")).toBe("");
    expect(convertBlock("   ")).toBe("   ");
    expect(convertInline("")).toBe("");
  });

  test("an answer choice never becomes a paragraph", () => {
    expect(convertInline("first\n\nsecond\nthird")).toBe("first<br>second<br>third");
  });

  test("Windows line endings split like Unix ones", () => {
    expect(convertBlock("One.\r\n\r\nTwo.")).toBe("<p>One.</p><p>Two.</p>");
  });
});

describe("tags", () => {
  test("the five formatting tags are kept, and i/b are renamed", () => {
    expect(convertInline("<u>a</u> <em>b</em> <strong>c</strong> x<sub>1</sub> y<sup>2</sup> <i>d</i> <b>e</b>")).toBe(
      "<u>a</u> <em>b</em> <strong>c</strong> x<sub>1</sub> y<sup>2</sup> <em>d</em> <strong>e</strong>",
    );
  });

  test("attributes are dropped from kept tags, and the case of a tag does not matter", () => {
    expect(convertInline('<U class="x">a</U> <EM style="color:red">b</EM>')).toBe("<u>a</u> <em>b</em>");
  });

  test("span, font and a are dropped and their text kept", () => {
    expect(convertInline('<span style="x">one</span> <font color="red">two</font> <a href="y">three</a>')).toBe(
      "one two three",
    );
  });

  test("p and div are paragraphs, br and li are line breaks", () => {
    expect(convertBlock("<p>One</p><div>Two<br>three</div>")).toBe("<p>One</p><p>Two<br>three</p>");
    expect(convertBlock("<ul><li>a</li><li>b</li></ul>")).toBe("<p>a<br>b</p>");
  });

  test("a br beside a newline is one line break, not a paragraph", () => {
    expect(convertBlock("one<br>\ntwo\n<br/>three")).toBe("<p>one<br>two<br>three</p>");
    expect(convertInline("one<br>\ntwo")).toBe("one<br>two");
  });

  test("two brs stay two, and a blank line after a br is still a paragraph", () => {
    expect(convertBlock("one<br><br>two")).toBe("<p>one<br><br>two</p>");
    expect(convertBlock("one<br>\n\ntwo")).toBe("<p>one</p><p>two</p>");
  });

  test("a br at the edge of a paragraph or answer is dropped", () => {
    expect(convertBlock("<br>one<br>")).toBe("<p>one</p>");
    expect(convertInline("<br> one <br>")).toBe("one");
  });

  test("script and style are removed with what they hold", () => {
    expect(convertInline("a<script>alert(1)</script>b<style>p{}</style>c")).toBe("abc");
  });

  test("any other tag is written out as text", () => {
    expect(convertInline('<img src="x" onerror="y()">')).toBe('&lt;img src="x" onerror="y()"&gt;');
    expect(convertInline("<iframe>")).toBe("&lt;iframe&gt;");
  });

  test("a less-than in prose does not swallow the rest of the text", () => {
    expect(convertInline("if a < b then c")).toBe("if a &lt; b then c");
    expect(convertInline("x <y and y> z")).toBe("x &lt;y and y&gt; z");
  });

  test("valid entities pass, a stray ampersand is escaped", () => {
    expect(convertInline("AT&T &amp; P&G &#8212; &nbsp;")).toBe("AT&amp;T &amp; P&amp;G &#8212; &nbsp;");
  });

  test("a paragraph that leaves a tag open is closed at its end, not the passage's", () => {
    expect(convertBlock("The <u>word\n\nNext paragraph.")).toBe("<p>The <u>word</u></p><p>Next paragraph.</p>");
  });

  test("a closer nothing opened is dropped, and crossed tags are closed in order", () => {
    expect(convertInline("plain</u> text")).toBe("plain text");
    expect(convertInline("<u><em>a</u>b</em>")).toBe("<u><em>a</em></u>b");
  });
});

describe("math and money", () => {
  test("two prices in one sentence are money, not a formula between them", () => {
    expect(convertInline("A ticket costs $15 and a meal $20.")).toBe(
      `A ticket costs ${MONEY}15 and a meal ${MONEY}20.`,
    );
  });

  test("a price range is money", () => {
    expect(convertInline("$15-$20")).toBe(`${MONEY}15-${MONEY}20`);
  });

  test("a single price is money", () => {
    expect(convertInline("It costs $5.")).toBe(`It costs ${MONEY}5.`);
  });

  test("an escaped dollar is money", () => {
    expect(convertInline("\\$3.50 each")).toBe(`${MONEY}3.50 each`);
  });

  test("inline math keeps its delimiters", () => {
    expect(convertInline("If $x = 3$, then $2x$ is")).toBe("If $x = 3$, then $2x$ is");
  });

  test("display math, and both bracket forms, come out in dollar delimiters", () => {
    expect(convertInline("$$y = mx + b$$")).toBe("$$y = mx + b$$");
    expect(convertInline("\\(a^2\\) and \\[b^2\\]")).toBe("$a^2$ and $$b^2$$");
  });

  test("a less-than inside math is escaped but stays math", () => {
    expect(convertInline("$x < 5$")).toBe("$x &lt; 5$");
  });

  test("tags inside math become LaTeX", () => {
    expect(convertInline("$x<sup>2</sup> + y<sub>1</sub>$")).toBe("$x^{2} + y_{1}$");
  });

  test("an escaped dollar inside math leaves the math as money", () => {
    expect(convertInline("$\\$5 + x$")).toBe(`${MONEY}$5 + x$`);
  });

  test("math never crosses a blank line", () => {
    expect(convertBlock("Pay $x\n\nand $y.")).toBe(`<p>Pay ${MONEY}x</p><p>and ${MONEY}y.</p>`);
  });

  test("a dollar with no partner is money", () => {
    expect(convertInline("Only $ here")).toBe(`Only ${MONEY} here`);
  });

  test("an empty pair of dollars is two dollar signs", () => {
    expect(convertInline("$$")).toBe(`${MONEY}${MONEY}`);
  });
});

describe("LaTeX the JSON layer mangled", () => {
  // What `JSON.parse` makes of a model's single-backslash LaTeX: `\f`, `\t`, `\b`, `\r`, `\n` are
  // JSON escapes, so the backslash and first letter of the command become one control character.
  const parsed = (raw: string) => (JSON.parse(`{"t": "${raw}"}`) as { t: string }).t;

  test("\\frac and \\times come back", () => {
    expect(convertInline(parsed("$\\frac{1}{2} \\times 3$"))).toBe("$\\frac{1}{2} \\times 3$");
  });

  test("\\beta, \\right, \\theta and \\neq come back beside a command the model did escape", () => {
    // `\l` is not a JSON escape, so a model has to double that one or the paste does not parse.
    expect(convertInline(parsed("$\\beta \\\\left( x \\right) \\theta \\neq 0$"))).toBe(
      "$\\beta \\left( x \\right) \\theta \\neq 0$",
    );
  });

  test("\\text and \\rho come back outside math too", () => {
    expect(convertInline(parsed("\\text{cm} and \\rho"))).toBe("\\text{cm} and \\rho");
  });

  test("a real tab or newline in prose is left alone", () => {
    expect(convertInline("a\tb")).toBe("a\tb");
    expect(convertBlock("line one\nnext line")).toBe("<p>line one<br>next line</p>");
  });
});

describe("tables", () => {
  const sales: ImportTable = { title: "Sales", headers: ["Year", "Units"], rows: [["2020", "14"], ["2021", "19"]] };
  const body =
    "<table><thead><tr><th>Year</th><th>Units</th></tr></thead>" +
    "<tbody><tr><td>2020</td><td>14</td></tr><tr><td>2021</td><td>19</td></tr></tbody></table>";

  test("a block table carries its title as a bold paragraph above it", () => {
    expect(tableHtml(sales, "block")).toBe(`<p><strong>Sales</strong></p>${body}`);
  });

  test("an inline table carries its title as a bold line", () => {
    expect(tableHtml(sales, "inline")).toBe(`<strong>Sales</strong><br>${body}`);
  });

  test("short rows are padded to the widest row, and blank headers leave no head", () => {
    expect(tableHtml({ title: null, headers: ["", " "], rows: [["a"], ["b", "c", "d"]] }, "block")).toBe(
      "<table><tbody><tr><td>a</td><td></td><td></td></tr><tr><td>b</td><td>c</td><td>d</td></tr></tbody></table>",
    );
  });

  test("cells go through the inline converter", () => {
    expect(tableHtml({ title: "$5 & up", headers: ["<i>x</i>"], rows: [["$x^2$"]] }, "inline")).toBe(
      `<strong>${MONEY}5 &amp; up</strong><br>` +
        "<table><thead><tr><th><em>x</em></th></tr></thead><tbody><tr><td>$x^2$</td></tr></tbody></table>",
    );
  });

  test("a table with no cells draws nothing", () => {
    expect(tableHtml({ title: "Empty", headers: [], rows: [] }, "block")).toBe("");
  });

  test("a marker on its own line stands between paragraphs", () => {
    expect(convertBlock("Before.\n[[TABLE 1]]\nAfter.", [sales])).toBe(
      `<p>Before.</p><p><strong>Sales</strong></p>${body}<p>After.</p>`,
    );
  });

  test("a marker mid-sentence still lifts the table out of the paragraph", () => {
    expect(convertBlock("See [[ table 1 ]] for data.", [sales])).toBe(
      `<p>See</p><p><strong>Sales</strong></p>${body}<p>for data.</p>`,
    );
  });

  test("a marker naming a missing or empty table stays visible", () => {
    const empty: ImportTable = { title: null, headers: [" "], rows: [[""]] };
    expect(convertBlock("See [[TABLE 2]].", [sales])).toBe("<p>See [[TABLE 2]].</p>");
    expect(convertBlock("See [[TABLE 1]].", [empty])).toBe("<p>See [[TABLE 1]].</p>");
  });

  test("an inline marker is replaced where it stands", () => {
    expect(convertInline("[[TABLE 1]]", [sales])).toBe(`<strong>Sales</strong><br>${body}`);
  });

  test("a table drawn as HTML is rebuilt from its cells: caption is the title, a th row the header", () => {
    const raw =
      '<table class="t"><caption>Sales</caption><tr><th>Year</th><th>Units</th></tr>' +
      '<tr><td>2020</td><td>14</td></tr><tr><td style="x">2021</td><td>19</td></tr></table>';
    expect(convertBlock(`Look:${raw}Then answer.`)).toBe(
      `<p>Look:</p><p><strong>Sales</strong></p>${body}<p>Then answer.</p>`,
    );
  });

  test("a drawn table whose first row is not all th has no header", () => {
    expect(convertInline("<table><tr><th>a</th><td>b</td></tr></table>")).toBe(
      "<table><tbody><tr><td>a</td><td>b</td></tr></tbody></table>",
    );
  });

  test("a drawn table with nothing in it is removed", () => {
    expect(convertBlock("Text.<table><tr><td> </td></tr></table>")).toBe("<p>Text.</p>");
  });

  test("math does not run through a table", () => {
    expect(convertBlock("Costs $5\n[[TABLE 1]]\nor $6.", [sales])).toBe(
      `<p>Costs ${MONEY}5</p><p><strong>Sales</strong></p>${body}<p>or ${MONEY}6.</p>`,
    );
  });

  test("a placeholder character in the text itself is stripped, so it cannot fake a table", () => {
    expect(convertBlock("a0b", [sales])).toBe("<p>a0b</p>");
  });
});

describe("helpers", () => {
  test("markerNumbers reads every spelling of the marker", () => {
    expect(markerNumbers("[[TABLE 1]] and [[table2]] and [[ Table  3 ]]")).toEqual([1, 2, 3]);
    expect(markerNumbers(null)).toEqual([]);
    expect(markerNumbers("[TABLE 1]")).toEqual([]);
  });

  test("isEmptyTable is true only when every header and cell is blank", () => {
    expect(isEmptyTable({ title: "T", headers: [" "], rows: [["", "  "]] })).toBe(true);
    expect(isEmptyTable({ title: null, headers: [], rows: [] })).toBe(true);
    expect(isEmptyTable({ title: null, headers: [], rows: [["0"]] })).toBe(false);
  });

  test("escapeText escapes the four characters HTML cares about", () => {
    expect(escapeText(`a & <b> "c"`)).toBe("a &amp; &lt;b&gt; &quot;c&quot;");
  });
});

describe("pipe tables in the text", () => {
  // The model was asked for the `tables` list and drew a markdown table into the text anyway.
  const DATA =
    "<table><thead><tr><th>Month</th><th>High (°F)</th></tr></thead>" +
    "<tbody><tr><td>June</td><td>80</td></tr><tr><td>July</td><td>87</td></tr></tbody></table>";

  test("a markdown table becomes a real table between its paragraphs", () => {
    expect(
      convertBlock("The data:\n\n| Month | High (°F) |\n|---|---|\n| June | 80 |\n| July | 87 |\n\nWhich is true?"),
    ).toBe(`<p>The data:</p>${DATA}<p>Which is true?</p>`);
  });

  test("without outer pipes, with one-dash cells, and glued to the prose around it", () => {
    expect(convertBlock("The data:\nMonth | High (°F)\n:-: | -\nJune | 80\nJuly | 87\nWhich is true?")).toBe(
      `<p>The data:</p>${DATA}<p>Which is true?</p>`,
    );
  });

  test("rows joined with <br> or split into paragraphs", () => {
    expect(
      convertBlock("<p>The data:<br>Month | High (°F)<br>---|---<br>June | 80<br>July | 87<br>Which is true?</p>"),
    ).toBe(`<p>The data:</p>${DATA}<p>Which is true?</p>`);
    expect(convertBlock("<p>Month | High (°F)</p><p>| --- | --- |</p><p>June | 80</p><p>July | 87</p>")).toBe(DATA);
  });

  test("cells keep math and money and are escaped", () => {
    expect(convertBlock("Item | Cost\n--- | ---\nPen | $5\n$x^2$ | a < b")).toBe(
      "<table><thead><tr><th>Item</th><th>Cost</th></tr></thead>" +
        `<tbody><tr><td>Pen</td><td>${MONEY}5</td></tr><tr><td>$x^2$</td><td>a &lt; b</td></tr></tbody></table>`,
    );
  });

  test("an absolute value in a cell is not a column break", () => {
    expect(convertInline("x | $|x|$\n--- | ---\n-2 | $|-2|$")).toBe(
      "<table><thead><tr><th>x</th><th>$|x|$</th></tr></thead><tbody><tr><td>-2</td><td>$|-2|$</td></tr></tbody></table>",
    );
  });

  test("the question after the table is not a row, even with an absolute value in it", () => {
    expect(convertBlock("x | y\n--- | ---\n1 | 2\nWhat is $|x - y|$?")).toBe(
      "<table><thead><tr><th>x</th><th>y</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>" +
        "<p>What is $|x - y|$?</p>",
    );
  });

  test("pipes and dashes that are not a table are left alone", () => {
    expect(convertBlock("If $|x| - |y| = 2$, what is $x$?")).toBe("<p>If $|x| - |y| = 2$, what is $x$?</p>");
    expect(convertBlock("He paused -- then | spoke.")).toBe("<p>He paused -- then | spoke.</p>");
    // A header the delimiter row does not match is not a table either.
    expect(convertBlock("a | b | c\n--- | ---\n1 | 2")).toBe("<p>a | b | c<br>--- | ---<br>1 | 2</p>");
  });

  test("two tables, ragged rows padded, and an empty table dropped", () => {
    expect(convertBlock("a | b\n--- | ---\n1 | 2\n\nThen:\n\nc | d\n--- | ---\n3 | 4")).toBe(
      "<table><thead><tr><th>a</th><th>b</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>" +
        "<p>Then:</p>" +
        "<table><thead><tr><th>c</th><th>d</th></tr></thead><tbody><tr><td>3</td><td>4</td></tr></tbody></table>",
    );
    expect(convertBlock("a | b | c\n--- | --- | ---\n1 | 2\n3 | 4 | 5")).toBe(
      "<table><thead><tr><th>a</th><th>b</th><th>c</th></tr></thead>" +
        "<tbody><tr><td>1</td><td>2</td><td></td></tr><tr><td>3</td><td>4</td><td>5</td></tr></tbody></table>",
    );
    expect(convertBlock("Text.\n\n| | |\n|---|---|\n| | |")).toBe("<p>Text.</p>");
  });
});

describe("figures", () => {
  // As the service hands them over: the drawn <img>, or why the spec could not be drawn.
  const IMG = '<img src="data:image/svg+xml;base64,AAAA" alt="A graph." width="10" height="10">';
  const drawnFig: DrawnFigure = { img: IMG };
  const failed: DrawnFigure = { error: 'the "x" axis needs min < max; got $5 | 3' };
  const WHY = "the &quot;x&quot; axis needs min &lt; max; got &#36;5 &#124; 3";

  test("figureMarkerNumbers reads every spelling of the marker", () => {
    expect(
      figureMarkerNumbers("[[FIGURE 1]] [[fig 2]] [[Figure. 3]] [[ FIG.4 ]] [[figure  12]] [[FIGURES 5]] [[FIGURE]] [FIGURE 6]"),
    ).toEqual([1, 2, 3, 4, 12]);
    expect(figureMarkerNumbers(null)).toEqual([]);
    expect(figureMarkerNumbers("")).toEqual([]);
  });

  test("figureHtml: its own paragraph in a block, the bare tag inline", () => {
    expect(figureHtml(drawnFig, 1, "block")).toBe(`<p>${IMG}</p>`);
    expect(figureHtml(drawnFig, 1, "inline")).toBe(IMG);
  });

  test("a figure that could not be drawn leaves the reason, with $ and | out of the math's way", () => {
    expect(figureHtml(failed, 2, "block")).toBe(`<p>[FIGURE 2: ${WHY}]</p>`);
    expect(figureHtml(failed, 0, "inline")).toBe(`[FIGURE: ${WHY}]`);
    expect(figureHtml({ error: "a <b> & c" }, 1, "inline")).toBe("[FIGURE 1: a &lt;b&gt; &amp; c]");
  });

  test("in a block the figure stands between paragraphs, wherever the marker sat", () => {
    expect(convertBlock("Look:\n\n[[FIGURE 1]]\n\nWhat is $x$?", [], [drawnFig])).toBe(
      `<p>Look:</p><p>${IMG}</p><p>What is $x$?</p>`,
    );
    expect(convertBlock("The graph [[FIGURE 1]] shows $f$.", [], [drawnFig])).toBe(
      `<p>The graph</p><p>${IMG}</p><p>shows $f$.</p>`,
    );
    expect(convertBlock("Line one\n[[FIGURE 1]]\nLine two", [], [drawnFig])).toBe(
      `<p>Line one</p><p>${IMG}</p><p>Line two</p>`,
    );
    expect(convertBlock("[[FIGURE 1]] and [[FIGURE 1]]", [], [drawnFig])).toBe(
      `<p>${IMG}</p><p>and</p><p>${IMG}</p>`,
    );
  });

  test("inline the figure is the bare tag in the line", () => {
    expect(convertInline("See [[FIGURE 1]] here", [], [drawnFig])).toBe(`See ${IMG} here`);
  });

  test("a marker naming no figure stays visible, and a failed one says why", () => {
    expect(convertBlock("See [[FIGURE 2]].", [], [drawnFig])).toBe("<p>See [[FIGURE 2]].</p>");
    expect(convertBlock("See [[FIGURE 1]].", [], [null])).toBe("<p>See [[FIGURE 1]].</p>");
    expect(convertBlock("[[FIGURE 1]]\n\nNext.", [], [failed])).toBe(`<p>[FIGURE 1: ${WHY}]</p><p>Next.</p>`);
  });

  test("tables and figures together", () => {
    const table = "<table><thead><tr><th>a</th></tr></thead><tbody><tr><td>1</td></tr></tbody></table>";
    expect(
      convertBlock("[[TABLE 1]]\n\n[[FIGURE 1]]\n\nWhich?", [{ title: null, headers: ["a"], rows: [["1"]] }], [drawnFig]),
    ).toBe(`${table}<p>${IMG}</p><p>Which?</p>`);
    expect(convertBlock("x | y\n--- | ---\n1 | 2\n\n[[fig 1]]", [], [drawnFig])).toBe(
      "<table><thead><tr><th>x</th><th>y</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>" +
        `<p>${IMG}</p>`,
    );
  });
});

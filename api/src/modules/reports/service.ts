/**
 * Port of backend/app/services/report_service.py — the score-report page layout.
 *
 * Read this before wiring anything to it. In the Python this module is both DEAD and BROKEN:
 *
 *   - A repo-wide grep for `generate_score_report_pdf` and for `report_service` across the
 *     backend finds exactly one hit, its own `def`. No route, no task and no service calls it;
 *     reports.py does not even import it. So there is no HTTP envelope to port — no status,
 *     no `Content-Type`, no `Content-Disposition`, no filename. Whatever an endpoint here sent
 *     would be invented rather than ported, which is why this file registers nothing and
 *     routes.ts does not import it.
 *   - Line 122's `("ROUNDEDCORNERS", [6], (0, 0), (-1, -1))` is a malformed TableStyle
 *     command. `Table.setStyle` unpacks `cmd[1:3]` into `(sc, sr), (ec, er)` before it
 *     dispatches, so `[6]` raises `ValueError: not enough values to unpack (expected 2, got 1)`
 *     on every call. The function has never emitted a byte in production.
 *
 * What is ported, therefore, is the layout the author *intended*, with that one command left
 * out because it is the one thing that cannot be reproduced. `scoreReportStory` returns the
 * page as an ordered list of draw operations; the strings and their order are the part a
 * fingerprint compares, the coordinates are for the human.
 *
 * Emitting bytes is one function away — `renderScoreReportPdf(story)` — and is deliberately
 * not written here: `pdf-lib` is not in api/package.json, and the emitter is also where the
 * Helvetica metrics live that a `center` box needs in order to become a pen position
 * (`font.widthOfTextAtSize`). Adding the dependency is the whole of the remaining work.
 *
 * Python bugs reproduced deliberately rather than "fixed":
 *   - Every ParagraphStyle is built with no parent and no `leading`, so leading stays at
 *     ParagraphStyle's default 12 even for the 22pt title and the 48pt score, and reportlab
 *     puts a line's baseline at `boxBottom + height - i*12 - fontSize`. The score number's
 *     baseline therefore lands 16pt BELOW the bottom edge of its own indigo band, and the
 *     title overlaps the subtitle. That IS the document; centring the number inside the band
 *     would be a different one.
 *   - Every `colWidths` list sums to 170mm while the padded frame is only 469.9pt wide, and
 *     `Table.hAlign` defaults to CENTER, so reportlab shifts all four tables 6pt left — onto
 *     the page margin, 6pt outside the frame padding. `TABLE_LEFT` is that shifted position.
 *   - `("FONTSIZE", ..., 9)` sets the font size and nothing else, so a 9pt row is still
 *     `topPadding + 12 + bottomPadding` tall. Row heights do not follow font size.
 *   - `str(total_score) if total_score else "-"` and `str(rw_score or "-")` are truthiness
 *     tests: a genuine score of 0 renders an em dash. `??` would fix the bug and change the
 *     output, so a plain falsy test is used.
 *   - `f"{percentile:.0f}th percentile"` hard-codes "th" — 1 is "1th", 21 is "21th" — and
 *     Python's `%.0f` rounds half to even, which `toFixed(0)` does not. See `pyFormat0`.
 *   - `math_domains` is assigned and never read; the section column is `"R&W" if domain in
 *     rw_domains else "Math"`, so every unknown or misspelled domain is labelled "Math".
 *   - `module_results` is a required parameter that is never read, `base = getSampleStyleSheet()`
 *     is a dead local, and BLUE/AMBER/GREEN/RED and the "body"/"small" styles are declared and
 *     never used. None of them are carried across.
 *   - The footer stamp is `datetime.now()` — naive LOCAL server time, neither UTC nor the
 *     caller's zone — which makes the output non-deterministic. `generated_at` exists so a
 *     golden test can pin the clock; left out, it is `new Date()` read in local time.
 *
 * One thing that is NOT reproduced, because it cannot be: reportlab draws with base-14
 * Helvetica under WinAnsiEncoding and silently swaps every unmappable character for byte
 * `n` in ZapfDingbats, so a Cyrillic student name comes out as a row of filled black squares.
 * The strings are handed over untouched; the emitter has to decide whether to keep that bug
 * (pre-sanitise to WinAnsi) or fix it (embed a Unicode font) — pdf-lib's standard Helvetica
 * throws on such characters rather than substituting.
 */

const MM = 72 / 25.4;

/** A4, exactly as reportlab computes it. */
const PAGE_WIDTH = 210 * MM;
const PAGE_HEIGHT = 297 * MM;

const SIDE_MARGIN = 20 * MM;
const TOP_MARGIN = 18 * MM;
/** reportlab's Frame adds 6pt of padding on all four sides and SimpleDocTemplate never changes it. */
const FRAME_PAD = 6;

const CONTENT_LEFT = SIDE_MARGIN + FRAME_PAD;
const CONTENT_WIDTH = PAGE_WIDTH - 2 * SIDE_MARGIN - 2 * FRAME_PAD;
const CONTENT_TOP = PAGE_HEIGHT - TOP_MARGIN - FRAME_PAD;

/** Every table in the file is 170mm wide; hAlign CENTER lands them all on the page margin. */
const TABLE_WIDTH = 170 * MM;
const TABLE_LEFT = CONTENT_LEFT + (CONTENT_WIDTH - TABLE_WIDTH) / 2;

/** ParagraphStyle's default, never overridden anywhere in the Python. The file's biggest bug. */
const LEADING = 12;

const INDIGO = "#4f46e5";
const INDIGO_LIGHT = "#e0e7ff";
const SLATE = "#1e293b";
const MUTED = "#64748b";
const BG = "#f8fafc";
const WHITE = "#ffffff";
const GRID_COLOR = "#e2e8f0";

/** U+2014 EM DASH (WinAnsi 0x97) and U+2013 EN DASH (0x96) are both literal in the Python. */
const EM_DASH = "—";
const EN_DASH = "–";

type Font = "Helvetica" | "Helvetica-Bold";

export interface TextDraw {
  kind: "text";
  text: string;
  font: Font;
  size: number;
  color: string;
  /** PDF user space: the baseline, not the top of the box. */
  baseline: number;
  /** Left-aligned lines: the pen position. */
  x?: number;
  /** Centred lines: the emitter needs font metrics to turn this into a pen position. */
  center?: { left: number; width: number };
}

export interface RectDraw {
  kind: "rect";
  x: number;
  /** Bottom edge, PDF style. */
  y: number;
  width: number;
  height: number;
  fill: string;
}

export interface LineDraw {
  kind: "line";
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  width: number;
  color: string;
}

export type ScoreReportDraw = TextDraw | RectDraw | LineDraw;

export interface ScoreReportStory {
  pageSize: { width: number; height: number };
  /**
   * One page. The eight SAT domains cannot fill the ~18 breakdown rows it would take to push
   * the footer off an A4 sheet, so reportlab never actually splits this story in production.
   */
  items: ScoreReportDraw[];
}

/** Each item must carry `domain`, `correct` and `total`; the Python raises KeyError otherwise. */
export interface DomainBreakdownRow {
  domain: string;
  correct: number;
  total: number;
}

export interface ScoreReportInput {
  student_name: string;
  attempt_id: number;
  test_title: string;
  /** Rendered `%B %d, %Y` from the value's own fields, which for a tz-aware UTC row are UTC. */
  completed_at: Date | null;
  total_score: number | null;
  rw_score: number | null;
  math_score: number | null;
  percentile: number | null;
  domain_breakdown: DomainBreakdownRow[];
  /** `datetime.now()` in the Python: naive LOCAL server time. Injectable so a test can pin it. */
  generated_at?: Date;
}

// ---------------------------------------------------------------------------------------------
// The pure helpers the Python keeps at module level
// ---------------------------------------------------------------------------------------------

/**
 * `_performance_level` — the boundaries are inclusive, and it reads the raw float rather than
 * the rounded display value, so 79.6 prints "80%" and still says "Proficient".
 */
export function performanceLevel(pct: number): string {
  if (pct >= 80) return "Excellent";
  if (pct >= 65) return "Proficient";
  if (pct >= 50) return "Developing";
  return "Needs Work";
}

/**
 * Python's `str.title()`: it uppercases after *any* uncased character, not at word boundaries.
 * So "craft_and_structure" becomes "Craft And Structure" with a capital "And", and "a1b"
 * becomes "A1B". A `split(" ").map(capitalise)` gets the first right and the second wrong.
 * "Cased" is approximated as "upper and lower case differ", which agrees with Python for every
 * character these domain names can contain.
 */
export function pyTitle(text: string): string {
  let out = "";
  let previousIsCased = false;
  for (const ch of text) {
    out += previousIsCased ? ch.toLowerCase() : ch.toUpperCase();
    previousIsCased = ch.toLowerCase() !== ch.toUpperCase();
  }
  return out;
}

/** `_domain_display` — underscores to spaces, then Python's title(). */
export const domainDisplay = (domain: string): string => pyTitle(domain.replace(/_/g, " "));

/**
 * Python's `f"{x:.0f}"`, which rounds half to EVEN: 91.5 becomes "92", 90.5 becomes "90",
 * 2.5 becomes "2". `toFixed(0)` rounds half away from zero and disagrees on every exact .5.
 */
export function pyFormat0(x: number): string {
  const floor = Math.floor(x);
  const frac = x - floor;
  const n = frac > 0.5 ? floor + 1 : frac < 0.5 ? floor : floor % 2 === 0 ? floor : floor + 1;
  return String(n);
}

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/** `strftime("%B %d, %Y")` — US English month name and a ZERO-PADDED day: "March 07, 2026". */
function completedAtLabel(when: Date | null): string {
  if (!when) return EM_DASH;
  const day = String(when.getUTCDate()).padStart(2, "0");
  return `${MONTHS[when.getUTCMonth()]} ${day}, ${when.getUTCFullYear()}`;
}

/** `datetime.now().strftime("%Y-%m-%d %H:%M")` on the naive local clock. */
function generatedAtLabel(when: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  const date = `${when.getFullYear()}-${p(when.getMonth() + 1)}-${p(when.getDate())}`;
  return `${date} ${p(when.getHours())}:${p(when.getMinutes())}`;
}

// ---------------------------------------------------------------------------------------------
// Layout primitives
// ---------------------------------------------------------------------------------------------

interface Style {
  font: Font;
  size: number;
  color: string;
  centered?: boolean;
  spaceBefore?: number;
  spaceAfter?: number;
}

const TITLE: Style = { font: "Helvetica-Bold", size: 22, color: INDIGO, spaceAfter: 2 };
const SUBTITLE: Style = { font: "Helvetica", size: 11, color: MUTED };
const SECTION: Style = {
  font: "Helvetica-Bold",
  size: 13,
  color: SLATE,
  spaceBefore: 12,
  spaceAfter: 4,
};
const SCORE_BIG: Style = { font: "Helvetica-Bold", size: 48, color: INDIGO, centered: true };
const SCORE_LABEL: Style = { font: "Helvetica", size: 10, color: MUTED, centered: true };
const FOOTER: Style = { font: "Helvetica", size: 9, color: MUTED, centered: true };

/**
 * Where reportlab puts line `index` of a paragraph whose box bottom and height are known.
 * With leading pinned at 12 this is `boxBottom + height - index*12 - fontSize`, which for the
 * 48pt score works out 36pt BELOW its own box — the bug at the heart of this layout.
 */
const baselineOf = (boxBottom: number, height: number, index: number, size: number): number =>
  boxBottom + height - index * LEADING - size;

/** Lay a paragraph into the content column and return the cursor below it. */
function paragraph(
  items: ScoreReportDraw[],
  lines: string[],
  style: Style,
  y: number,
): number {
  const top = y - (style.spaceBefore ?? 0);
  const height = lines.length * LEADING;
  const bottom = top - height;
  lines.forEach((line, i) => {
    if (!line) return; // an empty line advances the cursor and draws nothing
    items.push({
      kind: "text",
      text: line,
      font: style.font,
      size: style.size,
      color: style.color,
      baseline: baselineOf(bottom, height, i, style.size),
      ...(style.centered
        ? { center: { left: CONTENT_LEFT, width: CONTENT_WIDTH } }
        : { x: CONTENT_LEFT }),
    });
  });
  return bottom - (style.spaceAfter ?? 0);
}

/** HRFlowable: spaceBefore 1, spaceAfter 1, drawn at the bottom of its own box, full width. */
function rule(items: ScoreReportDraw[], thickness: number, y: number): number {
  const bottom = y - 1 - thickness;
  items.push({
    kind: "line",
    x1: CONTENT_LEFT,
    y1: bottom,
    x2: CONTENT_LEFT + CONTENT_WIDTH,
    y2: bottom,
    width: thickness,
    color: INDIGO_LIGHT,
  });
  return bottom - 1;
}

interface Cell {
  text: string;
  font: Font;
  size: number;
  color: string;
  align: "left" | "center";
}

/**
 * A table of plain strings — not Paragraphs, so a literal `&` or `<` in a name is drawn
 * verbatim instead of being parsed as XML. reportlab paints the backgrounds, then every cell,
 * then the grid, and a TOP-valigned string cell sits at `rowTop - topPadding - fontSize`.
 */
function stringTable(
  items: ScoreReportDraw[],
  rows: Cell[][],
  colWidths: number[],
  top: number,
  pad: { top: number; bottom: number; left: number },
  banded: boolean,
): number {
  const rowHeight = pad.top + LEADING + pad.bottom;
  const bottom = top - rows.length * rowHeight;
  const rightPad = 6; // RIGHTPADDING is never overridden in this file

  if (banded) {
    items.push({
      kind: "rect",
      x: TABLE_LEFT,
      y: top - rowHeight,
      width: TABLE_WIDTH,
      height: rowHeight,
      fill: INDIGO,
    });
    rows.slice(1).forEach((_row, i) => {
      items.push({
        kind: "rect",
        x: TABLE_LEFT,
        y: top - (i + 2) * rowHeight,
        width: TABLE_WIDTH,
        height: rowHeight,
        fill: i % 2 === 0 ? WHITE : BG,
      });
    });
  }

  rows.forEach((cells, r) => {
    const rowTop = top - r * rowHeight;
    let colLeft = TABLE_LEFT;
    cells.forEach((cell, ci) => {
      const width = colWidths[ci] ?? 0;
      if (cell.text) {
        items.push({
          kind: "text",
          text: cell.text,
          font: cell.font,
          size: cell.size,
          color: cell.color,
          baseline: rowTop - pad.top - cell.size,
          ...(cell.align === "center"
            ? { center: { left: colLeft + pad.left, width: width - pad.left - rightPad } }
            : { x: colLeft + pad.left }),
        });
      }
      colLeft += width;
    });
  });

  if (banded) {
    for (let r = 0; r <= rows.length; r++) {
      const lineY = top - r * rowHeight;
      items.push({
        kind: "line",
        x1: TABLE_LEFT,
        y1: lineY,
        x2: TABLE_LEFT + TABLE_WIDTH,
        y2: lineY,
        width: 0.5,
        color: GRID_COLOR,
      });
    }
    let x = TABLE_LEFT;
    for (let ci = 0; ci <= colWidths.length; ci++) {
      items.push({ kind: "line", x1: x, y1: top, x2: x, y2: bottom, width: 0.5, color: GRID_COLOR });
      x += colWidths[ci] ?? 0;
    }
  }

  return bottom;
}

// ---------------------------------------------------------------------------------------------
// The story
// ---------------------------------------------------------------------------------------------

/** The four RW domains. A `math_domains` set sits beside it in the Python and nothing reads it. */
const RW_DOMAINS = new Set([
  "craft_and_structure",
  "information_and_ideas",
  "standard_english_conventions",
  "expression_of_ideas",
]);

export function scoreReportStory(input: ScoreReportInput): ScoreReportStory {
  const items: ScoreReportDraw[] = [];
  let y = CONTENT_TOP;

  // Header
  y = paragraph(items, ["SAT Ecosystem"], TITLE, y);
  y = paragraph(items, ["Official Score Report"], SUBTITLE, y);
  y -= 4 * MM;
  y = rule(items, 1, y);
  y -= 4 * MM;

  // Meta
  const label = (text: string): Cell => ({
    text,
    font: "Helvetica-Bold",
    size: 9,
    color: MUTED,
    align: "left",
  });
  const value = (text: string): Cell => ({
    text,
    font: "Helvetica",
    size: 9,
    color: SLATE,
    align: "left",
  });
  y = stringTable(
    items,
    [
      [label("Student"), value(input.student_name), label("Test"), value(input.test_title)],
      [
        label("Attempt ID"),
        value(`#${input.attempt_id}`),
        label("Date"),
        value(completedAtLabel(input.completed_at)),
      ],
    ],
    [30 * MM, 70 * MM, 20 * MM, 50 * MM],
    y,
    { top: 2, bottom: 2, left: 6 },
    false,
  );
  y -= 6 * MM;

  // Total score. Truthiness, not nullishness: a total of 0 prints the em dash and a percentile
  // of 0 prints nothing at all. Both are the Python's behaviour and both are bugs.
  const scoreDisplay = input.total_score ? String(input.total_score) : EM_DASH;
  const pctDisplay = input.percentile ? `${pyFormat0(input.percentile)}th percentile` : "";
  // `"out of 1600<br/><br/>" + pct_display`: reportlab drops the trailing empty line, so the
  // paragraph is three lines tall with a percentile and two without.
  const labelLines = pctDisplay ? ["out of 1600", "", pctDisplay] : ["out of 1600", ""];

  const bandPad = 8;
  const bandLeftPad = 12;
  const labelHeight = labelLines.length * LEADING;
  const bandHeight = Math.max(LEADING, labelHeight) + 2 * bandPad;
  const bandBottom = y - bandHeight;
  items.push({
    kind: "rect",
    x: TABLE_LEFT,
    y: bandBottom,
    width: TABLE_WIDTH,
    height: bandHeight,
    fill: INDIGO_LIGHT,
  });

  const scoreColWidth = 80 * MM;
  const labelColWidth = 90 * MM;
  // VALIGN MIDDLE centres each cell's paragraph box inside the row; the baseline then falls
  // 36pt below that box, which is how the score number escapes the band.
  const scoreBoxBottom = bandBottom + (bandHeight - LEADING) / 2;
  items.push({
    kind: "text",
    text: scoreDisplay,
    font: SCORE_BIG.font,
    size: SCORE_BIG.size,
    color: SCORE_BIG.color,
    baseline: baselineOf(scoreBoxBottom, LEADING, 0, SCORE_BIG.size),
    center: { left: TABLE_LEFT + bandLeftPad, width: scoreColWidth - bandLeftPad - 6 },
  });

  const labelBoxBottom = bandBottom + (bandHeight - labelHeight) / 2;
  const labelLeft = TABLE_LEFT + scoreColWidth + bandLeftPad;
  labelLines.forEach((line, i) => {
    if (!line) return;
    items.push({
      kind: "text",
      text: line,
      font: SCORE_LABEL.font,
      size: SCORE_LABEL.size,
      color: SCORE_LABEL.color,
      baseline: baselineOf(labelBoxBottom, labelHeight, i, SCORE_LABEL.size),
      center: { left: labelLeft, width: labelColWidth - bandLeftPad - 6 },
    });
  });
  y = bandBottom - 6 * MM;

  // Section scores
  y = paragraph(items, ["Section Scores"], SECTION, y);
  const head10 = (text: string, align: "left" | "center"): Cell => ({
    text,
    font: "Helvetica-Bold",
    size: 10,
    color: WHITE,
    align,
  });
  const body10 = (text: string, align: "left" | "center"): Cell => ({
    text,
    font: "Helvetica",
    size: 10,
    color: SLATE,
    align,
  });
  // `rw_score or "-"` is the same truthiness bug: a real section score of 0 shows the em dash.
  const range = `200${EN_DASH}800`;
  y = stringTable(
    items,
    [
      [
        head10("Section", "left"),
        head10("Score", "center"),
        head10("Out of", "center"),
        head10("Range", "center"),
      ],
      [
        body10("Reading & Writing", "left"),
        body10(input.rw_score ? String(input.rw_score) : EM_DASH, "center"),
        body10("800", "center"),
        body10(range, "center"),
      ],
      [
        body10("Math", "left"),
        body10(input.math_score ? String(input.math_score) : EM_DASH, "center"),
        body10("800", "center"),
        body10(range, "center"),
      ],
    ],
    [80 * MM, 30 * MM, 30 * MM, 30 * MM],
    y,
    { top: 6, bottom: 6, left: 8 },
    true,
  );
  y -= 6 * MM;

  // Skill breakdown. An empty list skips the heading, the table AND its trailing spacer.
  if (input.domain_breakdown.length) {
    y = paragraph(items, ["Skill Breakdown by Domain"], SECTION, y);
    const head9 = (text: string, align: "left" | "center"): Cell => ({
      text,
      font: "Helvetica-Bold",
      size: 9,
      color: WHITE,
      align,
    });
    const body9 = (text: string, align: "left" | "center"): Cell => ({
      text,
      font: "Helvetica",
      size: 9,
      color: SLATE,
      align,
    });
    const rows: Cell[][] = [
      ["Domain", "Section", "Correct", "Total", "Score", "Level"].map((text, i) =>
        head9(text, i === 0 ? "left" : "center"),
      ),
    ];
    for (const d of input.domain_breakdown) {
      // A total of 0 yields pct 0 rather than a ZeroDivisionError, so the row reads "0%" /
      // "Needs Work". The rows keep the caller's order; nothing sorts them.
      const pct = d.total ? (d.correct / d.total) * 100 : 0;
      const section = RW_DOMAINS.has(d.domain) ? "R&W" : "Math";
      rows.push([
        body9(domainDisplay(d.domain), "left"),
        body9(section, "center"),
        body9(String(d.correct), "center"),
        body9(String(d.total), "center"),
        body9(`${pyFormat0(pct)}%`, "center"),
        body9(performanceLevel(pct), "center"),
      ]);
    }
    y = stringTable(
      items,
      rows,
      [65 * MM, 20 * MM, 20 * MM, 20 * MM, 20 * MM, 25 * MM],
      y,
      { top: 5, bottom: 5, left: 6 },
      true,
    );
    y -= 4 * MM;
  }

  // Footer. The separator is U+00B7 MIDDLE DOT (WinAnsi 0xB7) with an ordinary space each side.
  y -= 6 * MM;
  y = rule(items, 0.5, y);
  y -= 3 * MM;
  y = paragraph(items, ["SAT Ecosystem · satecosystem.uz"], FOOTER, y);
  paragraph(items, [`Generated on ${generatedAtLabel(input.generated_at ?? new Date())}`], FOOTER, y);

  return { pageSize: { width: PAGE_WIDTH, height: PAGE_HEIGHT }, items };
}

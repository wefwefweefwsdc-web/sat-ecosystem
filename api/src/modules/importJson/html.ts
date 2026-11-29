/**
 * Text a language model copied off an exam page → the HTML the question columns store.
 *
 * The importer used to wrap paragraphs in `<p>` and leave anything that "looked like markup"
 * alone, which meant one `<u>` anywhere in a passage switched paragraph handling off for the
 * whole field, a `<` in `x < 5` could swallow the rest of a stem, and `$15 ... $20` rendered as
 * a formula. This module is the replacement, and everything it emits is a small closed set:
 * `p br u em strong sub sup`, the money `<span>`, the table tags, and a figure's `<img>`. The
 * `<img>` is the only tag written with attributes, and it is never built from the model's text:
 * the service draws it from the question's `figures` list (`@sat/contracts/figures`), or builds
 * it from a checked address in its `images` list, and hands it in finished.
 *
 * What it does, in order:
 * - repairs LaTeX the JSON layer mangled: `"\frac"` in JSON is a form feed then `rac`, `"\times"`
 *   a tab then `imes`, `"\beta"` a backspace then `eta`;
 * - builds tables — from the question's `tables` list where the text says `[[TABLE n]]`, and
 *   from a raw `<table>` or a markdown pipe table if the model drew one anyway — so no table is
 *   ever stored as pipes and dashes;
 * - places figures where the text says `[[FIGURE n]]`, each its own paragraph in a block field;
 *   a figure that could not be drawn leaves the reason in its place, for the reviewer;
 * - splits math from money: `$...$`, `$$...$$`, `\(...\)` and `\[...\]` are math, `\$` is a
 *   dollar sign, and a lone `$` is money by pandoc's rule (an opener followed by a space, a
 *   closer preceded by one, or a closer followed by a digit is not math);
 * - keeps the five formatting tags (`i`/`b` become `em`/`strong`), turns `p`/`div`/`br` into
 *   the line breaks they meant, drops `span`, removes `script`/`style` with their content, and
 *   escapes every other `<`, `>` and stray `&`;
 * - closes whatever formatting a paragraph left open, so one missing `</u>` cannot underline
 *   the rest of a passage.
 *
 * Money is written as `<span>&#36;</span>`: the entity keeps it from being a `$` the web's
 * LaTeX pass can pair with a later one, and the span keeps it in its own text node, which is
 * what stops KaTeX's auto-render in the mobile WebView pairing it across nodes.
 */

export interface ImportTable {
  title: string | null;
  headers: string[];
  rows: string[][];
}

type Mode = "block" | "inline";

/**
 * One entry of a question's `figures` list as the service drew it: the finished `<img>` tag, or
 * why the spec could not be drawn. `null` is an entry with nothing in it (`null`, `{}`), which a
 * marker treats like a missing table: the marker stays visible.
 */
export type DrawnFigure = { img: string } | { error: string };

/** A placeholder for a built table, so the text passes never see its tags. */
const PH_OPEN = "\uE002";
const PH_CLOSE = "\uE003";
const PRIVATE_USE = /[\uE000-\uE00F]/g;
const PLACEHOLDER = /\uE002(\d+)\uE003/g;
const ONLY_PLACEHOLDER = /^\uE002(\d+)\uE003$/;
/**
 * A `<br>` or `<li>`, held apart from the source's own newlines until paragraphs are split. A
 * model that writes `line<br>` and then a newline means one break; as two newlines it was a
 * blank line, and every line of a poem became its own paragraph.
 */
const BREAK = "";
/** A held break and a source newline on either side of it are one line break. */
const BREAKS = /[ \t]*\n?[ \t]*[ \t]*\n?[ \t]*/g;
const EDGE_BREAKS = /^[\s]+|[\s]+$/g;
/** `[[TABLE 2]]`, any case, any inner spacing. Global: use with `matchAll`/`replace` only. */
const MARKER = /\[\[\s*table\s*(\d+)\s*\]\]/gi;
/** `[[FIGURE 2]]`, also `[[FIG 2]]` and `[[Fig. 2]]`, any case, any inner spacing. Global, as above. */
const FIGURE_MARKER = /\[\[\s*fig(?:ure)?\.?\s*(\d+)\s*\]\]/gi;
/** `[[IMAGE 2]]`, any case, any inner spacing: a photo from the question's `images`. Global, as above. */
const IMAGE_MARKER = /\[\[\s*image\s*(\d+)\s*\]\]/gi;
const MONEY = "<span>&#36;</span>";

const KEPT = new Set(["u", "em", "strong", "sub", "sup"]);
const RENAMED: Record<string, string> = { i: "em", b: "strong" };
const DROPPED = new Set(["span", "font", "a", "mark", "small"]);
const PARAGRAPH = new Set(["p", "div", "ul", "ol", "blockquote", "h1", "h2", "h3", "h4", "h5", "h6"]);
const LINE = new Set(["br", "li"]);

const ENTITY = /&(?:[a-zA-Z][a-zA-Z0-9]*|#\d+|#x[0-9a-fA-F]+);/y;
const TAG =
  /<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:\s+[a-zA-Z_:][-\w:.]*(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*(\/?)>/y;

export function escapeText(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** The table numbers a text names with `[[TABLE n]]`. */
export function markerNumbers(s: string | null | undefined): number[] {
  if (!s) return [];
  return [...s.matchAll(MARKER)].map((m) => Number(m[1]));
}

/** The figure numbers a text names with `[[FIGURE n]]`. */
export function figureMarkerNumbers(s: string | null | undefined): number[] {
  if (!s) return [];
  return [...s.matchAll(FIGURE_MARKER)].map((m) => Number(m[1]));
}

/** The photo numbers a text names with `[[IMAGE n]]`. */
export function imageMarkerNumbers(s: string | null | undefined): number[] {
  if (!s) return [];
  return [...s.matchAll(IMAGE_MARKER)].map((m) => Number(m[1]));
}

/**
 * A figure as it is stored: its own paragraph in a block field, the bare `<img>` inline. One that
 * could not be drawn becomes `[FIGURE n: why]` in the same place (`[FIGURE: why]` for an answer
 * choice's own figure, `n` 0), escaped, and with `$` and `|` as entities so the web's math and
 * table passes leave the sentence alone. A photo goes the same way under the label `IMAGE`.
 */
export function figureHtml(f: DrawnFigure, n: number, mode: Mode, label = "FIGURE"): string {
  const why = (e: string) => escapeText(e).replace(/\$/g, "&#36;").replace(/\|/g, "&#124;");
  const inner = "img" in f ? f.img : `[${label}${n > 0 ? ` ${n}` : ""}: ${why(f.error)}]`;
  return mode === "block" ? `<p>${inner}</p>` : inner;
}

export function isEmptyTable(t: ImportTable): boolean {
  return t.headers.every((h) => !h.trim()) && t.rows.every((r) => r.every((c) => !c.trim()));
}

/** A copy of `isMathExpression` in web/src/app/core/latex/latex.ts — the same call, both sides. */
export function isMathExpression(content: string): boolean {
  const trimmed = content.trim();
  if (!trimmed) return false;
  if (trimmed.length <= 2) return true;
  if (/\\[a-zA-Z]+/.test(trimmed)) return true;
  if (/[=<>^_{}+\-*/]/.test(trimmed)) return true;
  if (/[a-zA-Z]\s*\(/.test(trimmed)) return true;
  if (/^-?[\d.,]+%?$/.test(trimmed)) return true;
  if (/^\d[\d,]*(\.\d+)?\s+[a-zA-Z]{3,}/.test(trimmed)) return false;
  const proseWords = ["the", "an", "and", "or", "of", "in", "on", "at", "to", "for", "is", "are", "was", "were", "that", "this", "with"];
  const words = trimmed.split(/\s+/).filter((w) => w.length >= 2);
  if (words.some((w) => proseWords.includes(w.toLowerCase()))) return false;
  return true;
}

/**
 * Undo what JSON escapes did to LaTeX written with single backslashes. Only the sequences no
 * exam text contains on its own are repaired here; the wider lists run inside math only.
 */
function repairControls(s: string): string {
  return s
    .replace(/\f(?=[a-zA-Z])/g, "\\f")
    .replace(/\x08(?=[a-zA-Z])/g, "\\b")
    .replace(/\r(?=ight|(?:ho|angle|ceil|floor|m|brace|brack)(?![a-zA-Z]))/g, "\\r")
    .replace(/\t(?=(?:imes|heta|ext[a-zA-Z]*|frac|ilde|riangle[a-zA-Z]*|au|herefore)(?![a-zA-Z]))/g, "\\t")
    .replace(/\n(?=(?:eq|abla|otin|leq|geq|subseteq|cong)(?![a-zA-Z]))/g, "\\n")
    .replace(/\r\n?/g, "\n")
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, "");
}

function parseRawTable(raw: string): ImportTable {
  const caption = /<caption\b[^>]*>([\s\S]*?)<\/caption\s*>/i.exec(raw);
  const rows: { cells: string[]; header: boolean }[] = [];
  for (const tr of raw.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr\s*>/gi)) {
    const cells: string[] = [];
    let header = true;
    for (const cell of tr[1]!.matchAll(/<(t[hd])\b[^>]*>([\s\S]*?)<\/t[hd]\s*>/gi)) {
      if (cell[1]!.toLowerCase() !== "th") header = false;
      cells.push(cell[2]!.trim());
    }
    if (cells.length > 0) rows.push({ cells, header });
  }
  const headers = rows[0]?.header ? rows.shift()!.cells : [];
  return { title: caption ? caption[1]!.trim() : null, headers, rows: rows.map((r) => r.cells) };
}

/**
 * The `<table>` for one table. Short rows are padded so every row has the widest row's cells;
 * a title goes above it as bold text rather than a `<caption>`, which the Test Builder's editor
 * would drop on the first save.
 */
export function tableHtml(t: ImportTable, mode: Mode): string {
  const width = Math.max(t.headers.length, 0, ...t.rows.map((r) => r.length));
  if (width === 0) return "";
  const cells = (r: readonly string[]) => Array.from({ length: width }, (_, i) => convertInline(r[i] ?? ""));
  let html = "<table>";
  if (t.headers.some((h) => h.trim())) {
    html += `<thead><tr>${cells(t.headers).map((c) => `<th>${c}</th>`).join("")}</tr></thead>`;
  }
  if (t.rows.length > 0) {
    html += `<tbody>${t.rows.map((r) => `<tr>${cells(r).map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</tbody>`;
  }
  html += "</table>";
  const title = t.title && t.title.trim() ? convertInline(t.title) : "";
  if (!title) return html;
  return mode === "block" ? `<p><strong>${title}</strong></p>${html}` : `<strong>${title}</strong><br>${html}`;
}

/** A pipe table's delimiter row, outer pipes optional: `--- | :---: | ---:`, `|:-:|-|`. Two cells at least. */
const PIPE_DELIMITER = /^\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)+\|?$/;
/** Where one row of a pipe table ends: a newline, a `<br>`, or a paragraph break. */
const PIPE_ROW_BREAK = /\n|<br\s*\/?>|<\/p>\s*<p(?:\s[^>]*)?>/gi;

type PipeRow = { start: number; end: number; text: string };

/**
 * A table the model wrote into the text as pipes instead of into the `tables` list: a header
 * row, a delimiter row of dashes with as many cells, and the rows after them that have a pipe in
 * them — outer pipes optional, rows split by newlines, `<br>`s or paragraphs. The same reading as
 * `pastedTablesToHtml` in web/src/app/core/latex/latex.ts, which draws the ones already stored as
 * pipes; keep the two in step.
 */
function findPipeTable(s: string): { start: number; end: number; table: ImportTable } | null {
  const rows = pipeRows(s);
  for (let i = 1; i < rows.length; i++) {
    if (!PIPE_DELIMITER.test(rows[i]!.text)) continue;
    const n = splitPipeRow(rows[i]!.text, false).length;
    const header = rows[i - 1]!;
    if (!header.text.includes("|") || PIPE_DELIMITER.test(header.text)) continue;
    const headers = pipeCells(header.text, n);
    if (headers.length !== n) continue;
    const body: string[][] = [];
    let last = i;
    for (let j = i + 1; j < rows.length; j++) {
      const row = rows[j]!.text;
      if (!row.includes("|") || PIPE_DELIMITER.test(row)) break;
      const cells = pipeCells(row, n);
      // The question after the table, whose only pipes are an absolute value (`$|f(2)|$`).
      if (cells.length !== n && splitPipeRow(row, true).length < 2) break;
      body.push(cells);
      last = j;
    }
    return { start: header.start, end: rows[last]!.end, table: { title: null, headers, rows: body } };
  }
  return null;
}

/** Each row between two breaks, without its paragraph tags or the spaces around it. */
function pipeRows(s: string): PipeRow[] {
  const rows: PipeRow[] = [];
  const breaks = new RegExp(PIPE_ROW_BREAK.source, "gi");
  let from = 0;
  for (;;) {
    const m = breaks.exec(s);
    const seg = s.slice(from, m ? m.index : s.length);
    const lead = /^\s*(?:<p(?:\s[^>]*)?>\s*)?/i.exec(seg)![0].length;
    let text = seg.slice(lead).trimEnd();
    if (/<\/p>$/i.test(text)) text = text.slice(0, -4).trimEnd();
    rows.push({ start: from + lead, end: from + lead + text.length, text });
    if (!m) return rows;
    from = m.index + m[0].length;
  }
}

/** A pipe inside `$...$` is an absolute value — but only if reading it so makes the count right, since money has `$` too. */
function pipeCells(row: string, n: number): string[] {
  const plain = splitPipeRow(row, false);
  if (plain.length === n || !row.includes("$")) return plain;
  const math = splitPipeRow(row, true);
  return math.length === n ? math : plain;
}

function splitPipeRow(row: string, keepMath: boolean): string[] {
  let s = row.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
  const cells: string[] = [];
  let cell = "";
  let math = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (ch === "\\" && i + 1 < s.length) {
      cell += ch + s[i + 1];
      i++;
    } else if (ch === "|" && !math) {
      cells.push(cell.trim());
      cell = "";
    } else {
      if (keepMath && ch === "$") math = !math;
      cell += ch;
    }
  }
  cells.push(cell.trim());
  return cells;
}

/** Strip what can never be content and swap every table and figure for a placeholder. */
function prepare(
  text: string,
  tables: readonly ImportTable[],
  figures: readonly (DrawnFigure | null)[],
  images: readonly (DrawnFigure | null)[],
  mode: Mode,
): { s: string; blocks: string[] } {
  const blocks: string[] = [];
  const hold = (html: string) => {
    const ph = PH_OPEN + blocks.length + PH_CLOSE;
    blocks.push(html);
    return mode === "block" ? `\n\n${ph}\n\n` : ph;
  };
  let s = repairControls(text.replace(PRIVATE_USE, ""));
  s = s.replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, "");
  s = s.replace(/<table\b[\s\S]*?<\/table\s*>/gi, (raw) => {
    const t = parseRawTable(raw);
    return isEmptyTable(t) ? "" : hold(tableHtml(t, mode));
  });
  // Each pass swaps one pipe table for a placeholder, which has no pipes left to find.
  for (let guard = 0; guard < 100 && s.includes("|") && s.includes("-"); guard++) {
    const found = findPipeTable(s);
    if (!found) break;
    const { start, end, table } = found;
    s = s.slice(0, start) + (isEmptyTable(table) ? "" : hold(tableHtml(table, mode))) + s.slice(end);
  }
  // A marker naming a table that is not there stays visible, so the reviewer sees the gap.
  s = s.replace(MARKER, (whole, n: string) => {
    const t = tables[Number(n) - 1];
    return t && !isEmptyTable(t) ? hold(tableHtml(t, mode)) : whole;
  });
  // Likewise a marker naming a figure that is not there; one that failed to draw says why.
  s = s.replace(FIGURE_MARKER, (whole, n: string) => {
    const f = figures[Number(n) - 1];
    return f ? hold(figureHtml(f, Number(n), mode)) : whole;
  });
  // And a photo, which an exported test carries by address rather than as a spec.
  s = s.replace(IMAGE_MARKER, (whole, n: string) => {
    const f = images[Number(n) - 1];
    return f ? hold(figureHtml(f, Number(n), mode, "IMAGE")) : whole;
  });
  return { s, blocks };
}

type Seg = { kind: "text"; text: string } | { kind: "money" } | { kind: "math"; tex: string; display: boolean };

/** Where `closer` ends the math that starts at `from`, or -1. Math never crosses a blank line. */
function findClose(s: string, closer: string, from: number): number {
  for (let j = from; j < s.length; j++) {
    const c = s[j]!;
    if (c === PH_OPEN) return -1;
    if (c === "\n") {
      let k = j + 1;
      while (s[k] === " " || s[k] === "\t") k++;
      if (s[k] === "\n") return -1;
    }
    if (s.startsWith(closer, j)) return j;
    if (c === "\\") j++;
  }
  return -1;
}

/** Pandoc's rule for a single `$`: whitespace inside either edge, or a digit after the closer. */
function isMoney(content: string, after: string | undefined, first: string | undefined): boolean {
  if (/^\s|\s$/.test(content)) return true;
  if (after !== undefined && /\d/.test(after)) return true;
  if (first !== undefined && /\d/.test(first) && !isMathExpression(content)) return true;
  return false;
}

function scan(s: string): Seg[] {
  const out: Seg[] = [];
  let text = "";
  const flush = () => {
    if (text) out.push({ kind: "text", text });
    text = "";
  };
  let i = 0;
  while (i < s.length) {
    const ch = s[i]!;
    if (ch === "\\") {
      const next = s[i + 1];
      if (next === "$") {
        flush();
        out.push({ kind: "money" });
        i += 2;
        continue;
      }
      if (next === "(" || next === "[") {
        const end = findClose(s, next === "(" ? "\\)" : "\\]", i + 2);
        if (end !== -1 && s.slice(i + 2, end).trim()) {
          flush();
          out.push({ kind: "math", tex: s.slice(i + 2, end), display: next === "[" });
          i = end + 2;
          continue;
        }
      }
      text += next === undefined ? ch : ch + next;
      i += next === undefined ? 1 : 2;
      continue;
    }
    if (ch === "$") {
      if (s[i + 1] === "$") {
        const end = findClose(s, "$$", i + 2);
        if (end !== -1 && s.slice(i + 2, end).trim()) {
          flush();
          out.push({ kind: "math", tex: s.slice(i + 2, end), display: true });
          i = end + 2;
          continue;
        }
        flush();
        out.push({ kind: "money" }, { kind: "money" });
        i += 2;
        continue;
      }
      const end = findClose(s, "$", i + 1);
      const content = end === -1 ? "" : s.slice(i + 1, end);
      if (end === -1 || isMoney(content, s[end + 1], s[i + 1])) {
        flush();
        out.push({ kind: "money" });
        i += 1;
        continue;
      }
      flush();
      out.push({ kind: "math", tex: content, display: false });
      i = end + 1;
      continue;
    }
    text += ch;
    i += 1;
  }
  flush();
  return out;
}

/** One stretch of math, back in `$` delimiters, with what JSON and HTML did to it undone. */
function renderMath(raw: string, display: boolean): string {
  const tex = raw
    .replace(/\t(?=(?:imes|heta|anh?|ext[a-zA-Z]*|frac|ilde|o|op|riangle[a-zA-Z]*|au|herefore)(?![a-zA-Z]))/g, "\\t")
    .replace(/\n(?=(?:eq|e|ot|otin|abla|ewline|i|u|leq|geq|less|gtr|mid|eg|exists|subseteq|atural)(?![a-zA-Z]))/g, "\\n")
    .replace(/<sup(?:\s[^<>]*)?>([\s\S]*?)<\/sup\s*>/gi, "^{$1}")
    .replace(/<sub(?:\s[^<>]*)?>([\s\S]*?)<\/sub\s*>/gi, "_{$1}")
    .replace(/<u(?:\s[^<>]*)?>([\s\S]*?)<\/u\s*>/gi, "\\underline{$1}")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<\/?(?:em|i|strong|b|span)(?:\s[^<>]*)?>/gi, "")
    .replace(/\s*[\n\t\r]\s*/g, " ")
    .replace(/&(?!(?:[a-zA-Z][a-zA-Z0-9]*|#\d+|#x[0-9a-fA-F]+);)/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
  // `\$` inside math is a dollar sign in a formula; it leaves the math as money.
  return tex
    .split("\\$")
    .map((part) => {
      const p = part.trim();
      if (!p) return "";
      return display ? `$$${p}$$` : `$${p}$`;
    })
    .join(MONEY);
}

/** Prose: keep the five formatting tags and valid entities, escape everything else. */
function renderText(s: string): string {
  let out = "";
  let i = 0;
  while (i < s.length) {
    const ch = s[i]!;
    if (ch === "&") {
      ENTITY.lastIndex = i;
      const m = ENTITY.exec(s);
      out += m ? m[0] : "&amp;";
      i += m ? m[0].length : 1;
      continue;
    }
    if (ch === ">") {
      out += "&gt;";
      i += 1;
      continue;
    }
    if (ch !== "<") {
      out += ch;
      i += 1;
      continue;
    }
    TAG.lastIndex = i;
    const m = TAG.exec(s);
    // `x <y and y> z` parses as a tag with two bare attributes; a real tag from a model carries
    // none or `name="value"` ones, so attributes without an `=` mean this was never a tag.
    if (!m || (m[3] && !m[3].includes("="))) {
      out += "&lt;";
      i += 1;
      continue;
    }
    const closing = m[1] === "/";
    const lower = m[2]!.toLowerCase();
    const name = RENAMED[lower] ?? lower;
    if (KEPT.has(name)) {
      if (m[4] !== "/") out += closing ? `</${name}>` : `<${name}>`;
    } else if (LINE.has(name)) {
      // An item starts a line and its closer does not, or `</li><li>` would be two breaks.
      if (!(closing && name === "li")) out += BREAK;
    } else if (PARAGRAPH.has(name)) {
      out += "\n\n";
    } else if (!DROPPED.has(name) && name !== "script" && name !== "style") {
      out += "&lt;";
      i += 1;
      continue;
    }
    i += m[0].length;
  }
  return out;
}

function render(segs: readonly Seg[]): string {
  return segs
    .map((seg) => (seg.kind === "text" ? renderText(seg.text) : seg.kind === "money" ? MONEY : renderMath(seg.tex, seg.display)))
    .join("");
}

/** Close what a paragraph opened, drop closers nothing opened. */
function balance(html: string): string {
  const stack: string[] = [];
  const out = html.replace(/<(\/?)(u|em|strong|sub|sup)>/g, (tag, slash: string, name: string) => {
    if (!slash) {
      stack.push(name);
      return tag;
    }
    const at = stack.lastIndexOf(name);
    if (at === -1) return "";
    return stack
      .splice(at)
      .reverse()
      .map((n) => `</${n}>`)
      .join("");
  });
  return (
    out +
    stack
      .reverse()
      .map((n) => `</${n}>`)
      .join("")
  );
}

function fill(html: string, blocks: readonly string[]): string {
  return html.replace(PLACEHOLDER, (_, n: string) => blocks[Number(n)] ?? "");
}

/**
 * A passage, a stem or an explanation: blank lines are paragraphs, a single line break is a
 * `<br>`, and a table or a figure stands between paragraphs rather than inside one.
 */
export function convertBlock(
  text: string,
  tables: readonly ImportTable[] = [],
  figures: readonly (DrawnFigure | null)[] = [],
  images: readonly (DrawnFigure | null)[] = [],
): string {
  if (!text || !text.trim()) return text;
  const { s, blocks } = prepare(text, tables, figures, images, "block");
  return render(scan(s))
    .split(/\n\s*\n/)
    .map((p) => p.replace(EDGE_BREAKS, ""))
    .filter((p) => p.length > 0)
    .map((p) => {
      const only = ONLY_PLACEHOLDER.exec(p);
      if (only) return blocks[Number(only[1])] ?? "";
      return `<p>${fill(balance(p.replace(BREAKS, "\n").replace(/[ \t]*\n[ \t]*/g, "<br>")), blocks)}</p>`;
    })
    .join("");
}

/** An answer choice or a table cell: no paragraphs, line breaks as `<br>`. */
export function convertInline(
  text: string,
  tables: readonly ImportTable[] = [],
  figures: readonly (DrawnFigure | null)[] = [],
  images: readonly (DrawnFigure | null)[] = [],
): string {
  if (!text) return text;
  const { s, blocks } = prepare(text, tables, figures, images, "inline");
  const html = render(scan(s))
    .replace(EDGE_BREAKS, "")
    .replace(/\n\s*\n/g, "\n")
    .replace(BREAKS, "\n")
    .replace(/[ \t]*\n[ \t]*/g, "<br>");
  return fill(balance(html), blocks);
}

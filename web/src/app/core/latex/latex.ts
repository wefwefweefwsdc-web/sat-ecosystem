/**
 * Port of frontend/src/lib/latex.ts — framework-free, so it is a straight copy with the
 * repository's formatting. Two jobs:
 *
 *   1. Tell a LaTeX expression apart from a price. Question text is full of `$600`, and the
 *      dollar sign is also KaTeX's inline delimiter, so `isMathExpression` decides which one
 *      a given `$...$` is. The rule is "render as math unless it reads as prose".
 *   2. Turn the stored markup — TipTap HTML, OCR output, markdown tables — into HTML that
 *      KaTeX has already rendered.
 *
 * Every heuristic below is kept exactly as the React app had it: the question bank was
 * authored against these rules, so changing one changes how existing questions look.
 */
import katex from 'katex';

/** A piece of parsed text: either literal text, or one math expression. */
export type MathPart = string | { math: string; display: boolean };

/**
 * Does the text between two `$` read as math rather than as prose?
 *
 * The case to reject is currency: "$600 car and $500" puts prose between two dollar signs.
 */
export function isMathExpression(content: string): boolean {
  const trimmed = content.trim();
  if (!trimmed) return false;

  // One or two characters is a variable or a coefficient: $x$, $xy$, $2x$.
  if (trimmed.length <= 2) return true;

  // A backslash command (\frac, \sqrt, \cdot) is unambiguous.
  if (/\\[a-zA-Z]+/.test(trimmed)) return true;

  // So is an operator or a sub/superscript.
  if (/[=<>^_{}+\-*/]/.test(trimmed)) return true;

  // Function notation: p(x), f(2), sin(x).
  if (/[a-zA-Z]\s*\(/.test(trimmed)) return true;

  // A bare number: $123$, $3.14$, $40%$.
  if (/^-?[\d.,]+%?$/.test(trimmed)) return true;

  // A number followed by a word is a price with its noun — "600 car", "500 dollars".
  if (/^\d[\d,]*(\.\d+)?\s+[a-zA-Z]{3,}/.test(trimmed)) return false;

  // A function word makes it a sentence. Single letters are skipped: they are variables.
  const proseWords = [
    'the', 'an', 'and', 'or', 'of', 'in', 'on', 'at', 'to', 'for',
    'is', 'are', 'was', 'were', 'that', 'this', 'with',
  ];
  const words = trimmed.split(/\s+/).filter((w) => w.length >= 2);
  if (words.some((w) => proseWords.includes(w.toLowerCase()))) return false;

  return true;
}

/**
 * Split text into literal parts and math parts, handling `$$...$$` (display) and `$...$`
 * (inline). Display matches win: an inline match that overlaps one is discarded.
 */
export function parseMathExpressions(text: string): MathPart[] {
  if (!text) return [];

  type Span = { start: number; end: number; math: string; display: boolean };
  const display: Span[] = [];
  const inline: Span[] = [];
  let match: RegExpExecArray | null;

  const displayRegex = /\$\$([^$]+)\$\$/g;
  while ((match = displayRegex.exec(text)) !== null) {
    display.push({ start: match.index, end: match.index + match[0].length, math: match[1]!, display: true });
  }

  const inlineRegex = /\$([^$]+)\$/g;
  while ((match = inlineRegex.exec(text)) !== null) {
    const start = match.index;
    const end = start + match[0].length;
    const overlaps = display.some((d) => (start >= d.start && start < d.end) || (end > d.start && end <= d.end));
    if (overlaps) continue;
    if (isMathExpression(match[1]!)) inline.push({ start, end, math: match[1]!, display: false });
  }

  const parts: MathPart[] = [];
  let lastIndex = 0;
  for (const span of [...display, ...inline].sort((a, b) => a.start - b.start)) {
    if (span.start > lastIndex) parts.push(text.slice(lastIndex, span.start));
    parts.push({ math: span.math, display: span.display });
    lastIndex = span.end;
  }
  if (lastIndex < text.length) parts.push(text.slice(lastIndex));
  return parts;
}

/**
 * One expression through KaTeX. The expression may have come out of the rich-text editor
 * carrying HTML, so `<sup>`/`<sub>` are translated back to `^{}`/`_{}` and everything else
 * is stripped before KaTeX sees it. A failure falls back to the original `$...$` text.
 */
export function renderMathToHtml(math: string, displayMode: boolean): string {
  const decoded = math
    .trim()
    .replace(/<sup>(.*?)<\/sup>/gi, '^{$1}')
    .replace(/<sub>(.*?)<\/sub>/gi, '_{$1}')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&le;/g, '\\le ')
    .replace(/&ge;/g, '\\ge ')
    .replace(/&ne;/g, '\\ne ');
  try {
    return katex.renderToString(decoded, { throwOnError: false, displayMode });
  } catch {
    return displayMode ? `$$${math}$$` : `$${math}$`;
  }
}

/** Replace every math expression in `text` with rendered KaTeX HTML, `\(..\)` and `\[..\]` too. */
export function processLatexInText(text: string): string {
  if (!text) return '';
  return text
    .replace(/\\\[(.+?)\\\]/gs, (_, math: string) => renderMathToHtml(math, true))
    .replace(/\\\((.+?)\\\)/gs, (_, math: string) => renderMathToHtml(math, false))
    .replace(/\$\$([^$]+)\$\$/g, (_, math: string) => renderMathToHtml(math, true))
    .replace(/\$([^$]+)\$/g, (whole: string, math: string) =>
      isMathExpression(math) ? renderMathToHtml(math, false) : whole,
    );
}

/** Does the text contain a markdown pipe table? */
export function hasMarkdownTable(text: string): boolean {
  return /\|.+\|[\s\S]*?\|[\s-:]+\|/.test(text);
}

/** A separator row: only dashes, colons, spaces and pipes — `|---|:---:|`. */
const SEP_RE = /\|\s*[-:]{2,}\s*(?:\|\s*[-:]{2,}\s*)+\|/;

/**
 * One table that arrived on a single line, which is what the OCR pipeline produces:
 * `Some text | h1 | h2 | |---|---| | v1 | v2 | | v3 | v4 |`.
 */
function convertInlineTable(line: string): string {
  const sepMatch = SEP_RE.exec(line);
  if (!sepMatch) return line;

  const beforeSep = line.slice(0, sepMatch.index);
  const afterSep = line.slice(sepMatch.index + sepMatch[0].length).trim();

  const firstPipe = beforeSep.indexOf('|');
  if (firstPipe === -1) return line;

  const textBefore = beforeSep.slice(0, firstPipe).trim();
  const headerStr = beforeSep.slice(firstPipe).trim();
  if (!headerStr.startsWith('|') || !headerStr.endsWith('|')) return line;

  const headers = headerStr.slice(1, -1).split('|').map((c) => c.trim());
  const colCount = headers.length;
  if (colCount === 0) return line;

  let table = '<table><thead><tr>';
  for (const h of headers) table += `<th>${h}</th>`;
  table += '</tr></thead><tbody>';

  if (afterSep.startsWith('|') && afterSep.endsWith('|')) {
    const cells = afterSep.slice(1, -1).split('|').map((c) => c.trim());
    for (let i = 0; i < cells.length; i += colCount) {
      const row = cells.slice(i, i + colCount);
      if (row.every((c) => c === '')) continue;
      table += '<tr>';
      for (const c of row) table += `<td>${c}</td>`;
      table += '</tr>';
    }
  }

  table += '</tbody></table>';
  return (textBefore ? `<p>${textBefore}</p>` : '') + table;
}

/**
 * Markdown pipe tables to HTML, both shapes: the usual multi-line one and the inline one
 * above. The cells still hold raw LaTeX; `processLatexInText` runs over the result.
 */
export function markdownTableToHtml(text: string): string {
  const lines = text.split('\n');
  const result: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!.trim();

    // A header row is one whose *next* line is a separator.
    if (line.startsWith('|') && line.endsWith('|') && i + 1 < lines.length) {
      const next = lines[i + 1]?.trim() ?? '';
      if (/^\|[\s-:]+(\|[\s-:]+)*\|$/.test(next)) {
        const headers = line.slice(1, -1).split('|').map((c) => c.trim());
        let html = '<table><thead><tr>';
        for (const h of headers) html += `<th>${h}</th>`;
        html += '</tr></thead><tbody>';

        i += 2; // past the header and the separator
        while (i < lines.length) {
          const dataLine = lines[i]!.trim();
          if (!dataLine.startsWith('|') || !dataLine.endsWith('|')) break;
          html += '<tr>';
          for (const c of dataLine.slice(1, -1).split('|')) html += `<td>${c.trim()}</td>`;
          html += '</tr>';
          i++;
        }

        result.push(html + '</tbody></table>');
        continue;
      }
    }

    result.push(SEP_RE.test(line) ? convertInlineTable(line) : line);
    i++;
  }

  return result.join('\n');
}

/**
 * Every pipe-table shape to HTML: the two above, then the pasted ones below. What the
 * readers run before the math; text without a table comes back exactly as it went in.
 */
export function pipeTablesToHtml(text: string): string {
  return pastedTablesToHtml(hasMarkdownTable(text) ? markdownTableToHtml(text) : text);
}

/** A delimiter row, outer pipes optional: `--- | :---: | ---:` or `|:-:|-|`. Two cells at least. */
const LOOSE_SEP_RE = /^\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)+\|?$/;
/** Where one row of a pasted table ends: a newline, a `<br>`, or a paragraph break. */
const ROW_BREAK_RE = /\n|<br\s*\/?>|<\/p>\s*<p(?:\s[^>]*)?>/gi;

/** One row of text between two breaks, without the paragraph tags or the spaces around it. */
interface PastedRow {
  start: number;
  end: number;
  text: string;
}

interface PastedTable {
  start: number;
  end: number;
  headers: string[];
  body: string[][];
}

/**
 * Pipe tables the two converters above miss — what a model leaves when it writes a table into
 * the text instead of the `tables` list, or a paste leaves in the editor: GitHub-style rows
 * without the outer pipes (`Month | High` / `--- | ---` / `June | 80`), rows the editor put in a
 * paragraph each, and rows joined by `<br>`. A table is a header row, a delimiter row of dashes
 * with as many cells, and every row after them that has a pipe in it. Only those rows are
 * rewritten; and a table found inside a paragraph splits it, since a `<table>` cannot sit in
 * a `<p>`.
 */
export function pastedTablesToHtml(text: string): string {
  if (!text || !text.includes('|') || !text.includes('-')) return text;
  let out = text;
  // Each pass replaces one table, and the table it writes has no pipes left to find.
  for (let guard = 0; guard < 100; guard++) {
    const table = findPastedTable(out);
    if (!table) break;
    out = spliceTable(out, table);
  }
  return out;
}

function findPastedTable(text: string): PastedTable | null {
  const rows = pastedRows(text);
  for (let i = 1; i < rows.length; i++) {
    const sep = rows[i]!.text;
    if (!LOOSE_SEP_RE.test(sep)) continue;
    const n = splitRow(sep, false).length;
    const header = rows[i - 1]!;
    if (!header.text.includes('|') || LOOSE_SEP_RE.test(header.text)) continue;
    const headers = rowCells(header.text, n);
    if (headers.length !== n) continue;
    const body: string[][] = [];
    let last = i;
    for (let j = i + 1; j < rows.length; j++) {
      const row = rows[j]!.text;
      if (!row.includes('|') || LOOSE_SEP_RE.test(row)) break;
      const cells = rowCells(row, n);
      // The question after the table, whose only pipes are an absolute value (`$|f(2)|$`).
      if (cells.length !== n && splitRow(row, true).length < 2) break;
      body.push(cells);
      last = j;
    }
    return { start: header.start, end: rows[last]!.end, headers, body };
  }
  return null;
}

function pastedRows(text: string): PastedRow[] {
  const rows: PastedRow[] = [];
  const breaks = new RegExp(ROW_BREAK_RE.source, 'gi');
  let from = 0;
  for (;;) {
    const m = breaks.exec(text);
    const to = m ? m.index : text.length;
    const seg = text.slice(from, to);
    const lead = /^\s*(?:<p(?:\s[^>]*)?>\s*)?/i.exec(seg)![0].length;
    let row = seg.slice(lead).trimEnd();
    if (/<\/p>$/i.test(row)) row = row.slice(0, -4).trimEnd();
    rows.push({ start: from + lead, end: from + lead + row.length, text: row });
    if (!m) break;
    from = m.index + m[0].length;
  }
  return rows;
}

/**
 * A row's cells. A pipe inside `$...$` is an absolute value, not a cell border, but only when
 * reading it that way is what makes the count come out right — money has `$` signs too.
 */
function rowCells(row: string, n: number): string[] {
  const plain = splitRow(row, false);
  if (plain.length === n || !row.includes('$')) return plain;
  const math = splitRow(row, true);
  return math.length === n ? math : plain;
}

function splitRow(row: string, keepMath: boolean): string[] {
  let s = row.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells: string[] = [];
  let cell = '';
  let math = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (ch === '\\' && i + 1 < s.length) {
      cell += ch + s[i + 1];
      i++;
    } else if (ch === '|' && !math) {
      cells.push(cell.trim());
      cell = '';
    } else {
      if (keepMath && ch === '$') math = !math;
      cell += ch;
    }
  }
  cells.push(cell.trim());
  return cells;
}

function spliceTable(text: string, t: PastedTable): string {
  let html = '<table><thead><tr>';
  for (const h of t.headers) html += `<th>${h}</th>`;
  html += '</tr></thead><tbody>';
  for (const row of t.body) {
    html += '<tr>';
    for (let k = 0; k < Math.max(row.length, t.headers.length); k++) html += `<td>${row[k] ?? ''}</td>`;
    html += '</tr>';
  }
  html += '</tbody></table>';

  let before = text.slice(0, t.start);
  let after = text.slice(t.end);
  const opens = before.match(/<p(?:\s[^>]*)?>/gi)?.length ?? 0;
  const closes = before.match(/<\/p>/gi)?.length ?? 0;
  if (opens > closes) {
    // Inside a paragraph: end it before the table and start another after it, unless the
    // table was the whole paragraph — then the paragraph's own tags go instead.
    const open = /<p(?:\s[^>]*)?>\s*$/i.exec(before);
    before = open ? before.slice(0, open.index) : trimTrailingBreaks(before) + '</p>';
    const close = /^\s*<\/p>/i.exec(after);
    after = close ? after.slice(close[0].length) : '<p>' + after.replace(/^(?:\s|<br\s*\/?>)*/i, '');
  }
  return before + html + after;
}

/** Without the spaces and `<br>`s it ends with — a loop, since `(\s|<br>)*$` is quadratic. */
function trimTrailingBreaks(s: string): string {
  for (;;) {
    const t = s.trimEnd();
    const br = /<br\s*\/?>$/i.exec(t);
    if (!br) return t;
    s = t.slice(0, br.index);
  }
}

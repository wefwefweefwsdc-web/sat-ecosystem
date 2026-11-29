/**
 * A test → the document `POST /import/json` takes, so any test on the platform can be copied
 * out, handed to an AI to change, and pasted back in as a new draft.
 *
 * The columns store HTML that `html.ts` (or the Test Builder's editor) wrote, and the import does
 * not take HTML back: an `<img>` or a `<table>` written into the text is escaped or rebuilt. So
 * the stored HTML is turned back into what a model would have written in the first place:
 * - paragraphs become blank lines, a `<br>` a newline, and `u em strong sub sup` stay as tags;
 * - a table becomes `[[TABLE n]]` and an entry in the question's `tables`, a bold line right
 *   above it becoming its title, as the importer writes one;
 * - a figure the platform drew becomes `[[FIGURE n]]` and its spec, read back out of the SVG,
 *   in `figures` — an answer choice's own figure goes in that option's `figure`;
 * - a photo becomes `[[IMAGE n]]` and its address in `images`, an option's in its `image_url`,
 *   or, with `photos: false`, the `[IMAGE: …]` note a model writes for a picture it cannot copy
 *   (base64 photos are what makes an export too big to paste into a chat);
 * - the money `<span>&#36;</span>` becomes `\$`, and `$…$` math is left as it is.
 *
 * Tables, figures and photos are numbered per question across its passage, stem, choices and
 * explanation, in that order, which is the order the import reads them. A passage several
 * questions share is written out with each of them, identically, which is how the import
 * recognises it as one passage.
 *
 * Importing the result gives a test that renders the same; the test-level settings the import
 * does not take (published, premium, mock) are left behind, and the copy is a draft.
 */
import type { ImportTestSchema } from "@sat/contracts";
import { decodeFigureSpec } from "@sat/contracts/figures";
import { asc, eq, inArray } from "drizzle-orm";
import { db, schema } from "../../db/client";
import {
  dbDifficultyToApi,
  dbDomainToApi,
  dbModuleToApi,
  dbQuestionDifficultyToApi,
  dbQuestionTypeToApi,
  dbSectionToApi,
  dbTestTypeToApi,
} from "../../lib/enums";
import { notFound } from "../../lib/errors";

const { passages, questions, test_modules, tests } = schema;

/** The exported document: exactly what `POST /import/json` accepts. */
export type TestJsonExport = Omit<ImportTestSchema, "modules"> & {
  modules: Array<Omit<ImportTestSchema["modules"][number], "questions"> & { questions: ExportQuestion[] }>;
};

export interface ExportTable {
  title: string | null;
  headers: string[];
  rows: string[][];
}
interface ExportImage {
  url: string;
  alt: string | null;
  width: string | null;
}
interface ExportOption {
  id: string;
  text: string;
  figure?: unknown;
  image_url?: string;
  image_alt?: string;
  image_note?: string;
}
interface ExportQuestion {
  question_number: number;
  question_type: string;
  passage: string | null;
  passage_title: string | null;
  question_text: string;
  options: ExportOption[] | null;
  correct_answer: string[];
  domain: string | null;
  difficulty: string;
  explanation: string | null;
  image_note?: string;
  skill_tags: string[];
  tables: ExportTable[];
  figures: unknown[];
  images?: ExportImage[];
  question_image_url?: string;
  question_image_alt?: string | null;
}

export interface ExportOptions {
  /** Carry photos by address (lossless, possibly huge), or leave an `[IMAGE: …]` note in their place. */
  photos: boolean;
}

/** One question's tables, figures and photos, collected as its fields are written out. */
export interface Collected {
  tables: ExportTable[];
  figures: unknown[];
  images: ExportImage[];
  photos: boolean;
}

type Mode = "block" | "inline";

/** A paragraph break and a line break, held apart from the text's own whitespace until the end. */
const PARA = "";
const LINE = "";
const PRIVATE_USE = /[-]/g;

const KEPT: Record<string, string> = { u: "u", em: "em", i: "em", strong: "strong", b: "strong", sub: "sub", sup: "sup" };
const BLOCK = new Set(["p", "div", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "pre", "hr", "figure", "section"]);
/** Any of these means the field is HTML; without one it is plain text from before the editor. */
const LOOKS_LIKE_HTML = /<\/?(?:p|br|div|li|ul|ol|table|img|span|strong|em|b|i|u|sub|sup|h[1-6])\b[^>]*>/i;
const TAG = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
const ATTR = /([a-zA-Z_:][-\w:.]*)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
/**
 * A table, with the bold paragraph (block) or bold line (inline) the importer writes above one as
 * its title. A bold line an editor put there by hand reads the same either way.
 */
const TABLE =
  /(?:<p(?:\s[^>]*)?>\s*<strong>((?:(?!<\/?(?:p|strong|table)\b)[\s\S])*?)<\/strong>\s*<\/p>\s*|<strong>((?:(?!<\/?(?:p|strong|table)\b)[\s\S])*?)<\/strong>\s*<br\s*\/?>\s*)?(<table\b[\s\S]*?<\/table\s*>)/gi;

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const ENTITY = /&(#\d+|#x[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g;

/** Every entity read as its character — for an attribute value, which is never re-imported as text. */
function decodeAttr(s: string): string {
  return s.replace(ENTITY, (whole, body: string) => charOf(body) ?? whole);
}

function charOf(body: string): string | null {
  if (body[0] !== "#") return NAMED[body.toLowerCase()] ?? null;
  const code = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
  if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return null;
  return String.fromCodePoint(code);
}

/**
 * Entities in text read as characters, except where the import would read the character as
 * something else: `&#36;` is money, so `\$`; a `<` before a letter would open a tag, an `&`
 * before an entity's name would make one, and `&#124;` would be a table pipe, so those stay.
 * Every other entity is one the import keeps as it is.
 */
function decodeText(s: string): string {
  return s.replace(ENTITY, (whole: string, body: string, offset: number, all: string) => {
    const ch = charOf(body);
    if (ch === null) return whole;
    const rest = all.slice(offset + whole.length);
    if (ch === "$") return "\\$";
    if (ch === "|") return whole;
    if (ch === "<" && /^[a-zA-Z/!?]/.test(rest)) return whole;
    if (ch === "&" && /^(?:#\d+|#x[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/.test(rest)) return whole;
    if (ch === " ") return " ";
    return ch;
  });
}

function attrsOf(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of raw.matchAll(ATTR)) {
    out[m[1]!.toLowerCase()] = decodeAttr(m[2] ?? m[3] ?? m[4] ?? "");
  }
  return out;
}

/** What a picture says when it cannot travel: its alt text, kept out of the import's way. */
function pictureNote(alt: string | null | undefined, fallback: string): string {
  const said = (alt ?? "").replace(/[[\]$<>|\\]/g, " ").replace(/\s+/g, " ").trim();
  return said || fallback;
}

/** An `<img>`: a drawn figure, a photo, or (where nothing can be collected) a note. */
function image(attrs: Record<string, string>, ctx: Collected | null): string {
  const src = (attrs["src"] ?? "").trim();
  if (!src) return "";
  const alt = attrs["alt"] ?? null;
  const spec = decodeFigureSpec(src);
  if (!ctx) return `[IMAGE: ${pictureNote(alt, spec ? "figure" : "photo")}]`;
  if (spec) {
    ctx.figures.push(spec);
    return `[[FIGURE ${ctx.figures.length}]]`;
  }
  if (!ctx.photos) return `[IMAGE: ${pictureNote(alt, "photo")}]`;
  const width = attrs["width"]?.trim() || /(?:^|;)\s*width\s*:\s*([^;]+)/i.exec(attrs["style"] ?? "")?.[1]?.trim() || null;
  ctx.images.push({ url: src, alt: alt || null, width });
  return `[[IMAGE ${ctx.images.length}]]`;
}

/** A `<table>` read back into the import's `{title, headers, rows}`. */
function parseTable(raw: string, title: string | null): ExportTable {
  const caption = /<caption\b[^>]*>([\s\S]*?)<\/caption\s*>/i.exec(raw);
  const rows: { cells: string[]; header: boolean }[] = [];
  for (const tr of raw.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr\s*>/gi)) {
    const cells: string[] = [];
    let header = true;
    for (const cell of tr[1]!.matchAll(/<(t[hd])\b[^>]*>([\s\S]*?)<\/t[hd]\s*>/gi)) {
      if (cell[1]!.toLowerCase() !== "th") header = false;
      cells.push(decompile(cell[2]!, null, "inline"));
    }
    if (cells.length > 0) rows.push({ cells, header });
  }
  const headers = rows[0]?.header ? rows.shift()!.cells : [];
  const named = (title ?? "").trim() ? decompile(title!, null, "inline") : caption ? decompile(caption[1]!, null, "inline") : "";
  return { title: named || null, headers, rows: rows.map((r) => r.cells) };
}

/**
 * Stored HTML → import text. `ctx` collects the field's tables, figures and photos; a table cell
 * passes none, and writes a picture as a note.
 */
export function decompile(html: string | null | undefined, ctx: Collected | null, mode: Mode): string {
  if (!html) return "";
  let s = html.replace(PRIVATE_USE, "").replace(/\r\n?/g, "\n");
  // Text with no tags is either a choice the importer wrote (entities and all) or plain text from
  // before the editor, whose newlines are its line breaks.
  if (!LOOKS_LIKE_HTML.test(s)) return decodeText(s).replace(/\n{3,}/g, "\n\n").trim();

  s = s.replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, "");
  if (ctx) {
    s = s.replace(TABLE, (_whole, blockTitle: string | undefined, inlineTitle: string | undefined, raw: string) => {
      const table = parseTable(raw, blockTitle ?? inlineTitle ?? null);
      if (table.headers.length === 0 && table.rows.length === 0 && !table.title) return "";
      ctx.tables.push(table);
      const marker = `[[TABLE ${ctx.tables.length}]]`;
      return mode === "block" ? PARA + marker + PARA : marker;
    });
  }

  let out = "";
  const lists: { ordered: boolean; n: number }[] = [];
  let last = 0;
  const text = (chunk: string) => {
    // A newline in HTML is a space. Runs of spaces are left alone, so what the import wrote comes
    // back byte for byte; the page collapses them either way.
    out += decodeText(chunk.replace(/[ \t]*[\n\f][ \t\n\f]*/g, " "));
  };
  for (const m of s.matchAll(TAG)) {
    text(s.slice(last, m.index));
    last = m.index! + m[0].length;
    if (m[0].startsWith("<!--")) continue;
    const closing = m[1] === "/";
    const name = m[2]!.toLowerCase();
    const kept = KEPT[name];
    if (kept) out += closing ? `</${kept}>` : `<${kept}>`;
    else if (name === "br") out += LINE;
    else if (name === "img") out += image(attrsOf(m[3] ?? ""), ctx);
    else if (name === "ul" || name === "ol") {
      if (closing) lists.pop();
      else lists.push({ ordered: name === "ol", n: 0 });
      out += PARA;
    } else if (name === "li") {
      if (!closing) {
        const list = lists[lists.length - 1];
        out += LINE + (list?.ordered ? `${++list.n}. ` : "- ");
      }
    } else if (name === "tr") out += LINE;
    else if (name === "td" || name === "th") out += closing ? "" : " ";
    else if (BLOCK.has(name)) {
      // Inside a list item a paragraph is the item's own text, not a new paragraph.
      if (lists.length === 0) out += PARA;
    }
    // Anything else — span, a, font, colgroup, a stray table tag — goes, its content stays.
  }
  text(s.slice(last));

  out = out
    .replace(new RegExp(PARA, "g"), mode === "block" ? "\n\n" : "\n")
    .replace(new RegExp(LINE, "g"), "\n")
    .replace(/[ \t]*\n[ \t]*/g, "\n")
    .replace(/\n{3,}/g, "\n\n");
  if (mode === "inline") out = out.replace(/\n{2,}/g, "\n");
  return out.trim();
}

function exportOption(raw: unknown, ctx: Collected): ExportOption {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const out: ExportOption = {
    id: typeof o["id"] === "string" ? o["id"] : String(o["id"] ?? ""),
    text: decompile(typeof o["text"] === "string" ? o["text"] : "", ctx, "inline"),
  };
  const url = typeof o["image_url"] === "string" ? o["image_url"].trim() : "";
  const alt = typeof o["image_alt"] === "string" && o["image_alt"] ? o["image_alt"] : null;
  if (url) {
    const spec = decodeFigureSpec(url);
    if (spec) out.figure = spec;
    else if (ctx.photos) {
      out.image_url = url;
      if (alt) out.image_alt = alt;
    } else out.image_note = pictureNote(alt, "photo");
  }
  return out;
}

function answerList(raw: unknown): string[] {
  if (raw === null || raw === undefined) return [];
  if (Array.isArray(raw)) return raw.map((v) => String(v));
  return [String(raw)];
}

function stringList(raw: unknown): string[] {
  return Array.isArray(raw) ? raw.filter((v): v is string => typeof v === "string") : [];
}

type QuestionRow = typeof questions.$inferSelect;
type PassageRow = typeof passages.$inferSelect;

export function exportQuestion(q: QuestionRow, passage: PassageRow | null, opts: ExportOptions): ExportQuestion {
  const ctx: Collected = { tables: [], figures: [], images: [], photos: opts.photos };
  // The order the import numbers them in: passage, stem, choices, explanation.
  const passageText = passage ? decompile(passage.content, ctx, "block") : "";
  let questionText = decompile(q.question_text, ctx, "block");
  const options = Array.isArray(q.options) && q.options.length > 0 ? q.options.map((o) => exportOption(o, ctx)) : null;
  const explanation = q.explanation ? decompile(q.explanation, ctx, "block") : "";

  const out: ExportQuestion = {
    question_number: q.question_number,
    question_type: dbQuestionTypeToApi[q.question_type as keyof typeof dbQuestionTypeToApi] ?? "multiple_choice",
    passage: passageText || null,
    passage_title: passage?.title ?? null,
    question_text: questionText,
    options,
    correct_answer: answerList(q.correct_answer),
    domain: q.domain ? (dbDomainToApi[q.domain as keyof typeof dbDomainToApi] ?? null) : null,
    difficulty: dbQuestionDifficultyToApi[q.difficulty as keyof typeof dbQuestionDifficultyToApi] ?? "medium",
    explanation: explanation || null,
    skill_tags: stringList(q.skill_tags),
    tables: ctx.tables,
    figures: ctx.figures,
  };

  const qImage = q.question_image_url?.trim() ?? "";
  if (qImage) {
    const spec = decodeFigureSpec(qImage);
    if (opts.photos) {
      out.question_image_url = qImage;
      out.question_image_alt = q.question_image_alt ?? null;
    } else if (spec) {
      // Drawn rather than carried: the spec is small, and the import puts it above the stem.
      ctx.figures.push(spec);
      questionText = `[[FIGURE ${ctx.figures.length}]]\n\n${questionText}`.trim();
      out.question_text = questionText;
    } else out.image_note = pictureNote(q.question_image_alt, "photo");
  }
  if (ctx.images.length > 0) out.images = ctx.images;
  return out;
}

/** `GET /import/tests/:test_id/json`. */
export async function exportTestJson(testId: number, opts: ExportOptions): Promise<TestJsonExport> {
  const [test] = await db.select().from(tests).where(eq(tests.id, testId)).limit(1);
  if (!test) throw notFound("Test not found");

  const modules = await db
    .select()
    .from(test_modules)
    .where(eq(test_modules.test_id, testId))
    .orderBy(asc(test_modules.order_index), asc(test_modules.id));
  const moduleIds = modules.map((m) => m.id);
  const qs =
    moduleIds.length > 0
      ? await db
          .select()
          .from(questions)
          .where(inArray(questions.module_id, moduleIds))
          .orderBy(asc(questions.question_number), asc(questions.id))
      : [];
  const passageIds = [...new Set(qs.flatMap((q) => (q.passage_id === null ? [] : [q.passage_id])))];
  const passageRows = passageIds.length > 0 ? await db.select().from(passages).where(inArray(passages.id, passageIds)) : [];
  const passageById = new Map(passageRows.map((p) => [p.id, p]));

  return {
    title: test.title,
    test_type: dbTestTypeToApi[test.test_type as keyof typeof dbTestTypeToApi] ?? "full_test",
    description: test.description ?? null,
    modules: modules.map((m) => ({
      section: dbSectionToApi[m.section as keyof typeof dbSectionToApi],
      module: dbModuleToApi[m.module as keyof typeof dbModuleToApi],
      difficulty: dbDifficultyToApi[m.difficulty as keyof typeof dbDifficultyToApi] ?? "standard",
      time_limit_minutes: m.time_limit_minutes,
      questions: qs
        .filter((q) => q.module_id === m.id)
        .map((q) => exportQuestion(q, q.passage_id === null ? null : (passageById.get(q.passage_id) ?? null), opts)),
    })),
  };
}

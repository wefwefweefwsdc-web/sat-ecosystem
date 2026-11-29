/**
 * The question the tutor talks about, written out as text a model can read.
 *
 * The fields hold the HTML the Test Builder and the JSON import write. Sent as it is, a drawn
 * figure is an `<img>` whose `src` is tens of kilobytes of base64 SVG: the model cannot read
 * it, the student pays for it on every message, and a long one pushes the request past what
 * the provider accepts. So each field goes through the import's own reader (`decompile`), and
 * what it collects comes back as text:
 *
 * - a table → its rows, cells split by `|`;
 * - a drawn figure → the JSON spec it was drawn from (kept inside the SVG for the editor), which
 *   says exactly what the picture shows: the function, the bars, the angles;
 * - a photo → `[picture]`, or `[picture: its alt text]`, a marker the prompt tells the model
 *   it cannot see behind.
 *
 * Every part is capped, so a long passage or a scatterplot of a thousand points costs a few
 * hundred tokens rather than a few thousand.
 */
import type { QuestionContext } from "@sat/contracts";
import { decodeFigureSpec } from "@sat/contracts/figures";
import { decompile, type Collected, type ExportTable } from "../importJson/export";

/** Characters, not tokens: about four to a token in English. */
const LIMIT = {
  question: 3000,
  passage: 3000,
  option: 500,
  explanation: 1500,
  table: 1500,
  figure: 1500,
  /** All the figures in one question together: four drawn answer choices and the stem's own. */
  figures: 6000,
} as const;

/** `s` cut to `n` code points, with an ellipsis where it was cut. */
export function clip(s: string, n: number): string {
  const chars = Array.from(s);
  return chars.length <= n ? s : `${chars.slice(0, n).join("").trimEnd()}…`;
}

/** The figure budget one question's text spends as it is written out. */
interface Budget {
  figures: number;
}

function figureText(spec: unknown, budget: Budget): string {
  const json = JSON.stringify(spec);
  if (!json) return "[figure]";
  if (budget.figures <= 0) return "[figure: left out, too much figure data]";
  const text = clip(json, Math.min(LIMIT.figure, budget.figures));
  budget.figures -= text.length;
  return `[figure: ${text}]`;
}

/** A picture by its address: a drawn figure reads as its spec, anything else as a marker. */
function imageText(src: string | null | undefined, budget: Budget): string {
  const url = (src ?? "").trim();
  if (!url) return "";
  const spec = decodeFigureSpec(url);
  return spec ? figureText(spec, budget) : "[picture]";
}

function tableText(t: ExportTable | undefined): string {
  if (!t) return "";
  const lines: string[] = [];
  if (t.title) lines.push(t.title);
  if (t.headers.length) lines.push(t.headers.join(" | "));
  for (const row of t.rows) lines.push(row.join(" | "));
  return clip(lines.join("\n"), LIMIT.table);
}

/** One stored HTML field as plain text, its tables and figures written in where they stood. */
function fieldText(html: string | null | undefined, mode: "block" | "inline", budget: Budget): string {
  if (!html) return "";
  const found: Collected = { tables: [], figures: [], images: [], photos: false };
  return decompile(html, found, mode)
    .replace(/\[\[TABLE (\d+)\]\]/g, (_m, n: string) => `\n${tableText(found.tables[Number(n) - 1])}\n`)
    .replace(/\[\[FIGURE (\d+)\]\]/g, (_m, n: string) => figureText(found.figures[Number(n) - 1], budget))
    .replace(/\[IMAGE: ([^\]]*)\]/g, (_m, alt: string) =>
      alt === "photo" || alt === "figure" ? `[${alt === "figure" ? "figure" : "picture"}]` : `[picture: ${alt}]`,
    )
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function str(v: unknown): string {
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  return "";
}

/** "information_and_ideas" → "Information And Ideas". */
function domainName(d: string): string {
  return d.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

/** The QUESTION CONTEXT block of the tutor's prompt. Parts are separated by a blank line. */
export function questionBlock(ctx: QuestionContext): string {
  const budget: Budget = { figures: LIMIT.figures };
  const parts: string[] = [];

  if (ctx.passage_content) {
    const title = ctx.passage_title ? ` (${ctx.passage_title})` : "";
    parts.push(`Passage${title}:\n${clip(fieldText(ctx.passage_content, "block", budget), LIMIT.passage)}`);
  }

  const picture = imageText(ctx.question_image_url, budget);
  if (picture) parts.push(`Picture with the question: ${picture}`);

  parts.push(`Question: ${clip(fieldText(ctx.question_text, "block", budget), LIMIT.question)}`);

  if (ctx.options && ctx.options.length > 0) {
    const lines = ctx.options.map((o) => {
      const id = str(o["id"]) || "?";
      const text = clip(fieldText(str(o["text"]), "inline", budget), LIMIT.option);
      const image = imageText(str(o["image_url"]), budget);
      return `  ${id}) ${[text, image].filter(Boolean).join(" ")}`.trimEnd();
    });
    parts.push(`Options:\n${lines.join("\n")}`);
  }

  if (ctx.correct_answer && ctx.correct_answer.length > 0) {
    parts.push(`Correct answer: ${ctx.correct_answer.join(", ")}`);
  }

  if (ctx.user_answer) {
    const status = ctx.is_correct === true ? " (correct)" : ctx.is_correct === false ? " (incorrect)" : "";
    parts.push(`Student answered: ${ctx.user_answer}${status}`);
  } else if (ctx.is_correct === false) {
    parts.push("Student answered: nothing (left it blank)");
  }

  if (ctx.explanation) {
    const text = clip(fieldText(ctx.explanation, "block", budget), LIMIT.explanation);
    if (text) parts.push(`Official explanation: ${text}`);
  }

  if (ctx.domain) parts.push(`Domain: ${domainName(ctx.domain)}`);

  return parts.join("\n\n");
}

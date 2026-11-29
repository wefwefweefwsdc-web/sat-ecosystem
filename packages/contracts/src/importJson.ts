/**
 * Port of the inline request models in backend/app/api/v1/endpoints/import_json.py.
 *
 * An admin pastes a JSON document an AI produced from a scanned exam, and the platform turns
 * it into a draft test. Nothing here is a database shape — these are the wire models, and the
 * enum-ish fields are plain `str` on the Python side on purpose: an unknown `section` or
 * `module` is a 400 from the handler with a sentence naming the accepted values, not a 422
 * from the validator, and an unknown question type, question difficulty or domain is not an
 * error at all — it silently falls back. Declaring them as enums here would turn all three
 * into 422s and change the contract.
 */
import { z } from "zod";

/**
 * `OptionSchema` — `image_note` describes a picture the option carries but the JSON cannot.
 * `figure` is an answer choice that is a graph or diagram, as a figure spec (`./figures`). It is
 * taken as any value and checked when it is drawn: a spec the renderer refuses becomes a visible
 * note in the option for the reviewer, not a 422 that loses the whole paste.
 */
export const ImportOptionSchema = z.object({
  id: z.string(),
  text: z.string(),
  image_note: z.string().default(""),
  figure: z.unknown().optional(),
  /**
   * A photo the choice already has — an `https://` address, a `/static/…` path or a `data:image/…`
   * URL — as a test exported from the platform (`GET /import/tests/:id/json`) carries it. A model
   * reading a PDF has no address to give and writes `image_note` instead. Ignored when `figure`
   * is set; an address of any other kind becomes a visible note, not a 422.
   */
  image_url: z.string().nullable().optional(),
  image_alt: z.string().nullable().optional(),
});
export type ImportOptionSchema = z.infer<typeof ImportOptionSchema>;

/**
 * `correct_answer: str | list[str] | None = None`. A union is the one place Pydantic reports
 * an error per member rather than one for the field, each tagged with the member's name —
 * `("correct_answer", "str")` and `("correct_answer", "list[str]")` — so the 422 is
 * reproduced branch by branch rather than collapsed into Zod's own `invalid_union`.
 *
 * `None` is *not* one of those members. Pydantic reads `X | None` as a nullable wrapper
 * around `X`, so a value that is neither a string nor a list of strings is reported against
 * the two real members and nothing else; the field being optional is what the trailing
 * `.optional()` says, and an absent key is a null answer rather than a missing field.
 */
const ImportCorrectAnswer = z
  .unknown()
  .superRefine((value, ctx) => {
    if (value === undefined || value === null) return;
    if (typeof value === "string") return;
    if (Array.isArray(value) && value.every((item) => typeof item === "string")) return;

    ctx.addIssue({
      code: "custom",
      path: ["str"],
      message: "Input should be a valid string",
      params: { pydantic: "string_type", input: value },
    });
    if (Array.isArray(value)) {
      value.forEach((item, index) => {
        if (typeof item !== "string") {
          ctx.addIssue({
            code: "custom",
            path: ["list[str]", index],
            message: "Input should be a valid string",
            params: { pydantic: "string_type", input: item },
          });
        }
      });
    } else {
      ctx.addIssue({
        code: "custom",
        path: ["list[str]"],
        message: "Input should be a valid list",
        params: { pydantic: "list_type", input: value },
      });
    }
  })
  .transform((value) => (value === undefined ? null : (value as string | string[] | null)))
  .optional()
  .default(null);

/**
 * A table the AI could read off the page. The server builds the `<table>` from it, so the
 * model never has to draw one in text. Cells are strings; a number, boolean or null cell is
 * accepted and stringified, because a model reading "14" off a page will happily emit `14`.
 */
const ImportCell = z
  .union([z.string(), z.number(), z.boolean(), z.null()])
  .transform((value) => (value === null ? "" : String(value)));

export const ImportTableSchema = z.object({
  title: z.string().nullable().default(null),
  headers: z
    .array(ImportCell)
    .nullable()
    .default([])
    .transform((value) => value ?? []),
  rows: z
    .array(z.array(ImportCell))
    .nullable()
    .default([])
    .transform((value) => value ?? []),
});
export type ImportTableSchema = z.infer<typeof ImportTableSchema>;

/**
 * A photo inside a question's text: its address, its alt text, and the width the Test Builder
 * gave it (`"320px"`, `"50%"`), if any.
 */
export const ImportImageSchema = z.object({
  url: z.string(),
  alt: z.string().nullable().default(null),
  width: z.string().nullable().default(null),
});
export type ImportImageSchema = z.infer<typeof ImportImageSchema>;

/**
 * `QuestionSchema`. Field order is the declaration order, which is the order a 422 lists.
 * `tables` and then `figures` come last so a 422 on any older field reads exactly as it did.
 */
export const ImportQuestionSchema = z.object({
  question_number: z.number().int(),
  question_type: z.string().default("multiple_choice"),
  passage: z.string().nullable().default(null),
  passage_title: z.string().nullable().default(null),
  question_text: z.string(),
  options: z.array(ImportOptionSchema).nullable().default(null),
  correct_answer: ImportCorrectAnswer,
  domain: z.string().nullable().default(null),
  difficulty: z.string().default("medium"),
  explanation: z.string().nullable().default(null),
  image_note: z.string().default(""),
  skill_tags: z.array(z.string()).default([]),
  /** Placed in the text with `[[TABLE n]]` (1-based); any table no marker names is appended. */
  tables: z
    .array(ImportTableSchema)
    .nullable()
    .default([])
    .transform((value) => value ?? []),
  /**
   * Graphs, charts and diagrams as figure specs, placed with `[[FIGURE n]]` (1-based) like the
   * tables; any figure no marker names is appended. Each entry is checked when it is drawn, as
   * for an option's `figure`.
   */
  figures: z
    .array(z.unknown())
    .nullable()
    .default([])
    .transform((value) => value ?? []),
  /**
   * Photos already in the question, placed with `[[IMAGE n]]` (1-based) like the figures; any
   * no marker names is appended. Only an exported test has these — see `ImportOptionSchema`.
   */
  images: z
    .array(ImportImageSchema)
    .nullable()
    .default([])
    .transform((value) => value ?? []),
  /** The question's separate image column, which an exported test carries as it is stored. */
  question_image_url: z.string().nullable().default(null),
  question_image_alt: z.string().nullable().default(null),
});
export type ImportQuestionSchema = z.infer<typeof ImportQuestionSchema>;

/** `ModuleSchema`. */
export const ImportModuleSchema = z.object({
  section: z.string(),
  module: z.string(),
  difficulty: z.string().default("standard"),
  time_limit_minutes: z.number().int(),
  questions: z.array(ImportQuestionSchema),
});
export type ImportModuleSchema = z.infer<typeof ImportModuleSchema>;

/** `ImportTestSchema` — the whole document. */
export const ImportTestSchema = z.object({
  title: z.string(),
  test_type: z.string().default("full_test"),
  description: z.string().nullable().default(null),
  modules: z.array(ImportModuleSchema),
});
export type ImportTestSchema = z.infer<typeof ImportTestSchema>;

/** What `POST /import/json` answers with — a `dict[str, Any]`, so no response model trims it. */
export interface ImportJsonResult {
  test_id: number;
  title: string;
  modules_created: number;
  questions_created: number;
  skipped: string[];
  status: string;
  message: string;
}

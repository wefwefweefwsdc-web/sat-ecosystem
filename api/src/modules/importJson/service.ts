/**
 * Port of backend/app/api/v1/endpoints/import_json.py — the JSON test importer.
 *
 * The document an admin pastes was written by a language model reading a scanned exam, so it
 * is assumed to be wrong in small ways: an unknown question type, difficulty or domain is
 * quietly replaced with a sensible default rather than refused, a question with nothing in it
 * is dropped and reported, and the whole test is created **unpublished** so a human reviews it
 * in the Test Builder before any student sees it. Only the three structural fields —
 * `test_type`, `section`, `module` — are hard errors, because there is no safe default for
 * "which half of the SAT is this".
 *
 * Text fields go through `html.ts`, which owns paragraphs, the formatting tags, math versus
 * money, and LaTeX the JSON layer mangled. Tables arrive as data in a question's `tables` list
 * and are placed where its text says `[[TABLE n]]`; a table no marker names is appended to the
 * passage, or to the stem when there is no passage, so nothing the model read is lost.
 *
 * Figures — graphs, charts, diagrams — arrive the same way, as specs in the `figures` list placed
 * by `[[FIGURE n]]`, and are drawn here to SVG `<img>`s by `@sat/contracts/figures`, the same code
 * the Test Builder's figure editor runs. An answer choice that is a figure carries it in its own
 * `figure` field and stores it as the option's image. A spec that cannot be drawn never fails the
 * import: the reason is written where the figure would have been, for the reviewer to fix.
 */
import type {
  ImportImageSchema,
  ImportJsonResult,
  ImportOptionSchema,
  ImportQuestionSchema,
  ImportTestSchema,
} from "@sat/contracts";
import { figureImgTag, OPTION_FIGURE_WIDTH, renderFigure } from "@sat/contracts/figures";
import { db, schema } from "../../db/client";
import {
  apiDifficultyToDb,
  apiDomainToDb,
  apiModuleToDb,
  apiQuestionDifficultyToDb,
  apiQuestionTypeToDb,
  apiSectionToDb,
  apiTestTypeToDb,
} from "../../lib/enums";
import { badRequest } from "../../lib/errors";
import { isQuestionUnusable } from "../../lib/questionQuality";
import {
  convertBlock,
  convertInline,
  escapeText,
  figureHtml,
  figureMarkerNumbers,
  imageMarkerNumbers,
  isEmptyTable,
  markerNumbers,
  tableHtml,
  type DrawnFigure,
  type ImportTable,
} from "./html";

const { passages, questions, test_modules, tests } = schema;

const nowIso = () => new Date().toISOString();

/**
 * `dict.get(key)` — a plain `map[key]` would answer `"constructor"` or `"toString"` with
 * something from Object's prototype, and a section called `toString` would then be written to
 * the database instead of answering 400.
 */
function lookup<T extends Record<string, string>>(map: T, key: string): T[keyof T] | undefined {
  return Object.prototype.hasOwnProperty.call(map, key) ? (map[key] as T[keyof T]) : undefined;
}

/** `_note` — wrap an image description so it is visible in the Test Builder. */
export function note(text: string): string {
  if (!text) return "";
  return `[IMAGE: ${escapeText(text)}]`;
}

/**
 * Plain text with blank-line paragraph breaks becomes `<p>` blocks and a single newline a
 * `<br>`. Inline formatting (`<u>`, `<em>`, `<strong>`, `<sub>`, `<sup>`) is kept inside the
 * paragraphs rather than switching paragraph handling off, as the Python's "already looks like
 * markup" rule did.
 */
export function toHtml(text: string): string {
  return convertBlock(text);
}

/**
 * A question's tables that none of its text fields name with `[[TABLE n]]`, built for appending.
 * A model that read a table but forgot the marker should not cost the reviewer the table.
 */
function unplacedTables(qData: ImportQuestionSchema): string[] {
  const named = new Set([
    ...markerNumbers(qData.passage),
    ...markerNumbers(qData.question_text),
    ...markerNumbers(qData.explanation),
    ...(qData.options ?? []).flatMap((opt) => markerNumbers(opt.text)),
  ]);
  return qData.tables
    .filter((table, i) => !named.has(i + 1) && !isEmptyTable(table))
    .map((table) => tableHtml(table, "block"));
}

/** `null`, `""`, `false`, `{}`, `[]`: what a model writes for "no figure here". */
function isNoFigure(value: unknown): boolean {
  if (value === undefined || value === null || value === false || value === "") return true;
  return typeof value === "object" && Object.keys(value).length === 0;
}

/** A question's `figures`, each drawn once for every field that places it. */
function drawFigures(specs: readonly unknown[]): (DrawnFigure | null)[] {
  return specs.map((spec) => {
    if (isNoFigure(spec)) return null;
    const f = renderFigure(spec);
    return f.ok ? { img: figureImgTag(f) } : { error: f.error };
  });
}

/** A question's drawn figures that none of its text fields name with `[[FIGURE n]]`, for appending. */
function unplacedFigures(qData: ImportQuestionSchema, figures: readonly (DrawnFigure | null)[]): string[] {
  const named = new Set([
    ...figureMarkerNumbers(qData.passage),
    ...figureMarkerNumbers(qData.question_text),
    ...figureMarkerNumbers(qData.explanation),
    ...(qData.options ?? []).flatMap((opt) => figureMarkerNumbers(opt.text)),
  ]);
  return figures.flatMap((f, i) => (f && !named.has(i + 1) ? [figureHtml(f, i + 1, "block")] : []));
}

/**
 * The photo addresses an exported test can carry: `http(s)://…`, a same-site `/…` path, or a
 * `data:image/…` URL (what `POST /uploads` returns, and what a figure is). Nothing else is ever
 * written into a `src`.
 */
const PHOTO_URL =
  /^(?:https?:\/\/[^\s"'<>`]+|\/(?!\/)[^\s"'<>`]*|data:image\/(?:png|jpe?g|gif|webp|avif|bmp|svg\+xml)(?:;[a-z0-9=._+-]+)*,[^\s"'<>`]+)$/i;
const PHOTO_WIDTH = /^\d{1,4}(?:\.\d+)?(?:px|%|em|rem)?$/;

/**
 * A photo address made safe to store, or why it cannot be. A `data:` URL may arrive wrapped across
 * lines; a space or quote inside any other address is percent-encoded, as a browser would send it.
 */
export function checkPhotoUrl(raw: string): { url: string } | { error: string } {
  let url = raw.trim();
  if (/^data:/i.test(url)) url = url.replace(/\s+/g, "");
  else url = url.replace(/[\s"'<>`]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`);
  if (!url) return { error: "the photo has no address" };
  if (!PHOTO_URL.test(url)) return { error: "the photo address must start with https://, / or data:image/" };
  return { url };
}

/**
 * A photo from `images`, built the way the Test Builder writes one: its width both as the
 * attribute its editor reads back and as the style that sizes it.
 */
function photoTag(img: ImportImageSchema): DrawnFigure {
  const checked = checkPhotoUrl(img.url);
  if ("error" in checked) return checked;
  const width = img.width?.trim() ?? "";
  const sized = PHOTO_WIDTH.test(width) ? ` width="${width}" style="width:${width};max-width:100%;height:auto;"` : "";
  return { img: `<img src="${escapeText(checked.url)}" alt="${escapeText(img.alt ?? "")}"${sized}>` };
}

/** A question's photos that none of its text fields name with `[[IMAGE n]]`, for appending. */
function unplacedImages(qData: ImportQuestionSchema, images: readonly DrawnFigure[]): string[] {
  const named = new Set([
    ...imageMarkerNumbers(qData.passage),
    ...imageMarkerNumbers(qData.question_text),
    ...imageMarkerNumbers(qData.explanation),
    ...(qData.options ?? []).flatMap((opt) => imageMarkerNumbers(opt.text)),
  ]);
  return images.flatMap((f, i) => (!named.has(i + 1) ? [figureHtml(f, i + 1, "block", "IMAGE")] : []));
}

/**
 * One answer choice. A choice that is a figure stores it as the option's image, drawn at the width
 * options are shown at, with its description as the alt text; one that could not be drawn says why
 * in the text instead. A choice with a photo (an exported test's) stores its checked address. A
 * choice with neither is written exactly as it always was.
 */
function optionRow(
  opt: ImportOptionSchema,
  tables: readonly ImportTable[],
  figures: readonly (DrawnFigure | null)[],
  images: readonly DrawnFigure[],
): { id: string; text: string; image_url: string | null; image_alt?: string } {
  const text = convertInline(opt.text, tables, figures, images) + (opt.image_note ? note(opt.image_note) : "");
  if (isNoFigure(opt.figure)) {
    if (!opt.image_url || !opt.image_url.trim()) return { id: opt.id, text, image_url: null };
    const photo = checkPhotoUrl(opt.image_url);
    if ("error" in photo) return { id: opt.id, text: text + figureHtml(photo, 0, "inline", "IMAGE"), image_url: null };
    return { id: opt.id, text, image_url: photo.url, ...(opt.image_alt ? { image_alt: opt.image_alt } : {}) };
  }
  const f = renderFigure(opt.figure, { defaultWidth: OPTION_FIGURE_WIDTH });
  if (!f.ok) return { id: opt.id, text: text + figureHtml({ error: f.error }, 0, "inline"), image_url: null };
  return { id: opt.id, text, image_url: f.dataUrl, image_alt: f.alt };
}

/**
 * `extra` sets columns the document cannot: a course unit test (../courses/unitTests.ts) is
 * imported straight into its course with `unit_course_id` and `unit_after_lesson_id`.
 */
export async function importTestFromJson(
  payload: ImportTestSchema,
  extra: { unit_course_id?: number; unit_after_lesson_id?: number } = {},
): Promise<ImportJsonResult> {
  const testType = lookup(apiTestTypeToDb, payload.test_type);
  if (!testType) {
    throw badRequest(
      `Invalid test_type: ${payload.test_type}. Use: full_test, section_test, module_test, mini_test`,
    );
  }

  // One transaction for the whole document: `get_db` rolls back on any exception, so a bad
  // section halfway down leaves no half-imported test behind.
  return db.transaction(async (tx) => {
    const now = nowIso();
    const [test] = await tx
      .insert(tests)
      .values({
        title: payload.title,
        description: payload.description || "Imported via JSON — review before publishing",
        test_type: testType,
        is_published: false,
        // Model defaults for the columns the importer never names.
        is_premium: false,
        order_index: 0,
        section: null,
        time_limit_minutes: null,
        is_mock: false,
        mock_code: null,
        mock_status: "draft",
        in_mock_course: false,
        is_hero_test: false,
        ...extra,
        created_at: now,
        updated_at: now,
      })
      .returning();

    let totalQuestions = 0;
    let totalModules = 0;
    const skipped: string[] = [];
    // (section, module, difficulty) combos already inserted — a second one would violate
    // `uq_test_module_section_difficulty`, and a PDF with orphan alternate pages produces them.
    const seenModuleKeys = new Set<string>();

    for (const [modIdx, modData] of payload.modules.entries()) {
      const section = lookup(apiSectionToDb, modData.section);
      if (!section) {
        throw badRequest(`Invalid section '${modData.section}'. Use: reading_writing, math`);
      }

      const moduleEnum = lookup(apiModuleToDb, modData.module);
      if (!moduleEnum) {
        throw badRequest(`Invalid module '${modData.module}'. Use: module_1, module_2`);
      }

      const difficulty = lookup(apiDifficultyToDb, modData.difficulty) ?? "STANDARD";

      const modKey = JSON.stringify([section, moduleEnum, difficulty]);
      if (seenModuleKeys.has(modKey)) continue;
      seenModuleKeys.add(modKey);

      const [module] = await tx
        .insert(test_modules)
        .values({
          test_id: test!.id,
          section,
          module: moduleEnum,
          difficulty,
          time_limit_minutes: modData.time_limit_minutes,
          // The ORIGINAL index, not the number of modules written so far: a skipped duplicate
          // leaves a hole in `order_index`, and that is what the old importer does.
          order_index: modIdx,
          explanation_video_url: null,
          created_at: now,
          updated_at: now,
        })
        .returning();
      totalModules += 1;

      // Passages repeat once per question that shares them, so they are deduplicated within
      // the module on the first hundred characters — enough to tell two passages apart, short
      // enough that a model's trailing-whitespace wobble does not create a second copy. Each
      // entry remembers the unplaced tables and figures its row was written with, for the
      // questions after.
      const passageCache = new Map<string, { id: number; tables: ReadonlySet<string> }>();

      for (const qData of modData.questions) {
        let passageId: number | null = null;
        const { tables } = qData;
        const figures = drawFigures(qData.figures);
        const images = qData.images.map(photoTag);
        // Tables and figures no marker places go with the passage when there is one — in Reading
        // & Writing a table or a graph is part of the text being read — and after the stem
        // otherwise. A shared passage is written once, so one only a later question brought goes
        // after that stem.
        const leftover = [...unplacedTables(qData), ...unplacedFigures(qData, figures), ...unplacedImages(qData, images)];
        let stemTables = leftover;
        const hasPassage = !!qData.passage && qData.passage.trim().length > 0;

        if (hasPassage) {
          const key = qData.passage!.slice(0, 100);
          const cached = passageCache.get(key);
          if (cached !== undefined) {
            passageId = cached.id;
            stemTables = leftover.filter((html) => !cached.tables.has(html));
          } else {
            const [passage] = await tx
              .insert(passages)
              .values({
                // Rendered as plain text by every client, so it is stored as plain text.
                title: qData.passage_title,
                content: convertBlock(qData.passage!, tables, figures, images) + leftover.join(""),
                created_at: now,
                updated_at: now,
              })
              .returning();
            passageId = passage!.id;
            passageCache.set(key, { id: passageId, tables: new Set(leftover) });
            stemTables = [];
          }
        }

        // The quality gate reads the API spelling of the type, so the fallback is resolved
        // here rather than after the database name has been taken.
        const qtypeApi = lookup(apiQuestionTypeToDb, qData.question_type)
          ? (qData.question_type as keyof typeof apiQuestionTypeToDb)
          : "multiple_choice";
        const qtype = apiQuestionTypeToDb[qtypeApi];
        const qdiff = lookup(apiQuestionDifficultyToDb, qData.difficulty) ?? "MEDIUM";
        const domain = qData.domain ? (lookup(apiDomainToDb, qData.domain) ?? null) : null;

        // A missing answer key is not a reason to lose the question — it becomes an empty
        // list, which the Test Builder shows as "no correct answer set".
        const rawAnswer = qData.correct_answer;
        const correct =
          rawAnswer === null || rawAnswer === undefined
            ? []
            : typeof rawAnswer === "string"
              ? [rawAnswer]
              : [...rawAnswer];

        // `if q_data.options:` — an empty list is as good as absent, and both leave the column
        // NULL, which the quality gate below then reads as "nothing to choose between".
        const options =
          qData.options && qData.options.length > 0
            ? qData.options.map((opt) => optionRow(opt, tables, figures, images))
            : null;

        let qText = convertBlock(qData.question_text, tables, figures, images) + stemTables.join("");
        if (qData.image_note) qText = `<p>${note(qData.image_note)}</p>` + qText;

        // The separate image column, which only an exported test fills; a bad address says so
        // above the stem rather than vanishing.
        let questionImage: string | null = null;
        if (qData.question_image_url && qData.question_image_url.trim()) {
          const photo = checkPhotoUrl(qData.question_image_url);
          if ("error" in photo) qText = figureHtml(photo, 0, "block", "IMAGE") + qText;
          else questionImage = photo.url;
        }

        if (isQuestionUnusable(qText, questionImage, options, qtypeApi)) {
          skipped.push(
            `Module ${modIdx + 1} question ${qData.question_number}: skipped — ` +
              "no text/image, or too few options; would render blank for students",
          );
          continue;
        }

        await tx.insert(questions).values({
          module_id: module!.id,
          question_number: qData.question_number,
          question_type: qtype,
          question_text: qText,
          passage_id: passageId,
          options,
          correct_answer: correct,
          difficulty: qdiff,
          domain,
          skill_tags: qData.skill_tags,
          explanation: qData.explanation ? convertBlock(qData.explanation, tables, figures, images) : qData.explanation,
          question_image_url: questionImage,
          question_image_alt: questionImage ? qData.question_image_alt || null : null,
          // Model defaults for the columns the importer never names.
          explanation_image_url: null,
          explanation_video_url: null,
          explanation_video_start_seconds: null,
          answer_constraints: null,
          table_data: null,
          times_answered: 0,
          times_correct: 0,
          is_official: false,
          created_at: now,
          updated_at: now,
        });
        totalQuestions += 1;
      }
    }

    let message = `Created ${totalQuestions} questions across ${totalModules} modules. Open Test Builder to review and publish.`;
    if (skipped.length > 0) {
      message += ` ${skipped.length} question(s) were skipped as blank — see 'skipped' for details.`;
    }

    return {
      test_id: test!.id,
      title: test!.title,
      modules_created: totalModules,
      questions_created: totalQuestions,
      skipped,
      status: "draft",
      message,
    };
  });
}

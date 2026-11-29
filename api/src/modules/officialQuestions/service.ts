/**
 * Port of backend/app/api/v1/endpoints/official_questions.py — the official-question importer.
 *
 * Official College Board questions are not part of any exam: they are a bank the drill and
 * question-search screens read from. They still need a `module_id`, because that column is NOT
 * NULL, so they live in one hidden container test called `__official_sat_questions__` that is
 * never published and has one module per section. The container is created the first time an
 * import needs it and reused forever after.
 *
 * The forgiving/strict split is the opposite way round from the Test-Builder importer. There,
 * a bad `section` is a 400 and the whole document is refused. Here a bad `section`, a bad
 * `domain` or an empty stem costs that one question and nothing else: the batch is two hundred
 * questions an AI transcribed, and losing all of them over one typo is the worse failure.
 * Only an entirely empty batch is refused outright, and that is a 422.
 */
import type {
  OfficialImportRequest,
  OfficialImportResponse,
  OfficialStats,
} from "@sat/contracts";
import { and, count, eq, max } from "drizzle-orm";
import { db, schema } from "../../db/client";
import {
  apiDomainToDb,
  apiQuestionDifficultyToDb,
  apiQuestionTypeToDb,
  apiSectionToDb,
  dbSectionToApi,
} from "../../lib/enums";
import { ApiError } from "../../lib/errors";

const { questions, test_modules, tests } = schema;

/** The Postgres label, not the API spelling: `READING_WRITING`, not `reading_writing`. */
type DbSection = keyof typeof dbSectionToApi;

/** `_OFFICIAL_TEST_TITLE` — internal, and never shown to a student because the test is a draft. */
export const OFFICIAL_TEST_TITLE = "__official_sat_questions__";

const nowIso = () => new Date().toISOString();

/**
 * `dict.get(key)` / `Enum(value)` — both answer "no such member" for anything that is not one,
 * including `"constructor"`. A bare `map[key]` would answer that one with something off Object's
 * prototype and write it to the database as a section.
 */
function lookup<T extends Record<string, string>>(map: T, key: string): T[keyof T] | undefined {
  return Object.prototype.hasOwnProperty.call(map, key) ? (map[key] as T[keyof T]) : undefined;
}

/** `raw.lower().strip()` — Python lowercases first, but neither order can change the result. */
const norm = (raw: string) => raw.toLowerCase().trim();

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * `_get_or_create_official_module` — the hidden test, then the module for this section inside
 * it. Both are looked up before being created, so a second import appends to the same rows.
 */
async function getOrCreateOfficialModule(tx: Tx, section: DbSection): Promise<{ id: number }> {
  const now = nowIso();

  let [test] = await tx.select().from(tests).where(eq(tests.title, OFFICIAL_TEST_TITLE)).limit(1);
  if (!test) {
    [test] = await tx
      .insert(tests)
      .values({
        title: OFFICIAL_TEST_TITLE,
        test_type: "FULL_TEST",
        is_published: false,
        is_premium: false,
        // Model defaults for the columns this handler never names.
        description: null,
        section: null,
        time_limit_minutes: null,
        order_index: 0,
        is_mock: false,
        mock_code: null,
        mock_status: "draft",
        in_mock_course: false,
        is_hero_test: false,
        created_at: now,
        updated_at: now,
      })
      .returning();
  }

  let [module] = await tx
    .select()
    .from(test_modules)
    .where(and(eq(test_modules.test_id, test!.id), eq(test_modules.section, section)))
    .limit(1);
  if (!module) {
    [module] = await tx
      .insert(test_modules)
      .values({
        test_id: test!.id,
        section,
        module: "MODULE_1",
        difficulty: "STANDARD",
        // A container, not an exam: no time limit, and nothing to order it against.
        time_limit_minutes: 0,
        order_index: 0,
        explanation_video_url: null,
        created_at: now,
        updated_at: now,
      })
      .returning();
  }

  return module!;
}

export async function importOfficialQuestions(
  payload: OfficialImportRequest,
): Promise<OfficialImportResponse> {
  if (payload.questions.length === 0) {
    throw new ApiError(422, "No questions provided.");
  }

  // `get_db` rolls back on any exception and the handler commits at the end, so the batch is
  // one transaction: the container test a question created is only real if the whole call is.
  return db.transaction(async (tx) => {
    const now = nowIso();
    const modules = new Map<DbSection, { id: number }>();
    let imported = 0;
    let skipped = 0;
    const errors: string[] = [];

    for (const [i, q] of payload.questions.entries()) {
      const label = `Question ${i + 1}`;

      const section = lookup(apiSectionToDb, norm(q.section));
      if (!section) {
        errors.push(
          `${label}: unknown section '${q.section}' — use 'reading_writing' or 'math'`,
        );
        skipped += 1;
        continue;
      }

      const domain = lookup(apiDomainToDb, norm(q.domain));
      if (!domain) {
        errors.push(`${label}: unknown domain '${q.domain}'`);
        skipped += 1;
        continue;
      }

      if (!q.question_text || !q.question_text.trim()) {
        errors.push(`${label}: question_text is empty`);
        skipped += 1;
        continue;
      }

      let module = modules.get(section);
      if (!module) {
        module = await getOrCreateOfficialModule(tx, section);
        modules.set(section, module);
      }

      // Append after whatever is already in this module — including the rows an earlier batch
      // wrote, which is why the number is read again for every question rather than counted.
      const [top] = await tx
        .select({ n: max(questions.question_number) })
        .from(questions)
        .where(eq(questions.module_id, module.id));
      const maxNum = top?.n ?? 0;

      await tx.insert(questions).values({
        module_id: module.id,
        question_number: maxNum + 1,
        question_text: q.question_text.trim(),
        // Unknown difficulty and question type fall back silently; unknown section and domain
        // do not. The difference is that there is no wrong answer for "how hard is this".
        question_type: lookup(apiQuestionTypeToDb, norm(q.question_type)) ?? "MULTIPLE_CHOICE",
        options: q.options,
        correct_answer: q.correct_answer,
        explanation: q.explanation,
        domain,
        difficulty: lookup(apiQuestionDifficultyToDb, norm(q.difficulty)) ?? "MEDIUM",
        // `q.skill_tags or []` — the field already defaults to an empty list, so the guard in
        // the Python is for a caller that sent `null` past the annotation. Nothing can here.
        skill_tags: q.skill_tags,
        question_image_url: q.question_image_url,
        is_official: true,
        // Model defaults for the columns this handler never names.
        question_image_alt: null,
        passage_id: null,
        explanation_image_url: null,
        explanation_video_url: null,
        explanation_video_start_seconds: null,
        answer_constraints: null,
        table_data: null,
        times_answered: 0,
        times_correct: 0,
        created_at: now,
        updated_at: now,
      });
      imported += 1;
    }

    return { imported, skipped, errors };
  });
}

/**
 * `get_official_stats` — three numbers over the whole question table, not just the bank. Two
 * counts rather than one `FILTER`, because that is two statements in the Python and a single
 * combined count would answer differently if a row landed between them.
 */
export async function officialStats(): Promise<OfficialStats> {
  const [all] = await db.select({ n: count() }).from(questions);
  const [off] = await db
    .select({ n: count() })
    .from(questions)
    .where(eq(questions.is_official, true));
  const total = all?.n ?? 0;
  const official = off?.n ?? 0;
  return { total, platform: total - official, official };
}

/**
 * Port of backend/app/api/v1/endpoints/math_vocab.py — the math vocabulary units and their
 * gated 20-question quiz.
 *
 * Python behaviours reproduced deliberately, rather than "fixed":
 *   - `best_score` is `max((score_correct * 100) / score_total)` over *integer* columns, so
 *     Postgres truncates it. 3/4 is 75, but 5/8 is 62, not 62.5 or 63.
 *   - The unlock chain walks the ordered units once: the first is always unlocked, and every
 *     later one is unlocked iff the unit *before it* has a best score of at least 70. A gap in
 *     the middle therefore locks everything after it, however well the later units went.
 *   - `max_idx = result.scalar() or 0` in create_unit. `or 0` only ever rewrites None and 0,
 *     both of which already mean "start from 0", so `?? 0` here is the same function.
 *   - Words come back in `order_index` order with no `id` tie-break — the relationship's
 *     `order_by` — so words sharing an index arrive in whatever order Postgres picks.
 *   - `percentage` is Python's `round()`, which rounds halves to even: `pyRound`, not
 *     `Math.round`.
 *   - A question the student never answered still counts as wrong in the review, and its
 *     `your_answer` is null.
 *   - The 403 message contains a real "greater than or equal" sign, not `>=`.
 *   - submit() and review() never check that the attempt was already completed, so an attempt
 *     can be re-submitted as often as a client likes, each time overwriting the score.
 */
import { Hono } from "hono";
import { and, asc, eq, gt, inArray, sql } from "drizzle-orm";
import {
  MathVocabQuizAnswer,
  MathVocabUnitCreate,
  MathVocabUnitUpdate,
  MathVocabWordImport,
  type AdminMathVocabUnit,
  type MathVocabQuizQuestion,
  type MathVocabQuizStart,
  type MathVocabReview,
  type MathVocabSubmitResult,
  type MathVocabUnitRow,
  type MathVocabUnitSummary,
  type MathVocabUnitWithWords,
  type MathVocabWordResponse,
  type MathVocabWrongAnswer,
  type WordImportResult,
} from "@sat/contracts";
import { db, schema } from "../../db/client";
import { badRequest, forbidden, notFound } from "../../lib/errors";
import { pyRound } from "../../lib/scoring";
import { pathInt, validate } from "../../lib/validation";
import { activeUser, adminUser, type AuthEnv } from "../../middleware/auth";

const { math_vocab_attempts, math_vocab_units, math_vocab_words } = schema;

const QUIZ_SIZE = 20;
const PASS_PCT = 70;

type DbWord = typeof math_vocab_words.$inferSelect;

function toWord(w: DbWord): MathVocabWordResponse {
  return {
    id: w.id,
    word: w.word,
    definition: w.definition,
    example_sentence: w.example_sentence,
    part_of_speech: w.part_of_speech,
  };
}

/** `random.sample(pool, k)` — k distinct items, in a random order. */
function sample<T>(pool: readonly T[], k: number): T[] {
  const copy = [...pool];
  for (let i = 0; i < k; i++) {
    const j = i + Math.floor(Math.random() * (copy.length - i));
    [copy[i], copy[j]] = [copy[j]!, copy[i]!];
  }
  return copy.slice(0, k);
}

/** `random.shuffle(xs)` — in place, Fisher-Yates. */
function shuffle<T>(xs: T[]): T[] {
  for (let i = xs.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [xs[i], xs[j]] = [xs[j]!, xs[i]!];
  }
  return xs;
}

/** The units, in the order every list endpoint uses. */
function orderedUnits() {
  return db
    .select()
    .from(math_vocab_units)
    .orderBy(asc(math_vocab_units.order_index), asc(math_vocab_units.id));
}

async function loadWords(unitId: number): Promise<DbWord[]> {
  return db
    .select()
    .from(math_vocab_words)
    .where(eq(math_vocab_words.unit_id, unitId))
    .orderBy(asc(math_vocab_words.order_index));
}

async function wordsByIds(ids: number[]): Promise<Map<number, DbWord>> {
  if (ids.length === 0) return new Map();
  const rows = await db
    .select()
    .from(math_vocab_words)
    .where(inArray(math_vocab_words.id, ids));
  return new Map(rows.map((w) => [w.id, w]));
}

/** `question_ids_used` is jsonb; anything that is not a list of numbers is treated as empty. */
function questionIds(raw: unknown): number[] {
  return Array.isArray(raw)
    ? raw.filter((v): v is number => typeof v === "number")
    : [];
}

function storedAnswers(raw: unknown): Record<string, string> {
  return raw && typeof raw === "object" && !Array.isArray(raw)
    ? (raw as Record<string, string>)
    : {};
}

export const mathVocabRoutes = new Hono<AuthEnv>()

  // ─── Admin ────────────────────────────────────────────────────────────────────────────────
  // Registered first only for readability; Hono prefers the literal `/admin` segment over the
  // `/units/:unit_id` pattern either way.

  .post(
    "/admin/units",
    adminUser,
    validate("json", MathVocabUnitCreate),
    async (c) => {
      const { title } = c.req.valid("json");
      const [row] = await db
        .select({ max: sql<number | null>`max(${math_vocab_units.order_index})` })
        .from(math_vocab_units);
      const maxIdx = row?.max ?? 0;

      const [unit] = await db
        .insert(math_vocab_units)
        .values({ title, order_index: maxIdx + 1 })
        .returning();

      const body: MathVocabUnitSummary = {
        id: unit!.id,
        title: unit!.title,
        order_index: unit!.order_index,
      };
      return c.json(body, 201);
    },
  )

  .get("/admin/units", adminUser, async (c) => {
    const units = await orderedUnits();
    const words = units.length
      ? await db
          .select()
          .from(math_vocab_words)
          .where(
            inArray(
              math_vocab_words.unit_id,
              units.map((u) => u.id),
            ),
          )
          .orderBy(asc(math_vocab_words.order_index))
      : [];

    const byUnit = new Map<number, DbWord[]>();
    for (const w of words) {
      const list = byUnit.get(w.unit_id);
      if (list) list.push(w);
      else byUnit.set(w.unit_id, [w]);
    }

    const body: AdminMathVocabUnit[] = units.map((u) => {
      const own = byUnit.get(u.id) ?? [];
      return {
        id: u.id,
        title: u.title,
        order_index: u.order_index,
        word_count: own.length,
        words: own.map(toWord),
      };
    });
    return c.json(body);
  })

  .patch(
    "/admin/units/:unit_id",
    adminUser,
    validate("json", MathVocabUnitUpdate),
    async (c) => {
      const unitId = pathInt(c, "unit_id");
      const data = c.req.valid("json");
      const unit = await db.query.math_vocab_units.findFirst({
        where: eq(math_vocab_units.id, unitId),
      });
      if (!unit) throw notFound("Unit not found");

      // `if data.title is not None` — an explicit null leaves the column alone.
      const [updated] = await db
        .update(math_vocab_units)
        .set({
          ...(data.title != null ? { title: data.title } : {}),
          ...(data.order_index != null ? { order_index: data.order_index } : {}),
          updated_at: new Date().toISOString(),
        })
        .where(eq(math_vocab_units.id, unitId))
        .returning();

      const body: MathVocabUnitSummary = {
        id: updated!.id,
        title: updated!.title,
        order_index: updated!.order_index,
      };
      return c.json(body);
    },
  )

  .delete("/admin/units/:unit_id", adminUser, async (c) => {
    const unitId = pathInt(c, "unit_id");
    const unit = await db.query.math_vocab_units.findFirst({
      where: eq(math_vocab_units.id, unitId),
    });
    if (!unit) throw notFound("Unit not found");
    // cascade="all, delete-orphan" on the ORM side, ON DELETE CASCADE on both FKs — words and
    // attempts go with the unit either way.
    await db.delete(math_vocab_units).where(eq(math_vocab_units.id, unitId));
    return c.body(null, 204, { "content-type": "application/json" }); // FastAPI sends it on 204 too
  })

  .post(
    "/admin/units/:unit_id/words",
    adminUser,
    validate("json", MathVocabWordImport),
    async (c) => {
      const unitId = pathInt(c, "unit_id");
      const words = c.req.valid("json");
      const unit = await db.query.math_vocab_units.findFirst({
        where: eq(math_vocab_units.id, unitId),
      });
      if (!unit) throw notFound("Unit not found");

      await db.transaction(async (tx) => {
        // An import always replaces the unit's whole word list.
        await tx
          .delete(math_vocab_words)
          .where(eq(math_vocab_words.unit_id, unitId));
        if (words.length) {
          await tx.insert(math_vocab_words).values(
            words.map((w, idx) => ({
              unit_id: unitId,
              word: w.word,
              definition: w.definition,
              example_sentence: w.example_sentence ?? null,
              part_of_speech: w.part_of_speech ?? null,
              order_index: idx,
            })),
          );
        }
      });

      const body: WordImportResult = {
        status: "imported",
        count: words.length,
      };
      return c.json(body, 201);
    },
  )

  // ─── Student ──────────────────────────────────────────────────────────────────────────────

  .get("/units", activeUser, async (c) => {
    const user = c.get("user");
    const units = await orderedUnits();

    // `select(id, count(words.id)) ... isouter=True group_by(id)` — an empty unit counts 0.
    const counts = await db
      .select({
        unit_id: math_vocab_units.id,
        n: sql<number>`count(${math_vocab_words.id})::int`,
      })
      .from(math_vocab_units)
      .leftJoin(
        math_vocab_words,
        eq(math_vocab_words.unit_id, math_vocab_units.id),
      )
      .groupBy(math_vocab_units.id);
    const wordCounts = new Map(counts.map((r) => [r.unit_id, r.n]));

    // One grouped query in place of the Python's per-unit `_best_score`; same integer division,
    // same `score_total > 0` filter, same null when the student has no attempt on a unit.
    const bests = await db
      .select({
        unit_id: math_vocab_attempts.unit_id,
        best: sql<number | null>`max((${math_vocab_attempts.score_correct} * 100) / ${math_vocab_attempts.score_total})`,
      })
      .from(math_vocab_attempts)
      .where(
        and(
          eq(math_vocab_attempts.user_id, user.id),
          gt(math_vocab_attempts.score_total, 0),
        ),
      )
      .groupBy(math_vocab_attempts.unit_id);
    const bestScores = new Map(bests.map((r) => [r.unit_id, r.best]));

    const out: MathVocabUnitRow[] = [];
    let prevPassed = true; // the first unit is always unlocked
    for (const unit of units) {
      const best = bestScores.get(unit.id) ?? null;
      out.push({
        id: unit.id,
        title: unit.title,
        order_index: unit.order_index,
        word_count: wordCounts.get(unit.id) ?? 0,
        best_score: best,
        is_unlocked: prevPassed,
      });
      prevPassed = best !== null && best >= PASS_PCT;
    }
    return c.json(out);
  })

  .get("/units/:unit_id", activeUser, async (c) => {
    const unitId = pathInt(c, "unit_id");
    const unit = await db.query.math_vocab_units.findFirst({
      where: eq(math_vocab_units.id, unitId),
    });
    if (!unit) throw notFound("Unit not found");

    const body: MathVocabUnitWithWords = {
      id: unit.id,
      title: unit.title,
      order_index: unit.order_index,
      words: (await loadWords(unit.id)).map(toWord),
    };
    return c.json(body);
  })

  .post("/units/:unit_id/quiz", activeUser, async (c) => {
    const unitId = pathInt(c, "unit_id");
    const user = c.get("user");
    const unit = await db.query.math_vocab_units.findFirst({
      where: eq(math_vocab_units.id, unitId),
    });
    if (!unit) throw notFound("Unit not found");

    const pool = await loadWords(unit.id);
    if (pool.length < 4)
      throw badRequest("Unit needs at least 4 words for a quiz");

    const selected = sample(pool, Math.min(QUIZ_SIZE, pool.length));
    const allDefs = pool.map((w) => w.definition);

    const [attempt] = await db
      .insert(math_vocab_attempts)
      .values({
        user_id: user.id,
        unit_id: unitId,
        score_correct: 0,
        score_total: selected.length,
        question_ids_used: selected.map((w) => w.id),
        answers: {},
      })
      .returning({ id: math_vocab_attempts.id });

    const questions: MathVocabQuizQuestion[] = selected.map((word) => {
      // Every *other* definition in the unit, duplicates included — two words that share a
      // definition each supply a distractor for the other.
      const wrong = allDefs.filter((d) => d !== word.definition);
      const opts = [
        ...sample(wrong, Math.min(3, wrong.length)),
        word.definition,
      ];
      return { word_id: word.id, word: word.word, options: shuffle(opts) };
    });

    const body: MathVocabQuizStart = { attempt_id: attempt!.id, questions };
    return c.json(body);
  })

  .post(
    "/units/:unit_id/quiz/:attempt_id/submit",
    activeUser,
    validate("json", MathVocabQuizAnswer),
    async (c) => {
      const unitId = pathInt(c, "unit_id");
      const attemptId = pathInt(c, "attempt_id");
      const user = c.get("user");
      const { answers } = c.req.valid("json");

      const attempt = await db.query.math_vocab_attempts.findFirst({
        where: and(
          eq(math_vocab_attempts.id, attemptId),
          eq(math_vocab_attempts.user_id, user.id),
          eq(math_vocab_attempts.unit_id, unitId),
        ),
      });
      if (!attempt) throw notFound("Attempt not found");

      const wordIds = questionIds(attempt.question_ids_used);
      const words = await wordsByIds(wordIds);

      let correct = 0;
      for (const wid of wordIds) {
        const chosen = answers.get(wid);
        // `if chosen and …` — an empty answer is falsy in Python too, so it never scores.
        if (chosen && chosen === words.get(wid)?.definition) correct += 1;
      }

      const pct = wordIds.length ? pyRound((correct / wordIds.length) * 100) : 0;

      // `{str(k): v for k, v in data.answers.items()}`. The column is jsonb, which normalises
      // key order on the way in, so there is no insertion order to preserve.
      const stored: Record<string, string> = {};
      for (const [wid, value] of answers) stored[String(wid)] = value;

      await db
        .update(math_vocab_attempts)
        .set({
          score_correct: correct,
          score_total: wordIds.length,
          answers: stored,
          completed_at: new Date().toISOString(),
        })
        .where(eq(math_vocab_attempts.id, attemptId));

      const body: MathVocabSubmitResult = {
        attempt_id: attemptId,
        score_correct: correct,
        score_total: wordIds.length,
        percentage: pct,
        passed: pct >= PASS_PCT,
      };
      return c.json(body);
    },
  )

  .get("/units/:unit_id/quiz/:attempt_id/review", activeUser, async (c) => {
    const unitId = pathInt(c, "unit_id");
    const attemptId = pathInt(c, "attempt_id");
    const user = c.get("user");

    const attempt = await db.query.math_vocab_attempts.findFirst({
      where: and(
        eq(math_vocab_attempts.id, attemptId),
        eq(math_vocab_attempts.user_id, user.id),
        eq(math_vocab_attempts.unit_id, unitId),
      ),
    });
    if (!attempt) throw notFound("Attempt not found");

    const pct = attempt.score_total
      ? pyRound((attempt.score_correct / attempt.score_total) * 100)
      : 0;
    if (pct < PASS_PCT)
      throw forbidden("Review only available after passing (≥70%)");

    const wordIds = questionIds(attempt.question_ids_used);
    const words = await wordsByIds(wordIds);
    const answers = storedAnswers(attempt.answers);

    const wrong: MathVocabWrongAnswer[] = [];
    for (const wid of wordIds) {
      const word = words.get(wid);
      if (!word) continue; // a word deleted since the quiz simply drops out of the review
      const chosen = answers[String(wid)];
      if (chosen !== word.definition) {
        wrong.push({
          word_id: wid,
          word: word.word,
          your_answer: chosen ?? null,
          correct_answer: word.definition,
          example_sentence: word.example_sentence,
        });
      }
    }

    const body: MathVocabReview = {
      attempt_id: attemptId,
      score_correct: attempt.score_correct,
      score_total: attempt.score_total,
      percentage: pct,
      wrong_answers: wrong,
    };
    return c.json(body);
  });

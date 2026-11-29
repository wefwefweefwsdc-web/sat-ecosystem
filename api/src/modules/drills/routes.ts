/**
 * Port of backend/app/api/v1/endpoints/drills.py.
 *
 * Seven routes, all for the signed-in student: build a drill, fetch today's, submit one,
 * build one from the student's weakest domains, and three read-only catalogues (domains with
 * counts, past attempts, the skill-tag tree the drill picker is built from).
 */
import { Hono } from "hono";
import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import {
  DrillConfig,
  DrillHistoryQuery,
  DrillSubmitRequest,
  SkillListQuery,
  WeakAreaDrillQuery,
  type DailyDrillResponse,
  type DrillAttemptSummary,
  type DrillDomainBreakdown,
  type DrillHistoryResponse,
  type DrillQuestionResult,
  type DrillResult,
} from "@sat/contracts";
import { db, schema, sql as rawSql } from "../../db/client";
import { dbDomainToApi, dbQuestionDifficultyToApi, dbQuestionTypeToApi } from "../../lib/enums";
import { ApiError, badRequest } from "../../lib/errors";
import { round1 } from "../../lib/numbers";
import { validate } from "../../lib/validation";
import { activeUser, type AuthEnv } from "../../middleware/auth";
import { updateStudentAnalytics } from "../analytics/service";
import { passagesByIds } from "../attempts/service";
import { andServableQ, servableSql } from "../questions/serving";
import { pyIsoformat } from "../../lib/serialize";
import {
  buildDrill,
  isDrillCorrect,
  listOfDicts,
  listOfStrings,
  toPassageView,
  updateDailyStreak,
  utcMidnightIso,
  verifySession,
} from "./service";

const { drill_attempts, questions, student_analytics, users } = schema;
const nowIso = () => new Date().toISOString();

/** The four reading-writing domains and the four math ones, in the Python's order. */
const RW_DOMAINS = [
  "craft_and_structure",
  "information_and_ideas",
  "standard_english_conventions",
  "expression_of_ideas",
] as const;
const MATH_DOMAINS = [
  "algebra",
  "advanced_math",
  "problem_solving_data_analysis",
  "geometry_trigonometry",
] as const;

/** Which section each domain belongs to — static, mirrors the SAT's own structure. */
const DOMAIN_SECTION: Record<string, string> = {
  ...Object.fromEntries(RW_DOMAINS.map((d) => [d, "reading_writing"])),
  ...Object.fromEntries(MATH_DOMAINS.map((d) => [d, "math"])),
};

/** A drill built with everything left at its default except the fields named. */
const configOf = (fields: Partial<DrillConfig>): DrillConfig => ({
  section: null,
  domains: null,
  skill_tags: null,
  difficulty: null,
  difficulties: null,
  question_count: 10,
  source: null,
  ...fields,
});

/**
 * The bank a drill draws from: "all" is both, "official" is the official bank, and anything
 * else — including no `source` at all — is the platform's own questions.
 *
 * buildFilters reads a null `source` as both banks, but the mobile builds already in the
 * stores send none, and the official bank is for the website only. So the default is decided
 * here, failing closed, and the website asks for both by name.
 */
function drillSource(source: string | null | undefined): string | null {
  if (source === "all") return null;
  if (source === "official") return "official";
  return "platform";
}

async function streakOf(userId: number): Promise<number> {
  const row = await db.query.student_analytics.findFirst({
    where: eq(student_analytics.user_id, userId),
  });
  return row ? row.current_streak_days : 0;
}

export const drillsRoutes = new Hono<AuthEnv>()

  /** Build a practice drill from the filters the student picked, from the bank drillSource names. */
  .post("/create", activeUser, validate("json", DrillConfig), async (c) => {
    const config = c.req.valid("json");
    return c.json(
      await buildDrill(c.get("user").id, { ...config, source: drillSource(config.source) }),
    );
  })

  /**
   * Today's daily drill, or `done: true` if it is already behind them.
   *
   * A daily drill is just a fifteen-question drill whose attempt row is tagged `daily`, which
   * is also how "already done today" is answered: one row for this user since midnight UTC.
   * When the bank cannot fill it the route still answers 200 with an empty question list
   * rather than the 404 /create would raise — the dashboard shows this card unconditionally,
   * and an error there would break the page over an empty question bank.
   *
   * `?source=` picks the bank the way /create's `source` does (drillSource). The validator
   * runs after activeUser so a signed-out request is still a 401, not a 422.
   */
  .get("/daily", activeUser, validate("query", SkillListQuery), async (c) => {
    const user = c.get("user");
    const { source } = c.req.valid("query");

    const existing = await db
      .select({ id: drill_attempts.id })
      .from(drill_attempts)
      .where(
        and(
          eq(drill_attempts.user_id, user.id),
          eq(drill_attempts.section, "daily"),
          gte(drill_attempts.completed_at, utcMidnightIso()),
        ),
      )
      .limit(1);

    const streak = await streakOf(user.id);
    if (existing.length > 0) {
      const body: DailyDrillResponse = {
        done: true,
        streak,
        drill_id: null,
        session_token: null,
        questions: null,
      };
      return c.json(body);
    }

    try {
      const session = await buildDrill(
        user.id,
        configOf({ question_count: 15, source: drillSource(source) }),
      );
      const body: DailyDrillResponse = {
        done: false,
        streak,
        drill_id: session.drill_id,
        session_token: session.session_token,
        questions: session.questions,
      };
      return c.json(body);
    } catch (error) {
      // `except HTTPException` — only the deliberate 400/404, never a genuine crash.
      if (!(error instanceof ApiError)) throw error;
      const body: DailyDrillResponse = {
        done: false,
        streak,
        drill_id: null,
        session_token: null,
        questions: [],
      };
      return c.json(body);
    }
  })

  /**
   * Score a drill.
   *
   * The answer key comes back only when the submission carries the token /drills/create
   * issued for exactly these question ids; without it the route still scores and still
   * records the attempt, it just refuses to say what the right answers were.
   */
  .post("/submit", activeUser, validate("json", DrillSubmitRequest), async (c) => {
    const user = c.get("user");
    const data = c.req.valid("json");
    const questionIds = data.answers.map((a) => a.question_id);

    if (questionIds.length === 0) throw badRequest("No answers provided");
    if (questionIds.length > 50) throw badRequest("Drill submissions cannot exceed 50 questions");
    if (new Set(questionIds).size !== questionIds.length) {
      throw badRequest("Duplicate question IDs are not allowed");
    }

    const sessionValid =
      data.session_token !== null && verifySession(data.session_token, user.id, questionIds);

    const rows = await db.select().from(questions).where(inArray(questions.id, questionIds));
    const byId = new Map(rows.map((q) => [q.id, q]));
    const passageMap = await passagesByIds([
      ...new Set(rows.map((q) => q.passage_id).filter((id): id is number => id !== null)),
    ]);

    let correctCount = 0;
    const domainStats = new Map<string, { correct: number; total: number }>();
    const questionResults: DrillQuestionResult[] = [];
    const counted: { id: number; correct: boolean }[] = [];

    // `enumerate(data.answers, 1)` runs over every answer, but an id that matches no question
    // is skipped *after* the counter has moved on — so a submission naming a deleted question
    // comes back numbered 1, 3, 4. Faithfully reproduced: clients key off the id, not this.
    data.answers.forEach((answer, index) => {
      const question = byId.get(answer.question_id);
      if (!question) return;

      const isCorrect = answer.answer ? isDrillCorrect(answer.answer, question.correct_answer) : false;
      if (isCorrect) correctCount += 1;
      counted.push({ id: question.id, correct: isCorrect });

      if (question.domain) {
        const key = dbDomainToApi[question.domain as keyof typeof dbDomainToApi];
        const stat = domainStats.get(key) ?? { correct: 0, total: 0 };
        stat.total += 1;
        if (isCorrect) stat.correct += 1;
        domainStats.set(key, stat);
      }

      const passage = question.passage_id ? (passageMap.get(question.passage_id) ?? null) : null;
      questionResults.push({
        id: question.id,
        question_number: index + 1,
        question_text: question.question_text,
        question_type: dbQuestionTypeToApi[question.question_type as keyof typeof dbQuestionTypeToApi],
        question_image_url: question.question_image_url,
        options: listOfDicts(question.options),
        correct_answer: sessionValid ? listOfStrings(question.correct_answer) : [],
        explanation: sessionValid ? question.explanation : null,
        user_answer: answer.answer,
        is_correct: isCorrect,
        domain: question.domain ? dbDomainToApi[question.domain as keyof typeof dbDomainToApi] : null,
        difficulty: question.difficulty
          ? dbQuestionDifficultyToApi[question.difficulty as keyof typeof dbQuestionDifficultyToApi]
          : null,
        passage: passage ? toPassageView(passage) : null,
      });
    });

    const domainBreakdown: DrillDomainBreakdown[] = [...domainStats].map(([domain, s]) => ({
      domain,
      correct: s.correct,
      total: s.total,
      accuracy: round1((s.correct / s.total) * 100),
    }));

    const total = questionResults.length;
    const accuracy = total > 0 ? (correctCount / total) * 100 : 0;

    // One transaction for everything the submission changes, so a drill either counts in full
    // or not at all. The analytics recalculation deliberately runs after it commits: it reads
    // the attempt row this drill just wrote.
    const streak = await db.transaction(async (tx) => {
      const now = nowIso();

      for (const a of counted) {
        await tx
          .update(questions)
          .set({
            times_answered: sql`${questions.times_answered} + 1`,
            times_correct: a.correct ? sql`${questions.times_correct} + 1` : questions.times_correct,
            updated_at: now,
          })
          .where(eq(questions.id, a.id));
      }

      await tx.insert(drill_attempts).values({
        user_id: user.id,
        total_questions: total,
        correct_count: correctCount,
        accuracy: round1(accuracy),
        domain_breakdown: domainBreakdown,
        section: data.is_daily ? "daily" : null,
        completed_at: now,
        created_at: now,
        updated_at: now,
      });

      let value: number | null = null;
      if (data.is_daily) {
        try {
          value = await updateDailyStreak(tx, user.id);
        } catch (error) {
          console.error("daily streak update failed for user", user.id, error);
        }
      }

      // 2 coins per correct answer, plus 15 for showing up to the daily drill. A level is
      // every hundred points, capped at 50.
      const pointsEarned = correctCount * 2 + (data.is_daily ? 15 : 0);
      try {
        const points = user.total_points + pointsEarned;
        await tx
          .update(users)
          .set({ total_points: points, level: Math.min(50, Math.floor(points / 100) + 1), updated_at: now })
          .where(eq(users.id, user.id));
      } catch (error) {
        console.error("coin award failed for user", user.id, error);
      }

      return value;
    });

    try {
      await updateStudentAnalytics(user.id);
    } catch (error) {
      console.error("analytics update failed after drill for user", user.id, error);
    }

    const body: DrillResult = {
      total_questions: total,
      correct_count: correctCount,
      accuracy: round1(accuracy),
      domain_breakdown: domainBreakdown,
      questions: questionResults,
      streak,
    };
    return c.json(body);
  })

  /**
   * A drill aimed at whatever the student is worst at: every domain whose recorded accuracy
   * is under 60%. With no analytics yet — or nothing below the line — the filter is dropped
   * and they get a general mix rather than an error.
   */
  .get("/weak-areas", activeUser, validate("query", WeakAreaDrillQuery), async (c) => {
    const user = c.get("user");
    const { question_count } = c.req.valid("query");

    const row = await db.query.student_analytics.findFirst({
      where: eq(student_analytics.user_id, user.id),
    });
    const weak = weakDomains(row?.domain_performance);

    return c.json(
      await buildDrill(user.id, configOf({ domains: weak.length > 0 ? weak : null, question_count })),
    );
  })

  /** How many questions each domain holds, grouped by section — the drill picker's menu. */
  .get("/domains", activeUser, async (c) => {
    const rows = await db
      .select({ domain: questions.domain, count: sql<number>`count(${questions.id})::int` })
      .from(questions)
      .where(and(sql`${questions.domain} is not null`, servableSql()))
      .groupBy(questions.domain);

    const counts = new Map<string, number>();
    for (const row of rows) {
      if (row.domain) counts.set(dbDomainToApi[row.domain as keyof typeof dbDomainToApi], row.count);
    }
    const group = (domains: readonly string[]) =>
      Object.fromEntries(domains.map((d) => [d, counts.get(d) ?? 0]));

    // Both keys and their order come from the two constant lists, so an empty bank and a full
    // one produce the same shape.
    return c.json({ reading_writing: group(RW_DOMAINS), math: group(MATH_DOMAINS) });
  })

  /** The student's past drills, newest first, with the totals the history page shows. */
  .get("/history", activeUser, validate("query", DrillHistoryQuery), async (c) => {
    const user = c.get("user");
    const { limit } = c.req.valid("query");

    const attempts = await db
      .select()
      .from(drill_attempts)
      .where(eq(drill_attempts.user_id, user.id))
      // Python orders by completed_at alone; two drills finished in the same microsecond
      // would then come back in whatever order Postgres chose. The id breaks the tie so the
      // same history always renders the same way.
      .orderBy(desc(drill_attempts.completed_at), desc(drill_attempts.id))
      .limit(limit);

    const totalQuestions = attempts.reduce((sum, a) => sum + a.total_questions, 0);
    const totalCorrect = attempts.reduce((sum, a) => sum + a.correct_count, 0);

    const domainTotals: Record<string, { correct: number; total: number; accuracy: number }> = {};
    for (const attempt of attempts) {
      for (const entry of breakdownEntries(attempt.domain_breakdown)) {
        // `bd.get("domain", "")` keeps a nameless entry under the empty string rather than
        // dropping it, so a malformed row still shows up in the totals.
        const key = String(entry.domain ?? "");
        const bucket = (domainTotals[key] ??= { correct: 0, total: 0, accuracy: 0 });
        bucket.correct += numeric(entry.correct);
        bucket.total += numeric(entry.total);
      }
    }
    for (const bucket of Object.values(domainTotals)) {
      bucket.accuracy = bucket.total ? round1((bucket.correct / bucket.total) * 100) : 0.0;
    }

    const summaries: DrillAttemptSummary[] = attempts.map((a) => ({
      id: a.id,
      total_questions: a.total_questions,
      correct_count: a.correct_count,
      accuracy: a.accuracy,
      section: a.section,
      difficulty: a.difficulty,
      domain_breakdown: listOfDicts(a.domain_breakdown),
      // Declared `str`, filled with datetime.isoformat() — so this one timestamp ends in
      // +00:00 while every other timestamp in the API ends in Z.
      completed_at: pyIsoformat(a.completed_at),
    }));

    const body: DrillHistoryResponse = {
      attempts: summaries,
      total_drills: attempts.length,
      total_questions: totalQuestions,
      total_correct: totalCorrect,
      overall_accuracy: totalQuestions ? round1((totalCorrect / totalQuestions) * 100) : 0.0,
      best_accuracy: attempts.length > 0 ? Math.max(...attempts.map((a) => a.accuracy)) : null,
      domain_totals: domainTotals,
    };
    return c.json(body);
  })

  /**
   * Every skill tag in the bank, as section → domain → [{tag, count}].
   *
   * Counts are distinct questions, not tag occurrences, so a question tagged twice with the
   * same skill is not counted twice. A domain whose questions carry no tags at all still gets
   * an entry, under a synthetic `__domain__<name>` tag the drill picker knows how to send
   * back — that is how a student can drill a domain the content team has not tagged yet.
   *
   * `by_difficulty` splits each count into easy / medium / hard (`questions.difficulty` is
   * NOT NULL, so the three add up to `count`), so the Question Bank's difficulty chips recount
   * without another request.
   */
  .get("/skills", activeUser, validate("query", SkillListQuery), async (c) => {
    const { source } = c.req.valid("query");
    const sourceClause =
      source === "official"
        ? rawSql`AND q.is_official = TRUE`
        : source === "platform"
          ? rawSql`AND q.is_official = FALSE`
          : rawSql``;

    // Two passes over the bank: questions that have tags, and questions that have none. The
    // ORDER BY is this port's own — GROUP BY has no order of its own, and the tie-break below
    // is a stable sort, so without it equal counts would shuffle between identical requests.
    const tagged = await rawSql<SkillRow[]>`
      SELECT
          LOWER(tm.section::text)   AS sec,
          LOWER(q.domain::text)     AS dom,
          t.tag                     AS tag,
          COUNT(DISTINCT q.id)::int AS cnt,
          COUNT(DISTINCT q.id) FILTER (WHERE q.difficulty = 'EASY')::int   AS easy,
          COUNT(DISTINCT q.id) FILTER (WHERE q.difficulty = 'MEDIUM')::int AS medium,
          COUNT(DISTINCT q.id) FILTER (WHERE q.difficulty = 'HARD')::int   AS hard
      FROM questions q
      JOIN test_modules tm ON q.module_id = tm.id
      CROSS JOIN LATERAL jsonb_array_elements_text(
          CASE WHEN q.skill_tags IS NOT NULL
                    AND jsonb_typeof(q.skill_tags) = 'array'
               THEN q.skill_tags
               ELSE '[]'::jsonb
          END
      ) AS t(tag)
      WHERE q.domain IS NOT NULL
      ${sourceClause}
      ${andServableQ()}
      GROUP BY tm.section, q.domain, t.tag
      ORDER BY 1, 2, 3
    `;

    const untagged = await rawSql<SkillRow[]>`
      SELECT
          LOWER(tm.section::text)                     AS sec,
          LOWER(q.domain::text)                       AS dom,
          CONCAT('__domain__', LOWER(q.domain::text)) AS tag,
          COUNT(DISTINCT q.id)::int                   AS cnt,
          COUNT(DISTINCT q.id) FILTER (WHERE q.difficulty = 'EASY')::int   AS easy,
          COUNT(DISTINCT q.id) FILTER (WHERE q.difficulty = 'MEDIUM')::int AS medium,
          COUNT(DISTINCT q.id) FILTER (WHERE q.difficulty = 'HARD')::int   AS hard
      FROM questions q
      JOIN test_modules tm ON q.module_id = tm.id
      WHERE q.domain IS NOT NULL
        AND (
          q.skill_tags IS NULL
          OR jsonb_typeof(q.skill_tags) != 'array'
          OR q.skill_tags = '[]'::jsonb
        )
      ${sourceClause}
      ${andServableQ()}
      GROUP BY tm.section, q.domain
      ORDER BY 1, 2, 3
    `;

    const tree = new Map<string, Map<string, Map<string, SkillCount>>>();
    for (const row of [...tagged, ...untagged]) {
      if (!row.sec || !row.dom) continue;
      // A reading-writing domain sitting in a math module is bad data, not a real skill —
      // drop it instead of offering the student a drill that cannot be filled.
      if (DOMAIN_SECTION[row.dom] !== row.sec) continue;
      const section = tree.get(row.sec) ?? new Map();
      tree.set(row.sec, section);
      const domain = section.get(row.dom) ?? new Map();
      section.set(row.dom, domain);
      const prev = domain.get(row.tag) ?? { count: 0, easy: 0, medium: 0, hard: 0 };
      domain.set(row.tag, {
        count: prev.count + row.cnt,
        easy: prev.easy + row.easy,
        medium: prev.medium + row.medium,
        hard: prev.hard + row.hard,
      });
    }

    const entry = (tag: string, n: SkillCount): SkillEntry => ({
      tag,
      count: n.count,
      by_difficulty: { easy: n.easy, medium: n.medium, hard: n.hard },
    });
    const output: Record<string, Record<string, SkillEntry[]>> = {};
    for (const [section, domains] of tree) {
      output[section] = {};
      for (const [domain, tags] of domains) {
        const real = [...tags].filter(([tag]) => !tag.startsWith("__domain__"));
        if (real.length > 0) {
          // Stable sort over rows that arrived tag-ascending: biggest first, alphabetical
          // within a tie.
          output[section][domain] = real
            .sort((a, b) => b[1].count - a[1].count)
            .map(([tag, n]) => entry(tag, n));
        } else {
          const synthetic = [...tags];
          const sum = (pick: (n: SkillCount) => number) => synthetic.reduce((s, [, n]) => s + pick(n), 0);
          output[section][domain] = [
            entry(synthetic[0]![0], {
              count: sum((n) => n.count),
              easy: sum((n) => n.easy),
              medium: sum((n) => n.medium),
              hard: sum((n) => n.hard),
            }),
          ];
        }
      }
    }
    return c.json(output);
  });

interface SkillRow {
  sec: string | null;
  dom: string | null;
  tag: string;
  cnt: number;
  easy: number;
  medium: number;
  hard: number;
}

interface SkillCount {
  count: number;
  easy: number;
  medium: number;
  hard: number;
}

/** One entry of GET /drills/skills. */
interface SkillEntry {
  tag: string;
  count: number;
  by_difficulty: { easy: number; medium: number; hard: number };
}

/**
 * `for domain, stats in analytics.domain_performance.items()` — a stored value that is not a
 * mapping raises AttributeError there, which is an unhandled 500, so the same shape of value
 * produces the same plain-text 500 here.
 */
function weakDomains(performance: unknown): string[] {
  if (performance == null) return [];
  if (typeof performance !== "object" || Array.isArray(performance)) {
    throw new TypeError("domain_performance has no attribute 'items'");
  }

  const weak: string[] = [];
  for (const [domain, stats] of Object.entries(performance)) {
    // `isinstance(stats, dict)` — anything else is skipped rather than crashing.
    if (stats === null || typeof stats !== "object" || Array.isArray(stats)) continue;
    const accuracy = "accuracy" in stats ? (stats as { accuracy: unknown }).accuracy : 1.0;
    // Python compares bools numerically but refuses every other non-number.
    const value = typeof accuracy === "boolean" ? Number(accuracy) : accuracy;
    if (typeof value !== "number") {
      throw new TypeError(
        `'<' not supported between instances of '${accuracy === null ? "NoneType" : typeof accuracy}' and 'float'`,
      );
    }
    // Stored as a fraction, not a percentage: 0.60 is 60%.
    if (value < 0.6) weak.push(domain);
  }
  return weak;
}

/** `for bd in (a.domain_breakdown or [])`, with `bd.get(...)` on each entry. */
function breakdownEntries(value: unknown): Record<string, unknown>[] {
  if (value == null || (Array.isArray(value) && value.length === 0)) return [];
  if (!Array.isArray(value)) throw new TypeError("domain_breakdown is not iterable");
  return value.map((entry) => {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
      throw new TypeError("domain_breakdown entry has no attribute 'get'");
    }
    return entry as Record<string, unknown>;
  });
}

/** `total += bd.get("correct", 0)` — a missing key is 0, a non-number is a TypeError. */
function numeric(value: unknown): number {
  if (value === undefined) return 0;
  if (typeof value === "boolean") return Number(value);
  if (typeof value !== "number") {
    throw new TypeError(
      `unsupported operand type(s) for +=: 'int' and '${value === null ? "NoneType" : typeof value}'`,
    );
  }
  return value;
}

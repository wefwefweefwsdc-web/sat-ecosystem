/**
 * Per-question statistics for one topic's homework, and the per-topic summary a teacher picks
 * from. Read-only aggregates over `homework_attempts` and `homework_answers`; nothing here
 * writes.
 *
 * Who counts: students only (an admin or teacher trying the homework is not class data), and
 * completed attempts only. A caller that passes `userIds` limits every figure to those
 * students — a group's active members, in practice. An empty list is a real answer ("this
 * group has nobody"), not "no filter", so it yields zeros rather than the whole school.
 *
 * Every answer row counts, retakes included. An attempt samples at most twenty questions from
 * the pool, so a retake mostly meets different questions; counting only first attempts would
 * leave most of a large pool with no data at all.
 */
import { and, asc, eq, inArray, isNotNull, sql, type SQL } from "drizzle-orm";
import {
  SPR_DISTRIBUTION_LIMIT,
  type GroupHomeworkTopic,
  type HomeworkAnswerCount,
  type HomeworkQuestionStat,
  type HomeworkStatsPassage,
  type HomeworkStatsResponse,
  type HomeworkWrongStudent,
} from "@sat/contracts";
import { db, schema } from "../../db/client";
import { dbDomainToApi, dbQuestionDifficultyToApi, dbQuestionTypeToApi } from "../../lib/enums";
import { notFound } from "../../lib/errors";
import { pyRound1 } from "../../lib/scoring";
import { iso } from "../../lib/serialize";

const { course_topics, courses, homework_answers, homework_attempts, homework_pool, passages, questions, users } =
  schema;

/** The same bar as the next-topic gate in routes.ts: a best attempt at 70% or above. */
export const HOMEWORK_PASS_PCT = 70;

type Opt = Record<string, unknown>;

function attemptPct(correct: number | null, total: number | null): number | null {
  if (!total || total <= 0) return null;
  return ((correct ?? 0) / total) * 100;
}

/**
 * The completed, student-owned attempts on these topics, optionally limited to some students.
 * Returned as a condition so the answer aggregate can use it as a subquery instead of shipping
 * every attempt id back through an `IN (...)` list.
 */
function attemptScope(topicIds: number[], userIds: number[] | null): SQL {
  const conds: SQL[] = [
    inArray(homework_attempts.topic_id, topicIds),
    isNotNull(homework_attempts.completed_at),
    sql`EXISTS (SELECT 1 FROM ${users} WHERE ${users.id} = ${homework_attempts.user_id} AND ${users.role} = 'STUDENT')`,
  ];
  if (userIds) conds.push(inArray(homework_attempts.user_id, userIds));
  return and(...conds)!;
}

/** A group's active members who are students; 404 when the group does not exist. */
export async function groupStudentIds(groupId: number): Promise<number[]> {
  const [group] = await db
    .select({ id: schema.teacher_groups.id })
    .from(schema.teacher_groups)
    .where(eq(schema.teacher_groups.id, groupId))
    .limit(1);
  if (!group) throw notFound("Group not found");
  const rows = await db
    .select({ id: schema.group_enrollments.student_id })
    .from(schema.group_enrollments)
    .where(and(eq(schema.group_enrollments.group_id, groupId), eq(schema.group_enrollments.is_active, true)));
  return [...new Set(rows.map((r) => r.id))];
}

export async function topicHeader(topicId: number) {
  const [row] = await db
    .select({
      topic_id: course_topics.id,
      topic_title: course_topics.title,
      course_id: courses.id,
      course_title: courses.title,
    })
    .from(course_topics)
    .innerJoin(courses, eq(courses.id, course_topics.course_id))
    .where(eq(course_topics.id, topicId))
    .limit(1);
  if (!row) throw notFound("Topic not found");
  return row;
}

/**
 * Per question, the students whose answer the distribution counts as wrong or blank. Graded the
 * same way as the distribution: an answer is right when any row with that answer was marked
 * right, so a name never sits under an answer the bar shows as correct.
 */
async function missedBy(
  scope: SQL,
  byQuestion: Map<number, { answer: string | null; n: number; correct: boolean }[]>,
): Promise<Map<number, HomeworkWrongStudent[]>> {
  const rows = await db
    .select({
      question_id: homework_answers.question_id,
      user_id: homework_attempts.user_id,
      answer: homework_answers.user_answer,
      n: sql<number>`count(*)::int`,
      full_name: users.full_name,
      email: users.email,
    })
    .from(homework_answers)
    .innerJoin(homework_attempts, eq(homework_attempts.id, homework_answers.attempt_id))
    .innerJoin(users, eq(users.id, homework_attempts.user_id))
    .where(
      and(
        scope,
        sql`(${homework_answers.is_correct} IS NOT TRUE OR ${homework_answers.user_answer} IS NULL OR ${homework_answers.user_answer} = '')`,
      ),
    )
    .groupBy(
      homework_answers.question_id,
      homework_attempts.user_id,
      homework_answers.user_answer,
      users.full_name,
      users.email,
    );

  const out = new Map<number, HomeworkWrongStudent[]>();
  for (const r of rows) {
    const blank = r.answer === null || r.answer === "";
    if (!blank && byQuestion.get(r.question_id)?.find((x) => x.answer === r.answer)?.correct) continue;
    const list = out.get(r.question_id) ?? [];
    const name = r.full_name?.trim() || r.email;
    const answer = blank ? null : r.answer;
    const same = list.find((x) => x.user_id === r.user_id && x.answer === answer);
    if (same) same.count += r.n;
    else list.push({ user_id: r.user_id, name, answer, count: r.n });
    out.set(r.question_id, list);
  }
  for (const list of out.values()) {
    list.sort(
      (a, b) =>
        Number(a.answer === null) - Number(b.answer === null) ||
        (a.answer ?? "").localeCompare(b.answer ?? "") ||
        a.name.localeCompare(b.name),
    );
  }
  return out;
}

export async function homeworkQuestionStats(
  topicId: number,
  opts: { userIds: number[] | null; groupId: number | null },
): Promise<HomeworkStatsResponse> {
  const head = await topicHeader(topicId);
  const { userIds, groupId } = opts;

  const pool = await db
    .select({ question_id: homework_pool.question_id })
    .from(homework_pool)
    .where(eq(homework_pool.topic_id, topicId))
    .orderBy(asc(homework_pool.order_index), asc(homework_pool.id));
  const poolPos = new Map<number, number>();
  for (const p of pool) if (!poolPos.has(p.question_id)) poolPos.set(p.question_id, poolPos.size + 1);

  const empty = userIds !== null && userIds.length === 0;
  const scope = attemptScope([topicId], userIds);

  const attempts = empty
    ? []
    : await db
        .select({
          user_id: homework_attempts.user_id,
          score_correct: homework_attempts.score_correct,
          score_total: homework_attempts.score_total,
        })
        .from(homework_attempts)
        .where(scope);

  let pctSum = 0;
  let pctN = 0;
  const best = new Map<number, number>();
  for (const a of attempts) {
    const pct = attemptPct(a.score_correct, a.score_total);
    if (pct === null) {
      if (!best.has(a.user_id)) best.set(a.user_id, 0);
      continue;
    }
    pctSum += pct;
    pctN += 1;
    if (pct > (best.get(a.user_id) ?? -1)) best.set(a.user_id, pct);
  }
  const students = best.size;
  const passedStudents = [...best.values()].filter((p) => p >= HOMEWORK_PASS_PCT).length;

  // One row per (question, answer) — the whole distribution in a single grouped read.
  const counts = empty
    ? []
    : await db
        .select({
          question_id: homework_answers.question_id,
          answer: homework_answers.user_answer,
          n: sql<number>`count(*)::int`,
          correct: sql<boolean>`bool_or(${homework_answers.is_correct})`,
        })
        .from(homework_answers)
        .where(
          inArray(
            homework_answers.attempt_id,
            db.select({ id: homework_attempts.id }).from(homework_attempts).where(scope),
          ),
        )
        .groupBy(homework_answers.question_id, homework_answers.user_answer);

  const byQuestion = new Map<number, { answer: string | null; n: number; correct: boolean }[]>();
  for (const r of counts) {
    const list = byQuestion.get(r.question_id) ?? [];
    list.push({ answer: r.answer, n: r.n, correct: !!r.correct });
    byQuestion.set(r.question_id, list);
  }

  const wrongBy =
    groupId === null ? null : empty ? new Map<number, HomeworkWrongStudent[]>() : await missedBy(scope, byQuestion);

  const qIds = [...new Set([...poolPos.keys(), ...byQuestion.keys()])];
  const qRows = qIds.length
    ? await db
        .select({
          id: questions.id,
          question_text: questions.question_text,
          question_image_url: questions.question_image_url,
          question_type: questions.question_type,
          options: questions.options,
          correct_answer: questions.correct_answer,
          explanation: questions.explanation,
          passage_id: questions.passage_id,
          domain: questions.domain,
          difficulty: questions.difficulty,
          skill_tags: questions.skill_tags,
        })
        .from(questions)
        .where(inArray(questions.id, qIds))
    : [];

  const out: HomeworkQuestionStat[] = qRows.map((q) => {
    const rows = byQuestion.get(q.id) ?? [];
    let answered = 0;
    let correct = 0;
    let blank = 0;
    for (const r of rows) {
      answered += r.n;
      if (r.answer === null || r.answer === "") blank += r.n;
      else if (r.correct) correct += r.n;
    }
    const wrong = answered - correct - blank;
    const isSpr = q.question_type === "STUDENT_PRODUCED_RESPONSE";
    const opts = Array.isArray(q.options) ? (q.options as Opt[]) : null;
    const given = rows.filter((r) => r.answer !== null && r.answer !== "");

    let distribution: HomeworkAnswerCount[];
    let other = 0;
    if (!isSpr && opts && opts.length) {
      const seen = new Set<string>();
      distribution = [];
      for (const o of opts) {
        if (!o || typeof o !== "object" || typeof o.id !== "string") continue;
        seen.add(o.id);
        const hit = given.find((r) => r.answer === o.id);
        const key = Array.isArray(q.correct_answer) ? (q.correct_answer as string[]) : [];
        distribution.push({
          answer: o.id,
          count: hit?.n ?? 0,
          is_correct: hit ? hit.correct : key.includes(o.id) || key.includes(String(o.text ?? "")),
        });
      }
      for (const r of given) {
        if (!seen.has(r.answer!)) distribution.push({ answer: r.answer!, count: r.n, is_correct: r.correct });
      }
    } else {
      const sorted = [...given].sort((a, b) => b.n - a.n || (a.answer! < b.answer! ? -1 : 1));
      distribution = sorted
        .slice(0, SPR_DISTRIBUTION_LIMIT)
        .map((r) => ({ answer: r.answer!, count: r.n, is_correct: r.correct }));
      other = sorted.slice(SPR_DISTRIBUTION_LIMIT).reduce((s, r) => s + r.n, 0);
    }

    return {
      question_id: q.id,
      pool_position: poolPos.get(q.id) ?? null,
      question_text: q.question_text,
      question_image_url: q.question_image_url,
      question_type: dbQuestionTypeToApi[q.question_type],
      options: opts,
      correct_answer: Array.isArray(q.correct_answer) ? (q.correct_answer as string[]) : [],
      explanation: q.explanation,
      passage_id: q.passage_id,
      domain: q.domain ? dbDomainToApi[q.domain] : null,
      difficulty: dbQuestionDifficultyToApi[q.difficulty],
      skill_tags: Array.isArray(q.skill_tags)
        ? (q.skill_tags as unknown[]).filter((t): t is string => typeof t === "string")
        : [],
      answered,
      correct,
      wrong,
      blank,
      correct_pct: answered > 0 ? pyRound1((correct / answered) * 100) : null,
      distribution,
      other_count: other,
      ...(wrongBy ? { wrong_by: wrongBy.get(q.id) ?? [] } : {}),
    };
  });

  // Most-missed first; nobody-answered last, in pool order.
  out.sort((a, b) => {
    if ((a.correct_pct === null) !== (b.correct_pct === null)) return a.correct_pct === null ? 1 : -1;
    if (a.correct_pct !== null && b.correct_pct !== null && a.correct_pct !== b.correct_pct) {
      return a.correct_pct - b.correct_pct;
    }
    if (a.answered !== b.answered) return b.answered - a.answered;
    const pa = a.pool_position ?? Number.MAX_SAFE_INTEGER;
    const pb = b.pool_position ?? Number.MAX_SAFE_INTEGER;
    return pa - pb || a.question_id - b.question_id;
  });

  const passageIds = [...new Set(out.map((q) => q.passage_id).filter((id): id is number => id !== null))];
  const passageRows: HomeworkStatsPassage[] = passageIds.length
    ? await db
        .select({ id: passages.id, title: passages.title, content: passages.content })
        .from(passages)
        .where(inArray(passages.id, passageIds))
    : [];

  return {
    topic_id: head.topic_id,
    topic_title: head.topic_title,
    course_id: head.course_id,
    course_title: head.course_title,
    group_id: groupId,
    pool_size: poolPos.size,
    attempts: attempts.length,
    students,
    avg_pct: pctN > 0 ? pyRound1(pctSum / pctN) : null,
    pass_rate: students > 0 ? pyRound1((passedStudents / students) * 100) : null,
    questions: out,
    passages: passageRows,
  };
}

/**
 * The topics of these courses, in course-then-topic order, each with the given students'
 * homework figures. `members` limits the figures exactly as `userIds` does above.
 */
export async function homeworkTopicSummaries(
  courseRows: { course_id: number; course_title: string }[],
  members: number[],
): Promise<GroupHomeworkTopic[]> {
  const courseIds = courseRows.map((c) => c.course_id);
  if (!courseIds.length) return [];
  const topics = await db
    .select({
      topic_id: course_topics.id,
      course_id: course_topics.course_id,
      title: course_topics.title,
      order_index: course_topics.order_index,
    })
    .from(course_topics)
    .where(inArray(course_topics.course_id, courseIds))
    .orderBy(asc(course_topics.order_index), asc(course_topics.id));
  if (!topics.length) return [];
  const topicIds = topics.map((t) => t.topic_id);

  const poolCounts = await db
    .select({ topic_id: homework_pool.topic_id, n: sql<number>`count(DISTINCT ${homework_pool.question_id})::int` })
    .from(homework_pool)
    .where(inArray(homework_pool.topic_id, topicIds))
    .groupBy(homework_pool.topic_id);
  const poolBy = new Map(poolCounts.map((r) => [r.topic_id, r.n]));

  const attempts = members.length
    ? await db
        .select({
          topic_id: homework_attempts.topic_id,
          user_id: homework_attempts.user_id,
          score_correct: homework_attempts.score_correct,
          score_total: homework_attempts.score_total,
          completed_at: homework_attempts.completed_at,
        })
        .from(homework_attempts)
        .where(attemptScope(topicIds, members))
    : [];

  type Acc = { best: Map<number, number>; sum: number; n: number; last: string | null };
  const acc = new Map<number, Acc>();
  for (const a of attempts) {
    const t = acc.get(a.topic_id) ?? { best: new Map(), sum: 0, n: 0, last: null };
    const pct = attemptPct(a.score_correct, a.score_total);
    if (pct !== null) {
      t.sum += pct;
      t.n += 1;
    }
    t.best.set(a.user_id, Math.max(t.best.get(a.user_id) ?? 0, pct ?? 0));
    if (a.completed_at && (!t.last || a.completed_at > t.last)) t.last = a.completed_at;
    acc.set(a.topic_id, t);
  }

  const courseOrder = new Map(courseIds.map((id, i) => [id, i]));
  const titleOf = new Map(courseRows.map((c) => [c.course_id, c.course_title]));
  return topics
    .sort((a, b) => courseOrder.get(a.course_id)! - courseOrder.get(b.course_id)!)
    .map((t) => {
      const a = acc.get(t.topic_id);
      return {
        course_id: t.course_id,
        course_title: titleOf.get(t.course_id) ?? "",
        topic_id: t.topic_id,
        topic_title: t.title,
        order_index: t.order_index,
        pool_size: poolBy.get(t.topic_id) ?? 0,
        students_done: a?.best.size ?? 0,
        students_passed: a ? [...a.best.values()].filter((p) => p >= HOMEWORK_PASS_PCT).length : 0,
        avg_pct: a && a.n > 0 ? pyRound1(a.sum / a.n) : null,
        last_completed_at: iso(a?.last ?? null),
      };
    });
}

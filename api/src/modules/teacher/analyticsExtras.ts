/**
 * The parts of a group's analytics that are about one student's results rather than their
 * progress through a course: every mock they sat, how long they have spent, and a predicted
 * score. Read-only.
 */
import { and, asc, eq, inArray, isNotNull, sql, type SQL } from "drizzle-orm";
import type { MockScoreOut, TimeSpentOut } from "@sat/contracts";
import { db, schema } from "../../db/client";
import { iso } from "../../lib/serialize";

const { homework_attempts, test_attempts, tests } = schema;

/** One homework attempt counts for at most this long: twenty questions, generously timed. */
export const HOMEWORK_CAP_SECONDS = 2 * 3600;
/** One test attempt counts for at most this long: a full SAT is 2 h 14 min. */
export const TEST_CAP_SECONDS = 4 * 3600;
/** The prediction averages this many of the latest full mocks, and needs at least two. */
export const PREDICTION_MOCKS = 3;
const PREDICTION_MIN = 2;

/** A finished attempt on a mock-course test. */
export interface MockSitting {
  id: number;
  user_id: number;
  test_id: number;
  test_title: string;
  mock_course_id: number | null;
  scope: string;
  total: number | null;
  rw: number | null;
  math: number | null;
  completed_at: string;
}

export async function mockSittings(userIds: number[]): Promise<MockSitting[]> {
  if (userIds.length === 0) return [];
  const rows = await db
    .select({
      id: test_attempts.id,
      user_id: test_attempts.user_id,
      test_id: test_attempts.test_id,
      test_title: tests.title,
      mock_course_id: tests.mock_course_id,
      scope: sql<string | null>`${test_attempts.domain_breakdown}->'_config'->>'scope'`,
      total: test_attempts.total_score,
      rw: test_attempts.reading_writing_scaled_score,
      math: test_attempts.math_scaled_score,
      completed_at: test_attempts.completed_at,
    })
    .from(test_attempts)
    .innerJoin(tests, eq(tests.id, test_attempts.test_id))
    .where(
      and(
        inArray(test_attempts.user_id, userIds),
        eq(tests.in_mock_course, true),
        isNotNull(test_attempts.completed_at),
      ),
    )
    .orderBy(asc(test_attempts.completed_at), asc(test_attempts.id));
  return rows.map((r) => ({ ...r, scope: r.scope ?? "full", completed_at: r.completed_at! }));
}

/**
 * One entry per test: the first sitting's scores, the best total over every sitting, and how
 * many there were. `sittings` must be one student's, oldest first (as `mockSittings` returns).
 */
export function mockScores(sittings: MockSitting[]): MockScoreOut[] {
  const byTest = new Map<number, MockScoreOut>();
  for (const s of sittings) {
    const seen = byTest.get(s.test_id);
    if (!seen) {
      byTest.set(s.test_id, {
        test_id: s.test_id,
        test_title: s.test_title,
        scope: s.scope,
        total_score: s.total,
        rw_score: s.rw,
        math_score: s.math,
        best_total: s.total,
        attempts: 1,
        completed_at: iso(s.completed_at),
      });
      continue;
    }
    seen.attempts += 1;
    if (s.total !== null && (seen.best_total === null || s.total > seen.best_total)) seen.best_total = s.total;
  }
  return [...byTest.values()];
}

/**
 * The average of the latest three full mocks' first sittings, rounded to 10 and kept inside
 * 400-1600. Retakes are left out: the second sitting of a test measures memory as much as skill.
 */
export function predictScore(sittings: MockSitting[]): { score: number | null; from: number } {
  const firsts = mockScores(sittings).filter((m) => m.scope === "full" && m.total_score !== null);
  const recent = firsts.slice(-PREDICTION_MOCKS);
  if (recent.length < PREDICTION_MIN) return { score: null, from: 0 };
  const avg = recent.reduce((sum, m) => sum + m.total_score!, 0) / recent.length;
  return { score: Math.min(1600, Math.max(400, Math.round(avg / 10) * 10)), from: recent.length };
}

async function rows<T>(q: SQL): Promise<T[]> {
  return (await db.execute(q)) as unknown as T[];
}

/**
 * Minutes per student, over everything they have finished. Homework runs from start to submit;
 * a test from its module timers, or from start to finish when the timers recorded nothing.
 * Every attempt is capped (see above) and a negative span counts as nothing.
 */
export async function timeSpent(userIds: number[]): Promise<Map<number, TimeSpentOut>> {
  const out = new Map<number, TimeSpentOut>();
  if (userIds.length === 0) return out;

  const hw = await rows<{ user_id: number; seconds: number | null }>(sql`
    SELECT ${homework_attempts.user_id} AS user_id,
           sum(least(greatest(extract(epoch FROM ${homework_attempts.completed_at} - ${homework_attempts.started_at}), 0),
                     ${HOMEWORK_CAP_SECONDS}))::float8 AS seconds
      FROM ${homework_attempts}
     WHERE ${inArray(homework_attempts.user_id, userIds)}
       AND ${homework_attempts.completed_at} IS NOT NULL
     GROUP BY ${homework_attempts.user_id}`);

  const tt = await rows<{ user_id: number; mock: boolean; seconds: number | null }>(sql`
    SELECT ta.user_id AS user_id, t.in_mock_course AS mock,
           sum(least(greatest(coalesce(nullif(m.seconds, 0), extract(epoch FROM ta.completed_at - ta.started_at)), 0),
                     ${TEST_CAP_SECONDS}))::float8 AS seconds
      FROM test_attempts ta
      JOIN tests t ON t.id = ta.test_id
      LEFT JOIN LATERAL (SELECT sum(mr.time_spent_seconds) AS seconds
                           FROM module_results mr
                          WHERE mr.attempt_id = ta.id) m ON true
     WHERE ta.user_id IN (${sql.join(
       userIds.map((id) => sql`${id}`),
       sql`, `,
     )})
       AND ta.completed_at IS NOT NULL
     GROUP BY ta.user_id, t.in_mock_course`);

  const minutes = (s: number | null) => Math.round(Number(s ?? 0) / 60);
  for (const r of hw) {
    const t = out.get(r.user_id) ?? noTime();
    t.homework_minutes += minutes(r.seconds);
    out.set(r.user_id, t);
  }
  for (const r of tt) {
    const t = out.get(r.user_id) ?? noTime();
    if (r.mock) t.mock_minutes += minutes(r.seconds);
    else t.test_minutes += minutes(r.seconds);
    out.set(r.user_id, t);
  }
  for (const t of out.values()) t.total_minutes = t.homework_minutes + t.mock_minutes + t.test_minutes;
  return out;
}

export function noTime(): TimeSpentOut {
  return { homework_minutes: 0, mock_minutes: 0, test_minutes: 0, total_minutes: 0 };
}

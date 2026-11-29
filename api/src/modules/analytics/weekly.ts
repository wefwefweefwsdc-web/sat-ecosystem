/**
 * The homework rating: per pupil per period, how many homeworks they submitted and how many
 * vocabulary quizzes they passed, ranked. Read-only; nothing here writes. It began weekly,
 * hence the names; a period is now a week, a calendar month or any run of days.
 *
 * Days are Asia/Tashkent days (UTC+5, no DST), the same clock the traffic counter reports on.
 * A week runs Monday 00:00 to the next Monday 00:00. A homework counts once per topic per
 * period however many times it was retaken, scored by its best attempt in the period. A
 * vocabulary quiz counts once per unit (Math) or set (RW) per period, when any round in it
 * reached 70%.
 *
 * Score = homeworks done × 10 + vocabulary passed × 5. Ties share a rank (1, 2, 2, 4) and
 * break on the average homework score first. A pupil who did nothing in the period has no
 * rank and is listed last, by name, so a teacher still sees who is missing.
 */
import { and, eq, gte, inArray, isNull, lt, sql } from "drizzle-orm";
import {
  RATING_MAX_RANGE_DAYS,
  WEEKLY_HOMEWORK_POINTS,
  WEEKLY_VOCAB_POINTS,
  type RatingPeriod,
  type RatingSpan,
  type WeeklyRatingEntry,
  type WeeklyRatingResponse,
} from "@sat/contracts";
import { db, schema } from "../../db/client";
import { badRequest, forbidden, notFound } from "../../lib/errors";
import { pyRound, pyRound1 } from "../../lib/scoring";
import { reportDay } from "../../middleware/traffic";
import { HOMEWORK_PASS_PCT } from "../courses/homeworkStats";

const {
  counselor_class_members,
  group_enrollments,
  homework_attempts,
  math_vocab_attempts,
  teacher_groups,
  users,
  vocab_quiz_results,
} = schema;

/** The vocabulary pass mark — the same 70% the Math vocabulary route reports as `passed`. */
export const VOCAB_PASS_PCT = 70;

const DAY_MS = 86_400_000;
/** Tashkent's calendar day of a timestamp, as YYYY-MM-DD. */
const TASHKENT_DAY = (col: unknown) => sql<string>`to_char(${col} AT TIME ZONE 'Asia/Tashkent', 'YYYY-MM-DD')`;

/** What a route was asked for; see `WeeklyQuery` in the contracts. */
export interface PeriodQuery {
  period?: RatingPeriod;
  /** Any day inside the week or month. */
  date?: string | null;
  /** The older name of `date`. */
  week?: string | null;
  from?: string | null;
  to?: string | null;
}

export interface RatingWindow {
  period: RatingPeriod;
  /** The first and last Tashkent day, YYYY-MM-DD, inclusive. */
  first: string;
  last: string;
  /** Inclusive start and exclusive end, as ISO instants. */
  start: string;
  end: string;
  prev: RatingSpan;
  next: RatingSpan | null;
  days: number;
  elapsed: number;
}

function dayString(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function dayMs(day: string): number {
  return Date.parse(`${day}T00:00:00Z`);
}

/** The Monday of the week holding `day` (YYYY-MM-DD), as epoch ms at UTC midnight. */
function mondayMs(day: string): number {
  const ms = dayMs(day);
  const dow = new Date(ms).getUTCDay();
  return ms - ((dow + 6) % 7) * DAY_MS;
}

/** The first of the month holding `day`, shifted by `by` months, as epoch ms. */
function monthStartMs(day: string, by = 0): number {
  const d = new Date(dayMs(day));
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + by, 1);
}

/** [first, last] of the span `query` names, as epoch ms of UTC midnights. */
function spanOf(period: RatingPeriod, query: PeriodQuery, today: string): [number, number] {
  if (period === "range") {
    if (!query.from || !query.to) throw badRequest("A date range needs both from and to");
    const first = dayMs(query.from);
    const last = dayMs(query.to);
    if (last < first) throw badRequest("The range ends before it starts");
    if ((last - first) / DAY_MS + 1 > RATING_MAX_RANGE_DAYS) {
      throw badRequest(`A date range can be at most ${RATING_MAX_RANGE_DAYS} days`);
    }
    return [first, last];
  }
  const anchor = query.date ?? query.week ?? today;
  if (period === "month") return [monthStartMs(anchor), monthStartMs(anchor, 1) - DAY_MS];
  const monday = mondayMs(anchor);
  return [monday, monday + 6 * DAY_MS];
}

/** The span before and after [first, last] — a whole week, month, or a range as long. */
function neighbours(period: RatingPeriod, first: number, last: number): [[number, number], [number, number]] {
  if (period === "month") {
    const day = dayString(first);
    return [
      [monthStartMs(day, -1), first - DAY_MS],
      [last + DAY_MS, monthStartMs(day, 2) - DAY_MS],
    ];
  }
  const len = last - first + DAY_MS;
  return [
    [first - len, first - DAY_MS],
    [last + DAY_MS, last + len],
  ];
}

const span = ([from, to]: [number, number]): RatingSpan => ({ from: dayString(from), to: dayString(to) });

/** The Tashkent span `query` asks for; the current week when it asks for nothing. */
export function ratingWindow(query: PeriodQuery = {}, now: Date = new Date()): RatingWindow {
  const period = query.period ?? "week";
  const today = dayMs(reportDay(now));
  const [first, last] = spanOf(period, query, reportDay(now));
  const [before, after] = neighbours(period, first, last);
  const start = new Date(`${dayString(first)}T00:00:00+05:00`);
  const days = (last - first) / DAY_MS + 1;
  return {
    period,
    first: dayString(first),
    last: dayString(last),
    start: start.toISOString(),
    end: new Date(start.getTime() + days * DAY_MS).toISOString(),
    prev: span(before),
    next: after[0] <= today ? span(after) : null,
    days,
    elapsed: Math.max(0, Math.min(days, (today - first) / DAY_MS + 1)),
  };
}

/** The window of the span right before `win`, of the same kind. */
function previousWindow(win: RatingWindow, now?: Date): RatingWindow {
  return win.period === "range"
    ? ratingWindow({ period: "range", from: win.prev.from, to: win.prev.to }, now)
    : ratingWindow({ period: win.period, date: win.prev.from }, now);
}

interface Metrics {
  bests: number[];
  homeworks_done: number;
  homeworks_passed: number;
  math_vocab: Set<number>;
  rw_vocab: Set<number>;
  days: Set<string>;
}

function emptyMetrics(): Metrics {
  return {
    bests: [],
    homeworks_done: 0,
    homeworks_passed: 0,
    math_vocab: new Set(),
    rw_vocab: new Set(),
    days: new Set(),
  };
}

export function vocabPassed(correct: number, total: number): boolean {
  return total > 0 && pyRound((correct / total) * 100) >= VOCAB_PASS_PCT;
}

/**
 * Every pupil's period, keyed by user id. `ids` limits it to those users; null means everybody
 * (the admin's school-wide view, filtered to students by the caller). An empty list is "this
 * group has nobody", never "no filter".
 */
async function periodMetrics(win: RatingWindow, ids: number[] | null): Promise<Map<number, Metrics>> {
  const out = new Map<number, Metrics>();
  if (ids && ids.length === 0) return out;
  const get = (id: number) => {
    let m = out.get(id);
    if (!m) out.set(id, (m = emptyMetrics()));
    return m;
  };

  const hw = await db
    .select({
      user_id: homework_attempts.user_id,
      topic_id: homework_attempts.topic_id,
      best: sql<string | null>`max(CASE WHEN ${homework_attempts.score_total} > 0
        THEN ${homework_attempts.score_correct} * 100.0 / ${homework_attempts.score_total} END)`,
      days: sql<string>`string_agg(DISTINCT ${TASHKENT_DAY(homework_attempts.completed_at)}, ',')`,
    })
    .from(homework_attempts)
    .where(
      and(
        gte(homework_attempts.completed_at, win.start),
        lt(homework_attempts.completed_at, win.end),
        ids ? inArray(homework_attempts.user_id, ids) : undefined,
      ),
    )
    .groupBy(homework_attempts.user_id, homework_attempts.topic_id);
  for (const row of hw) {
    const m = get(row.user_id);
    m.homeworks_done += 1;
    for (const day of row.days?.split(",") ?? []) m.days.add(day);
    if (row.best !== null) {
      const best = Number(row.best);
      m.bests.push(best);
      if (best >= HOMEWORK_PASS_PCT) m.homeworks_passed += 1;
    }
  }

  const math = await db
    .select({
      user_id: math_vocab_attempts.user_id,
      unit_id: math_vocab_attempts.unit_id,
      correct: math_vocab_attempts.score_correct,
      total: math_vocab_attempts.score_total,
      day: TASHKENT_DAY(math_vocab_attempts.completed_at),
    })
    .from(math_vocab_attempts)
    .where(
      and(
        gte(math_vocab_attempts.completed_at, win.start),
        lt(math_vocab_attempts.completed_at, win.end),
        ids ? inArray(math_vocab_attempts.user_id, ids) : undefined,
      ),
    );
  // Any round is a day of work; only a passing one scores.
  for (const row of math) {
    const m = get(row.user_id);
    m.days.add(row.day);
    if (vocabPassed(row.correct, row.total)) m.math_vocab.add(row.unit_id);
  }

  const rw = await db
    .select({
      user_id: vocab_quiz_results.user_id,
      set_id: vocab_quiz_results.set_id,
      correct: vocab_quiz_results.score_correct,
      total: vocab_quiz_results.score_total,
      day: TASHKENT_DAY(vocab_quiz_results.completed_at),
    })
    .from(vocab_quiz_results)
    .where(
      and(
        gte(vocab_quiz_results.completed_at, win.start),
        lt(vocab_quiz_results.completed_at, win.end),
        ids ? inArray(vocab_quiz_results.user_id, ids) : undefined,
      ),
    );
  for (const row of rw) {
    const m = get(row.user_id);
    m.days.add(row.day);
    if (vocabPassed(row.correct, row.total)) m.rw_vocab.add(row.set_id);
  }

  return out;
}

interface Member {
  id: number;
  full_name: string | null;
  avatar_url: string | null;
}

/** Active students among `ids`, so a teacher trying their own homework is not ranked. */
async function studentRows(ids: number[]): Promise<Member[]> {
  if (ids.length === 0) return [];
  return db
    .select({ id: users.id, full_name: users.full_name, avatar_url: users.avatar_url })
    .from(users)
    .where(and(inArray(users.id, ids), eq(users.role, "STUDENT"), eq(users.is_active, true)));
}

type Base = Omit<WeeklyRatingEntry, "rank" | "previous_rank" | "rank_change">;

function baseEntry(member: Member, m: Metrics | undefined): Base {
  const metrics = m ?? emptyMetrics();
  const vocab = metrics.math_vocab.size + metrics.rw_vocab.size;
  return {
    student_id: member.id,
    full_name: member.full_name,
    avatar_url: member.avatar_url,
    homeworks_done: metrics.homeworks_done,
    homeworks_passed: metrics.homeworks_passed,
    avg_homework_pct: metrics.bests.length
      ? pyRound1(metrics.bests.reduce((a, b) => a + b, 0) / metrics.bests.length)
      : null,
    math_vocab_passed: metrics.math_vocab.size,
    rw_vocab_passed: metrics.rw_vocab.size,
    vocab_passed: vocab,
    score: metrics.homeworks_done * WEEKLY_HOMEWORK_POINTS + vocab * WEEKLY_VOCAB_POINTS,
    active_days: metrics.days.size,
  };
}

function compareBase(a: Base, b: Base): number {
  if (b.score !== a.score) return b.score - a.score;
  const avgA = a.avg_homework_pct ?? -1;
  const avgB = b.avg_homework_pct ?? -1;
  if (avgB !== avgA) return avgB - avgA;
  return (a.full_name ?? "").localeCompare(b.full_name ?? "") || a.student_id - b.student_id;
}

/** Sorted, with competition ranks. A score of 0 gets no rank. */
function ranked(bases: Base[]): { base: Base; rank: number | null }[] {
  const sorted = [...bases].sort(compareBase);
  const out: { base: Base; rank: number | null }[] = [];
  sorted.forEach((base, i) => {
    if (base.score === 0) return out.push({ base, rank: null });
    const prev = out[i - 1];
    const tied =
      prev &&
      prev.rank !== null &&
      prev.base.score === base.score &&
      prev.base.avg_homework_pct === base.avg_homework_pct;
    out.push({ base, rank: tied ? prev.rank : i + 1 });
  });
  return out;
}

export interface RatingScope {
  kind: "group" | "class" | "all";
  id: number | null;
  name: string | null;
  /** The members to rank; null for the school-wide view (every student active that week). */
  memberIds: number[] | null;
}

/** The span fields of a response, under their new names and their older weekly ones. */
function spanFields(win: RatingWindow) {
  return {
    period: win.period,
    start: win.first,
    end: win.last,
    prev: win.prev,
    next: win.next,
    days: win.days,
    elapsed_days: win.elapsed,
    week_start: win.first,
    week_end: win.last,
    prev_week: win.prev.from,
    next_week: win.next?.from ?? null,
  };
}

/**
 * The rating for a scope and period. The school-wide view lists only pupils who did something
 * in it and is paginated; a group or class lists every member on one page.
 */
export async function weeklyRating(
  scope: RatingScope,
  query: PeriodQuery,
  opts: { page?: number; pageSize?: number; now?: Date } = {},
): Promise<WeeklyRatingResponse> {
  const win = ratingWindow(query, opts.now);
  const prevWin = previousWindow(win, opts.now);
  const [current, previous] = await Promise.all([
    periodMetrics(win, scope.memberIds),
    periodMetrics(prevWin, scope.memberIds),
  ]);

  const memberIds = scope.memberIds ?? [...current.keys()];
  const prevIds = scope.memberIds ?? [...previous.keys()];
  const [members, prevMembers] = await Promise.all([
    studentRows(memberIds),
    scope.memberIds ? null : studentRows(prevIds),
  ]);

  let bases = members.map((m) => baseEntry(m, current.get(m.id)));
  if (!scope.memberIds) bases = bases.filter((b) => b.score > 0);
  const prevBases = (prevMembers ?? members).map((m) => baseEntry(m, previous.get(m.id)));
  const prevRank = new Map(ranked(prevBases).map((r) => [r.base.student_id, r.rank]));

  const all: WeeklyRatingEntry[] = ranked(bases).map(({ base, rank }) => {
    const previous_rank = prevRank.get(base.student_id) ?? null;
    return {
      rank,
      previous_rank,
      rank_change: rank !== null && previous_rank !== null ? previous_rank - rank : null,
      ...base,
    };
  });

  const allBests = members.flatMap((m) => current.get(m.id)?.bests ?? []);
  const summary = {
    members: scope.memberIds ? members.length : all.length,
    active: all.filter((e) => e.score > 0).length,
    homeworks_done: all.reduce((n, e) => n + e.homeworks_done, 0),
    vocab_passed: all.reduce((n, e) => n + e.vocab_passed, 0),
    avg_homework_pct: allBests.length ? pyRound1(allBests.reduce((a, b) => a + b, 0) / allBests.length) : null,
  };

  const paged = !scope.memberIds;
  const page = paged ? (opts.page ?? 1) : 1;
  const pageSize = paged ? (opts.pageSize ?? 50) : all.length;
  const entries = paged ? all.slice((page - 1) * pageSize, page * pageSize) : all;

  return {
    ...spanFields(win),
    scope: { kind: scope.kind, id: scope.id, name: scope.name },
    summary,
    entries,
    total: all.length,
    page,
    page_size: pageSize,
  };
}

// --- scopes -------------------------------------------------------------------------------

export async function groupScope(groupId: number): Promise<RatingScope> {
  const [group] = await db
    .select({ id: teacher_groups.id, name: teacher_groups.name })
    .from(teacher_groups)
    .where(eq(teacher_groups.id, groupId))
    .limit(1);
  if (!group) throw notFound("Group not found");
  const rows = await db
    .select({ id: group_enrollments.student_id })
    .from(group_enrollments)
    .where(and(eq(group_enrollments.group_id, groupId), eq(group_enrollments.is_active, true)));
  return { kind: "group", id: group.id, name: group.name, memberIds: [...new Set(rows.map((r) => r.id))] };
}

export async function classScope(cls: { id: number; name: string }): Promise<RatingScope> {
  const rows = await db
    .select({ id: counselor_class_members.student_id })
    .from(counselor_class_members)
    .where(eq(counselor_class_members.class_id, cls.id));
  return { kind: "class", id: cls.id, name: cls.name, memberIds: [...new Set(rows.map((r) => r.id))] };
}

/** A pupil's live groups, oldest enrolment first — the same filter as `GET /groups/my`. */
export async function studentGroups(studentId: number): Promise<{ id: number; name: string }[]> {
  const rows = await db
    .select({ id: teacher_groups.id, name: teacher_groups.name })
    .from(group_enrollments)
    .innerJoin(teacher_groups, eq(teacher_groups.id, group_enrollments.group_id))
    .where(
      and(
        eq(group_enrollments.student_id, studentId),
        eq(group_enrollments.is_active, true),
        isNull(teacher_groups.archived_at),
      ),
    )
    .orderBy(group_enrollments.id);
  const seen = new Set<number>();
  return rows.filter((r) => !seen.has(r.id) && seen.add(r.id));
}

/**
 * The pupil's own view: their group's rating plus their own row. A pupil in no group gets an
 * empty rating rather than an error, so the leaderboard tab can say "join a group".
 */
export async function studentWeekly(
  studentId: number,
  groupId: number | null,
  query: PeriodQuery,
  now?: Date,
): Promise<WeeklyRatingResponse> {
  const groups = await studentGroups(studentId);
  let chosen = groups[0];
  if (groupId !== null) {
    chosen = groups.find((g) => g.id === groupId);
    if (!chosen) {
      const [exists] = await db
        .select({ id: teacher_groups.id })
        .from(teacher_groups)
        .where(eq(teacher_groups.id, groupId))
        .limit(1);
      if (!exists) throw notFound("Group not found");
      throw forbidden("Not your group");
    }
  }
  if (!chosen) {
    return {
      ...spanFields(ratingWindow(query, now)),
      scope: { kind: "group", id: null, name: null },
      summary: { members: 0, active: 0, homeworks_done: 0, vocab_passed: 0, avg_homework_pct: null },
      entries: [],
      total: 0,
      page: 1,
      page_size: 0,
      groups,
      me: null,
    };
  }
  const rating = await weeklyRating(await groupScope(chosen.id), query, { now });
  return { ...rating, groups, me: rating.entries.find((e) => e.student_id === studentId) ?? null };
}

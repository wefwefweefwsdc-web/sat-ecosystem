/**
 * Port of the student half of backend/app/api/v1/endpoints/tests.py — the test catalogue.
 *
 * Two Pydantic quirks are load-bearing here and are reproduced rather than tidied up:
 *   • TestResponse declares module_count=0, total_questions=0 and is_accessible=True, so the
 *     detail endpoint — which hands FastAPI the bare ORM object — always reports 0 / 0 / true
 *     no matter how many modules the test really has.
 *   • TestModuleResponse declares question_count=0 and TestModule has no such column, so every
 *     module in the detail response reports 0 while carrying its full `questions` array.
 */
import { and, asc, count, desc, eq, inArray, max, sql } from "drizzle-orm";
import type { QuestionAdminView, TestModuleCreateResponse, TestResponse } from "@sat/contracts";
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
import { iso } from "../../lib/serialize";
import { toAnswerConstraints, toOptions } from "../attempts/service";
import { toPassageResponse } from "../passages/serialize";

const {
  course_enrollments,
  courses,
  group_course_links,
  group_enrollments,
  group_test_access,
  questions,
  subscriptions,
  test_modules,
  tests,
  user_test_access,
} = schema;

export type Test = typeof tests.$inferSelect;
export type TestModuleRow = typeof test_modules.$inferSelect;
export type QuestionRow = typeof questions.$inferSelect;
export type PassageRow = typeof schema.passages.$inferSelect;

/** TestResponse without the three enrichment fields, which every caller fills in differently. */
export function toTestResponse(
  test: Test,
  extra?: {
    module_count?: number;
    total_questions?: number;
    is_accessible?: boolean;
    /** GET /tests/mock-course sends the folder the test is shown in, never NULL. */
    mock_course_id?: number | null;
  },
): TestResponse {
  return {
    created_at: iso(test.created_at),
    updated_at: iso(test.updated_at),
    title: test.title,
    description: test.description,
    test_type: dbTestTypeToApi[test.test_type as keyof typeof dbTestTypeToApi],
    section: test.section ? dbSectionToApi[test.section as keyof typeof dbSectionToApi] : null,
    time_limit_minutes: test.time_limit_minutes,
    is_published: test.is_published,
    is_premium: test.is_premium,
    order_index: test.order_index,
    is_mock: test.is_mock,
    mock_code: test.mock_code,
    mock_status: test.mock_status,
    in_mock_course: test.in_mock_course,
    mock_course_id: extra?.mock_course_id !== undefined ? extra.mock_course_id : test.mock_course_id,
    unit_course_id: test.unit_course_id,
    unit_after_lesson_id: test.unit_after_lesson_id,
    id: test.id,
    module_count: extra?.module_count ?? 0,
    total_questions: extra?.total_questions ?? 0,
    is_accessible: extra?.is_accessible ?? true,
  };
}

/**
 * FastAPI runs two COUNT queries per test inside the loop. One grouped query per list is the
 * same answer in one round trip; a test with no modules is simply absent from the result.
 */
export async function countsFor(testIds: number[]): Promise<Map<number, { modules: number; questions: number }>> {
  const counts = new Map<number, { modules: number; questions: number }>();
  if (testIds.length === 0) return counts;

  const moduleRows = await db
    .select({ test_id: test_modules.test_id, n: count() })
    .from(test_modules)
    .where(inArray(test_modules.test_id, testIds))
    .groupBy(test_modules.test_id);
  for (const row of moduleRows) counts.set(row.test_id, { modules: row.n, questions: 0 });

  const questionRows = await db
    .select({ test_id: test_modules.test_id, n: count() })
    .from(questions)
    .innerJoin(test_modules, eq(questions.module_id, test_modules.id))
    .where(inArray(test_modules.test_id, testIds))
    .groupBy(test_modules.test_id);
  for (const row of questionRows) {
    const entry = counts.get(row.test_id) ?? { modules: 0, questions: 0 };
    entry.questions = row.n;
    counts.set(row.test_id, entry);
  }
  return counts;
}

/**
 * The unlock rules for the mock folders, gathered once instead of per test. Enrolment and a
 * group's unlocked count are per folder (see ./mockFolders): being put in "2026 Mock Tests"
 * opens that folder, not every mock on the platform.
 */
export interface MockAccess {
  has_paid: boolean;
  is_admin: boolean;
  /** Mock courses the student was enrolled in directly. */
  enrolled_folders: Set<number>;
  group_test_ids: Set<number>;
  user_test_ids: Set<number>;
  /** Mock course id → the largest unlocked count any of the student's groups has on it. */
  group_unlocked_by_folder: Map<number, number>;
}

export async function mockAccessFor(user: { id: number; role: string }): Promise<MockAccess> {
  const sub = await db.query.subscriptions.findFirst({ where: eq(subscriptions.user_id, user.id) });
  const has_paid =
    !!sub &&
    sub.plan !== "FREE" &&
    sub.status === "ACTIVE" &&
    (sub.expires_at === null || new Date(sub.expires_at) > new Date());

  const groupRows = await db
    .select({ group_id: group_enrollments.group_id })
    .from(group_enrollments)
    .where(and(eq(group_enrollments.student_id, user.id), eq(group_enrollments.is_active, true)));
  const groupIds = groupRows.map((r) => r.group_id);

  const group_test_ids = new Set<number>();
  const group_unlocked_by_folder = new Map<number, number>();
  if (groupIds.length > 0) {
    const grants = await db
      .select({ test_id: group_test_access.test_id })
      .from(group_test_access)
      .where(inArray(group_test_access.group_id, groupIds));
    for (const g of grants) group_test_ids.add(g.test_id);

    const unlocked = await db
      .select({ course_id: group_course_links.course_id, n: max(group_course_links.unlocked_lesson_count) })
      .from(group_course_links)
      .innerJoin(courses, eq(courses.id, group_course_links.course_id))
      .where(and(inArray(group_course_links.group_id, groupIds), eq(courses.is_mock_course, true)))
      .groupBy(group_course_links.course_id);
    for (const row of unlocked) group_unlocked_by_folder.set(row.course_id, row.n ?? 0);
  }

  const userGrants = await db
    .select({ test_id: user_test_access.test_id })
    .from(user_test_access)
    .where(eq(user_test_access.user_id, user.id));
  const user_test_ids = new Set(userGrants.map((r) => r.test_id));

  const enrolments = await db
    .select({ course_id: course_enrollments.course_id })
    .from(course_enrollments)
    .innerJoin(courses, eq(courses.id, course_enrollments.course_id))
    .where(and(eq(course_enrollments.user_id, user.id), eq(courses.is_mock_course, true)));

  return {
    has_paid,
    is_admin: user.role === "ADMIN",
    enrolled_folders: new Set(enrolments.map((r) => r.course_id)),
    group_test_ids,
    user_test_ids,
    group_unlocked_by_folder,
  };
}

/**
 * The first mock of every folder is free; everything after it needs one of the grants above.
 * `idx` is the test's position inside `folder`, not in the whole mock list.
 */
export function isMockAccessible(
  access: MockAccess,
  test: Test,
  idx: number,
  folder: number | null,
): boolean {
  return (
    access.has_paid ||
    access.is_admin ||
    idx === 0 ||
    (folder !== null && access.enrolled_folders.has(folder)) ||
    access.group_test_ids.has(test.id) ||
    access.user_test_ids.has(test.id) ||
    (folder !== null && idx < (access.group_unlocked_by_folder.get(folder) ?? 0))
  );
}

/** The premium gate on GET /tests/{id}: an active, non-free, unexpired subscription. */
export async function hasPremium(userId: number): Promise<boolean> {
  const sub = await db.query.subscriptions.findFirst({
    where: and(
      eq(subscriptions.user_id, userId),
      eq(subscriptions.status, "ACTIVE"),
      sql`${subscriptions.plan} <> 'FREE'`,
    ),
  });
  if (!sub) return false;
  return sub.expires_at === null || new Date(sub.expires_at) >= new Date();
}

export const listOrder = [asc(tests.order_index), desc(tests.created_at)];
export const mockOrder = [asc(tests.order_index), asc(tests.created_at)];

/**
 * `QuestionResponse` — the admin view of a question, in Pydantic's MRO order: TimestampSchema
 * first, then everything QuestionBase declares, then QuestionResponse's own tail. The two
 * counters sit at the very end because they are declared last, not because they matter least.
 *
 * `passage` is the same PassageResponse the student view embeds; FastAPI reaches it through
 * `selectinload(Question.passage)`, so a question with `passage_id = NULL` sends null.
 */
export function toQuestionResponse(q: QuestionRow, passage: PassageRow | null): QuestionAdminView {
  return {
    created_at: iso(q.created_at),
    updated_at: iso(q.updated_at),
    question_number: q.question_number,
    question_text: q.question_text,
    question_type: dbQuestionTypeToApi[q.question_type as keyof typeof dbQuestionTypeToApi],
    question_image_url: q.question_image_url,
    question_image_alt: q.question_image_alt,
    options: toOptions(q.options),
    correct_answer: q.correct_answer as string[],
    explanation: q.explanation,
    explanation_image_url: q.explanation_image_url,
    explanation_video_url: q.explanation_video_url,
    explanation_video_start_seconds: q.explanation_video_start_seconds,
    difficulty: dbQuestionDifficultyToApi[q.difficulty as keyof typeof dbQuestionDifficultyToApi],
    domain: q.domain ? dbDomainToApi[q.domain as keyof typeof dbDomainToApi] : null,
    skill_tags: (q.skill_tags ?? null) as string[] | null,
    answer_constraints: toAnswerConstraints(q.answer_constraints),
    id: q.id,
    module_id: q.module_id,
    passage_id: q.passage_id,
    passage: passage ? toPassageResponse(passage) : null,
    times_answered: q.times_answered,
    times_correct: q.times_correct,
  };
}

/**
 * `TestModuleCreateResponse` — a module without its questions. `TestModuleResponse` is this
 * plus `question_count` (always Pydantic's 0: no column backs it) and the questions themselves,
 * which the detail route spreads on top.
 */
export function toModuleResponse(m: TestModuleRow): TestModuleCreateResponse {
  return {
    created_at: iso(m.created_at),
    updated_at: iso(m.updated_at),
    section: dbSectionToApi[m.section as keyof typeof dbSectionToApi],
    module: dbModuleToApi[m.module as keyof typeof dbModuleToApi],
    difficulty: dbDifficultyToApi[m.difficulty as keyof typeof dbDifficultyToApi],
    time_limit_minutes: m.time_limit_minutes,
    order_index: m.order_index,
    explanation_video_url: m.explanation_video_url,
    id: m.id,
    test_id: m.test_id,
  };
}

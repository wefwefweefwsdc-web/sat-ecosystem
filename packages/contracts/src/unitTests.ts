/**
 * Course unit tests — an ordinary test (tests row, modules, questions) that belongs to a course
 * and is sat after one of its lessons, in the real exam UI. Admin routes live under
 * /courses/admin/:course_id/unit-tests; the student sees them in GET /courses/:id `unit_tests`.
 */
import { z } from "zod";
import { SAT_SECTIONS } from "./attempts";
import { ImportTestSchema } from "./importJson";
import { queryInt, queryIntDefault } from "./query";

const SectionEnum = z.enum(SAT_SECTIONS);

/** An empty unit test: one module, built afterwards in the Test Builder. */
export const UnitTestCreate = z.object({
  after_lesson_id: z.number().int(),
  section: SectionEnum.default("math"),
  time_limit_minutes: z.number().int().min(1).max(180).default(30),
  title: z.string().trim().min(1).max(255).nullable().optional(),
});
export type UnitTestCreate = z.infer<typeof UnitTestCreate>;

/** A unit test from a JSON Import document — the same document /import/json takes. */
export const UnitTestImport = z.object({
  after_lesson_id: z.number().int(),
  document: ImportTestSchema,
  /** Serve each pupil this many of the imported questions, drawn at random. Null serves all. */
  pick_count: z.number().int().min(1).max(200).nullable().optional(),
  /** The clock for one sitting. Left out, it follows SAT pace for the questions served. */
  time_limit_minutes: z.number().int().min(1).max(180).optional(),
});
export type UnitTestImport = z.infer<typeof UnitTestImport>;

/** Move a unit test to another lesson, rename it, or change how many questions a pupil gets. */
export const UnitTestUpdate = z.object({
  after_lesson_id: z.number().int().optional(),
  title: z.string().trim().min(1).max(255).optional(),
  /** Questions per pupil, drawn at random from the test's pool; null serves every question. */
  pick_count: z.number().int().min(1).max(200).nullable().optional(),
  time_limit_minutes: z.number().int().min(1).max(180).optional(),
});
export type UnitTestUpdate = z.infer<typeof UnitTestUpdate>;

/** The prompt to give an AI for one unit test. */
export const UnitTestPromptQuery = z.object({
  // Required: queryInt alone is optional, the pipe rejects a missing one with a 422.
  after_lesson_id: queryInt({ ge: 1 }).pipe(z.number()),
  section: SectionEnum.default("math"),
  questions: queryIntDefault(10, { ge: 1, le: 200 }),
  minutes: queryIntDefault(30, { ge: 1, le: 180 }),
  /** "write": the AI writes new questions. "file": the AI converts the file it is given, every question. */
  source: z.enum(["write", "file"]).default("write"),
});
export type UnitTestPromptQuery = z.infer<typeof UnitTestPromptQuery>;

/** One lesson of the course, in the order a pupil without a custom order walks them. */
export interface UnitTestLesson {
  id: number;
  title: string;
  topic_id: number;
  topic_title: string;
  /** 1-based position among the course's published lessons; null for a draft lesson. */
  number: number | null;
  is_published: boolean;
}

export interface AdminUnitTest {
  id: number;
  title: string;
  is_published: boolean;
  after_lesson_id: number | null;
  section: (typeof SAT_SECTIONS)[number] | null;
  module_count: number;
  /** Every question in the test: the pool, when pick_count is set. */
  question_count: number;
  /** Questions each pupil gets, drawn at random from the pool; null serves them all. */
  pick_count: number | null;
  time_limit_minutes: number | null;
  /** Completed attempts, every pupil. */
  attempts: number;
  updated_at: string | null;
}

export interface AdminUnitTestsResponse {
  course_id: number;
  unit_test_every: number;
  lessons: UnitTestLesson[];
  unit_tests: AdminUnitTest[];
}

export interface UnitTestPrompt {
  prompt: string;
}

/** A unit test as the pupil sees it on the course page. */
export interface StudentUnitTest {
  id: number;
  title: string;
  section: (typeof SAT_SECTIONS)[number] | null;
  /** Questions in one sitting: the random draw's size when the test serves part of its pool. */
  question_count: number;
  time_limit_minutes: number | null;
  after_lesson_id: number;
  after_lesson_title: string;
  topic_id: number;
  /** Open when the lesson it follows is open. */
  is_accessible: boolean;
  /** Why it is shut, when it is: a sentence the page shows as it is. */
  locked_reason: string | null;
  /** An attempt started and not handed in — Continue resumes it. */
  in_progress_attempt_id: number | null;
  /** The best finished sitting, by share of answers right. */
  best: { attempt_id: number; correct: number; total: number; pct: number } | null;
  /** How many times it was finished. */
  attempts: number;
}

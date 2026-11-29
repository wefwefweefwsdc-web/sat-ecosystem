/**
 * Port of backend/app/schemas/books.py.
 *
 * A "book" is an ordinary Course row with `is_book_course` set. Its CourseTopics are the
 * chapters, each chapter holds BookUnits, and each unit holds BookLessons plus a pool of
 * question ids. Chapters are written through the courses schemas, so TopicCreate/TopicUpdate
 * come from ./courses rather than being repeated here.
 *
 * The interfaces record Pydantic's field order, which is the order that reaches the wire.
 * Four of the admin write endpoints answer with a hand-built dict instead of a model; those
 * are typed here too, with the keys in the order the dict literal spells them — which is not
 * always the order of the model they resemble.
 */
import { z } from "zod";
import { PyBool } from "./common";

// ---------------------------------------------------------------------------------------------
// Responses
// ---------------------------------------------------------------------------------------------

export interface BookLessonOut {
  id: number;
  unit_id: number;
  title: string;
  difficulty: string;
  video_url: string | null;
  text_content: string | null;
  /** 7th in the model, last in the table — `task_json` was added by a later migration. */
  task_json: string | null;
  order_index: number;
  is_published: boolean;
  /** Always false for an admin: the completions table is not even read for them. */
  is_completed: boolean;
  is_locked: boolean;
}

export interface BookUnitOut {
  id: number;
  topic_id: number;
  title: string;
  description: string | null;
  order_index: number;
  lessons: BookLessonOut[];
  pool_count: number;
  completed_lessons: number;
  total_lessons: number;
}

export interface BookChapterOut {
  id: number;
  course_id: number;
  title: string;
  description: string | null;
  order_index: number;
  units: BookUnitOut[];
}

export interface BookOut {
  id: number;
  title: string;
  description: string | null;
  cover_color: string;
  cover_image_url: string | null;
  order_index: number;
  is_published: boolean;
  coming_soon: boolean;
  chapters: BookChapterOut[];
  total_units: number;
  completed_units: number;
}

/** GET /books — the same course fields, with a chapter tally instead of the chapters. */
export interface BookSummary {
  id: number;
  title: string;
  description: string | null;
  cover_color: string;
  cover_image_url: string | null;
  order_index: number;
  is_published: boolean;
  coming_soon: boolean;
  chapter_count: number;
}

/** POST /books/{course_id}/chapters — a dict, and `course_id` sits third in it. */
export interface BookChapterCreated {
  id: number;
  title: string;
  course_id: number;
  order_index: number;
}

/** PATCH /books/{course_id}/chapters/{chapter_id} — the same dict minus `course_id`. */
export interface BookChapterUpdated {
  id: number;
  title: string;
  order_index: number;
}

/** POST .../units — `description` is last here, unlike BookUnitOut. */
export interface BookUnitCreated {
  id: number;
  topic_id: number;
  title: string;
  order_index: number;
  description: string | null;
}

/** PATCH .../units/{unit_id} — no `description` at all, even when the patch changed it. */
export interface BookUnitUpdated {
  id: number;
  title: string;
  order_index: number;
}

/** The lesson-complete route is a 200 with a bare flag, not the usual 204. */
export interface BookLessonCompleted {
  ok: boolean;
}

/** How many of the posted question ids were not already in the unit's pool. */
export interface BookPoolBulkResult {
  added: number;
}

// ---------------------------------------------------------------------------------------------
// Request bodies
// ---------------------------------------------------------------------------------------------

/** `BookUnit(topic_id=chapter_id, **data.model_dump())` — same shape as TopicCreate. */
export const BookUnitCreate = z.object({
  title: z.string(),
  description: z.string().nullable().optional(),
  order_index: z.number().int().default(0),
});
export type BookUnitCreate = z.infer<typeof BookUnitCreate>;

export const BookUnitUpdate = z.object({
  title: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  order_index: z.number().int().nullable().optional(),
});
export type BookUnitUpdate = z.infer<typeof BookUnitUpdate>;

/** `difficulty` is a bare `str`, so "banana" is stored as happily as "easy". */
export const BookLessonCreate = z.object({
  title: z.string(),
  difficulty: z.string().default("easy"),
  video_url: z.string().nullable().optional(),
  text_content: z.string().nullable().optional(),
  task_json: z.string().nullable().optional(),
  order_index: z.number().int().default(0),
  is_published: PyBool.default(true),
});
export type BookLessonCreate = z.infer<typeof BookLessonCreate>;

export const BookLessonUpdate = z.object({
  title: z.string().nullable().optional(),
  difficulty: z.string().nullable().optional(),
  video_url: z.string().nullable().optional(),
  text_content: z.string().nullable().optional(),
  task_json: z.string().nullable().optional(),
  order_index: z.number().int().nullable().optional(),
  is_published: PyBool.nullable().optional(),
});
export type BookLessonUpdate = z.infer<typeof BookLessonUpdate>;

export const BookPoolBulkRequest = z.object({
  question_ids: z.array(z.number().int()),
});
export type BookPoolBulkRequest = z.infer<typeof BookPoolBulkRequest>;

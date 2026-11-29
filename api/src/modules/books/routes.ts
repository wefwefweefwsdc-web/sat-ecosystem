/**
 * Port of backend/app/api/v1/endpoints/books.py — the "book courses".
 *
 * A book is a Course row with `is_book_course` set; its CourseTopics are chapters, each
 * chapter holds BookUnits, each unit holds BookLessons and a pool of question ids.
 *
 * Python behaviours reproduced deliberately rather than "fixed":
 *   - Only the two routes that look a course up by itself check `is_book_course`. Every admin
 *     route below `/chapters/{chapter_id}` walks the chain it was given — chapter→course for a
 *     chapter, unit→chapter for a unit, lesson→unit for a lesson — so `course_id` stops being
 *     checked one level down, and a wrong-but-existing `course_id` in a unit or lesson URL is
 *     simply ignored.
 *   - `DELETE .../pool/{question_id}` checks nothing at all and always answers 204, whether or
 *     not the unit, the question, or the row ever existed.
 *   - Chapters, units and lessons are ordered by `order_index` alone, with no `id` tie-break —
 *     the SQLAlchemy relationship's `order_by` — so rows sharing an index arrive in whatever
 *     order Postgres picks. The Python `sorted(..., key=order_index)` on top of that is stable,
 *     so it cannot change the order it was handed.
 *   - `all(...)` over an empty sequence is True: a unit with no easy lessons has `easy_done`
 *     set, which unlocks its medium lessons immediately. The same goes for medium → hard.
 *   - An admin never loads the completions table, so every lesson reads back
 *     `is_completed: false` for them — including lessons they have personally finished.
 *   - `add_pool_questions` never adds what it inserted to `existing_ids`, so the same question
 *     id repeated in one request is inserted once per repeat and counted once per repeat.
 *   - `complete_book_lesson` answers 200 `{"ok": true}`, not the 204 the other writes use.
 */
import { Hono } from "hono";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import {
  BookLessonCreate,
  BookLessonUpdate,
  BookPoolBulkRequest,
  BookUnitCreate,
  BookUnitUpdate,
  TopicCreate,
  TopicUpdate,
  type BookChapterCreated,
  type BookChapterOut,
  type BookChapterUpdated,
  type BookLessonCompleted,
  type BookLessonOut,
  type BookOut,
  type BookPoolBulkResult,
  type BookSummary,
  type BookUnitCreated,
  type BookUnitOut,
  type BookUnitUpdated,
} from "@sat/contracts";
import { db, schema } from "../../db/client";
import { notFound } from "../../lib/errors";
import { opensEveryLesson } from "../../lib/offlineTeacher";
import { pathInt, pathInts, validate } from "../../lib/validation";
import { activeUser, adminUser, type AuthEnv } from "../../middleware/auth";

const {
  book_lesson_completions,
  book_lessons,
  book_unit_pool,
  book_units,
  course_topics,
  courses,
} = schema;

type DbLesson = typeof book_lessons.$inferSelect;
type DbUnit = typeof book_units.$inferSelect;

/** FastAPI's 204 still carries the JSON content type its route was declared with. */
const NO_CONTENT = { "content-type": "application/json" } as const;

function toLesson(
  lesson: DbLesson,
  isCompleted: boolean,
  isLocked: boolean,
): BookLessonOut {
  return {
    id: lesson.id,
    unit_id: lesson.unit_id,
    title: lesson.title,
    difficulty: lesson.difficulty,
    video_url: lesson.video_url,
    text_content: lesson.text_content,
    task_json: lesson.task_json,
    order_index: lesson.order_index,
    is_published: lesson.is_published,
    is_completed: isCompleted,
    is_locked: isLocked,
  };
}

/** `_get_book_course` — the only 404 message this module ever sends for a course. */
async function bookCourse(courseId: number) {
  const course = await db.query.courses.findFirst({
    where: and(eq(courses.id, courseId), eq(courses.is_book_course, true)),
  });
  if (!course) throw notFound("Book not found");
  return course;
}

async function chapterOf(courseId: number, chapterId: number) {
  const topic = await db.query.course_topics.findFirst({
    where: and(
      eq(course_topics.id, chapterId),
      eq(course_topics.course_id, courseId),
    ),
  });
  if (!topic) throw notFound("Chapter not found");
  return topic;
}

async function unitOf(chapterId: number, unitId: number) {
  const unit = await db.query.book_units.findFirst({
    where: and(eq(book_units.id, unitId), eq(book_units.topic_id, chapterId)),
  });
  if (!unit) throw notFound("Unit not found");
  return unit;
}

async function lessonOf(unitId: number, lessonId: number) {
  const lesson = await db.query.book_lessons.findFirst({
    where: and(eq(book_lessons.id, lessonId), eq(book_lessons.unit_id, unitId)),
  });
  if (!lesson) throw notFound("Lesson not found");
  return lesson;
}

const now = () => new Date().toISOString();

export const booksRoutes = new Hono<AuthEnv>()

  // ─── Student ──────────────────────────────────────────────────────────────────────────────

  .get("/", activeUser, async (c) => {
    const user = c.get("user");
    const isAdmin = user.role === "ADMIN";

    const rows = await db
      .select()
      .from(courses)
      .where(
        isAdmin
          ? eq(courses.is_book_course, true)
          : and(
              eq(courses.is_book_course, true),
              eq(courses.is_published, true),
            ),
      )
      .orderBy(asc(courses.order_index));

    // `len(b.topics)` after a selectinload — one grouped count says the same thing.
    const counts = rows.length
      ? await db
          .select({
            course_id: course_topics.course_id,
            n: sql<number>`count(*)::int`,
          })
          .from(course_topics)
          .where(
            inArray(
              course_topics.course_id,
              rows.map((r) => r.id),
            ),
          )
          .groupBy(course_topics.course_id)
      : [];
    const chapterCount = new Map(counts.map((r) => [r.course_id, r.n]));

    const body: BookSummary[] = rows.map((b) => ({
      id: b.id,
      title: b.title,
      description: b.description,
      cover_color: b.cover_color,
      cover_image_url: b.cover_image_url,
      order_index: b.order_index,
      is_published: b.is_published,
      coming_soon: b.coming_soon,
      chapter_count: chapterCount.get(b.id) ?? 0,
    }));
    return c.json(body);
  })

  .get("/:course_id", activeUser, async (c) => {
    const courseId = pathInt(c, "course_id");
    const user = c.get("user");
    const isAdmin = user.role === "ADMIN";

    const course = await bookCourse(courseId);

    const topics = await db
      .select()
      .from(course_topics)
      .where(eq(course_topics.course_id, courseId))
      .orderBy(asc(course_topics.order_index));

    // One query for every unit in the book, ordered once — the grouping below keeps that order.
    const topicIds = topics.map((t) => t.id);
    const allUnits = topicIds.length
      ? await db
          .select()
          .from(book_units)
          .where(inArray(book_units.topic_id, topicIds))
          .orderBy(asc(book_units.order_index))
      : [];

    const unitIds = allUnits.map((u) => u.id);
    const allLessons = unitIds.length
      ? await db
          .select()
          .from(book_lessons)
          .where(inArray(book_lessons.unit_id, unitIds))
          .orderBy(asc(book_lessons.order_index))
      : [];
    const poolRows = unitIds.length
      ? await db
          .select({
            unit_id: book_unit_pool.unit_id,
            n: sql<number>`count(*)::int`,
          })
          .from(book_unit_pool)
          .where(inArray(book_unit_pool.unit_id, unitIds))
          .groupBy(book_unit_pool.unit_id)
      : [];
    const poolCount = new Map(poolRows.map((r) => [r.unit_id, r.n]));

    const lessonsByUnit = new Map<number, DbLesson[]>();
    for (const lesson of allLessons) {
      const list = lessonsByUnit.get(lesson.unit_id);
      if (list) list.push(lesson);
      else lessonsByUnit.set(lesson.unit_id, [lesson]);
    }

    const allLessonIds = allLessons.map((l) => l.id);
    const completedIds = new Set<number>();
    if (allLessonIds.length && !isAdmin) {
      const rows = await db
        .select({ lesson_id: book_lesson_completions.lesson_id })
        .from(book_lesson_completions)
        .where(
          and(
            eq(book_lesson_completions.user_id, user.id),
            inArray(book_lesson_completions.lesson_id, allLessonIds),
          ),
        );
      for (const r of rows) completedIds.add(r.lesson_id);
    }

    const unitsByTopic = new Map<number, DbUnit[]>();
    for (const unit of allUnits) {
      const list = unitsByTopic.get(unit.topic_id);
      if (list) list.push(unit);
      else unitsByTopic.set(unit.topic_id, [unit]);
    }

    const chapters: BookChapterOut[] = [];
    let totalUnits = 0;
    let completedUnits = 0;

    for (const topic of topics) {
      const unitsOut: BookUnitOut[] = [];
      for (const unit of unitsByTopic.get(topic.id) ?? []) {
        const published = (lessonsByUnit.get(unit.id) ?? []).filter(
          (l) => l.is_published || isAdmin,
        );
        const easyDone = published
          .filter((l) => l.difficulty === "easy")
          .every((l) => completedIds.has(l.id));
        const mediumDone = published
          .filter((l) => l.difficulty === "medium")
          .every((l) => completedIds.has(l.id));

        const lessonsOut: BookLessonOut[] = [];
        let unitCompleted = 0;
        let unitTotal = 0;
        for (const lesson of published) {
          const isCompleted = completedIds.has(lesson.id);
          // An offline teacher skips the easy → medium → hard order too (lib/offlineTeacher.ts).
          const isLocked = opensEveryLesson(user.role)
            ? false
            : lesson.difficulty === "medium"
              ? !easyDone
              : lesson.difficulty === "hard"
                ? !mediumDone
                : false;
          lessonsOut.push(toLesson(lesson, isCompleted, isLocked));
          unitTotal += 1;
          if (isCompleted) unitCompleted += 1;
        }

        unitsOut.push({
          id: unit.id,
          topic_id: unit.topic_id,
          title: unit.title,
          description: unit.description,
          order_index: unit.order_index,
          lessons: lessonsOut,
          pool_count: poolCount.get(unit.id) ?? 0,
          completed_lessons: unitCompleted,
          total_lessons: unitTotal,
        });
        totalUnits += 1;
        if (unitTotal > 0 && unitCompleted === unitTotal) completedUnits += 1;
      }

      chapters.push({
        id: topic.id,
        course_id: topic.course_id,
        title: topic.title,
        description: topic.description,
        order_index: topic.order_index,
        units: unitsOut,
      });
    }

    const body: BookOut = {
      id: course.id,
      title: course.title,
      description: course.description,
      cover_color: course.cover_color,
      cover_image_url: course.cover_image_url,
      order_index: course.order_index,
      is_published: course.is_published,
      coming_soon: course.coming_soon,
      chapters,
      total_units: totalUnits,
      completed_units: completedUnits,
    };
    return c.json(body);
  })

  .post(
    "/:course_id/chapters/:chapter_id/units/:unit_id/lessons/:lesson_id/complete",
    activeUser,
    async (c) => {
      const [courseId, chapterId, unitId, lessonId] = pathInts(
        c,
        "course_id",
        "chapter_id",
        "unit_id",
        "lesson_id",
      );
      const user = c.get("user");

      // The whole chain is checked here, unlike the admin routes below.
      const [lesson] = await db
        .select({ id: book_lessons.id })
        .from(book_lessons)
        .innerJoin(book_units, eq(book_lessons.unit_id, book_units.id))
        .innerJoin(course_topics, eq(book_units.topic_id, course_topics.id))
        .where(
          and(
            eq(book_lessons.id, lessonId),
            eq(book_lessons.unit_id, unitId),
            eq(book_units.topic_id, chapterId),
            eq(course_topics.course_id, courseId),
          ),
        );
      if (!lesson) throw notFound("Lesson not found");

      const existing = await db.query.book_lesson_completions.findFirst({
        where: and(
          eq(book_lesson_completions.user_id, user.id),
          eq(book_lesson_completions.lesson_id, lessonId),
        ),
      });
      if (!existing) {
        await db
          .insert(book_lesson_completions)
          .values({ user_id: user.id, lesson_id: lessonId });
      }

      const body: BookLessonCompleted = { ok: true };
      return c.json(body);
    },
  )

  // ─── Admin ────────────────────────────────────────────────────────────────────────────────

  .post(
    "/:course_id/chapters",
    adminUser,
    validate("json", TopicCreate),
    async (c) => {
      const courseId = pathInt(c, "course_id");
      const data = c.req.valid("json");
      await bookCourse(courseId);

      const [topic] = await db
        .insert(course_topics)
        .values({
          course_id: courseId,
          title: data.title,
          description: data.description ?? null,
          order_index: data.order_index,
        })
        .returning();

      const body: BookChapterCreated = {
        id: topic!.id,
        title: topic!.title,
        course_id: topic!.course_id,
        order_index: topic!.order_index,
      };
      return c.json(body, 201);
    },
  )

  .patch(
    "/:course_id/chapters/:chapter_id",
    adminUser,
    validate("json", TopicUpdate),
    async (c) => {
      const [courseId, chapterId] = pathInts(c, "course_id", "chapter_id");
      const data = c.req.valid("json");
      const topic = await chapterOf(courseId, chapterId);

      // `model_dump(exclude_none=True)`: an explicit null is dropped, and an empty patch never
      // touches the row at all — which is also why `updated_at` only moves when something did.
      const patch = {
        ...(data.title != null ? { title: data.title } : {}),
        ...(data.description != null ? { description: data.description } : {}),
        ...(data.order_index != null ? { order_index: data.order_index } : {}),
      };
      const updated = Object.keys(patch).length
        ? (
            await db
              .update(course_topics)
              .set({ ...patch, updated_at: now() })
              .where(eq(course_topics.id, chapterId))
              .returning()
          )[0]!
        : topic;

      const body: BookChapterUpdated = {
        id: updated.id,
        title: updated.title,
        order_index: updated.order_index,
      };
      return c.json(body);
    },
  )

  .delete("/:course_id/chapters/:chapter_id", adminUser, async (c) => {
    const [courseId, chapterId] = pathInts(c, "course_id", "chapter_id");
    await chapterOf(courseId, chapterId);
    // ON DELETE CASCADE carries the units, their lessons, completions and pool rows away.
    await db.delete(course_topics).where(eq(course_topics.id, chapterId));
    return c.body(null, 204, NO_CONTENT);
  })

  .post(
    "/:course_id/chapters/:chapter_id/units",
    adminUser,
    validate("json", BookUnitCreate),
    async (c) => {
      const [courseId, chapterId] = pathInts(c, "course_id", "chapter_id");
      const data = c.req.valid("json");
      await chapterOf(courseId, chapterId);

      const [unit] = await db
        .insert(book_units)
        .values({
          topic_id: chapterId,
          title: data.title,
          description: data.description ?? null,
          order_index: data.order_index,
        })
        .returning();

      const body: BookUnitCreated = {
        id: unit!.id,
        topic_id: unit!.topic_id,
        title: unit!.title,
        order_index: unit!.order_index,
        description: unit!.description,
      };
      return c.json(body, 201);
    },
  )

  .patch(
    "/:course_id/chapters/:chapter_id/units/:unit_id",
    adminUser,
    validate("json", BookUnitUpdate),
    async (c) => {
      // `course_id` is parsed and then never used — the lookup is unit → chapter only.
      const [, chapterId, unitId] = pathInts(
        c,
        "course_id",
        "chapter_id",
        "unit_id",
      );
      const data = c.req.valid("json");
      const unit = await unitOf(chapterId, unitId);

      const patch = {
        ...(data.title != null ? { title: data.title } : {}),
        ...(data.description != null ? { description: data.description } : {}),
        ...(data.order_index != null ? { order_index: data.order_index } : {}),
      };
      const updated = Object.keys(patch).length
        ? (
            await db
              .update(book_units)
              .set({ ...patch, updated_at: now() })
              .where(eq(book_units.id, unitId))
              .returning()
          )[0]!
        : unit;

      const body: BookUnitUpdated = {
        id: updated.id,
        title: updated.title,
        order_index: updated.order_index,
      };
      return c.json(body);
    },
  )

  .delete(
    "/:course_id/chapters/:chapter_id/units/:unit_id",
    adminUser,
    async (c) => {
      const [, chapterId, unitId] = pathInts(
        c,
        "course_id",
        "chapter_id",
        "unit_id",
      );
      await unitOf(chapterId, unitId);
      await db.delete(book_units).where(eq(book_units.id, unitId));
      return c.body(null, 204, NO_CONTENT);
    },
  )

  .post(
    "/:course_id/chapters/:chapter_id/units/:unit_id/lessons",
    adminUser,
    validate("json", BookLessonCreate),
    async (c) => {
      const [, chapterId, unitId] = pathInts(
        c,
        "course_id",
        "chapter_id",
        "unit_id",
      );
      const data = c.req.valid("json");
      await unitOf(chapterId, unitId);

      const [lesson] = await db
        .insert(book_lessons)
        .values({
          unit_id: unitId,
          title: data.title,
          difficulty: data.difficulty,
          video_url: data.video_url ?? null,
          text_content: data.text_content ?? null,
          task_json: data.task_json ?? null,
          order_index: data.order_index,
          is_published: data.is_published,
        })
        .returning();

      return c.json(toLesson(lesson!, false, false), 201);
    },
  )

  .patch(
    "/:course_id/chapters/:chapter_id/units/:unit_id/lessons/:lesson_id",
    adminUser,
    validate("json", BookLessonUpdate),
    async (c) => {
      const [, , unitId, lessonId] = pathInts(
        c,
        "course_id",
        "chapter_id",
        "unit_id",
        "lesson_id",
      );
      const data = c.req.valid("json");
      const lesson = await lessonOf(unitId, lessonId);

      const patch = {
        ...(data.title != null ? { title: data.title } : {}),
        ...(data.difficulty != null ? { difficulty: data.difficulty } : {}),
        ...(data.video_url != null ? { video_url: data.video_url } : {}),
        ...(data.text_content != null
          ? { text_content: data.text_content }
          : {}),
        ...(data.task_json != null ? { task_json: data.task_json } : {}),
        ...(data.order_index != null ? { order_index: data.order_index } : {}),
        ...(data.is_published != null
          ? { is_published: data.is_published }
          : {}),
      };
      const updated = Object.keys(patch).length
        ? (
            await db
              .update(book_lessons)
              .set({ ...patch, updated_at: now() })
              .where(eq(book_lessons.id, lessonId))
              .returning()
          )[0]!
        : lesson;

      return c.json(toLesson(updated, false, false));
    },
  )

  .delete(
    "/:course_id/chapters/:chapter_id/units/:unit_id/lessons/:lesson_id",
    adminUser,
    async (c) => {
      const [, , unitId, lessonId] = pathInts(
        c,
        "course_id",
        "chapter_id",
        "unit_id",
        "lesson_id",
      );
      await lessonOf(unitId, lessonId);
      await db.delete(book_lessons).where(eq(book_lessons.id, lessonId));
      return c.body(null, 204, NO_CONTENT);
    },
  )

  .post(
    "/:course_id/chapters/:chapter_id/units/:unit_id/pool/bulk",
    adminUser,
    validate("json", BookPoolBulkRequest),
    async (c) => {
      const [, chapterId, unitId] = pathInts(
        c,
        "course_id",
        "chapter_id",
        "unit_id",
      );
      const { question_ids } = c.req.valid("json");
      await unitOf(chapterId, unitId);

      const existing = await db
        .select({ question_id: book_unit_pool.question_id })
        .from(book_unit_pool)
        .where(eq(book_unit_pool.unit_id, unitId));
      const existingIds = new Set(existing.map((r) => r.question_id));

      // The Python loop never grows `existing_ids`, so a repeated id is inserted once per
      // repeat — and a question that does not exist trips the foreign key, a 500 on both sides.
      const toAdd = question_ids.filter((qid) => !existingIds.has(qid));
      if (toAdd.length) {
        await db
          .insert(book_unit_pool)
          .values(toAdd.map((qid) => ({ unit_id: unitId, question_id: qid })));
      }

      const body: BookPoolBulkResult = { added: toAdd.length };
      return c.json(body);
    },
  )

  .delete(
    "/:course_id/chapters/:chapter_id/units/:unit_id/pool/:question_id",
    adminUser,
    async (c) => {
      const [, , unitId, questionId] = pathInts(
        c,
        "course_id",
        "chapter_id",
        "unit_id",
        "question_id",
      );
      // No existence check anywhere in the Python: a delete that matches nothing is still 204.
      await db
        .delete(book_unit_pool)
        .where(
          and(
            eq(book_unit_pool.unit_id, unitId),
            eq(book_unit_pool.question_id, questionId),
          ),
        );
      return c.body(null, 204, NO_CONTENT);
    },
  );

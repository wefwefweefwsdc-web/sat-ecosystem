/**
 * Port of backend/app/api/v1/endpoints/vocabulary.py — the vocabulary shelf.
 *
 * Three things about the Python are worth naming, because the port reproduces them:
 *   - `/books`, `/books/{id}` and `/sets/{id}` take no auth dependency at all. They are open
 *     to anonymous callers on the live API, so they stay open here.
 *   - Books, sets and words are ordered by `order_index` alone, with no tie-break, so rows
 *     that share an index come back in whatever order Postgres feels like. Reproduced rather
 *     than "fixed": adding `id` to the ORDER BY would change today's output.
 *   - POST /sets/{set_id}/progress never checks that the set exists. A progress row for a
 *     missing set is rejected by the FK with a 500, exactly as it is today.
 */
import { Hono } from "hono";
import { asc, eq, inArray, sql } from "drizzle-orm";
import {
  BookImport,
  VocabQuizResultCreate,
  VocabularyProgressUpdate,
  type BookImportResult,
  type VocabQuizResultResponse,
  type VocabularyBookResponse,
  type VocabularyBookWithSets,
  type VocabularySetResponse,
  type VocabularySetWithWords,
  type VocabularyWordResponse,
} from "@sat/contracts";
import { db, schema } from "../../db/client";
import { badRequest, notFound } from "../../lib/errors";
import { iso } from "../../lib/serialize";
import { pathInt, validate } from "../../lib/validation";
import { activeUser, adminUser, getUser, type AuthEnv } from "../../middleware/auth";
import { vocabPassed } from "../analytics/weekly";

const {
  vocabulary_books,
  vocabulary_progress,
  vocabulary_sets,
  vocab_quiz_results,
  vocabulary_words,
} = schema;

type DbBook = typeof vocabulary_books.$inferSelect;
type DbSet = typeof vocabulary_sets.$inferSelect;
type DbWord = typeof vocabulary_words.$inferSelect;

function toWord(w: DbWord): VocabularyWordResponse {
  return {
    word: w.word,
    definition: w.definition,
    example_sentence: w.example_sentence,
    part_of_speech: w.part_of_speech,
    order_index: w.order_index,
    id: w.id,
    set_id: w.set_id,
  };
}

function toSet(s: DbSet, wordCount: number): VocabularySetResponse {
  return {
    title: s.title,
    order_index: s.order_index,
    id: s.id,
    book_id: s.book_id,
    created_at: iso(s.created_at)!,
    word_count: wordCount,
  };
}

function toBook(b: DbBook, setCount: number): VocabularyBookResponse {
  return {
    title: b.title,
    description: b.description,
    cover_color: b.cover_color,
    order_index: b.order_index,
    is_published: b.is_published,
    id: b.id,
    created_at: iso(b.created_at)!,
    set_count: setCount,
  };
}

export const vocabularyRoutes = new Hono<AuthEnv>()

  .get("/books", async (c) => {
    const books = await db
      .select()
      .from(vocabulary_books)
      .where(eq(vocabulary_books.is_published, true))
      .orderBy(asc(vocabulary_books.order_index));
    if (books.length === 0) return c.json([] as VocabularyBookResponse[]);

    // selectinload(VocabularyBook.sets) is one IN query; only the length is ever read.
    const counts = await db
      .select({
        book_id: vocabulary_sets.book_id,
        n: sql<number>`count(*)::int`,
      })
      .from(vocabulary_sets)
      .where(
        inArray(
          vocabulary_sets.book_id,
          books.map((b) => b.id),
        ),
      )
      .groupBy(vocabulary_sets.book_id);
    const byBook = new Map(counts.map((r) => [r.book_id, r.n]));

    return c.json(books.map((b) => toBook(b, byBook.get(b.id) ?? 0)));
  })

  .get("/books/:book_id", async (c) => {
    const bookId = pathInt(c, "book_id");
    const book = await db.query.vocabulary_books.findFirst({
      where: (t, { and, eq: e }) =>
        and(e(t.id, bookId), e(t.is_published, true)),
    });
    if (!book) throw notFound("Book not found");

    const sets = await db
      .select()
      .from(vocabulary_sets)
      .where(eq(vocabulary_sets.book_id, book.id))
      .orderBy(asc(vocabulary_sets.order_index));

    const counts = sets.length
      ? await db
          .select({
            set_id: vocabulary_words.set_id,
            n: sql<number>`count(*)::int`,
          })
          .from(vocabulary_words)
          .where(
            inArray(
              vocabulary_words.set_id,
              sets.map((s) => s.id),
            ),
          )
          .groupBy(vocabulary_words.set_id)
      : [];
    const bySet = new Map(counts.map((r) => [r.set_id, r.n]));

    const body: VocabularyBookWithSets = {
      ...toBook(book, sets.length),
      sets: sets.map((s) => toSet(s, bySet.get(s.id) ?? 0)),
    };
    return c.json(body);
  })

  .get("/sets/:set_id", async (c) => {
    const setId = pathInt(c, "set_id");
    const set = await db.query.vocabulary_sets.findFirst({
      where: eq(vocabulary_sets.id, setId),
    });
    if (!set) throw notFound("Set not found");

    const words = await db
      .select()
      .from(vocabulary_words)
      .where(eq(vocabulary_words.set_id, set.id))
      .orderBy(asc(vocabulary_words.order_index));

    const body: VocabularySetWithWords = {
      ...toSet(set, words.length),
      words: words.map(toWord),
    };
    return c.json(body);
  })

  .post(
    "/sets/:set_id/progress",
    activeUser,
    validate("json", VocabularyProgressUpdate),
    async (c) => {
      const setId = pathInt(c, "set_id");
      const { words_mastered } = c.req.valid("json");
      const user = c.get("user");
      const now = new Date().toISOString();

      // The Python does SELECT-then-INSERT-or-UPDATE; the unique constraint lets us say that
      // in one statement, with the same end state.
      await db
        .insert(vocabulary_progress)
        .values({
          user_id: user.id,
          set_id: setId,
          words_mastered,
          last_studied_at: now,
        })
        .onConflictDoUpdate({
          target: [vocabulary_progress.user_id, vocabulary_progress.set_id],
          set: { words_mastered, last_studied_at: now },
        });

      return c.json({ status: "ok" });
    },
  )

  /**
   * A finished RW quiz round (the study page's learn mode). One row per round; the weekly
   * rating counts a set once a round reaches 70%. The set must exist and the round cannot be
   * longer than the set has words.
   */
  .post(
    "/sets/:set_id/quiz-result",
    activeUser,
    validate("json", VocabQuizResultCreate),
    async (c) => {
      const setId = pathInt(c, "set_id");
      const { score_correct, score_total } = c.req.valid("json");
      const [set] = await db
        .select({ id: vocabulary_sets.id, words: sql<number>`(SELECT count(*)::int FROM vocabulary_words w WHERE w.set_id = ${setId})` })
        .from(vocabulary_sets)
        .where(eq(vocabulary_sets.id, setId))
        .limit(1);
      if (!set) throw notFound("Vocabulary set not found");
      if (score_correct > score_total) throw badRequest("score_correct cannot exceed score_total");
      if (score_total > set.words) throw badRequest("score_total exceeds the set's word count");

      const [row] = await db
        .insert(vocab_quiz_results)
        .values({ user_id: getUser(c).id, set_id: setId, score_correct, score_total })
        .returning();
      const body: VocabQuizResultResponse = {
        id: row!.id,
        set_id: row!.set_id,
        score_correct: row!.score_correct,
        score_total: row!.score_total,
        passed: vocabPassed(row!.score_correct, row!.score_total),
        completed_at: iso(row!.completed_at)!,
      };
      return c.json(body, 201);
    },
  )

  .delete("/books/:book_id", adminUser, async (c) => {
    const bookId = pathInt(c, "book_id");
    const book = await db.query.vocabulary_books.findFirst({
      where: eq(vocabulary_books.id, bookId),
    });
    if (!book) throw notFound("Book not found");
    // cascade="all, delete-orphan" on the ORM side, ON DELETE CASCADE on the FK — same result.
    await db.delete(vocabulary_books).where(eq(vocabulary_books.id, bookId));
    return c.body(null, 204, { "content-type": "application/json" }); // FastAPI sends the header on 204 too
  })

  .post("/import", adminUser, validate("json", BookImport), async (c) => {
    const data = c.req.valid("json");

    const bookId = await db.transaction(async (tx) => {
      const [book] = await tx
        .insert(vocabulary_books)
        .values({
          title: data.title,
          description: data.description ?? null,
          cover_color: data.cover_color,
          is_published: true,
        })
        .returning({ id: vocabulary_books.id });

      for (const [setIdx, setData] of data.sets.entries()) {
        const [vocabSet] = await tx
          .insert(vocabulary_sets)
          .values({
            book_id: book!.id,
            title: setData.title,
            order_index: setIdx,
          })
          .returning({ id: vocabulary_sets.id });

        if (setData.words.length) {
          await tx.insert(vocabulary_words).values(
            setData.words.map((w, wordIdx) => ({
              set_id: vocabSet!.id,
              word: w.word,
              definition: w.definition,
              example_sentence: w.example_sentence ?? null,
              part_of_speech: w.part_of_speech ?? null,
              order_index: wordIdx,
            })),
          );
        }
      }
      return book!.id;
    });

    const body: BookImportResult = {
      status: "imported",
      book_id: bookId,
      sets: data.sets.length,
    };
    return c.json(body, 201);
  });

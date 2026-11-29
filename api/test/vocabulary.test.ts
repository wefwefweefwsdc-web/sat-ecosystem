/**
 * There is no backend/tests/test_vocabulary.py, so this suite is written against the Python
 * source itself: the three open reads, the progress upsert, the admin import and the admin
 * delete, plus the ordering and the 404 wording the routes promise.
 *
 * Fixture rows carry a `[bun-test]` marker in their title so cleanup can find them again.
 */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { and, asc, eq, inArray, like, sql } from "drizzle-orm";
import { db, schema } from "../src/db/client";
import { MIGRATIONS } from "../src/db/migrations";
import {
  authHeaders,
  cleanup,
  del,
  get,
  post,
  testAdmin,
  testStudent,
  tokenFor,
} from "./helpers";

const MARK = "[bun-test]";

let adminToken: string;
let studentToken: string;
let student: Awaited<ReturnType<typeof testStudent>>;

const admin = () => ({ headers: authHeaders(adminToken) });
const asStudent = () => ({ headers: authHeaders(studentToken) });

async function cleanupVocab() {
  // Sets, words and progress cascade from the book.
  await db
    .delete(schema.vocabulary_books)
    .where(like(schema.vocabulary_books.title, `%${MARK}`));
}

beforeEach(async () => {
  await cleanup();
  await cleanupVocab();
  adminToken = await tokenFor(await testAdmin());
  student = await testStudent();
  studentToken = await tokenFor(student);
});

afterAll(async () => {
  await cleanup();
  await cleanupVocab();
});

interface BookOptions {
  title?: string;
  order_index?: number;
  is_published?: boolean;
  description?: string | null;
  cover_color?: string;
}

async function createBook(o: BookOptions = {}) {
  const now = new Date().toISOString();
  const [book] = await db
    .insert(schema.vocabulary_books)
    .values({
      title: `${o.title ?? "Essential Words"} ${MARK}`,
      description: o.description ?? "Two hundred words worth knowing",
      cover_color: o.cover_color ?? "#4F46E5",
      order_index: o.order_index ?? 0,
      is_published: o.is_published ?? true,
      created_at: now,
      updated_at: now,
    })
    .returning();
  return book!;
}

async function createSet(bookId: number, title: string, orderIndex = 0) {
  const now = new Date().toISOString();
  const [set] = await db
    .insert(schema.vocabulary_sets)
    .values({
      book_id: bookId,
      title,
      order_index: orderIndex,
      created_at: now,
      updated_at: now,
    })
    .returning();
  return set!;
}

async function createWord(setId: number, word: string, orderIndex = 0) {
  const [row] = await db
    .insert(schema.vocabulary_words)
    .values({
      set_id: setId,
      word,
      definition: `the definition of ${word}`,
      example_sentence: `A sentence using ${word}.`,
      part_of_speech: "noun",
      order_index: orderIndex,
    })
    .returning();
  return row!;
}

describe("GET /vocabulary/books", () => {
  test("lists published books with a set count, no auth needed", async () => {
    const book = await createBook();
    await createSet(book.id, "Unit 1", 0);
    await createSet(book.id, "Unit 2", 1);

    const res = await get("/vocabulary/books");
    expect(res.status).toBe(200);
    const body = await res.json();
    const mine = body.find((b: any) => b.id === book.id);
    expect(mine).toMatchObject({
      title: book.title,
      description: "Two hundred words worth knowing",
      cover_color: "#4F46E5",
      order_index: 0,
      is_published: true,
      set_count: 2,
    });
    expect(typeof mine.created_at).toBe("string");
  });

  test("hides unpublished books", async () => {
    const hidden = await createBook({ title: "Draft", is_published: false });
    const body = await (await get("/vocabulary/books")).json();
    expect(body.some((b: any) => b.id === hidden.id)).toBe(false);
  });

  test("orders by order_index", async () => {
    const second = await createBook({ title: "Second", order_index: 9001 });
    const first = await createBook({ title: "First", order_index: 9000 });
    const body = await (await get("/vocabulary/books")).json();
    const ids = body.map((b: any) => b.id);
    expect(ids.indexOf(first.id)).toBeLessThan(ids.indexOf(second.id));
  });

  test("a book with no sets reports set_count 0", async () => {
    const book = await createBook({ title: "Empty" });
    const body = await (await get("/vocabulary/books")).json();
    expect(body.find((b: any) => b.id === book.id).set_count).toBe(0);
  });
});

describe("GET /vocabulary/books/{id}", () => {
  test("returns the sets with word counts but without the words", async () => {
    const book = await createBook();
    const one = await createSet(book.id, "Unit 1", 0);
    const two = await createSet(book.id, "Unit 2", 1);
    await createWord(one.id, "alacrity", 0);
    await createWord(one.id, "brevity", 1);
    await createWord(two.id, "candor", 0);

    const res = await get(`/vocabulary/books/${book.id}`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.set_count).toBe(2);
    expect(body.sets.map((s: any) => [s.id, s.title, s.word_count])).toEqual([
      [one.id, "Unit 1", 2],
      [two.id, "Unit 2", 1],
    ]);
    expect(body.sets[0].words).toBeUndefined();
  });

  test("404s for an unpublished book", async () => {
    const hidden = await createBook({ title: "Draft", is_published: false });
    const res = await get(`/vocabulary/books/${hidden.id}`);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ detail: "Book not found" });
  });

  test("404s for an unknown id", async () => {
    expect((await get("/vocabulary/books/99999999")).status).toBe(404);
  });

  test("422s on a non-integer id", async () => {
    const res = await get("/vocabulary/books/abc");
    expect(res.status).toBe(422);
    expect((await res.json()).detail[0]).toMatchObject({
      type: "int_parsing",
      loc: ["path", "book_id"],
    });
  });
});

describe("GET /vocabulary/sets/{id}", () => {
  test("returns the words in order_index order", async () => {
    const book = await createBook();
    const set = await createSet(book.id, "Unit 1");
    const second = await createWord(set.id, "brevity", 1);
    const first = await createWord(set.id, "alacrity", 0);

    const res = await get(`/vocabulary/sets/${set.id}`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.word_count).toBe(2);
    expect(body.words.map((w: any) => w.id)).toEqual([first.id, second.id]);
    expect(body.words[0]).toMatchObject({
      word: "alacrity",
      definition: "the definition of alacrity",
      example_sentence: "A sentence using alacrity.",
      part_of_speech: "noun",
      order_index: 0,
      set_id: set.id,
    });
  });

  test("a set inside an unpublished book is still readable — the route never checks", async () => {
    const hidden = await createBook({ title: "Draft", is_published: false });
    const set = await createSet(hidden.id, "Unit 1");
    expect((await get(`/vocabulary/sets/${set.id}`)).status).toBe(200);
  });

  test("404s for an unknown id", async () => {
    const res = await get("/vocabulary/sets/99999999");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ detail: "Set not found" });
  });
});

describe("POST /vocabulary/sets/{id}/progress", () => {
  test("creates then updates the row for the caller", async () => {
    const book = await createBook();
    const set = await createSet(book.id, "Unit 1");

    const first = await post(`/vocabulary/sets/${set.id}/progress`, {
      json: { words_mastered: { "1": true } },
      ...asStudent(),
    });
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ status: "ok" });

    const second = await post(`/vocabulary/sets/${set.id}/progress`, {
      json: { words_mastered: { "1": true, "2": true } },
      ...asStudent(),
    });
    expect(second.status).toBe(200);

    const rows = await db
      .select()
      .from(schema.vocabulary_progress)
      .where(
        and(
          eq(schema.vocabulary_progress.user_id, student.id),
          eq(schema.vocabulary_progress.set_id, set.id),
        ),
      );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.words_mastered).toEqual({ "1": true, "2": true });
    expect(rows[0]!.last_studied_at).not.toBeNull();
  });

  test("words_mastered defaults to {}", async () => {
    const book = await createBook();
    const set = await createSet(book.id, "Unit 1");
    const res = await post(`/vocabulary/sets/${set.id}/progress`, {
      json: {},
      ...asStudent(),
    });
    expect(res.status).toBe(200);
    const [row] = await db
      .select()
      .from(schema.vocabulary_progress)
      .where(eq(schema.vocabulary_progress.set_id, set.id));
    expect(row!.words_mastered).toEqual({});
  });

  test("requires authentication", async () => {
    const book = await createBook();
    const set = await createSet(book.id, "Unit 1");
    const res = await post(`/vocabulary/sets/${set.id}/progress`, {
      json: { words_mastered: {} },
    });
    expect(res.status).toBe(401);
  });

  // Pydantic reads booleans leniently, and the live backend was asked value by value: "yes",
  // "on", "t" and 1 are all `true` there, so they have to be `true` here too.
  test("coerces the loose booleans Pydantic accepts", async () => {
    const book = await createBook();
    const set = await createSet(book.id, "Unit 1");
    const res = await post(`/vocabulary/sets/${set.id}/progress`, {
      json: {
        words_mastered: { "1": "yes", "2": "OFF", "3": 1, "4": 0, "5": true },
      },
      ...asStudent(),
    });
    expect(res.status).toBe(200);

    const [row] = await db
      .select()
      .from(schema.vocabulary_progress)
      .where(eq(schema.vocabulary_progress.set_id, set.id));
    expect(row!.words_mastered).toEqual({
      "1": true,
      "2": false,
      "3": true,
      "4": false,
      "5": true,
    });
  });

  test("422s bool_parsing on a word that is not a boolean at all", async () => {
    const book = await createBook();
    const set = await createSet(book.id, "Unit 1");
    const res = await post(`/vocabulary/sets/${set.id}/progress`, {
      json: { words_mastered: { "1": "maybe" } },
      ...asStudent(),
    });
    expect(res.status).toBe(422);
    const body = (await res.json()) as {
      detail: { type: string; loc: string[] }[];
    };
    expect(body.detail[0]!.type).toBe("bool_parsing");
    expect(body.detail[0]!.loc).toEqual(["body", "words_mastered", "1"]);
  });

  test("422s bool_type on null, the way Pydantic separates the two", async () => {
    const book = await createBook();
    const set = await createSet(book.id, "Unit 1");
    const res = await post(`/vocabulary/sets/${set.id}/progress`, {
      json: { words_mastered: { "1": null } },
      ...asStudent(),
    });
    expect(res.status).toBe(422);
    const body = (await res.json()) as {
      detail: { type: string; msg: string }[];
    };
    expect(body.detail[0]!.type).toBe("bool_type");
    expect(body.detail[0]!.msg).toBe("Input should be a valid boolean");
  });
});

describe("POST /vocabulary/import", () => {
  test("creates the book, its sets and their words in order", async () => {
    const res = await post("/vocabulary/import", {
      json: {
        title: `Imported ${MARK}`,
        description: "From a JSON file",
        cover_color: "#00356B",
        sets: [
          {
            title: "Unit 1",
            words: [
              {
                word: "alacrity",
                definition: "brisk eagerness",
                part_of_speech: "noun",
              },
              {
                word: "brevity",
                definition: "shortness",
                example_sentence: "Brevity is a virtue.",
              },
            ],
          },
          {
            title: "Unit 2",
            words: [{ word: "candor", definition: "frankness" }],
          },
        ],
      },
      ...admin(),
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body).toMatchObject({ status: "imported", sets: 2 });

    const detail = await (
      await get(`/vocabulary/books/${body.book_id}`)
    ).json();
    expect(detail.cover_color).toBe("#00356B");
    expect(detail.is_published).toBe(true);
    expect(
      detail.sets.map((s: any) => [s.title, s.order_index, s.word_count]),
    ).toEqual([
      ["Unit 1", 0, 2],
      ["Unit 2", 1, 1],
    ]);

    const unit1 = await (
      await get(`/vocabulary/sets/${detail.sets[0].id}`)
    ).json();
    expect(unit1.words.map((w: any) => [w.word, w.order_index])).toEqual([
      ["alacrity", 0],
      ["brevity", 1],
    ]);
    expect(unit1.words[0].example_sentence).toBeNull();
    expect(unit1.words[1].part_of_speech).toBeNull();
  });

  test("cover_color defaults to #4F46E5", async () => {
    const res = await post("/vocabulary/import", {
      json: { title: `Plain ${MARK}`, sets: [] },
      ...admin(),
    });
    const body = await res.json();
    const detail = await (
      await get(`/vocabulary/books/${body.book_id}`)
    ).json();
    expect(detail.cover_color).toBe("#4F46E5");
    expect(detail.set_count).toBe(0);
  });

  test("students are forbidden", async () => {
    const res = await post("/vocabulary/import", {
      json: { title: `Nope ${MARK}`, sets: [] },
      ...asStudent(),
    });
    expect(res.status).toBe(403);
  });

  test("422s when sets is missing", async () => {
    const res = await post("/vocabulary/import", {
      json: { title: `Nope ${MARK}` },
      ...admin(),
    });
    expect(res.status).toBe(422);
    expect((await res.json()).detail[0]).toMatchObject({
      type: "missing",
      loc: ["body", "sets"],
    });
  });
});

describe("DELETE /vocabulary/books/{id}", () => {
  test("removes the book and cascades to its sets and words", async () => {
    const book = await createBook();
    const set = await createSet(book.id, "Unit 1");
    await createWord(set.id, "alacrity");

    const res = await del(`/vocabulary/books/${book.id}`, admin());
    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");

    expect(
      await db
        .select()
        .from(schema.vocabulary_sets)
        .where(eq(schema.vocabulary_sets.id, set.id)),
    ).toHaveLength(0);
    expect(
      await db
        .select()
        .from(schema.vocabulary_words)
        .where(eq(schema.vocabulary_words.set_id, set.id)),
    ).toHaveLength(0);
  });

  test("deletes an unpublished book too", async () => {
    const book = await createBook({ title: "Draft", is_published: false });
    expect((await del(`/vocabulary/books/${book.id}`, admin())).status).toBe(
      204,
    );
  });

  test("404s for an unknown id", async () => {
    const res = await del("/vocabulary/books/99999999", admin());
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ detail: "Book not found" });
  });

  test("students are forbidden", async () => {
    const book = await createBook();
    expect(
      (await del(`/vocabulary/books/${book.id}`, asStudent())).status,
    ).toBe(403);
  });
});

/**
 * The deploy's mixing of A-Z books, taken from the list the deploy runs. Narrowed to this
 * suite's books: run whole, it would reach every A-Z book in the development database.
 */
describe("migration: A-Z books are dealt across their units", () => {
  const BACKUP = MIGRATIONS.filter((s) => s.includes("CREATE TABLE IF NOT EXISTS vocabulary_words_az_backup"));
  const MIX = MIGRATIONS.filter((s) => s.includes("az_books AS") && s.includes("UPDATE vocabulary_words"));

  async function runMix(bookIds: number[]): Promise<number> {
    expect(BACKUP).toHaveLength(1);
    expect(MIX).toHaveLength(1);
    await db.execute(sql.raw(BACKUP[0]!));
    const res = await db.execute(sql.raw(`${MIX[0]} AND d.book_id IN (${bookIds.map(Number).join(", ")})`));
    return (res as unknown as { count: number }).count;
  }

  /** 100 words, four to a letter from a to y, so A-Z order puts a-f in Unit 1. */
  const LETTERS = "abcdefghijklmnopqrstuvwxy";
  const WORDS = [...LETTERS].flatMap((l) => [1, 2, 3, 4].map((n) => `${l}${"xyz".repeat(n)}word`));

  /** A book of four 25-word units holding `words` in the order given. */
  async function bookOf(title: string, words: string[]) {
    const book = await createBook({ title });
    const sets = [];
    for (let s = 0; s < 4; s++) {
      const set = await createSet(book.id, `Unit ${s + 1}`, s);
      sets.push(set);
      for (let i = 0; i < 25; i++) await createWord(set.id, words[s * 25 + i]!, i);
    }
    return { book, sets };
  }

  async function wordsOf(setIds: number[]) {
    return db
      .select()
      .from(schema.vocabulary_words)
      .where(inArray(schema.vocabulary_words.set_id, setIds))
      .orderBy(asc(schema.vocabulary_words.set_id), asc(schema.vocabulary_words.order_index));
  }

  test("every unit of an A-Z book ends up holding the whole alphabet", async () => {
    const { book, sets } = await bookOf("A to Z", WORDS);
    const before = await wordsOf(sets.map((s) => s.id));
    expect(new Set(before.filter((w) => w.set_id === sets[0]!.id).map((w) => w.word[0])).size).toBe(7);

    expect(await runMix([book.id])).toBeGreaterThan(0);

    const after = await wordsOf(sets.map((s) => s.id));
    // Same words, same ids: nothing was re-created, so progress keyed by word id still fits.
    expect(after.map((w) => w.id).sort()).toEqual(before.map((w) => w.id).sort());
    for (const set of sets) {
      const unit = after.filter((w) => w.set_id === set.id);
      expect(unit).toHaveLength(25);
      expect(unit.map((w) => w.order_index)).toEqual([...Array(25).keys()]);
      // Unit k took every 4th word, so one of each letter.
      expect(new Set(unit.map((w) => w.word[0])).size).toBe(25);
      // ...and not handed out in A-Z order either.
      const letters = unit.map((w) => w.word[0]!);
      expect(letters).not.toEqual([...letters].sort());
    }
  });

  test("a second run moves nothing, so it is safe on every deploy", async () => {
    const { book, sets } = await bookOf("A to Z twice", WORDS);
    await runMix([book.id]);
    const once = await wordsOf(sets.map((s) => s.id));
    expect(await runMix([book.id])).toBe(0);
    expect(await wordsOf(sets.map((s) => s.id))).toEqual(once);
  });

  test("a book in any other order is left exactly as it is", async () => {
    // Every 37th word round the list: a fixed order with no A-Z run to it.
    const scrambled = WORDS.map((_, i) => WORDS[(i * 37) % WORDS.length]!);
    const { book, sets } = await bookOf("By topic", scrambled);
    const before = await wordsOf(sets.map((s) => s.id));
    expect(await runMix([book.id])).toBe(0);
    expect(await wordsOf(sets.map((s) => s.id))).toEqual(before);
  });
});

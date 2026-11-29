/**
 * `retag.py` has no pytest file, so this is new coverage rather than a port.
 *
 * One rule governs the whole file: **the tagger is never actually started here.** A real run
 * rewrites `skill_tags` on every untagged question in the database it is pointed at, and this
 * suite runs against a developer's own Postgres. What is safe to exercise is the 503 that comes
 * back when no AI key is configured, the status object, and the preview — which is the
 * interesting half anyway, because the preview reproduces the two predicates
 * (`_has_official_tag` and `_is_valid`) that decide what a run would touch, and those are where
 * a port goes wrong. If an AI key *is* configured on this machine, the start-route tests skip
 * rather than quietly measuring something else.
 */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { eq, inArray } from "drizzle-orm";
import { settings } from "../src/config";
import { db, schema } from "../src/db/client";
import { ALL_OFFICIAL_TOPICS, DOMAIN_TOPICS } from "../src/lib/satTopics";
import {
  authHeaders,
  cleanup,
  cleanupSat,
  createFullSat,
  get,
  post,
  type SatFixture,
  testAdmin,
  testStudent,
  tokenFor,
} from "./helpers";

const START = "/admin/retag-questions";
const STATUS = "/admin/retag-questions/status";
const PREVIEW = "/admin/retag-questions/preview";

/** A key here would mean a real run against a real bank, so the start route is left alone. */
const KEYLESS = settings.ai_api_key === "";

let adminToken: string;
let studentToken: string;
let sat: SatFixture;
/** How many questions the current fixture wrote, for the `total_questions` assertions. */
let seeded = 0;

beforeEach(async () => {
  await cleanup();
  await cleanupSat();
  adminToken = await tokenFor(await testAdmin());
  studentToken = await tokenFor(await testStudent());
});

afterAll(async () => {
  await cleanup();
  await cleanupSat();
});

const asAdmin = () => authHeaders(adminToken);
const asStudent = () => authHeaders(studentToken);

const preview = () => post(PREVIEW, { headers: asAdmin() });

/** One official topic, for the has-an-official-tag predicate. */
const OFFICIAL_TOPIC = DOMAIN_TOPICS["algebra"]![0]!;

/**
 * A fixture with every question pushed out of the tagger's reach — no domain, so none of them
 * are counted — leaving each test free to put back exactly the rows it wants counted.
 */
async function blankSlate(rw = 1, math = 1): Promise<void> {
  sat = await createFullSat(rw, math);
  const rows = await db
    .update(schema.questions)
    .set({ domain: null })
    .where(
      inArray(
        schema.questions.module_id,
        sat.modules.map((m) => m.id),
      ),
    )
    .returning({ id: schema.questions.id });
  seeded = rows.length;
}

/** Bend one of the first module's questions into whatever shape the predicate under test needs. */
async function shape(
  index: number,
  values: Partial<typeof schema.questions.$inferInsert>,
): Promise<void> {
  const rows = await db
    .select({ id: schema.questions.id })
    .from(schema.questions)
    .where(eq(schema.questions.module_id, sat.first.id))
    .orderBy(schema.questions.question_number);
  await db.update(schema.questions).set(values).where(eq(schema.questions.id, rows[index]!.id));
}

/**
 * The preview counts the whole table, so a bare number out of it says nothing on a machine that
 * already holds questions. Every test below takes a baseline, writes its rows, and reads the
 * movement.
 */
async function delta(write: () => Promise<void>): Promise<Record<string, number>> {
  const before = await (await preview()).json();
  await write();
  const after = await (await preview()).json();
  const out: Record<string, number> = {};
  for (const key of Object.keys(after)) out[key] = after[key] - before[key];
  return out;
}

describe("who may reach the tagger", () => {
  test("anonymous gets 401 on status and preview", async () => {
    for (const res of [await get(STATUS), await post(PREVIEW)]) {
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ detail: "Not authenticated" });
    }
  });

  test("a student gets 403 on status and preview", async () => {
    for (const res of [
      await get(STATUS, { headers: asStudent() }),
      await post(PREVIEW, { headers: asStudent() }),
    ]) {
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ detail: "Insufficient permissions" });
    }
  });

  test("the role guard answers before the body is read", async () => {
    const res = await post(START, { json: { limit: "all of them" }, headers: asStudent() });
    expect(res.status).toBe(403);
  });

  test("and before the key check, so a student never learns whether one is configured", async () => {
    const res = await post(START, { headers: asStudent() });
    expect(res.status).toBe(403);
  });
});

describe("GET /admin/retag-questions/status", () => {
  test("an idle tagger reports six fields and nothing else", async () => {
    const res = await get(STATUS, { headers: asAdmin() });
    expect(res.status).toBe(200);
    expect(Object.keys(await res.json())).toEqual([
      "running",
      "done",
      "total",
      "errors",
      "skipped",
      "last_error",
    ]);
  });

  test("nothing has run, so it is idle and empty", async () => {
    const body = await (await get(STATUS, { headers: asAdmin() })).json();
    expect(body).toEqual({
      running: false,
      done: 0,
      total: 0,
      errors: 0,
      skipped: 0,
      last_error: null,
    });
  });

  test("reading it twice does not change it — the reader never resets it", async () => {
    const first = await (await get(STATUS, { headers: asAdmin() })).json();
    const second = await (await get(STATUS, { headers: asAdmin() })).json();
    expect(second).toEqual(first);
  });
});

describe("POST /admin/retag-questions with no key configured", () => {
  test.if(KEYLESS)("says so, with a 503 rather than a silent no-op", async () => {
    const res = await post(START, { headers: asAdmin() });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ detail: "AI_API_KEY not configured." });
  });

  test.if(KEYLESS)("a body is optional — sending none is the same as sending {}", async () => {
    const withNone = await post(START, { headers: asAdmin() });
    const withEmpty = await post(START, { json: {}, headers: asAdmin() });
    expect(withEmpty.status).toBe(withNone.status);
    expect(await withEmpty.json()).toEqual(await withNone.json());
  });

  test.if(KEYLESS)("a limit is accepted and then refused for the same reason", async () => {
    const res = await post(START, { json: { limit: 5 }, headers: asAdmin() });
    expect(res.status).toBe(503);
  });

  test.if(KEYLESS)("an explicit null limit is the same as no limit", async () => {
    const res = await post(START, { json: { limit: null }, headers: asAdmin() });
    expect(res.status).toBe(503);
  });

  test.if(KEYLESS)("the body is validated first, so a bad limit is a 422 not a 503", async () => {
    const res = await post(START, { json: { limit: "all of them" }, headers: asAdmin() });
    expect(res.status).toBe(422);
    const detail = (await res.json()).detail;
    expect(detail[0].loc).toEqual(["body", "limit"]);
    expect(detail[0].type).toBe("int_parsing");
  });

  test.if(KEYLESS)("a fractional limit is a 422 too — the field is an int", async () => {
    const res = await post(START, { json: { limit: 2.5 }, headers: asAdmin() });
    expect(res.status).toBe(422);
    expect((await res.json()).detail[0].type).toBe("int_from_float");
  });

  test.if(KEYLESS)("the refusal left the status untouched", async () => {
    await post(START, { headers: asAdmin() });
    const body = await (await get(STATUS, { headers: asAdmin() })).json();
    expect(body.running).toBe(false);
    expect(body.total).toBe(0);
  });
});

describe("POST /admin/retag-questions/preview", () => {
  test("it answers with five counts, in the order the handler writes them", async () => {
    const res = await preview();
    expect(res.status).toBe(200);
    expect(Object.keys(await res.json())).toEqual([
      "total_questions",
      "already_tagged",
      "needs_tagging",
      "invalid",
      "missing_images",
    ]);
  });

  test("it changed nothing — it is a preview, not a dry run with side effects", async () => {
    sat = await createFullSat(2, 2);
    const columns = {
      id: schema.questions.id,
      skill_tags: schema.questions.skill_tags,
      domain: schema.questions.domain,
    };
    const before = await db
      .select(columns)
      .from(schema.questions)
      .where(eq(schema.questions.module_id, sat.first.id))
      .orderBy(schema.questions.id);
    await preview();
    const after = await db
      .select(columns)
      .from(schema.questions)
      .where(eq(schema.questions.module_id, sat.first.id))
      .orderBy(schema.questions.id);
    expect(after).toEqual(before);
  });

  test("the status is still idle afterwards — the preview never starts anything", async () => {
    await preview();
    expect((await (await get(STATUS, { headers: asAdmin() })).json()).running).toBe(false);
  });

  test("the fixture's own legacy tags are work the tagger would pick up", async () => {
    const moved = await delta(async () => {
      sat = await createFullSat(1, 1);
    });
    // Eight questions, every one of them with a domain and a pre-official tag.
    expect(moved.total_questions).toBe(8);
    expect(moved.needs_tagging).toBe(8);
    expect(moved.already_tagged).toBe(0);
    expect(moved.invalid).toBe(0);
  });
});

describe("what the preview counts as needing a tag", () => {
  test("a question with a domain and a legacy tag is work to be done", async () => {
    const moved = await delta(async () => {
      await blankSlate();
      await shape(0, { domain: "ALGEBRA", skill_tags: ["reading-comprehension"] });
    });
    expect(moved.needs_tagging).toBe(1);
    expect(moved.already_tagged).toBe(0);
    expect(moved.invalid).toBe(0);
  });

  test("an empty tag list counts as untagged, not as tagged", async () => {
    const moved = await delta(async () => {
      await blankSlate();
      await shape(0, { domain: "ALGEBRA", skill_tags: [] });
    });
    expect(moved.needs_tagging).toBe(1);
  });

  test("so does a null tag list", async () => {
    const moved = await delta(async () => {
      await blankSlate();
      await shape(0, { domain: "ALGEBRA", skill_tags: null });
    });
    expect(moved.needs_tagging).toBe(1);
  });

  test("one official topic among several legacy ones is enough to count as tagged", async () => {
    const moved = await delta(async () => {
      await blankSlate();
      await shape(0, { domain: "ALGEBRA", skill_tags: ["made-up", OFFICIAL_TOPIC] });
    });
    expect(moved.already_tagged).toBe(1);
    expect(moved.needs_tagging).toBe(0);
  });

  test("a question with no domain is outside all three counts", async () => {
    const moved = await delta(async () => {
      await blankSlate();
      await shape(0, { domain: null, skill_tags: [] });
    });
    expect(moved.needs_tagging).toBe(0);
    expect(moved.already_tagged).toBe(0);
    expect(moved.invalid).toBe(0);
    expect(moved.total_questions).toBe(seeded);
  });
});

describe("what the preview counts as unusable", () => {
  test("a stem of nothing but whitespace gives the model nothing to read", async () => {
    const moved = await delta(async () => {
      await blankSlate();
      await shape(0, { domain: "ALGEBRA", skill_tags: [], question_text: "   " });
    });
    expect(moved.invalid).toBe(1);
    expect(moved.needs_tagging).toBe(0);
  });

  test("nine characters is too short and ten is enough — the boundary is `< 10`", async () => {
    const nine = await delta(async () => {
      await blankSlate();
      await shape(0, { domain: "ALGEBRA", skill_tags: [], question_text: "123456789" });
    });
    expect(nine.invalid).toBe(1);
    expect(nine.needs_tagging).toBe(0);

    await cleanupSat();
    const ten = await delta(async () => {
      await blankSlate();
      await shape(0, { domain: "ALGEBRA", skill_tags: [], question_text: "1234567890" });
    });
    expect(ten.invalid).toBe(0);
    expect(ten.needs_tagging).toBe(1);
  });

  test("the length is measured after trimming, not before", async () => {
    const moved = await delta(async () => {
      await blankSlate();
      await shape(0, {
        domain: "ALGEBRA",
        skill_tags: [],
        question_text: "          short          ",
      });
    });
    expect(moved.invalid).toBe(1);
  });

  test("an unusable question is counted once, as invalid rather than as needing a tag", async () => {
    const moved = await delta(async () => {
      await blankSlate(2, 2);
      await shape(0, { domain: "ALGEBRA", skill_tags: [], question_text: "x" });
      await shape(1, { domain: "ALGEBRA", skill_tags: [], question_text: "A long enough stem." });
    });
    expect(moved.invalid).toBe(1);
    expect(moved.needs_tagging).toBe(1);
    expect(moved.already_tagged).toBe(0);
    expect(moved.total_questions).toBe(seeded);
  });
});

describe("what the preview counts as a missing image", () => {
  const marks = ["[IMAGE]", "[FIGURE]", "[GRAPH]", "[CHART]", "[TABLE]", "[DIAGRAM]", "[photo]"];

  for (const mark of marks) {
    test(`${mark} in the stem with no image on the row`, async () => {
      const moved = await delta(async () => {
        await blankSlate();
        await shape(0, {
          question_image_url: null,
          question_text: `What does ${mark} show about the data?`,
        });
      });
      expect(moved.missing_images).toBe(1);
    });
  }

  test("the pattern ignores case, so [image] and [Image] count too", async () => {
    const moved = await delta(async () => {
      await blankSlate(2, 2);
      await shape(0, { question_image_url: null, question_text: "See [image] above." });
      await shape(1, { question_image_url: null, question_text: "See [Image] above." });
    });
    expect(moved.missing_images).toBe(2);
  });

  test("a question that already has its image is not missing one", async () => {
    const moved = await delta(async () => {
      await blankSlate();
      await shape(0, {
        question_image_url: "https://example.test/figure.png",
        question_text: "What does [FIGURE] show?",
      });
    });
    expect(moved.missing_images).toBe(0);
  });

  test("a stem with no placeholder is not missing one either", async () => {
    const moved = await delta(async () => {
      await blankSlate();
      await shape(0, { question_image_url: null, question_text: "A plain question with no mark." });
    });
    expect(moved.missing_images).toBe(0);
  });

  test("the image count ignores the domain, so a domainless row still counts", async () => {
    const moved = await delta(async () => {
      await blankSlate();
      await shape(0, {
        domain: null,
        question_image_url: null,
        question_text: "Refer to the [GRAPH] shown.",
      });
    });
    expect(moved.missing_images).toBe(1);
    expect(moved.needs_tagging).toBe(0);
  });
});

describe("the official topic list the predicates read from", () => {
  test("every topic of every domain is in the flat set", () => {
    for (const topics of Object.values(DOMAIN_TOPICS))
      for (const topic of topics) expect(ALL_OFFICIAL_TOPICS.has(topic)).toBe(true);
  });

  test("the set holds nothing the domains do not", () => {
    const flat = Object.values(DOMAIN_TOPICS).flat();
    expect(ALL_OFFICIAL_TOPICS.size).toBe(new Set(flat).size);
  });

  test("a tag that merely looks official does not count as one — the match is exact", async () => {
    const moved = await delta(async () => {
      await blankSlate();
      await shape(0, { domain: "ALGEBRA", skill_tags: [OFFICIAL_TOPIC.toLowerCase()] });
    });
    expect(moved.needs_tagging).toBe(1);
    expect(moved.already_tagged).toBe(0);
  });
});

/**
 * `limit: int | None = None` in a JSON body is Pydantic's lax int, which is more forgiving than
 * it looks: the 503 below means the body passed validation and the handler was reached, and a
 * 422 means it never was. Each case here was read off the FastAPI server first.
 */
describe("what the limit field accepts", () => {
  const start = (json: unknown) => post(START, { json, headers: asAdmin() });
  const startRaw = (raw: string) => post(START, { raw, headers: asAdmin() });

  test.if(KEYLESS)("a numeric string is read as the number it spells", async () => {
    for (const limit of ["5", " 5 ", "+5", "007", "5.00", "1_000"])
      expect((await start({ limit })).status).toBe(503);
  });

  test.if(KEYLESS)("so is a boolean, which Python counts as 1 or 0", async () => {
    expect((await start({ limit: true })).status).toBe(503);
    expect((await start({ limit: false })).status).toBe(503);
  });

  test.if(KEYLESS)("and a float with nothing after the point", async () => {
    expect((await startRaw('{"limit": 2.0}')).status).toBe(503);
  });

  test.if(KEYLESS)("a string that is not a whole number is a parsing failure", async () => {
    for (const limit of ["5.5", "1e3", "5.", ".5", "", "  ", "0x5"]) {
      const res = await start({ limit });
      expect(res.status).toBe(422);
      const issue = (await res.json()).detail[0];
      expect(issue.type).toBe("int_parsing");
      expect(issue.input).toBe(limit);
    }
  });

  test.if(KEYLESS)("but a number with a fraction is a different failure entirely", async () => {
    const issue = (await (await start({ limit: 2.5 })).json()).detail[0];
    expect(issue.type).toBe("int_from_float");
    expect(issue.input).toBe(2.5);
  });

  test.if(KEYLESS)("a list or an object is neither — it is the wrong type", async () => {
    for (const limit of [[], {}]) {
      const issue = (await (await start({ limit })).json()).detail[0];
      expect(issue.type).toBe("int_type");
      expect(issue.loc).toEqual(["body", "limit"]);
    }
  });

  test.if(KEYLESS)("a body that is not an object at all is reported against the body", async () => {
    for (const raw of ["[]", '"5"', "5"]) {
      const res = await startRaw(raw);
      expect(res.status).toBe(422);
      const issue = (await res.json()).detail[0];
      expect(issue.type).toBe("model_attributes_type");
      expect(issue.loc).toEqual(["body"]);
    }
  });

  test.if(KEYLESS)("a null body is the same as no body — the default stands", async () => {
    expect((await startRaw("null")).status).toBe(503);
  });
});

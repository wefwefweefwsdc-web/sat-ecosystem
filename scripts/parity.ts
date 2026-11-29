#!/usr/bin/env bun
/**
 * Parity harness — the FastAPI server is the oracle for the Hono port.
 *
 * Runs one scripted scenario against both servers, step by step, and diffs the normalised
 * responses (status, the headers that matter, JSON body with sorted keys, volatile values
 * masked). Both servers must talk to the SAME local Postgres.
 *
 *   bun run scripts/parity.ts                       # every module
 *   bun run scripts/parity.ts --module auth,users   # a subset
 *   bun run scripts/parity.ts --all              # every module
 *   bun run scripts/parity.ts --old http://localhost:8000 --new http://localhost:3000
 *   bun run scripts/parity.ts --verbose             # print both bodies on every step
 *
 * Both servers must be configured identically for a diff to mean anything: the same
 * ENVIRONMENT (it decides the refresh cookie's `secure` flag) and the same DATABASE_URL. The
 * one thing the harness cannot ask for is a matching SPA build — `web/dist` and
 * `backend/static/dist` are built independently — so it probes both sides and skips the
 * steps that depend on the catch-all when only one of them is serving a build.
 *
 * Each side registers its own throwaway account (parity-<stamp>-<side>@test.com), gets it
 * promoted to admin directly in the database for the admin steps, and everything the harness
 * created is deleted at the end. Broadcast is deliberately not exercised: it emails every
 * active user in the database.
 */
import { databaseUrl, settings } from "../api/src/config";
import { sql } from "../api/src/db/client";

// ---------------------------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------------------------

function flag(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
}
const OLD_BASE = flag("old", "http://localhost:8000");
const NEW_BASE = flag("new", "http://localhost:3000");
const MODULES = new Set(
  flag("module", "auth,users,static")
    .split(",")
    .map((m) => m.trim()),
);
/** Every module, for a full sweep; `--module` stays the way to run a subset. */
const ALL_MODULES = process.argv.includes("--all");
const VERBOSE = process.argv.includes("--verbose");
const STAMP = Date.now().toString(36);

const host = new URL(databaseUrl).hostname;
if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(host)) {
  console.error(
    `Refusing to run parity against a non-local database (${host}).`,
  );
  process.exit(2);
}

// ---------------------------------------------------------------------------------------------
// One side = one server + its own account state
// ---------------------------------------------------------------------------------------------

interface Side {
  name: "old" | "new";
  base: string;
  email: string;
  password: string;
  cookie: string | null; // current refresh cookie value
  access: string | null;
  refreshBody: string | null; // refresh token as returned in the login body
  staleRefresh: string | null; // a token that has been rotated away
  userId: number | null;
  createdId: number | null;
  attemptId: number | null; // the attempt this side is walking through
  passageId: number | null; // the passage this side created
  drillToken: string | null; // the HMAC the last /drills/create handed this side
  contentAccess: string | null; // this side's /content student, kept out of the admin promotions
  contentCategoryId: number | null; // the content category this side created
  contentId: number | null; // the content this side created
  contentDraftId: number | null; // an unpublished content in this side's own category
  ownContentId: number | null; // a content carrying progress, for the delete step
  vocabBookId: number | null; // the vocabulary book this side imported
  vocabSetId: number | null; // the first set inside that book
  vocabStudent: string | null; // a plain student, since the main account is an admin by now
  mathVocabStudent: string | null; // the math-vocab student, kept clear of the admin promotions
  mathVocabUnitId: number | null; // the unit this side created through the admin API
  mathVocabAttemptId: number | null; // the quiz attempt this side passed
  mathVocabFailAttemptId: number | null; // and the one it deliberately failed
  booksStudent: string | null; // the book reader, kept clear of the admin promotions
  booksChapterId: number | null; // the chapter this side created through the admin API
  booksUnitId: number | null; // the unit inside it
  booksLessonId: number | null; // and the lesson inside that
  coursesStudent: string | null; // the learner, kept clear of the admin promotions
  coursesStudentId: number | null; // and its id, which the enrolment steps enrol
  coursesAttemptId: number | null; // the homework attempt this side is walking through
  coursesQuestionIds: number[]; // the questions that attempt drew, in id order
  coursesCourseId: number | null; // the course this side created through the admin API
  coursesTopicId: number | null; // the topic inside it
  coursesLessonId: number | null; // and the lesson inside that
  classesStudent: string | null; // the group member, kept clear of every promotion
  classesStudentId: number | null; // and its id, which the enrolments are written for
  counselorToken: string | null; // this side's own head counselor
  counselorStudent: string | null; // a plain student, for the role guard
  counselorAdmin: string | null; // an admin: inside the guard, outside the data
  counselorClassId: number | null; // the seeded class the roster and leaderboard steps read
  counselorDoomedId: number | null; // the seeded class the delete steps soft-delete
  counselorCreatedId: number | null; // the class POST /counselor/classes opened
  orgOwner: string | null; // this side's organization owner, and its only admin by default
  orgTeacher: string | null; // a member whose role the admin guard also accepts
  orgTeacherId: number | null;
  orgStudent: string | null; // a member with the narrowed view of classes and assignments
  orgStudentId: number | null;
  orgOutsider: string | null; // never a member, so every route answers 404
  orgOutsiderId: number | null;
  orgId: number | null; // the organization this side created
  orgClassId: number | null; // the class it opened, and the one its student is enrolled in
  paymentsStudent: string | null; // the payer, whose subscription the webhook moves
  paymentsStudentId: number | null; // and its id, which the promo code is created by
  paymentsOrderIds: number[]; // every checkout order this side created, in creation order
  trialStudent: string | null; // the account that claims this side's guest trial
  trialToken: string | null; // the guest session this side walks from start to score
  trialReplayToken: string | null; // a second session, for the module submitted twice
  teacherOwner: string | null; // the teacher who owns every group this module creates
  teacherRival: string | null; // a second teacher, so "Not your group" has somebody to refuse
  teacherAdmin: string | null; // the four AdminUser routes under /teacher, and all of /admin
  teacherStudent: string | null; // the roster member and the worked half of analytics
  teacherSecond: string | null; // enrolled, removed, reactivated; the idle half of analytics
  teacherOwnerId: number | null;
  teacherStudentId: number | null;
  teacherSecondId: number | null;
  teacherGroupId: number | null; // the group created with a schedule, so it has lessons
  teacherBareId: number | null; // the group created with a name and nothing else
  teacherOpenId: number | null; // schedule days but no exam date, so no lessons
  teacherDoomedId: number | null; // the one the 500 and the delete steps take
  teacherLessonId: number | null; // the group lesson the patch and delete steps take
  teacherLessonTwoId: number | null; // and the one the unlock step takes
  teacherAnalyticsId: number | null; // the seeded group the analytics steps read
  testsAdmin: string | null; // the Test Builder's admin, kept off the catalogue student
  testsCreatedId: number | null; // the test POST /tests opened, and the one every write below takes
  testsModuleId: number | null; // the math module inside it
  testsSpareModuleId: number | null; // a second module, so DELETE has one to take
  testsQuestionId: number | null; // the multiple-choice question the reads and patches take
  testsBlankId: number | null; // a blank question written straight to the database, for the gate
  importAdmin: string | null; // the importer's admin, so the module stands on its own
  importStudent: string | null; // and a plain student, for the role guard
  importTestId: number | null; // the draft the happy-path document created
  importHoleId: number | null; // the draft whose duplicate module left a hole in order_index
  importTestIds: number[]; // every test this side's imports created, for the read-back
  officialAdmin: string | null; // the official bank's admin, again on its own account
  officialStudent: string | null; // and a plain student, for the role guard
  retagAdmin: string | null; // the AI tagger's admin, on its own account again
  retagStudent: string | null; // and a student, so the role guard is exercised
  ocrAdmin: string | null; // the OCR reviewer, whose job list starts empty on both sides
  ocrStudent: string | null; // and a student, for the TeacherOrAdmin guard
}

function makeSide(name: Side["name"], base: string): Side {
  return {
    name,
    base,
    email: `parity-${STAMP}-${name}@test.com`,
    password: "Parity1234!",
    cookie: null,
    access: null,
    refreshBody: null,
    staleRefresh: null,
    userId: null,
    createdId: null,
    attemptId: null,
    passageId: null,
    drillToken: null,
    contentAccess: null,
    contentCategoryId: null,
    contentId: null,
    contentDraftId: null,
    ownContentId: null,
    vocabBookId: null,
    vocabSetId: null,
    vocabStudent: null,
    mathVocabStudent: null,
    mathVocabUnitId: null,
    mathVocabAttemptId: null,
    mathVocabFailAttemptId: null,
    booksStudent: null,
    booksChapterId: null,
    booksUnitId: null,
    booksLessonId: null,
    coursesStudent: null,
    coursesStudentId: null,
    coursesAttemptId: null,
    coursesQuestionIds: [],
    coursesCourseId: null,
    coursesTopicId: null,
    coursesLessonId: null,
    classesStudent: null,
    classesStudentId: null,
    counselorToken: null,
    counselorStudent: null,
    counselorAdmin: null,
    counselorClassId: null,
    counselorDoomedId: null,
    counselorCreatedId: null,
    orgOwner: null,
    orgTeacher: null,
    orgTeacherId: null,
    orgStudent: null,
    orgStudentId: null,
    orgOutsider: null,
    orgOutsiderId: null,
    orgId: null,
    orgClassId: null,
    paymentsStudent: null,
    paymentsStudentId: null,
    paymentsOrderIds: [],
    trialStudent: null,
    trialToken: null,
    trialReplayToken: null,
    teacherOwner: null,
    teacherRival: null,
    teacherAdmin: null,
    teacherStudent: null,
    teacherSecond: null,
    teacherOwnerId: null,
    teacherStudentId: null,
    teacherSecondId: null,
    teacherGroupId: null,
    teacherBareId: null,
    teacherOpenId: null,
    teacherDoomedId: null,
    teacherLessonId: null,
    teacherLessonTwoId: null,
    teacherAnalyticsId: null,
    testsAdmin: null,
    testsCreatedId: null,
    testsModuleId: null,
    testsSpareModuleId: null,
    testsQuestionId: null,
    testsBlankId: null,
    importAdmin: null,
    importStudent: null,
    importTestId: null,
    importHoleId: null,
    importTestIds: [],
    officialAdmin: null,
    officialStudent: null,
    retagAdmin: null,
    retagStudent: null,
    ocrAdmin: null,
    ocrStudent: null,
  };
}

interface Captured {
  status: number;
  headers: Record<string, string>;
  body: unknown;
}

/** One part of a multipart body: either a plain field, or a file with its own name and type. */
type FormPart = string | { filename: string; type: string; bytes: Uint8Array };

interface ReqOptions {
  json?: unknown;
  raw?: string;
  /**
   * multipart/form-data, for the upload routes. fetch builds the boundary; both sides see the
   * same body. An array sends the same field name more than once, which is a shape a browser
   * can produce and which the two form parsers have to agree about.
   */
  form?: Record<string, FormPart | FormPart[]>;
  /** application/x-www-form-urlencoded, for the OAuth-shaped login form. */
  urlencoded?: Record<string, string>;
  auth?: boolean | string;
  cookie?: boolean;
  /**
   * Extra request headers, merged last so a step can override anything above it. This is how
   * Payme's `Authorization: Basic ...` and Telegram's secret-token header reach the server:
   * neither is a bearer token, so `auth` cannot carry them.
   */
  headers?: Record<string, string>;
  root?: boolean; // path is relative to the host, not to /api/v1
  preflight?: boolean; // CORS preflight: compare the access-control-* headers, nothing else
  /**
   * The response is a file, not JSON. reportlab and pdf-lib will never emit identical bytes —
   * different producers, different object order, an embedded creation date — so comparing the
   * body verbatim would fail on every run for no useful reason. Instead the body is replaced by
   * a structural fingerprint: how big it is, what the magic number says the format is, and for
   * a PDF the page count and every string it draws. That is what a reader would notice, and it
   * is the part that has to match.
   */
  binary?: boolean;
  /**
   * Keep a non-JSON body whole instead of truncating it at 200 characters. Only the CSV export
   * needs this: the truncation exists so a stray HTML error page cannot flood the diff, but a
   * CSV *is* the response, and the step's `project` reduces it to the rows this run wrote.
   */
  text?: boolean;
}

const PREFLIGHT_ORIGIN = "http://localhost:5173"; // allowed by both servers' CORS_ORIGINS

/**
 * Both rate limiters allow 60 requests per minute per client IP, and both trust
 * X-Forwarded-For when the socket peer is loopback (that is how they see through the
 * Railway/Cloudflare proxy). A fresh private address per request keeps the harness from
 * being throttled — the FastAPI limiter answers over-limit clients with a 500 (see
 * rate_limit.py raising HTTPException inside BaseHTTPMiddleware), which would poison the diff.
 */
let requestCounter = 0;
function nextForwardedIp(): string {
  const n = ++requestCounter;
  return `10.99.${(n >> 8) & 255}.${n & 255}`;
}

/**
 * FastAPI commits in the teardown of its `get_db` dependency, and FastAPI runs that teardown
 * *after* the response has gone out — the 204 of a delete reaches the client a millisecond or
 * two before the row actually disappears. Every step that changes something and then looks at
 * it again would be racing that commit, so the runner pauses between steps. The new side has
 * no such gap: Hono commits before it answers.
 */
const settle = (): Promise<void> => Bun.sleep(60);

/** One retry when the server drops the keep-alive socket between two requests. */
async function fetchWithRetry(
  url: string,
  init: RequestInit,
): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (!/socket connection was closed|ECONNRESET/i.test(message)) throw err;
    return fetch(url, init);
  }
}

async function req(
  side: Side,
  method: string,
  path: string,
  o: ReqOptions = {},
): Promise<Captured> {
  const headers: Record<string, string> = {};
  let body: string | FormData | undefined;
  if (o.json !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(o.json);
  } else if (o.raw !== undefined) {
    headers["content-type"] = "application/json";
    body = o.raw;
  } else if (o.form !== undefined) {
    // No content-type header set here, on purpose: fetch has to write it itself, because only
    // fetch knows the boundary it generated.
    const fd = new FormData();
    for (const [name, parts] of Object.entries(o.form)) {
      for (const part of Array.isArray(parts) ? parts : [parts]) {
        if (typeof part === "string") fd.append(name, part);
        else
          fd.append(
            name,
            new File([part.bytes as BlobPart], part.filename, {
              type: part.type,
            }),
          );
      }
    }
    body = fd;
  } else if (o.urlencoded !== undefined) {
    headers["content-type"] = "application/x-www-form-urlencoded";
    body = new URLSearchParams(o.urlencoded).toString();
  }
  if (o.auth === true && side.access)
    headers["authorization"] = `Bearer ${side.access}`;
  if (typeof o.auth === "string") headers["authorization"] = `Bearer ${o.auth}`;
  if (o.cookie && side.cookie)
    headers["cookie"] = `refresh_token=${side.cookie}`;
  headers["x-forwarded-for"] = nextForwardedIp();
  for (const [k, v] of Object.entries(o.headers ?? {}))
    headers[k.toLowerCase()] = v;
  if (o.preflight) {
    headers["origin"] = PREFLIGHT_ORIGIN;
    headers["access-control-request-method"] = "POST";
    headers["access-control-request-headers"] = "authorization,content-type";
  }

  const url = (o.root ? side.base : `${side.base}/api/v1`) + path;
  const res = await fetchWithRetry(url, {
    method,
    headers,
    body,
    redirect: "manual",
    signal: AbortSignal.timeout(20_000),
  });

  if (o.preflight) {
    // Starlette answers 200 text/plain "OK", Hono 204 empty — both are valid preflights.
    const list = (name: string) =>
      (res.headers.get(name) ?? "")
        .split(",")
        .map((v) => v.trim().toLowerCase())
        .filter(Boolean)
        .sort()
        .join(", ");
    await res.text();
    return {
      status: res.status === 204 ? 200 : res.status,
      headers: {
        "access-control-allow-origin":
          res.headers.get("access-control-allow-origin") ?? "",
        "access-control-allow-credentials":
          res.headers.get("access-control-allow-credentials") ?? "",
        "access-control-allow-methods": list("access-control-allow-methods"),
        "access-control-allow-headers": list("access-control-allow-headers"),
        "access-control-max-age":
          res.headers.get("access-control-max-age") ?? "",
        // `Vary` is deliberately not compared: Hono adds Access-Control-Request-Headers to
        // Starlette's bare "Origin", which is the more cache-correct answer.
      },
      body: null,
    };
  }

  const setCookies = res.headers.getSetCookie();
  for (const raw of setCookies) {
    if (raw.startsWith("refresh_token=")) {
      const value = raw.slice("refresh_token=".length).split(";")[0] ?? "";
      side.cookie = value.replace(/^"|"$/g, "") || null;
    }
  }

  const contentType = res.headers.get("content-type") ?? "";

  if (o.binary) {
    const bytes = new Uint8Array(await res.arrayBuffer());
    return {
      status: res.status,
      headers: {
        "content-type": contentType.split(";")[0]?.trim() ?? "",
        "www-authenticate": res.headers.get("www-authenticate") ?? "",
        "content-disposition": res.headers.get("content-disposition") ?? "",
        "set-cookie": setCookies.map(normaliseCookie).sort().join(" | "),
        location: res.headers.get("location") ?? "",
      },
      body: fingerprint(bytes),
    };
  }

  const text = await res.text();
  let parsed: unknown = text;
  if (contentType.includes("application/json")) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  } else if (contentType.includes("text/html")) {
    parsed = "<html>";
  } else if (!o.text && text.length > 200) {
    parsed = text.slice(0, 200) + "…";
  }

  const captured: Captured = {
    status: res.status,
    headers: {
      "content-type": contentType.split(";")[0]?.trim() ?? "",
      "www-authenticate": res.headers.get("www-authenticate") ?? "",
      "content-disposition": res.headers.get("content-disposition") ?? "",
      "set-cookie": setCookies.map(normaliseCookie).sort().join(" | "),
      location: res.headers.get("location") ?? "",
    },
    body: parsed,
  };
  return captured;
}

/**
 * What a binary response *is*, rather than what bytes it happens to contain.
 *
 * `size_kb` is rounded to the kilobyte because two PDF producers that lay out the same page
 * still disagree by a few hundred bytes of object overhead, and that difference means nothing
 * to a reader. `text` is every string the content streams draw, in order, which is the part a
 * human would actually compare: if the port prints a different name, a different score, or
 * loses a line, it shows up here and nowhere else.
 */
function fingerprint(bytes: Uint8Array): Record<string, unknown> {
  const head = Array.from(bytes.slice(0, 5))
    .map((b) => String.fromCharCode(b))
    .join("");
  const kind =
    head.startsWith("%PDF") ? "pdf"
    : bytes[0] === 0x89 && bytes[1] === 0x50 ? "png"
    : bytes[0] === 0xff && bytes[1] === 0xd8 ? "jpeg"
    : bytes[0] === 0x50 && bytes[1] === 0x4b ? "zip"
    : "bytes";
  const out: Record<string, unknown> = {
    kind,
    size_kb: Math.round(bytes.length / 1024),
  };
  if (kind !== "pdf") return out;

  const raw = new TextDecoder("latin1").decode(bytes);
  out.pages = (raw.match(/\/Type\s*\/Page[^s]/g) ?? []).length;
  // Both producers write the drawn strings as literals inside the content stream. Uncompressed
  // is the normal case for these two libraries at this size; if a stream is deflated the strings
  // simply are not found, and the list below comes back empty on BOTH sides, which still compares
  // — it just stops carrying information, so a step that relies on it should assert it is non-empty.
  const drawn: string[] = [];
  for (const m of raw.matchAll(/\((?:\\.|[^\\()])*\)\s*Tj/g)) {
    const lit = m[0].slice(1, m[0].lastIndexOf(")"));
    const text = lit.replace(/\\([()\\])/g, "$1").trim();
    if (text) drawn.push(text);
  }
  out.text = drawn;
  return out;
}

/** `name=<value>; attr; attr` with attributes lower-cased and sorted; Expires dropped (Max-Age wins). */
function normaliseCookie(raw: string): string {
  const [pair, ...attrs] = raw.split(";").map((s) => s.trim());
  const [name, value = ""] = (pair ?? "").split("=", 2);
  const cleanValue = value.replace(/^"|"$/g, "");
  const kept = attrs
    .map((a) => a.toLowerCase())
    .filter((a) => !a.startsWith("expires="))
    .sort();
  return `${name}=${cleanValue ? "<value>" : ""}; ${kept.join("; ")}`;
}

// ---------------------------------------------------------------------------------------------
// Normalisation + diff
// ---------------------------------------------------------------------------------------------

const TIMESTAMP =
  /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/;
const JWT = /^[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}$/;
const PARITY_EMAIL =
  /^(?:[a-z0-9]+-)?parity-[a-z0-9]+-(old|new)(-[a-z0-9]+)?@test\.com$/;
const PARITY_EMAIL_INLINE =
  /(?:[a-z0-9]+-)?parity-[a-z0-9]+-(?:old|new)(?:-[a-z0-9]+)?@test\.com/g;

function normalise(value: unknown, key = ""): unknown {
  if (Array.isArray(value)) return value.map((v) => normalise(v, key));
  if (value && typeof value === "object") {
    const record = { ...(value as Record<string, unknown>) };
    // No two JSON decoders agree on the error offset or wording; the type is what matters.
    if (record.type === "json_invalid") {
      record.loc = ["body", "<pos>"];
      record.ctx = { error: "<decoder message>" };
    }
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(record).sort())
      out[k] = normalise(record[k], k);
    return out;
  }
  if (typeof value === "string") {
    const maskedId = maskStringId(value, key);
    if (maskedId !== null) return maskedId;
    if (TIMESTAMP.test(value)) return "<timestamp>";
    if (JWT.test(value)) return "<jwt>";
    if (PARITY_EMAIL.test(value)) return "<parity-email>";
    if (key === "personal_code" && /^[A-Z0-9]{8}$/.test(value))
      return "<personal-code>";
    // `POST /counselor/classes` mints eight random characters, so the two sides can never
    // agree on one. The seeded join codes the `classes` module reads are ten characters long
    // and stay visible, which is the point of that module's steps.
    if (key === "join_code" && /^[A-Z0-9]{8}$/.test(value)) return "<join-code>";
    // `POST /tests/{id}/generate-code` mints eight characters the same way. The catalogue's
    // own codes are eleven characters long and stay visible, which is what those steps read.
    if (key === "mock_code" && /^[A-Z0-9]{8}$/.test(value)) return "<mock-code>";
    // Starlette's slash redirect sends an absolute URL, so the two sides differ by their own
    // origin and nothing else; the path after it is the whole point of the comparison.
    if (key === "location")
      return value.replace(OLD_BASE, "<base>").replace(NEW_BASE, "<base>");
    if (key === "message" && /^Logged out from \d+ device\(s\)$/.test(value))
      return "Logged out from <n> device(s)";
    if (key === "message" && /^Broadcast sent to \d+ user\(s\)$/.test(value))
      return "Broadcast sent to <n> user(s)";
    // A CSV export or a sentence carries the address inside a longer string, where the
    // anchored test above cannot reach it — and the two sides differ by exactly that word.
    return value.replace(PARITY_EMAIL_INLINE, "<parity-email>");
  }
  if (typeof value === "number" && (key === "id" || key.endsWith("_id")))
    return "<id>";
  return value;
}

/**
 * Payme addresses an order by a *string* of digits (`account.order_id`, and the `transaction`
 * field it echoes back), so the numeric rule above never sees it and the two sides would diff
 * on their own row ids forever. Masked here instead, and only when the string is nothing but
 * digits — a join code or a slug that happens to live under an `_id` key stays visible.
 */
function maskStringId(value: string, key: string): string | null {
  if (!/^\d+$/.test(value)) return null;
  if (key === "id" || key.endsWith("_id") || key === "transaction")
    return "<id>";
  return null;
}

function render(c: Captured): string {
  return JSON.stringify(
    {
      status: c.status,
      headers: normalise(c.headers),
      body: normalise(c.body),
    },
    null,
    2,
  );
}

/**
 * Set-based, because a single changed field would otherwise drag every following line into
 * the diff. The cost is that a pure *reordering* — the same objects in a different sequence,
 * which is exactly what an unordered SQL result looks like — has identical line sets and
 * would report nothing at all. So when the sets agree but the renders do not, fall back to a
 * positional diff and say so: a failing step must never print an empty explanation.
 */
function diffLines(a: string, b: string): string[] {
  const la = a.split("\n");
  const lb = b.split("\n");
  const setA = new Set(la);
  const setB = new Set(lb);
  const out: string[] = [];
  for (const line of la)
    if (!setB.has(line)) out.push(`  - old: ${line.trim()}`);
  for (const line of lb)
    if (!setA.has(line)) out.push(`  + new: ${line.trim()}`);
  if (out.length > 0) return out;

  out.push(
    "  (same lines in a different order — an unordered list, not a changed value)",
  );
  for (let i = 0; i < Math.max(la.length, lb.length) && out.length < 13; i++) {
    if (la[i] === lb[i]) continue;
    out.push(`  - old[${i}]: ${(la[i] ?? "<end>").trim()}`);
    out.push(`  + new[${i}]: ${(lb[i] ?? "<end>").trim()}`);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Exam fixture — one published SAT, shared by both sides
// ---------------------------------------------------------------------------------------------

/**
 * Both servers read the same Postgres, so a single fixture test serves both sides; each side
 * takes its own attempt at it. Everything is stamped with the run id and dropped at the end —
 * attempts, answers and module results follow the test through the foreign keys.
 */
const FIXTURE_TITLE = `SAT Parity ${STAMP}`;

const MODULE_PLAN = [
  ["READING_WRITING", "MODULE_1", "STANDARD", "rw-m1"],
  ["READING_WRITING", "MODULE_2", "STANDARD", "rw-m2-standard"],
  ["READING_WRITING", "MODULE_2", "EASIER", "rw-m2-easier"],
  ["READING_WRITING", "MODULE_2", "HARDER", "rw-m2-harder"],
  ["MATH", "MODULE_1", "STANDARD", "math-m1"],
  ["MATH", "MODULE_2", "STANDARD", "math-m2-standard"],
  ["MATH", "MODULE_2", "EASIER", "math-m2-easier"],
  ["MATH", "MODULE_2", "HARDER", "math-m2-harder"],
] as const;

interface Fixture {
  testId: number;
  passageId: number;
  /** module id → "rw-m1", "math-m2-easier", … so a diff shows routing instead of opaque ids. */
  label: Map<number, string>;
  id: Map<string, number>;
  /** module id → its question ids, in question_number order. */
  questions: Map<number, number[]>;
}
let fixture: Fixture | null = null;

async function prepareExam(): Promise<void> {
  const [passage] = await sql`
    INSERT INTO passages (title, content, source, author, word_count, genre, topic_tags)
    VALUES (${FIXTURE_TITLE}, 'The study of climate change has evolved significantly.',
            'Science Weekly', 'Dr. Jane Smith', 60, 'science', ${JSON.stringify(["climate"])}::jsonb)
    RETURNING id`;
  const [test] = await sql`
    INSERT INTO tests (title, description, test_type, time_limit_minutes, is_published, is_premium, order_index)
    VALUES (${FIXTURE_TITLE}, 'Parity fixture', 'FULL_TEST', 180, true, false, 0)
    RETURNING id`;

  const f: Fixture = {
    testId: test!.id,
    passageId: passage!.id,
    label: new Map(),
    id: new Map(),
    questions: new Map(),
  };

  for (const [
    index,
    [section, module, difficulty, label],
  ] of MODULE_PLAN.entries()) {
    const [row] = await sql`
      INSERT INTO test_modules (test_id, section, module, difficulty, time_limit_minutes, order_index)
      VALUES (${f.testId}, ${section}, ${module}, ${difficulty}, ${section === "MATH" ? 35 : 32}, ${index})
      RETURNING id`;
    const moduleId = row!.id as number;
    f.label.set(moduleId, label);
    f.id.set(label, moduleId);

    const isRw = section === "READING_WRITING";
    const ids: number[] = [];
    for (let i = 0; i < (isRw ? 10 : 8); i += 1) {
      const [q] = await sql`
        INSERT INTO questions (module_id, question_number, question_text, question_type, passage_id,
                               options, correct_answer, explanation, difficulty, domain, skill_tags,
                               times_answered, times_correct)
        VALUES (${moduleId}, ${i + 1},
                ${isRw ? "Which choice best describes the author's perspective?" : "If 2x + 5 = 13, what is x?"},
                ${isRw ? "MULTIPLE_CHOICE" : "MULTIPLE_CHOICE_MATH"},
                ${isRw && i < 3 ? f.passageId : null},
                ${JSON.stringify([
                  { id: "A", text: "3", image_url: null },
                  { id: "B", text: "4", image_url: null },
                  { id: "C", text: "5", image_url: null },
                  { id: "D", text: "6", image_url: null },
                ])}::jsonb,
                ${JSON.stringify(["B"])}::jsonb, '2x = 8, so x = 4', 'MEDIUM',
                ${isRw ? "INFORMATION_AND_IDEAS" : "ALGEBRA"},
                ${JSON.stringify(isRw ? ["reading-comprehension"] : ["linear-equations"])}::jsonb, 0, 0)
        RETURNING id`;
      ids.push(q!.id as number);
    }
    f.questions.set(moduleId, ids);
  }

  fixture = f;
}

async function dropExam(): Promise<void> {
  if (!fixture) return;
  await sql`DELETE FROM tests WHERE id = ${fixture.testId}`;
  await sql`DELETE FROM passages WHERE id = ${fixture.passageId}`;
}

/**
 * The catalogue steps need more than the exam fixture to be interesting: a premium test to
 * trip the subscription gate, two in_mock_course tests so the unlock ladder has a free first
 * entry and a locked second one, and an unpublished test that students must never see.
 * All four hang off the same STAMP and are dropped with the exam.
 */
interface Catalogue {
  premiumId: number;
  draftId: number;
  activeCode: string;
  draftCode: string;
  /** A published test carrying one deliberately blank question, for the content audit. */
  auditTestId: number;
  /** The test whose title contains a comma, so the hand-built CSV has to blank it out. */
  commaTestId: number;
  /** Whichever test was the hero before this run, put back when the run ends. */
  heroWas: number | null;
}
let catalogue: Catalogue | null = null;

/**
 * The results dashboard reads the whole table, so the rows it must agree about cannot belong
 * to one side: they are seeded once, before either server is asked anything, and both read the
 * same three attempts. Two students, because the CSV has to show what an empty name and an
 * empty phone look like; two completed attempts an hour apart, so "newest completion first" is
 * a fact rather than a tie; and one in-progress attempt that must never appear in either.
 */
const RESULTS_NEEDLE = "-results-";
const resultsEmail = (slug: string) =>
  `parity-${STAMP}-results-${slug}@test.com`;

async function prepareCatalogue(): Promise<void> {
  const suffix = STAMP.toUpperCase().slice(-8);
  const activeCode = `PAR${suffix}`;
  const draftCode = `DRF${suffix}`;

  const [premium] = await sql`
    INSERT INTO tests (title, description, test_type, section, time_limit_minutes,
                       is_published, is_premium, order_index)
    VALUES (${`${FIXTURE_TITLE} Premium`}, 'Parity premium fixture', 'SECTION_TEST', 'MATH', 35,
            true, true, 1)
    RETURNING id`;

  for (const [index, [name, mockStatus]] of (
    [
      ["Mock A", "active"],
      ["Mock B", "draft"],
    ] as const
  ).entries()) {
    await sql`
      INSERT INTO tests (title, description, test_type, time_limit_minutes, is_published, is_premium,
                         order_index, is_mock, mock_code, mock_status, in_mock_course)
      VALUES (${`${FIXTURE_TITLE} ${name}`}, 'Parity mock fixture', 'FULL_TEST', 180, true, false,
              ${2 + index}, true, ${index === 0 ? activeCode : draftCode}, ${mockStatus}, true)`;
  }

  const [draft] = await sql`
    INSERT INTO tests (title, description, test_type, time_limit_minutes,
                       is_published, is_premium, order_index)
    VALUES (${`${FIXTURE_TITLE} Unpublished`}, 'Parity draft fixture', 'MINI_TEST', 20,
            false, false, 4)
    RETURNING id`;

  // Published, so the audit sweeps it, and blank, so the audit has something of this run's to
  // report. The gate refuses to write a question like this through the API on purpose, which is
  // exactly why the audit exists: these rows predate it.
  const [audit] = await sql`
    INSERT INTO tests (title, description, test_type, time_limit_minutes, is_published, is_premium,
                       order_index)
    VALUES (${`${FIXTURE_TITLE} Audit`}, 'Parity audit fixture', 'MINI_TEST', 20, true, false, 5)
    RETURNING id`;
  const [auditModule] = await sql`
    INSERT INTO test_modules (test_id, section, module, difficulty, time_limit_minutes, order_index)
    VALUES (${audit!.id}, 'MATH', 'MODULE_1', 'STANDARD', 35, 0)
    RETURNING id`;
  await sql`
    INSERT INTO questions (module_id, question_number, question_text, question_type, options,
                           correct_answer, difficulty, times_answered, times_correct)
    VALUES (${auditModule!.id}, 1, '   ', 'MULTIPLE_CHOICE', ${JSON.stringify([])}::jsonb,
            ${JSON.stringify(["A"])}::jsonb, 'MEDIUM', 0, 0)`;

  const [comma] = await sql`
    INSERT INTO tests (title, description, test_type, time_limit_minutes, is_published, is_premium,
                       order_index)
    VALUES (${`${FIXTURE_TITLE} Results, Comma`}, 'Parity results fixture', 'MINI_TEST', 20,
            true, false, 6)
    RETURNING id`;

  const student = async (slug: string, name: string | null, phone: string | null) => {
    const [row] = await sql`
      INSERT INTO users (email, password_hash, full_name, phone, role, is_active, is_verified,
                         total_points, level, personal_code, created_at, updated_at)
      VALUES (${resultsEmail(slug)}, ${COUNSELOR_DEAD_HASH}, ${name}, ${phone}, 'STUDENT', true,
              true, 0, 1, upper(substr(md5(random()::text), 1, 8)),
              ${hoursAgo(48)}::timestamptz, now())
      RETURNING id`;
    return row!.id as number;
  };
  const alpha = await student("a", "Parity Results Alpha", "+998900000001");
  // No name and no phone: `_safe(None)` writes the empty string into the CSV, and the JSON row
  // reports `""` for both, because the response model declares them as plain strings.
  const beta = await student("b", null, null);

  const attempt = async (
    userId: number,
    testId: number,
    status: string,
    completedHours: number | null,
    scores: [number, number, number] | null,
  ) => {
    await sql`
      INSERT INTO test_attempts (user_id, test_id, status, started_at, completed_at,
                                 current_question_number, reading_writing_scaled_score,
                                 math_scaled_score, total_score, created_at, updated_at)
      VALUES (${userId}, ${testId}, ${sql.unsafe(`'${status}'`)}, ${hoursAgo(9)}::timestamptz,
              ${completedHours === null ? null : hoursAgo(completedHours)}::timestamptz, 1,
              ${scores?.[0] ?? null}, ${scores?.[1] ?? null}, ${scores?.[2] ?? null},
              now(), now())`;
  };
  // The in_mock_course half of the pair, so `?mock_only=true` keeps one row and drops the other.
  const [mockA] = await sql`
    SELECT id FROM tests WHERE title = ${`${FIXTURE_TITLE} Mock A`}`;
  await attempt(alpha, mockA!.id as number, "COMPLETED", 3, [620, 710, 1330]);
  await attempt(beta, comma!.id as number, "COMPLETED", 5, null);
  await attempt(alpha, comma!.id as number, "IN_PROGRESS", null, null);

  const [hero] = await sql`SELECT id FROM tests WHERE is_hero_test = true LIMIT 1`;

  catalogue = {
    premiumId: premium!.id,
    draftId: draft!.id,
    activeCode,
    draftCode,
    auditTestId: audit!.id,
    commaTestId: comma!.id,
    heroWas: (hero?.id as number | undefined) ?? null,
  };
}

async function dropCatalogue(): Promise<void> {
  if (!catalogue) return;
  // The exam fixture's title is exactly FIXTURE_TITLE, so the trailing space keeps it out. Every
  // test the Test Builder steps create is named under the same prefix, so this takes those too —
  // and their modules, questions and attempts follow through the foreign keys.
  await sql`DELETE FROM tests WHERE title LIKE ${`${FIXTURE_TITLE} %`}`;
  // set-hero is the one route here that writes a row this run did not create: it clears the flag
  // on whatever test was featured. Put it back, so a parity run leaves the database as it found it.
  if (catalogue.heroWas !== null) {
    await sql`UPDATE tests SET is_hero_test = true WHERE id = ${catalogue.heroWas}`;
  }
  catalogue = null;
}

// ---------------------------------------------------------------------------------------------
// importJson — an admin pastes a document a language model wrote from a scanned exam. Nothing
// is seeded: every fixture here is created by the importer itself, which is the point. The
// titles all start with one stamped prefix so the cleanup can find the tests again, and so can
// the passages, which outlive their questions on `ON DELETE SET NULL`.
// ---------------------------------------------------------------------------------------------

const IMPORT_PREFIX = `Parity Import ${STAMP}`;
const importEmail = (side: Side, slug: string) =>
  `parity-${STAMP}-${side.name}-import-${slug}@test.com`;
/** `auth: true` is an admin or a student depending on which modules ran; these are neither. */
const asImportAdmin = (side: Side): ReqOptions => ({ auth: side.importAdmin! });
const asImportStudent = (side: Side): ReqOptions => ({
  auth: side.importStudent!,
});

async function dropImportJson(): Promise<void> {
  await sql`DELETE FROM tests WHERE title LIKE ${`${IMPORT_PREFIX}%`}`;
  await sql`DELETE FROM passages WHERE title LIKE ${`${IMPORT_PREFIX}%`}`;
}

const opt = (id: string, text: string, imageNote?: string) =>
  imageNote === undefined
    ? { id, text }
    : { id, text, image_note: imageNote };

/** Four plausible options, so a question is usable unless a step deliberately breaks it. */
const fourOptions = [
  opt("A", "argue that sleep deprivation is dangerous"),
  opt("B", "describe competing theories about sleep's function"),
  opt("C", "explain the history of sleep research"),
  opt("D", "summarize recent findings on dreams"),
];

const SHARED_PASSAGE =
  "Scientists have long debated why we sleep.\nSome say the body repairs itself.\n\nOthers hold that the point is memory, and that the body's repairs are incidental.";

/**
 * One document that exercises every forgiving path at once: a passage shared by two questions
 * and deduplicated, a second passage that is not, text that already carries markup and is
 * therefore left alone, an image note on both a stem and an option, a grid-in with no options,
 * an unknown question type / difficulty / domain that all fall back, and two questions that are
 * dropped — one with no stem, one with a single option.
 */
const importHappyDoc = () => ({
  title: `${IMPORT_PREFIX} Full`,
  test_type: "section_test",
  description: "Pasted by the parity harness",
  modules: [
    {
      section: "reading_writing",
      module: "module_1",
      time_limit_minutes: 32,
      questions: [
        {
          question_number: 1,
          passage: SHARED_PASSAGE,
          passage_title: `${IMPORT_PREFIX} Sleep`,
          question_text: "The main purpose of the passage is to",
          options: fourOptions,
          correct_answer: "B",
          domain: "craft_and_structure",
          difficulty: "medium",
          explanation: "The passage presents both camps without endorsing one.",
          skill_tags: ["Text Structure and Purpose"],
        },
        {
          question_number: 2,
          passage: SHARED_PASSAGE,
          passage_title: `${IMPORT_PREFIX} Sleep`,
          question_text:
            "Which choice best states the relationship between the two paragraphs?",
          options: fourOptions,
          correct_answer: ["B"],
          domain: "information_and_ideas",
          difficulty: "hard",
          skill_tags: ["Central Ideas and Details"],
        },
        {
          question_number: 3,
          passage: `A different passage entirely. ${IMPORT_PREFIX}`,
          passage_title: `${IMPORT_PREFIX} Committee`,
          question_text:
            "As used in the passage, the word <u>consensus</u> most nearly means",
          options: fourOptions,
          correct_answer: "B",
          domain: "craft_and_structure",
          difficulty: "easy",
        },
        {
          question_number: 4,
          question_text: "   ",
          options: fourOptions,
          correct_answer: "A",
        },
      ],
    },
    {
      section: "math",
      module: "module_2",
      difficulty: "harder",
      time_limit_minutes: 35,
      questions: [
        {
          question_number: 1,
          question_type: "student_produced_response",
          question_text: "If $3x + 6 = 21$, what is the value of $x$?",
          options: null,
          correct_answer: ["5", "5.0"],
          domain: "algebra",
          difficulty: "easy",
          explanation: "$3x = 15$, so $x = 5$",
          skill_tags: ["Linear equations in one variable"],
        },
        {
          question_number: 2,
          question_type: "essay",
          difficulty: "brutal",
          domain: "poetry",
          question_text: "Which graph shows the function?",
          image_note: "a parabola opening upward",
          options: [opt("A", "left", "a line"), opt("B", "right")],
          correct_answer: null,
        },
        {
          question_number: 3,
          question_text: "Only one option survived the scan",
          options: [opt("A", "alone")],
          correct_answer: "A",
        },
      ],
    },
  ],
});

/** The same module twice: the second is dropped, and `order_index` keeps its hole. */
const importHoleDoc = () => ({
  title: `${IMPORT_PREFIX} Hole`,
  modules: [
    {
      section: "math",
      module: "module_1",
      time_limit_minutes: 35,
      questions: [
        {
          question_number: 1,
          question_text: "First",
          options: fourOptions,
          correct_answer: "A",
        },
      ],
    },
    {
      section: "math",
      module: "module_1",
      difficulty: "standard",
      time_limit_minutes: 35,
      questions: [
        {
          question_number: 2,
          question_text: "Dropped with its module",
          options: fourOptions,
          correct_answer: "A",
        },
      ],
    },
    {
      section: "math",
      module: "module_2",
      time_limit_minutes: 35,
      questions: [
        {
          question_number: 1,
          question_text: "Third module, second written",
          options: fourOptions,
          correct_answer: "A",
        },
      ],
    },
  ],
});

/** A document whose second module is unimportable, to see what the first one leaves behind. */
const importRollbackDoc = () => ({
  title: `${IMPORT_PREFIX} Rollback`,
  modules: [
    {
      section: "reading_writing",
      module: "module_1",
      time_limit_minutes: 32,
      questions: [
        {
          question_number: 1,
          passage: `A passage written before the failure. ${IMPORT_PREFIX}`,
          passage_title: `${IMPORT_PREFIX} Rollback`,
          question_text: "Written before the failure",
          options: fourOptions,
          correct_answer: "A",
        },
      ],
    },
    {
      section: "listening",
      module: "module_1",
      time_limit_minutes: 32,
      questions: [],
    },
  ],
});

/** POST a document, and remember the test it created so the database steps can find it. */
async function keepImportedId(side: Side, doc: unknown): Promise<Captured> {
  const c = await req(side, "POST", "/import/json", {
    json: doc,
    ...asImportAdmin(side),
  });
  if (c.status === 200)
    side.importTestIds.push((c.body as { test_id: number }).test_id);
  return c;
}

// ---------------------------------------------------------------------------------------------
// officialQuestions — the admin pastes a batch of real College Board questions an AI
// transcribed off a released exam. There is no test to attach them to, so they hang off one
// hidden, unpublished container called `__official_sat_questions__` with a module per section.
//
// Both servers write into that one container, so every step that reads rows back clears this
// run's own rows first and reads only its own back: the stamp lives inside each question's stem,
// which is the only column the caller controls that survives untouched.
// ---------------------------------------------------------------------------------------------

const OFFICIAL_TITLE = "__official_sat_questions__";
const OFFICIAL_MARK = `Parity Official ${STAMP}`;
const officialEmail = (side: Side, slug: string) =>
  `parity-${STAMP}-${side.name}-official-${slug}@test.com`;
const asOfficialAdmin = (side: Side): ReqOptions => ({ auth: side.officialAdmin! });
const asOfficialStudent = (side: Side): ReqOptions => ({
  auth: side.officialStudent!,
});

/**
 * Only this run's rows, and the container only when it is left empty — a developer running the
 * harness on a machine that holds a real official bank keeps it, and the two sides still start
 * from the same place, because whatever is left is left for both of them.
 */
async function dropOfficialQuestions(): Promise<void> {
  await sql`
    DELETE FROM questions
     WHERE question_text LIKE ${`%${OFFICIAL_MARK}%`}
       AND module_id IN (
             SELECT m.id
               FROM test_modules m
               JOIN tests t ON t.id = m.test_id
              WHERE t.title = ${OFFICIAL_TITLE})`;
  await sql`
    DELETE FROM tests AS t
     WHERE t.title = ${OFFICIAL_TITLE}
       AND NOT EXISTS (
             SELECT 1
               FROM questions q
               JOIN test_modules m ON m.id = q.module_id
              WHERE m.test_id = t.id)`;
}

/** One well-formed math question; every batch below varies it rather than restating it. */
const officialMath = (
  overrides: Record<string, unknown> = {},
): Record<string, unknown> => ({
  section: "math",
  domain: "algebra",
  skill_tags: ["Linear functions"],
  difficulty: "medium",
  question_type: "multiple_choice_math",
  question_text: `If $3x + 6 = 21$, what is the value of $x$? ${OFFICIAL_MARK}`,
  options: [
    { id: "A", text: "3" },
    { id: "B", text: "5" },
  ],
  correct_answer: ["B"],
  explanation: "Subtract 6 from both sides, then divide by 3.",
  ...overrides,
});

/** And one for the other half of the exam, so the second module gets created too. */
const officialRw = (
  overrides: Record<string, unknown> = {},
): Record<string, unknown> =>
  officialMath({
    section: "reading_writing",
    domain: "craft_and_structure",
    skill_tags: ["Words in Context"],
    question_type: "multiple_choice",
    question_text: `As used in line 12, "obscure" most nearly means. ${OFFICIAL_MARK}`,
    options: [
      { id: "A", text: "hidden" },
      { id: "B", text: "famous" },
    ],
    correct_answer: ["A"],
    ...overrides,
  });

/**
 * The whole bank as the database holds it: the container, its modules, and this run's rows.
 * Every column the importer never names is here, because the response carries three numbers and
 * a model default that drifted would show up nowhere else.
 */
async function readOfficialBank(): Promise<Record<string, unknown>> {
  const container = await sql`
    SELECT title, description, test_type::text AS test_type, is_published, is_premium,
           section::text AS section, time_limit_minutes, order_index, is_mock, mock_code,
           mock_status::text AS mock_status, in_mock_course, is_hero_test
      FROM tests
     WHERE title = ${OFFICIAL_TITLE}
     ORDER BY id`;
  const modules = await sql`
    SELECT m.section::text AS section, m.module::text AS module,
           m.difficulty::text AS difficulty, m.time_limit_minutes, m.order_index,
           m.explanation_video_url
      FROM test_modules m
      JOIN tests t ON t.id = m.test_id
     WHERE t.title = ${OFFICIAL_TITLE}
     ORDER BY m.section::text, m.id`;
  const questions = await sql`
    SELECT m.section::text AS module_section, q.question_number,
           q.question_type::text AS question_type, q.difficulty::text AS difficulty,
           q.domain::text AS domain, q.question_text, q.options, q.correct_answer,
           q.explanation, q.skill_tags, q.is_official, q.passage_id, q.question_image_url,
           q.question_image_alt, q.explanation_image_url, q.explanation_video_url,
           q.explanation_video_start_seconds, q.answer_constraints, q.table_data,
           q.times_answered, q.times_correct
      FROM questions q
      JOIN test_modules m ON m.id = q.module_id
      JOIN tests t ON t.id = m.test_id
     WHERE t.title = ${OFFICIAL_TITLE}
       AND q.question_text LIKE ${`%${OFFICIAL_MARK}%`}
     ORDER BY m.section::text, q.question_number`;
  return {
    container: container.map((r) => ({ ...r })),
    modules: modules.map((r) => ({ ...r })),
    questions: questions.map((r) => ({ ...r })),
  };
}

/**
 * Clear this run's rows, post a batch, and read the bank back — all inside the one step, because
 * the runner calls the old side and then the new side with nothing in between and the second
 * call would otherwise be reading the first side's work.
 */
async function officialRoundTrip(
  side: Side,
  batches: Record<string, unknown>[][],
): Promise<Captured> {
  await dropOfficialQuestions();
  const responses: unknown[] = [];
  let status = 200;
  for (const questions of batches) {
    const c = await req(side, "POST", "/admin/official-questions/import", {
      json: { questions },
      ...asOfficialAdmin(side),
    });
    status = c.status;
    responses.push(c.body);
  }
  return {
    status,
    headers: {},
    body: { responses, ...(await readOfficialBank()) },
  };
}

// ---------------------------------------------------------------------------------------------
// retag — the AI tagger behind /admin/ai-tagger. Two of its three routes only read: the status
// object, and a preview that counts what a run would touch. The third one starts the run, and a
// run rewrites `skill_tags` on every untagged question in the database it is pointed at — which
// here is the developer's own Postgres.
//
// So the start route is compared only where it cannot do anything: on a machine with no AI
// key, where both servers refuse it with a 503 before anything is scheduled. Anywhere else every
// step that posts to it is skipped outright rather than quietly sent.
// ---------------------------------------------------------------------------------------------

const retagEmail = (side: Side, slug: string) =>
  `parity-${STAMP}-${side.name}-retag-${slug}@test.com`;
const asRetagAdmin = (side: Side): ReqOptions => ({ auth: side.retagAdmin! });
const asRetagStudent = (side: Side): ReqOptions => ({
  auth: side.retagStudent!,
});

/**
 * The Python reads GROQ_API_KEY — from the process environment, then backend/.env. The port
 * reads AI_API_KEY and falls back to GROQ_API_KEY through the same files and more (config.ts),
 * so `ai_api_key` is set whenever either side has a key, and one read answers for both. Only its
 * presence is ever looked at.
 */
const aiConfigured = (): string | null =>
  settings.ai_api_key
    ? "An AI key is configured here; starting the tagger would rewrite skill_tags across the bank"
    : null;

/**
 * A refused start names the variable it is missing, and the two servers read different ones:
 * the Python its GROQ_API_KEY, the port AI_API_KEY (lib/ai.ts) — the provider is now the
 * deployment's choice, not the code's. That name is the one thing allowed to differ; the status
 * and the rest of the body are still compared.
 */
const oneKeyName = (c: Captured): Captured =>
  c.body !== null &&
  typeof c.body === "object" &&
  (c.body as { detail?: unknown }).detail === "GROQ_API_KEY not configured."
    ? { ...c, body: { ...c.body, detail: "AI_API_KEY not configured." } }
    : c;

// ---------------------------------------------------------------------------------------------
// ocr — the module that was never ported. `/ocr/*` and the one PDF route in courses.py are
// forwarded to the Python sidecar, so on this machine both sides end up at the same uvicorn:
// the old side asks it directly, the new side asks Hono, which asks it. What is compared is
// therefore not a reimplementation but the hand-off — whether anything is lost on the way
// there or on the way back.
//
// Nothing here starts an OCR run. Every step is a refusal, a validation error, a lookup that
// finds nothing, or a list that is empty because the account was made a moment ago; the two
// upload steps are rejected by the filename check before a job row exists.
// ---------------------------------------------------------------------------------------------

const ocrEmail = (side: Side, slug: string) =>
  `parity-${STAMP}-${side.name}-ocr-${slug}@test.com`;
const asOcrAdmin = (side: Side): ReqOptions => ({ auth: side.ocrAdmin! });
const asOcrStudent = (side: Side): ReqOptions => ({ auth: side.ocrStudent! });

/** Enough of a PDF to be a file; no route in these steps ever opens it. */
const parityPdf = () => ({
  filename: "parity.pdf",
  type: "application/pdf",
  bytes: new TextEncoder().encode(`%PDF-1.4 parity ${STAMP}`),
});

/**
 * A browser's opening handshake, by hand. Both servers refuse this one before the upgrade
 * completes — FastAPI because `websocket.close()` before `accept()` never reaches the socket
 * layer at all, so uvicorn answers the plain HTTP request with a 403 — and a refused handshake
 * is an ordinary response, which is exactly what the harness compares.
 */
const asHandshake: ReqOptions = {
  headers: {
    connection: "Upgrade",
    upgrade: "websocket",
    "sec-websocket-version": "13",
    "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
  },
};

interface PassageFixture {
  alphaId: number;
  marker: string;
  needle: string;
}
let passageFixture: PassageFixture | null = null;

/**
 * Three passages a minute apart, so "newest first" is a fact rather than an accident of
 * insertion order, with the search token spread across all four columns the route searches
 * and the figures written straight into the JSON column (the create route cannot write them
 * on the FastAPI side — see the deviation step below).
 */
async function preparePassages(): Promise<void> {
  const marker = `marker-${STAMP}`;
  const needle = `zarnitsa-${STAMP}`;
  const figures = JSON.stringify([
    { url: "https://example.com/a.png" },
    { url: "b.png", alt: "B", caption: "C" },
  ]);

  const [alpha] = await sql`
    INSERT INTO passages (title, content, source, author, word_count, figures, genre, topic_tags,
                          created_at, updated_at)
    VALUES (${`Parity Alpha ${marker}`}, ${`Alpha content ${marker}.`}, 'Science Weekly', 'Dr Jane Smith', 3,
            ${figures}::jsonb, 'science', ${JSON.stringify(["climate", "research"])}::jsonb,
            now() - interval '3 minutes', now() - interval '3 minutes')
    RETURNING id`;
  await sql`
    INSERT INTO passages (content, word_count, created_at, updated_at)
    VALUES (${`Beta content ${marker} ${needle}.`}, 4,
            now() - interval '2 minutes', now() - interval '2 minutes')`;
  await sql`
    INSERT INTO passages (title, content, author, word_count, created_at, updated_at)
    VALUES (${`Parity Gamma ${marker}`}, ${`Gamma content ${marker}.`}, ${`${needle} author`}, 3,
            now() - interval '1 minute', now() - interval '1 minute')`;

  passageFixture = { alphaId: alpha!.id, marker, needle };
}

/** Everything this run created, fixtures and the two sides' own POSTs alike. */
async function dropPassages(): Promise<void> {
  await sql`DELETE FROM passages WHERE content LIKE ${`%${STAMP}%`}`;
  passageFixture = null;
}

/**
 * The question bank needs two things the exam fixture does not provide: an unpublished test
 * with a question in it — the row a non-admin must never be shown — and one import target per
 * side, because both servers write into the same database and a shared module would make each
 * side's question numbering depend on which server happened to go first. The two targets carry
 * the same title, so `test_title` still compares equal.
 */
interface QuestionBank {
  hiddenTestId: number;
  hiddenNeedle: string;
  testId: Record<Side["name"], number>;
  moduleId: Record<Side["name"], number>;
}
let questionBank: QuestionBank | null = null;

const BANK_OPTIONS = JSON.stringify([
  { id: "A", text: "1", image_url: null },
  { id: "B", text: "2", image_url: null },
]);

async function prepareQuestionBank(): Promise<void> {
  const needle = `zbank-${STAMP}`;

  const [hidden] = await sql`
    INSERT INTO tests (title, description, test_type, time_limit_minutes, is_published, is_premium, order_index)
    VALUES (${`Parity Bank Hidden ${STAMP}`}, 'Parity bank fixture', 'MINI_TEST', 20, false, false, 0)
    RETURNING id`;
  const [hiddenModule] = await sql`
    INSERT INTO test_modules (test_id, section, module, difficulty, time_limit_minutes, order_index)
    VALUES (${hidden!.id}, 'MATH', 'MODULE_1', 'STANDARD', 35, 0)
    RETURNING id`;
  await sql`
    INSERT INTO questions (module_id, question_number, question_text, question_type, options,
                           correct_answer, difficulty, domain, times_answered, times_correct)
    VALUES (${hiddenModule!.id}, 1, ${`Unpublished ${needle}`}, 'MULTIPLE_CHOICE_MATH',
            ${BANK_OPTIONS}::jsonb, ${JSON.stringify(["A"])}::jsonb, 'HARD', 'GEOMETRY_TRIGONOMETRY', 0, 0)`;

  const testId = {} as Record<Side["name"], number>;
  const moduleId = {} as Record<Side["name"], number>;
  for (const side of ["old", "new"] as const) {
    const [test] = await sql`
      INSERT INTO tests (title, description, test_type, time_limit_minutes, is_published, is_premium, order_index)
      VALUES (${`Parity Bank ${STAMP}`}, 'Parity import target', 'MINI_TEST', 20, false, false, 0)
      RETURNING id`;
    const [module] = await sql`
      INSERT INTO test_modules (test_id, section, module, difficulty, time_limit_minutes, order_index)
      VALUES (${test!.id}, 'MATH', 'MODULE_1', 'STANDARD', 35, 0)
      RETURNING id`;
    // One question is already in the module, so the importer has a maximum to count on from.
    await sql`
      INSERT INTO questions (module_id, question_number, question_text, question_type, options,
                             correct_answer, difficulty, domain, times_answered, times_correct)
      VALUES (${module!.id}, 1, ${`Seed ${needle}`}, 'MULTIPLE_CHOICE_MATH',
              ${BANK_OPTIONS}::jsonb, ${JSON.stringify(["A"])}::jsonb, 'EASY', 'ALGEBRA', 0, 0)`;
    testId[side] = test!.id as number;
    moduleId[side] = module!.id as number;
  }

  questionBank = {
    hiddenTestId: hidden!.id as number,
    hiddenNeedle: needle,
    testId,
    moduleId,
  };
}

async function dropQuestionBank(): Promise<void> {
  if (!questionBank) return;
  const ids = [
    questionBank.hiddenTestId,
    ...Object.values(questionBank.testId),
  ];
  await sql`DELETE FROM tests WHERE id = ANY(${ids})`;
  questionBank = null;
}

/**
 * Drills draw at random, so the only way to compare two servers is to hand the filter a pool
 * it has no choice about: five questions that are byte-identical once their ids are masked,
 * carrying a tag nothing else in the database has. Three blanks alongside them prove the
 * quality gate still keeps them out, and two untagged questions in a second domain give
 * /drills/skills its synthetic `__domain__` entry to serialise. Both domains are ones no
 * other fixture here uses, so a weak-area drill lands back on this pool whichever other
 * modules are in the run. The test stays unpublished because drills never look at a test —
 * only at questions — and a published one would show up in the catalogue steps.
 */
interface DrillFixture {
  tag: string;
  testId: number;
  questionIds: number[];
}
let drillFixture: DrillFixture | null = null;

async function prepareDrills(): Promise<void> {
  const tag = `parity-drill-${STAMP}`;
  const tagJson = JSON.stringify([tag]);
  const answer = JSON.stringify(["A"]);

  const [test] = await sql`
    INSERT INTO tests (title, description, test_type, time_limit_minutes, is_published, is_premium, order_index)
    VALUES (${`Parity Drill ${STAMP}`}, 'Parity drill fixture', 'MINI_TEST', 20, false, false, 0)
    RETURNING id`;
  const [module] = await sql`
    INSERT INTO test_modules (test_id, section, module, difficulty, time_limit_minutes, order_index)
    VALUES (${test!.id}, 'MATH', 'MODULE_1', 'STANDARD', 35, 0)
    RETURNING id`;

  const questionIds: number[] = [];
  for (let i = 0; i < 5; i += 1) {
    const [q] = await sql`
      INSERT INTO questions (module_id, question_number, question_text, question_type, options,
                             correct_answer, explanation, difficulty, domain, skill_tags,
                             times_answered, times_correct)
      VALUES (${module!.id}, ${i + 1}, 'If f(x) = x^2 - 4x + 3, what is the x-coordinate of the vertex?',
              'MULTIPLE_CHOICE_MATH', ${BANK_OPTIONS}::jsonb, ${answer}::jsonb,
              'Complete the square.', 'MEDIUM', 'ADVANCED_MATH', ${tagJson}::jsonb, 0, 0)
      RETURNING id`;
    questionIds.push(q!.id as number);
  }
  // Same tag, no body: the pool the filter sees is eight, the pool a drill may use is five.
  for (let i = 0; i < 3; i += 1) {
    await sql`
      INSERT INTO questions (module_id, question_number, question_text, question_type, options,
                             correct_answer, difficulty, domain, skill_tags, times_answered, times_correct)
      VALUES (${module!.id}, ${i + 6}, '', 'MULTIPLE_CHOICE_MATH', NULL, ${answer}::jsonb,
              'MEDIUM', 'ADVANCED_MATH', ${tagJson}::jsonb, 0, 0)`;
  }
  for (let i = 0; i < 2; i += 1) {
    await sql`
      INSERT INTO questions (module_id, question_number, question_text, question_type, options,
                             correct_answer, difficulty, domain, times_answered, times_correct)
      VALUES (${module!.id}, ${i + 9}, 'A survey of 400 households reported the results shown.',
              'MULTIPLE_CHOICE_MATH', ${BANK_OPTIONS}::jsonb, ${answer}::jsonb,
              'MEDIUM', 'PROBLEM_SOLVING_DATA_ANALYSIS', 0, 0)`;
  }

  drillFixture = { tag, testId: test!.id as number, questionIds };
}

async function dropDrills(): Promise<void> {
  if (!drillFixture) return;
  await sql`DELETE FROM tests WHERE id = ${drillFixture.testId}`;
  drillFixture = null;
}

// ---------------------------------------------------------------------------------------------
// content fixture — one category with a child, and four lessons
// ---------------------------------------------------------------------------------------------

/**
 * `contents.slug` and `content_categories.name` and `.slug` are all unique, so anything a
 * *side* creates has to carry that side's name; `withoutSideName` masks it out again before
 * the diff. The shared fixture below needs no such trick — both servers read one database.
 */
interface ContentFixture {
  marker: string; // in every fixture title, so a list step can scope itself to this run
  categoryId: number;
  childId: number; // a child category: GET /content/categories never shows it
  lessonId: number; // published, MATH / ALGEBRA, in the category
  videoId: number; // published, READING_WRITING / CRAFT_AND_STRUCTURE, no category
  premiumId: number; // published and premium — the subscription gate
  draftId: number; // unpublished: a 404 everywhere except POST .../progress
}
let contentFixture: ContentFixture | null = null;

const CONTENT_RESOURCES = JSON.stringify([
  { title: "Worksheet", url: "https://example.com/w.pdf", type: "pdf" },
]);
const CONTENT_TAGS = JSON.stringify(["linear-equations", "algebra-basics"]);

async function prepareContent(): Promise<void> {
  const marker = `lumen-${STAMP}`;

  const [category] = await sql`
    INSERT INTO content_categories (name, slug, description, icon, section, domain, order_index,
                                    created_at, updated_at)
    VALUES (${`Algebra Fundamentals ${marker}`}, ${`algebra-fundamentals-${STAMP}`},
            'Core algebra concepts for SAT Math', 'sigma', 'MATH', 'ALGEBRA', 0, now(), now())
    RETURNING id`;
  const [child] = await sql`
    INSERT INTO content_categories (name, slug, parent_id, order_index, created_at, updated_at)
    VALUES (${`Linear Equations ${marker}`}, ${`linear-equations-${STAMP}`}, ${category!.id}, 1,
            now(), now())
    RETURNING id`;

  /** `minutesAgo` spaces the rows out: created_at breaks the tie inside one order_index. */
  const content = async (o: {
    title: string;
    slug: string;
    type: string;
    minutesAgo: number;
    published?: boolean;
    premium?: boolean;
    order?: number;
    section?: string | null;
    domain?: string | null;
    categoryId?: number | null;
  }): Promise<number> => {
    const [row] = await sql`
      INSERT INTO contents (title, slug, description, content_type, category_id, body, resources,
                            section, domain, skill_tags, is_published, is_premium, order_index,
                            estimated_time_minutes, created_at, updated_at)
      VALUES (${`${o.title} ${marker}`}, ${o.slug}, ${`Learn the fundamentals of ${o.title.toLowerCase()}`},
              ${o.type}::contenttype, ${o.categoryId ?? null}, ${`# ${o.title}

Body text.`},
              ${CONTENT_RESOURCES}::jsonb, ${o.section ?? null}::satsection,
              ${o.domain ?? null}::questiondomain, ${CONTENT_TAGS}::jsonb,
              ${o.published ?? true}, ${o.premium ?? false}, ${o.order ?? 0}, 15,
              now() - make_interval(mins => ${o.minutesAgo}),
              now() - make_interval(mins => ${o.minutesAgo}))
      RETURNING id`;
    return row!.id as number;
  };

  const lessonId = await content({
    title: "Solving Linear Equations",
    slug: `solving-linear-equations-${STAMP}`,
    type: "LESSON",
    minutesAgo: 4,
    section: "MATH",
    domain: "ALGEBRA",
    categoryId: category!.id,
  });
  const videoId = await content({
    title: "Reading Closely",
    slug: `reading-closely-${STAMP}`,
    type: "VIDEO",
    minutesAgo: 3,
    section: "READING_WRITING",
    domain: "CRAFT_AND_STRUCTURE",
  });
  const premiumId = await content({
    title: "Advanced Factoring",
    slug: `advanced-factoring-${STAMP}`,
    type: "ARTICLE",
    minutesAgo: 2,
    premium: true,
    order: 1,
    section: "MATH",
    domain: "ADVANCED_MATH",
    categoryId: category!.id,
  });
  const draftId = await content({
    title: "Unfinished Draft",
    slug: `unfinished-draft-${STAMP}`,
    type: "PRACTICE",
    minutesAgo: 1,
    published: false,
    order: 2,
    section: "MATH",
    domain: "ALGEBRA",
    categoryId: category!.id,
  });

  contentFixture = {
    marker,
    categoryId: category!.id,
    childId: child!.id,
    lessonId,
    videoId,
    premiumId,
    draftId,
  };
}

/** Progress rows follow their content through ON DELETE CASCADE. */
async function dropContent(): Promise<void> {
  await sql`DELETE FROM contents WHERE slug LIKE ${`%${STAMP}%`}`;
  await sql`DELETE FROM content_categories WHERE slug LIKE ${`%${STAMP}%`}`;
  contentFixture = null;
}

// ---------------------------------------------------------------------------------------------
// Vocabulary fixture — a published book with three sets, and an unpublished one beside it
// ---------------------------------------------------------------------------------------------

interface VocabFixture {
  marker: string;
  bookId: number; // published
  hiddenId: number; // is_published = false: a 404 on /books/{id}, invisible in /books
  setOneId: number; // two words, order_index 0
  setTwoId: number; // one word, order_index 1
  emptySetId: number; // no words: word_count 0
  hiddenSetId: number; // inside the unpublished book — /sets/{id} serves it anyway
}
let vocabFixture: VocabFixture | null = null;

async function prepareVocabulary(): Promise<void> {
  const marker = `lumen-${STAMP}`;

  const book = async (
    title: string,
    order: number,
    published: boolean,
  ): Promise<number> => {
    const [row] = await sql`
      INSERT INTO vocabulary_books (title, description, cover_color, order_index, is_published,
                                    created_at, updated_at)
      VALUES (${`${title} ${marker}`}, ${`Words from ${title}`}, '#00356B', ${order}, ${published},
              now(), now())
      RETURNING id`;
    return row!.id as number;
  };
  const set = async (
    bookId: number,
    title: string,
    order: number,
  ): Promise<number> => {
    const [row] = await sql`
      INSERT INTO vocabulary_sets (book_id, title, order_index, created_at, updated_at)
      VALUES (${bookId}, ${title}, ${order}, now(), now())
      RETURNING id`;
    return row!.id as number;
  };
  const word = async (
    setId: number,
    text: string,
    order: number,
  ): Promise<void> => {
    await sql`
      INSERT INTO vocabulary_words (set_id, word, definition, example_sentence, part_of_speech, order_index)
      VALUES (${setId}, ${text}, ${`the definition of ${text}`}, ${`A sentence using ${text}.`},
              'noun', ${order})`;
  };

  const bookId = await book("Essential Words", 0, true);
  const hiddenId = await book("Draft Words", 1, false);

  const setOneId = await set(bookId, "Unit 1", 0);
  const setTwoId = await set(bookId, "Unit 2", 1);
  const emptySetId = await set(bookId, "Unit 3", 2);
  const hiddenSetId = await set(hiddenId, "Draft Unit", 0);

  await word(setOneId, "alacrity", 0);
  await word(setOneId, "brevity", 1);
  await word(setTwoId, "candor", 0);
  await word(hiddenSetId, "draftword", 0);

  vocabFixture = {
    marker,
    bookId,
    hiddenId,
    setOneId,
    setTwoId,
    emptySetId,
    hiddenSetId,
  };
}

async function dropVocabulary(): Promise<void> {
  // Sets, words and progress all cascade from the book.
  await sql`DELETE FROM vocabulary_books WHERE title LIKE ${`%${STAMP}%`}`;
  vocabFixture = null;
}

/** The /content student: the modules before this one leave the main account an admin. */
const contentEmail = (side: Side) =>
  `parity-${STAMP}-${side.name}-content@test.com`;

/** The premium gate reads subscriptions directly, so this is the whole of what it sees. */
async function setContentSubscription(
  side: Side,
  expires: "future" | "past",
): Promise<void> {
  const at =
    expires === "future"
      ? sql`now() + interval '30 days'`
      : sql`now() - interval '1 day'`;
  await sql`
    INSERT INTO subscriptions (user_id, plan, status, starts_at, expires_at)
    SELECT id, 'PREMIUM', 'ACTIVE', now(), ${at} FROM users WHERE email = ${contentEmail(side)}
    ON CONFLICT (user_id) DO UPDATE SET plan = 'PREMIUM', status = 'ACTIVE', expires_at = EXCLUDED.expires_at`;
}

/** `auth: true` is the main account, which is an admin by now; the reader is its own token. */
const asReader = (side: Side): ReqOptions => ({ auth: side.contentAccess! });

const vocabEmail = (side: Side) =>
  `parity-${STAMP}-${side.name}-vocab@test.com`;
/** Same reason as the content reader: by the time vocabulary runs, `auth: true` is an admin. */
const asStudent = (side: Side): ReqOptions => ({ auth: side.vocabStudent! });

// ---------------------------------------------------------------------------------------------
// math-vocab fixture — four units whose quiz is deterministic *as a set*
// ---------------------------------------------------------------------------------------------

/**
 * The quiz draws `random.sample(words, min(20, len(words)))` and, for each drawn word, three
 * distractors out of the unit's other definitions — then shuffles. A unit of exactly four
 * words is the one size where none of that randomness can change *what* comes back: every
 * word is drawn, and every question offers all four definitions. Only the order varies, and
 * the projection sorts it away. The other three units are there for the shapes the quiz
 * refuses (three words, no words) and for a plain read.
 */
interface MathVocabFixture {
  marker: string;
  quizUnitId: number; // exactly four words
  wordIds: number[]; // its words, in order_index order
  definitions: string[]; // parallel to wordIds
  readUnitId: number; // five words, incl. a null example sentence
  smallUnitId: number; // three words — too few for a quiz
  emptyUnitId: number; // none at all
}
let mathVocabFixture: MathVocabFixture | null = null;

async function prepareMathVocab(): Promise<void> {
  const marker = `numeria-${STAMP}`;

  const unit = async (title: string, order: number): Promise<number> => {
    const [row] = await sql`
      INSERT INTO math_vocab_units (title, order_index, created_at, updated_at)
      VALUES (${`${title} ${marker}`}, ${order}, now(), now())
      RETURNING id`;
    return row!.id as number;
  };
  const word = async (
    unitId: number,
    text: string,
    definition: string,
    order: number,
    example: string | null,
    pos: string | null,
  ): Promise<number> => {
    const [row] = await sql`
      INSERT INTO math_vocab_words (unit_id, word, definition, example_sentence, part_of_speech,
                                    order_index)
      VALUES (${unitId}, ${text}, ${definition}, ${example}, ${pos}, ${order})
      RETURNING id`;
    return row!.id as number;
  };

  // The fixture owns the whole table on a clean database, so the unlock chain runs over it
  // from the first unit: `order_index` 0 is unlocked for everyone, 1 waits on 0, and so on.
  const quizUnitId = await unit("Numeria One", 0);
  const readUnitId = await unit("Numeria Two", 1);
  const smallUnitId = await unit("Numeria Three", 2);
  const emptyUnitId = await unit("Numeria Four", 3);

  // Four distinct definitions: `[d for d in all if d != mine]` must be exactly three long.
  const quizWords: [string, string, string | null, string | null][] = [
    ["sigma", "the sum of a sequence", "Sigma adds the terms up.", "noun"],
    ["vertex", "the corner point of a shape", null, "noun"],
    [
      "median",
      "the middle value of a list",
      "The median splits the data.",
      null,
    ],
    ["radius", "the distance to the circle edge", null, null],
  ];
  const wordIds: number[] = [];
  for (const [i, [text, definition, example, pos]] of quizWords.entries()) {
    wordIds.push(await word(quizUnitId, text, definition, i, example, pos));
  }

  for (const [i, text] of [
    "apex",
    "chord",
    "locus",
    "prism",
    "scalar",
  ].entries()) {
    await word(
      readUnitId,
      text,
      `the definition of ${text}`,
      i,
      i === 0 ? `A sentence using ${text}.` : null,
      i === 0 ? "noun" : null,
    );
  }
  for (const [i, text] of ["cusp", "digit", "ratio"].entries()) {
    await word(smallUnitId, text, `the definition of ${text}`, i, null, null);
  }

  mathVocabFixture = {
    marker,
    quizUnitId,
    wordIds,
    definitions: quizWords.map(([, definition]) => definition),
    readUnitId,
    smallUnitId,
    emptyUnitId,
  };
}

async function dropMathVocab(): Promise<void> {
  // Words and attempts both carry ON DELETE CASCADE, so the units take everything with them.
  await sql`DELETE FROM math_vocab_units WHERE title LIKE ${`%${STAMP}%`}`;
  mathVocabFixture = null;
}

const mathVocabEmail = (side: Side) =>
  `parity-${STAMP}-${side.name}-mathvocab@test.com`;
/** Same reason again: `auth: true` is an admin by the time this module runs. */
const asMathStudent = (side: Side): ReqOptions => ({
  auth: side.mathVocabStudent!,
});

/**
 * The quiz unit holds four words and the quiz always draws all four, so the answer sheet can
 * be written before the quiz is even asked for. The first `correct` words are answered with
 * their own definition; the rest get the first word's, which is wrong for every one of them.
 */
function mathVocabAnswers(correct: number): Record<string, string> {
  const { wordIds, definitions } = mathVocabFixture!;
  const out: Record<string, string> = {};
  wordIds.forEach((id, i) => {
    out[String(id)] = i < correct ? definitions[i]! : definitions[0]!;
  });
  return out;
}

// ---------------------------------------------------------------------------------------------
// books fixture — one whole book, built straight in the database
// ---------------------------------------------------------------------------------------------

/**
 * Everything under `/books` hangs off one `courses` row, so the fixture is a complete little
 * book: two chapters, the first with two units, the first of those carrying the
 * easy/medium/hard chain the lock rules are written against plus an unpublished draft that
 * only an admin may see, and two pooled questions. Beside it stand an unpublished book (for
 * the list filter, which `GET /books/{id}` deliberately does not apply) and an ordinary
 * course (for the `is_book_course` 404).
 *
 * Every side reads this book with its own student, because a completion is per user: that is
 * what lets the two sides walk the same unlock chain independently rather than watching each
 * other finish it. The pool, by contrast, is per unit and shared, so the admin steps write to
 * the unit each side created instead of to this one.
 */
interface BooksFixture {
  bookId: number;
  hiddenId: number; // a book course that is not published
  plainId: number; // a published course that is not a book
  chapterOneId: number;
  chapterTwoId: number; // no units at all
  unitAId: number; // the whole difficulty chain
  unitBId: number; // no lessons at all
  easyOneId: number;
  easyTwoId: number;
  mediumId: number;
  hardId: number;
  draftId: number; // unpublished
  testId: number; // holds the pooled questions
  questionIds: number[];
}
let booksFixture: BooksFixture | null = null;

async function prepareBooks(): Promise<void> {
  const course = async (
    title: string,
    isPublished: boolean,
    isBookCourse: boolean,
    order: number,
  ): Promise<number> => {
    const [row] = await sql`
      INSERT INTO courses (title, description, cover_color, cover_image_url, order_index,
                           is_published, is_book_course, created_at, updated_at)
      VALUES (${`${title} ${STAMP}`}, ${`${title} description`}, '#123456', null, ${order},
              ${isPublished}, ${isBookCourse}, now(), now())
      RETURNING id`;
    return row!.id as number;
  };
  const chapter = async (
    courseId: number,
    title: string,
    order: number,
  ): Promise<number> => {
    const [row] = await sql`
      INSERT INTO course_topics (course_id, title, description, order_index, created_at, updated_at)
      VALUES (${courseId}, ${title}, ${`${title} description`}, ${order}, now(), now())
      RETURNING id`;
    return row!.id as number;
  };
  const unit = async (
    topicId: number,
    title: string,
    order: number,
  ): Promise<number> => {
    const [row] = await sql`
      INSERT INTO book_units (topic_id, title, description, order_index, created_at, updated_at)
      VALUES (${topicId}, ${title}, null, ${order}, now(), now())
      RETURNING id`;
    return row!.id as number;
  };
  const lesson = async (
    unitId: number,
    title: string,
    difficulty: string,
    order: number,
    isPublished: boolean,
  ): Promise<number> => {
    const [row] = await sql`
      INSERT INTO book_lessons (unit_id, title, difficulty, video_url, text_content, task_json,
                                order_index, is_published, created_at, updated_at)
      VALUES (${unitId}, ${title}, ${difficulty}, null, ${`The text of ${title}.`}, null,
              ${order}, ${isPublished}, now(), now())
      RETURNING id`;
    return row!.id as number;
  };

  const bookId = await course("Codexia", true, true, 0);
  const hiddenId = await course("Codexia Unreleased", false, true, 1);
  const plainId = await course("Codexia Not A Book", true, false, 2);

  const chapterOneId = await chapter(bookId, `Chapter One ${STAMP}`, 0);
  const chapterTwoId = await chapter(bookId, `Chapter Two ${STAMP}`, 1);
  const unitAId = await unit(chapterOneId, "Unit A", 0);
  const unitBId = await unit(chapterOneId, "Unit B", 1);

  const [test] = await sql`
    INSERT INTO tests (title, description, test_type, time_limit_minutes, is_published, is_premium, order_index)
    VALUES (${`Parity Book Pool ${STAMP}`}, 'Parity book pool fixture', 'MINI_TEST', 20, false, false, 0)
    RETURNING id`;
  const [module] = await sql`
    INSERT INTO test_modules (test_id, section, module, difficulty, time_limit_minutes, order_index)
    VALUES (${test!.id}, 'MATH', 'MODULE_1', 'STANDARD', 35, 0)
    RETURNING id`;
  const questionIds: number[] = [];
  for (const n of [1, 2]) {
    const [row] = await sql`
      INSERT INTO questions (module_id, question_number, question_text, question_type, options,
                             correct_answer, difficulty, domain, times_answered, times_correct)
      VALUES (${module!.id}, ${n}, ${`Pool question ${n} ${STAMP}`}, 'MULTIPLE_CHOICE_MATH',
              ${BANK_OPTIONS}::jsonb, ${JSON.stringify(["A"])}::jsonb, 'MEDIUM', 'ALGEBRA', 0, 0)
      RETURNING id`;
    questionIds.push(row!.id as number);
  }
  // Pooled on the fixture unit so `pool_count` is something other than zero when the book is
  // read; the admin bulk steps stay off this unit, since a pool row is shared by both sides.
  for (const [i, questionId] of questionIds.entries()) {
    await sql`
      INSERT INTO book_unit_pool (unit_id, question_id, order_index)
      VALUES (${unitAId}, ${questionId}, ${i})`;
  }

  booksFixture = {
    bookId,
    hiddenId,
    plainId,
    chapterOneId,
    chapterTwoId,
    unitAId,
    unitBId,
    easyOneId: await lesson(unitAId, "Easy One", "easy", 0, true),
    easyTwoId: await lesson(unitAId, "Easy Two", "easy", 1, true),
    mediumId: await lesson(unitAId, "Medium One", "medium", 2, true),
    hardId: await lesson(unitAId, "Hard One", "hard", 3, true),
    draftId: await lesson(unitAId, "Draft", "easy", 4, false),
    testId: test!.id as number,
    questionIds,
  };
}

async function dropBooks(): Promise<void> {
  if (!booksFixture) return;
  // Chapters, units, lessons, completions and pool rows all cascade from the courses; the
  // pooled questions cascade from their test, and their pool rows from the questions.
  const courseIds = [
    booksFixture.bookId,
    booksFixture.hiddenId,
    booksFixture.plainId,
  ];
  await sql`DELETE FROM courses WHERE id = ANY(${courseIds})`;
  await sql`DELETE FROM tests WHERE id = ${booksFixture.testId}`;
  booksFixture = null;
}

const booksEmail = (side: Side) =>
  `parity-${STAMP}-${side.name}-books@test.com`;
/** Same reason once more: `auth: true` is an admin by the time this module runs. */
const asBookStudent = (side: Side): ReqOptions => ({
  auth: side.booksStudent!,
});

/** The lesson path a completion is posted to, spelled out once. */
const completePath = (
  courseId: number,
  chapterId: number,
  unitId: number,
  lessonId: number,
) =>
  `/books/${courseId}/chapters/${chapterId}/units/${unitId}/lessons/${lessonId}/complete`;

/** `GET /books` is a whole-table read; keep only the rows this run created. */
function onlyBooksFixture(c: Captured): Captured {
  if (!Array.isArray(c.body)) return c;
  return {
    ...c,
    body: (c.body as { title?: string }[]).filter((b) =>
      (b.title ?? "").includes(STAMP),
    ),
  };
}

// ---------------------------------------------------------------------------------------------
// courses fixture — one published course with a homework pool, built straight in the database
// ---------------------------------------------------------------------------------------------

/**
 * What makes `/courses` worth diffing is how much of it a student may reach: the first topic is
 * free, the rest wait on an enrolment, the first lesson of a topic is free and the rest wait on
 * the one before, and a topic only opens once its predecessor's homework has been passed. So the
 * fixture is one published course with three topics — the first carrying two published lessons
 * and an unpublished draft over a pool of four good questions and two blank ones (a blank must
 * never be drawn), the second with a lesson and an empty pool (an empty pool is a 400), the
 * third pooled with nothing but blanks (so is a pool that filters down to nothing). Beside it
 * stand an unpublished course, which `GET /courses` hides and `GET /courses/{id}` happily
 * returns, and a second published one whose id turns every topic lookup into a 404.
 *
 * Each side reads the course as its own student, because completions, attempts and enrolments
 * are per user — that is what lets the two sides walk the same ladder without watching each
 * other climb it. The pool is per topic and shared, so the admin half writes to a course each
 * side creates for itself.
 */
const COURSES_NEEDLE = `courses-${STAMP}`;

interface CoursesFixture {
  courseId: number;
  hiddenId: number; // published = false: hidden from the list, still readable by id
  otherId: number; // a second course, so a topic id can belong to the wrong one
  topicOneId: number; // free, two lessons and a draft, four good questions and two blanks
  topicTwoId: number; // one lesson, no pool at all
  topicThreeId: number; // a pool of nothing but blanks
  lessonAId: number;
  lessonBId: number;
  draftId: number; // unpublished
  lessonCId: number; // the one lesson of topic two
  testId: number; // holds the pooled questions
  goodIds: number[];
  blankIds: number[];
}
let coursesFixture: CoursesFixture | null = null;
/** Courses the admin steps create through the API, and the hidden tests their imports left. */
const coursesCreated: number[] = [];
const coursesImportTests: number[] = [];

async function prepareCourses(): Promise<void> {
  const course = async (
    title: string,
    isPublished: boolean,
    order: number,
  ): Promise<number> => {
    const [row] = await sql`
      INSERT INTO courses (title, description, cover_color, cover_image_url, order_index,
                           is_published, is_book_course, created_at, updated_at)
      VALUES (${`${title} ${COURSES_NEEDLE}`}, ${`${title} description`}, '#00356B', null,
              ${order}, ${isPublished}, false, now(), now())
      RETURNING id`;
    return row!.id as number;
  };
  const topic = async (
    courseId: number,
    title: string,
    order: number,
  ): Promise<number> => {
    const [row] = await sql`
      INSERT INTO course_topics (course_id, title, description, order_index, created_at, updated_at)
      VALUES (${courseId}, ${title}, ${`${title} description`}, ${order}, now(), now())
      RETURNING id`;
    return row!.id as number;
  };
  const lesson = async (
    topicId: number,
    title: string,
    order: number,
    isPublished: boolean,
  ): Promise<number> => {
    const [row] = await sql`
      INSERT INTO topic_lessons (topic_id, title, video_url, description, duration_minutes,
                                 order_index, is_published, created_at, updated_at)
      VALUES (${topicId}, ${title}, ${`https://videos.example/${order}`}, null, 12,
              ${order}, ${isPublished}, now(), now())
      RETURNING id`;
    return row!.id as number;
  };

  const courseId = await course("Parity Course", true, 0);
  const hiddenId = await course("Parity Course Unpublished", false, 1);
  const otherId = await course("Parity Course Elsewhere", true, 2);

  const topicOneId = await topic(courseId, "Topic One", 0);
  const topicTwoId = await topic(courseId, "Topic Two", 1);
  const topicThreeId = await topic(courseId, "Topic Three", 2);

  const [test] = await sql`
    INSERT INTO tests (title, description, test_type, time_limit_minutes, is_published, is_premium, order_index)
    VALUES (${`Parity Homework Pool ${COURSES_NEEDLE}`}, 'Parity homework pool fixture',
            'MINI_TEST', 20, false, false, 0)
    RETURNING id`;
  const [module] = await sql`
    INSERT INTO test_modules (test_id, section, module, difficulty, time_limit_minutes, order_index)
    VALUES (${test!.id}, 'MATH', 'MODULE_1', 'STANDARD', 35, 0)
    RETURNING id`;

  const goodIds: number[] = [];
  for (const n of [1, 2, 3, 4]) {
    const [row] = await sql`
      INSERT INTO questions (module_id, question_number, question_text, question_type, options,
                             correct_answer, explanation, difficulty, domain, times_answered, times_correct)
      VALUES (${module!.id}, ${n}, ${`Homework question ${n}`}, 'MULTIPLE_CHOICE_MATH',
              ${BANK_OPTIONS}::jsonb, ${JSON.stringify(["A"])}::jsonb, 'One is the answer.',
              'MEDIUM', 'ALGEBRA', 0, 0)
      RETURNING id`;
    goodIds.push(row!.id as number);
  }
  // No stem, no options, no image: `question_quality.is_question_unusable` rejects these, and
  // the selection must skip them rather than hand a student an empty question.
  const blankIds: number[] = [];
  for (const n of [5, 6]) {
    const [row] = await sql`
      INSERT INTO questions (module_id, question_number, question_text, question_type, options,
                             correct_answer, difficulty, domain, times_answered, times_correct)
      VALUES (${module!.id}, ${n}, '', 'MULTIPLE_CHOICE_MATH', null,
              ${JSON.stringify(["A"])}::jsonb, 'MEDIUM', 'ALGEBRA', 0, 0)
      RETURNING id`;
    blankIds.push(row!.id as number);
  }

  for (const [i, questionId] of [...goodIds, ...blankIds].entries()) {
    await sql`
      INSERT INTO homework_pool (topic_id, question_id, order_index)
      VALUES (${topicOneId}, ${questionId}, ${i})`;
  }
  for (const [i, questionId] of blankIds.entries()) {
    await sql`
      INSERT INTO homework_pool (topic_id, question_id, order_index)
      VALUES (${topicThreeId}, ${questionId}, ${i})`;
  }

  coursesFixture = {
    courseId,
    hiddenId,
    otherId,
    topicOneId,
    topicTwoId,
    topicThreeId,
    lessonAId: await lesson(topicOneId, "Lesson A", 0, true),
    lessonBId: await lesson(topicOneId, "Lesson B", 1, true),
    draftId: await lesson(topicOneId, "Draft", 2, false),
    lessonCId: await lesson(topicTwoId, "Lesson C", 0, true),
    testId: test!.id as number,
    goodIds,
    blankIds,
  };
}

async function dropCourses(): Promise<void> {
  // Topics, lessons, completions, pool rows, attempts, answers and enrolments all cascade from
  // the `courses` row, and the pooled questions from their test. What does not cascade is what
  // the import route builds for itself: one hidden test per import, recorded as it is made.
  if (coursesImportTests.length > 0) {
    await sql`DELETE FROM tests WHERE id = ANY(${coursesImportTests})`;
    coursesImportTests.length = 0;
  }
  if (coursesCreated.length > 0) {
    await sql`DELETE FROM courses WHERE id = ANY(${coursesCreated})`;
    coursesCreated.length = 0;
  }
  await sql`DELETE FROM passages WHERE content LIKE ${`%${COURSES_NEEDLE}%`}`;
  if (!coursesFixture) return;
  await sql`DELETE FROM courses WHERE id = ANY(${[
    coursesFixture.courseId,
    coursesFixture.hiddenId,
    coursesFixture.otherId,
  ]})`;
  await sql`DELETE FROM tests WHERE id = ${coursesFixture.testId}`;
  coursesFixture = null;
}

const coursesEmail = (side: Side) =>
  `parity-${STAMP}-${side.name}-courses@test.com`;
/** `auth: true` is an admin by the time the second half of this module runs. */
const asLearner = (side: Side): ReqOptions => ({ auth: side.coursesStudent! });

const coursePath = (topicId: number) =>
  `/courses/${coursesFixture!.courseId}/topics/${topicId}`;

/** `GET /courses` is a whole-table read; keep only the rows this run created. */
function onlyCoursesFixture(c: Captured): Captured {
  if (!Array.isArray(c.body)) return c;
  return {
    ...c,
    body: (c.body as { title?: string }[]).filter((r) =>
      (r.title ?? "").includes(COURSES_NEEDLE),
    ),
  };
}

/** The draw is a random sample, so only the *set* of ids drawn can be compared. */
function sortedQuestionIds(c: Captured): Captured {
  const body = c.body as { question_ids?: unknown } | null;
  if (!body || !Array.isArray(body.question_ids)) return c;
  return {
    ...c,
    body: {
      ...body,
      question_ids: [...(body.question_ids as number[])].sort((a, b) => a - b),
    },
  };
}

/** …and the questions come back in that same random order. */
function sortedById(c: Captured): Captured {
  if (!Array.isArray(c.body)) return c;
  return {
    ...c,
    body: [...(c.body as { id: number }[])].sort((a, b) => a.id - b.id),
  };
}

/** Wall-clock seconds between the draw and the submit; never twice the same. */
function maskTimeSpent(c: Captured): Captured {
  if (!Array.isArray(c.body)) return c;
  return {
    ...c,
    body: (c.body as Record<string, unknown>[]).map((r) => ({
      ...r,
      time_spent_seconds: "<seconds>",
    })),
  };
}

// ---------------------------------------------------------------------------------------------
// analytics fixture — the same rows, to the second, for both sides
// ---------------------------------------------------------------------------------------------

/**
 * Every analytics route aggregates over the whole database, which is what makes them easy to
 * compare: both servers read the same rows, so a count is a count. What is *not* free is the
 * per-user half — a dashboard, an export, a daily bucket. Those are seeded here, identically
 * for the two accounts and stamped from one anchor taken once in this process, so the seconds
 * between seeding the old side and seeding the new one cannot show up as a difference.
 */
const ANALYTICS_ANCHOR = new Date(
  Math.floor(Date.now() / 3_600_000) * 3_600_000 - 6 * 3_600_000,
);
const anchored = (hours: number) =>
  new Date(ANALYTICS_ANCHOR.getTime() + hours * 3_600_000).toISOString();

interface AnalyticsSeed {
  userId: number;
  attemptIds: number[];
  notificationIds: number[];
  planId: number;
  taskIds: number[];
  platformRowId: number;
}
const analyticsSeed: Record<string, AnalyticsSeed> = {};

/** "old" → the new side's seed, and back; used for the "somebody else's row" 403/404 steps. */
const otherSeed = (side: Side): AnalyticsSeed =>
  analyticsSeed[side.name === "old" ? "new" : "old"]!;
const otherEmail = (side: Side): string =>
  `parity-${STAMP}-${side.name === "old" ? "new" : "old"}@test.com`;

/**
 * The leaderboard ranks every student in the database against every other, so with both
 * parity accounts present each side would be looking at a different neighbour and a different
 * `my_rank`. Park the other side's account outside the student role for the length of one
 * request and each side sees the same board: itself.
 */
async function aloneOnTheBoard(
  side: Side,
  run: () => Promise<Captured>,
): Promise<Captured> {
  await sql`UPDATE users SET role = 'TEACHER' WHERE email = ${otherEmail(side)}`;
  try {
    return await run();
  } finally {
    await sql`UPDATE users SET role = 'STUDENT' WHERE email = ${otherEmail(side)}`;
  }
}

async function seedAnalytics(side: Side): Promise<void> {
  const [user] = await sql`SELECT id FROM users WHERE email = ${side.email}`;
  const userId = user!.id as number;
  const f = fixture!;

  // Two finished sittings of the fixture test, ninety minutes each, 1100 then 1300 — enough
  // for a first/latest/improvement line and for the score chart to have a slope.
  const attemptIds: number[] = [];
  for (const [index, score] of [1100, 1300].entries()) {
    const started = anchored(index * 2);
    const completed = anchored(index * 2 + 1.5);
    const [attempt] = await sql`
      INSERT INTO test_attempts (user_id, test_id, status, started_at, completed_at,
                                 current_question_number, reading_writing_scaled_score,
                                 math_scaled_score, total_score, created_at, updated_at)
      VALUES (${userId}, ${f.testId}, 'COMPLETED', ${started}, ${completed}, 1,
              ${score / 2}, ${score / 2}, ${score}, ${started}, ${completed})
      RETURNING id`;
    attemptIds.push(attempt!.id as number);
    await sql`
      INSERT INTO score_history (user_id, test_attempt_id, total_score, reading_writing_score,
                                 math_score, recorded_at, created_at, updated_at)
      VALUES (${userId}, ${attempt!.id}, ${score}, ${score / 2}, ${score / 2},
              ${completed}, ${completed}, ${completed})`;
  }

  // Answers on the first sitting: three reading questions (two right) and one algebra question,
  // plus one left blank — the blank is what proves the domain report skips unanswered rows.
  const rw = f.questions.get(f.id.get("rw-m1")!)!;
  const math = f.questions.get(f.id.get("math-m1")!)!;
  const answers: Array<[number, string | null, boolean | null]> = [
    [rw[0]!, "B", true],
    [rw[1]!, "B", true],
    [rw[2]!, "A", false],
    [rw[3]!, null, null],
    [math[0]!, "B", true],
  ];
  for (const [questionId, answer, isCorrect] of answers) {
    await sql`
      INSERT INTO attempt_answers (attempt_id, question_id, answer, is_correct, time_spent_seconds,
                                   is_flagged, created_at, updated_at)
      VALUES (${attemptIds[0]!}, ${questionId}, ${answer}, ${isCorrect}, 45, false,
              ${anchored(1)}, ${anchored(1)})`;
  }

  // Both sides write the same counters onto the same shared question, so the second seeding is
  // a no-op rather than a doubling — and /admin/tests has something to call difficult.
  await sql`UPDATE questions SET times_answered = 10, times_correct = 2 WHERE id = ${rw[0]!}`;

  const notificationIds: number[] = [];
  const notes: Array<[string, string, boolean, number]> = [
    ["Parity one", "system", false, 1],
    ["Parity two", "achievement", false, 2],
    ["Parity three", "reminder", true, 3],
  ];
  for (const [title, type, isRead, hour] of notes) {
    const [row] = await sql`
      INSERT INTO notifications (user_id, title, message, notification_type, action_url, is_read,
                                 read_at, created_at, updated_at)
      VALUES (${userId}, ${title}, 'Seeded by the parity harness', ${type}, '/dashboard',
              ${isRead}, ${isRead ? anchored(hour + 0.5) : null}, ${anchored(hour)}, ${anchored(hour)})
      RETURNING id`;
    notificationIds.push(row!.id as number);
  }

  const [plan] = await sql`
    INSERT INTO study_plans (user_id, title, description, target_score, target_date, focus_domains,
                             focus_skills, weekly_schedule, total_tasks, completed_tasks,
                             is_active, is_ai_generated, created_at, updated_at)
    VALUES (${userId}, 'Parity Plan', 'Seeded by the parity harness', 1400, ${anchored(720)},
            ${JSON.stringify(["algebra"])}::jsonb, ${JSON.stringify(["linear-equations"])}::jsonb,
            ${JSON.stringify({ monday: ["drill"], thursday: ["review"] })}::jsonb,
            2, 1, true, false, ${anchored(0)}, ${anchored(0)})
    RETURNING id`;
  const planId = plan!.id as number;

  const taskIds: number[] = [];
  const tasks: Array<[string, boolean, number]> = [
    ["Warm-up drill", true, 1],
    ["Timed section", false, 2],
  ];
  for (const [title, done, order] of tasks) {
    const [row] = await sql`
      INSERT INTO study_plan_tasks (study_plan_id, title, description, task_type, day_of_week,
                                    order_index, estimated_minutes, is_completed, completed_at,
                                    domain, skills, created_at, updated_at)
      VALUES (${planId}, ${title}, 'Seeded by the parity harness', 'drill', 1, ${order}, 30,
              ${done}, ${done ? anchored(1) : null}, 'algebra',
              ${JSON.stringify({ topic: "Linear equations", question_count: 12 })}::jsonb,
              ${anchored(0)}, ${anchored(0)})
      RETURNING id`;
    taskIds.push(row!.id as number);
  }

  // platform_analytics hangs off nothing (no user, no test), so it is the one fixture row the
  // cleanup has to delete by id.
  const [platformRow] = await sql`
    INSERT INTO platform_analytics (period_type, period_start, period_end, total_users, new_users,
                                    active_users, engaged_users, tests_started, tests_completed,
                                    average_score, content_views, content_completions,
                                    total_study_minutes, total_questions_answered,
                                    created_at, updated_at)
    VALUES ('daily', ${anchored(0)}, ${anchored(4)}, 2, 1, 1, 1, 2, 2, 1200, 0, 0, 90, 5,
            ${anchored(0)}, ${anchored(0)})
    RETURNING id`;

  analyticsSeed[side.name] = {
    userId,
    attemptIds,
    notificationIds,
    planId,
    taskIds,
    platformRowId: platformRow!.id as number,
  };
}

async function dropAnalytics(): Promise<void> {
  for (const seed of Object.values(analyticsSeed)) {
    await sql`DELETE FROM platform_analytics WHERE id = ${seed.platformRowId}`;
  }
}

/**
 * req() cuts a text body at 200 characters, which can land in the middle of an address and
 * leave "…-o" facing "…-n". Drop the half line and compare the rows that arrived whole.
 */
function wholeTextRows(c: Captured): Captured {
  if (typeof c.body !== "string") return c;
  const lines = c.body.split("\r\n");
  if (c.body.endsWith("\u2026")) lines.pop();
  return { ...c, body: lines };
}

/**
 * Give this side's user a paid subscription (or take it away), the way an admin or a Payme
 * callback would. Keyed off the email so the step works even when the auth module did not run.
 */
async function setSubscription(
  side: Side,
  expires: "future" | "past" | null,
): Promise<void> {
  if (expires === null) {
    await sql`DELETE FROM subscriptions WHERE user_id IN (SELECT id FROM users WHERE email = ${side.email})`;
    return;
  }
  const at =
    expires === "future"
      ? sql`now() + interval '30 days'`
      : sql`now() - interval '1 day'`;
  await sql`
    INSERT INTO subscriptions (user_id, plan, status, starts_at, expires_at)
    SELECT id, 'PREMIUM', 'ACTIVE', now(), ${at} FROM users WHERE email = ${side.email}
    ON CONFLICT (user_id) DO UPDATE SET plan = 'PREMIUM', status = 'ACTIVE', expires_at = EXCLUDED.expires_at`;
}

/** Every question of `label`'s module, the first `correct` of them answered right. */
function answersFor(label: string, correct: number) {
  const moduleId = fixture!.id.get(label)!;
  return (fixture!.questions.get(moduleId) ?? []).map((question_id, i) => ({
    question_id,
    answer: i < correct ? "B" : "A",
    time_spent_seconds: 30,
    is_flagged: false,
  }));
}

const submitBody = (label: string, correct: number) => ({
  module_id: fixture!.id.get(label)!,
  answers: answersFor(label, correct),
  time_spent_seconds: 900,
});

/**
 * normalise() masks every `*_id` number, which would also hide *which* module the adaptive
 * engine chose — the one thing these steps exist to check. Rewrite the fixture's module ids
 * into their labels first; strings survive normalisation untouched.
 */
function labelIds(value: unknown, key = ""): unknown {
  if (Array.isArray(value)) return value.map((v) => labelIds(v, key));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>))
      out[k] = labelIds(v, k);
    return out;
  }
  if (typeof value === "number" && fixture) {
    if (/(^|_)module_id$/.test(key))
      return fixture.label.get(value) ?? "<foreign-module>";
    if (key === "test_id")
      return value === fixture.testId ? "parity-test" : "<foreign-test>";
  }
  return value;
}

const labelled = (c: Captured): Captured => ({ ...c, body: labelIds(c.body) });

/**
 * Neither list in the attempt-detail body has an order FastAPI promises. `module_results`
 * comes from a relationship with no order_by, and `domain_breakdown` is built by walking
 * `attempt.answers` — also unordered — into a dict, so the list follows whichever domain
 * Postgres handed back first. Re-submitting a module UPDATEs those rows, and an update can
 * move a tuple, which is why this only diverged once every few runs. Hono pins both; the
 * comparison sorts them so a pinned order can never be mistaken for a contract.
 */
function sortDetailLists(c: Captured): Captured {
  const body = c.body as Record<string, unknown> | null;
  if (!body || typeof body !== "object") return c;
  const out = { ...body };
  const breakdown = out.domain_breakdown;
  if (Array.isArray(breakdown)) {
    out.domain_breakdown = [...breakdown].sort((a, b) =>
      String((a as { domain?: unknown }).domain).localeCompare(
        String((b as { domain?: unknown }).domain),
      ),
    );
  }
  const results = out.module_results;
  if (Array.isArray(results)) {
    out.module_results = [...results].sort((a, b) =>
      String((a as { module_id?: unknown }).module_id).localeCompare(
        String((b as { module_id?: unknown }).module_id),
      ),
    );
  }
  return { ...c, body: out };
}

/**
 * Each side imports into its own module in its own test, so the primary keys differ by
 * construction. Everything else about the rows that landed — the numbering, the text, the
 * enums, the columns the importer fills in itself — still has to match exactly.
 */
function withoutIds(c: Captured): Captured {
  const body = c.body as { items?: unknown } | null;
  if (!body || typeof body !== "object" || !Array.isArray(body.items)) return c;
  const items = body.items.map((item) => {
    const rest = { ...(item as Record<string, unknown>) };
    delete rest.id;
    delete rest.module_id;
    delete rest.test_id;
    return rest;
  });
  return { ...c, body: { ...body, items } };
}

/**
 * Unique columns force a side to name its own rows after itself — `...-old`, `...-new`. The
 * suffix is masked out so the two bodies can still be compared character for character; the
 * `-` or end-of-string lookahead keeps it off the parity email addresses, which are masked
 * as a whole by `normalise`.
 */
const SIDE_NAME = /-(?:old|new)(?=-|$)/g;
/** The vocabulary shelf is a whole-table read; keep only the rows this run created. */
function onlyVocabFixtureBooks(c: Captured): Captured {
  if (!Array.isArray(c.body)) return c;
  const marker = vocabFixture?.marker ?? "";
  return {
    ...c,
    body: (c.body as { title?: string }[]).filter((b) =>
      (b.title ?? "").includes(marker),
    ),
  };
}

/** Every list read here is a whole-table read; keep only the rows this run created. */
function onlyMathVocabFixture(c: Captured): Captured {
  if (!Array.isArray(c.body)) return c;
  return {
    ...c,
    body: (c.body as { title?: string }[]).filter((u) =>
      (u.title ?? "").includes(STAMP),
    ),
  };
}

/**
 * A quiz is the same four questions and the same four options on both sides, in two different
 * random orders. Sorting both — questions by the word they ask about, options by their text —
 * leaves exactly the part that is a contract.
 */
function sortedQuiz(c: Captured): Captured {
  const body = c.body as { questions?: unknown } | null;
  if (!body || !Array.isArray(body.questions)) return c;
  const questions = (body.questions as { word_id: number; options: string[] }[])
    .map((q) => ({ ...q, options: [...q.options].sort() }))
    .sort((a, b) => a.word_id - b.word_id);
  return { ...c, body: { ...body, questions } };
}

function withoutSideName(c: Captured): Captured {
  const walk = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(walk);
    if (value && typeof value === "object") {
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>).map(([k, v]) => [
          k,
          walk(v),
        ]),
      );
    }
    return typeof value === "string"
      ? value.replace(SIDE_NAME, "-<side>")
      : value;
  };
  return { ...c, body: walk(c.body) };
}

/**
 * A drill's identity is per-user by construction: `drill_<user id>_<unix seconds>`, and a
 * token that is an HMAC over that user id and the ids drawn. Neither can match across two
 * servers holding two accounts; everything else about the session — which questions came
 * back, how they are numbered, the echoed filters — still has to.
 */
function withoutDrillSession(c: Captured): Captured {
  const body = c.body as Record<string, unknown> | null;
  if (!body || typeof body !== "object") return c;
  const out: Record<string, unknown> = { ...body };
  if (typeof out.drill_id === "string") out.drill_id = "<drill-id>";
  if (typeof out.session_token === "string")
    out.session_token = "<session-token>";
  return { ...c, body: out };
}

/**
 * The daily drill draws fifteen questions from the whole bank with no filter at all, so
 * *which* ones came back is not a contract and cannot be compared. What can: how many, and
 * what a question looks like.
 */
function drillShape(c: Captured): Captured {
  const stripped = withoutDrillSession(c);
  const body = stripped.body as Record<string, unknown> | null;
  if (!body || typeof body !== "object") return stripped;
  const out: Record<string, unknown> = { ...body };
  if (Array.isArray(out.questions)) {
    const first = out.questions[0] as Record<string, unknown> | undefined;
    out.questions = {
      count: out.questions.length,
      keys: first && typeof first === "object" ? Object.keys(first).sort() : [],
    };
  }
  return { ...stripped, body: out };
}

/** Long, identical lists blow up the diff; keep the length and the first element. */
function headOf(body: unknown, ...paths: string[]): unknown {
  const clone = structuredClone(body) as Record<string, any>;
  for (const path of paths) {
    const parts = path.split(".");
    const walk = (node: any, depth: number): void => {
      if (node === null || typeof node !== "object") return;
      const part = parts[depth]!;
      if (part === "[]") {
        if (Array.isArray(node)) node.forEach((item) => walk(item, depth + 1));
        return;
      }
      if (depth === parts.length - 1) {
        const list = node[part];
        if (Array.isArray(list))
          node[part] = { count: list.length, first: list[0] ?? null };
        return;
      }
      walk(node[part], depth + 1);
    };
    walk(clone, 0);
  }
  return clone;
}

// ---------------------------------------------------------------------------------------------
// Scenario
// ---------------------------------------------------------------------------------------------

// ---------------------------------------------------------------------------------------------
// classes fixture — one teacher's groups and one counselor's class, shared by both sides
// ---------------------------------------------------------------------------------------------

/**
 * `/groups/my` and `/counselor/my-class` answer with rows the student does not own, so the two
 * sides have to read the *same* group and the *same* class: one fixture, two memberships. What
 * differs between the sides — the student, the enrolment, the moment of joining — is either an
 * id or a timestamp, and `normalise` masks both.
 */
const CLASSES_NEEDLE = `classes-${STAMP}`;
const classesEmail = (side: Side) =>
  `parity-${STAMP}-${side.name}-classes@test.com`;
/** `auth: true` is an admin in most modules; this one always speaks as its own student. */
const asClassMember = (side: Side): ReqOptions => ({ auth: side.classesStudent! });

interface ClassesFixture {
  courseId: number;
  groupId: number; // carries the course, three lessons, the middle one locked
  bareGroupId: number; // no course, no lessons, every nullable column null
  hiddenGroupId: number; // the enrolment into this one is inactive
  classId: number;
  joinCode: string;
  closedCode: string; // a class with is_active = false
}
let classesFixture: ClassesFixture | null = null;

async function prepareClasses(): Promise<void> {
  // Neither fixture account ever logs in — the password column is NOT NULL, so it gets a
  // string shaped like a bcrypt hash that no password can produce.
  const DEAD_HASH = "$2b$12$parityfixtureaccountthatneverlogsinxxxxxxxxxxxxxxxxxxxxx";
  const person = async (slug: string, name: string, role: string): Promise<number> => {
    const [row] = await sql`
      INSERT INTO users (email, password_hash, full_name, role, is_active, is_verified,
                         total_points, level, personal_code, created_at, updated_at)
      VALUES (${`parity-${STAMP}-classes-${slug}@test.com`}, ${DEAD_HASH}, ${name},
              ${sql.unsafe(`'${role}'`)}, true, true, 0, 1,
              upper(substr(md5(random()::text), 1, 8)), now(), now())
      RETURNING id`;
    return row!.id as number;
  };

  const teacherId = await person("teacher", "Parity Teacher", "TEACHER");
  const counselorId = await person("counselor", "Parity Counselor", "HEAD_COUNSELOR");

  const [course] = await sql`
    INSERT INTO courses (title, description, cover_color, cover_image_url, order_index,
                         is_published, is_book_course, created_at, updated_at)
    VALUES (${`Parity Classes Course ${CLASSES_NEEDLE}`}, 'Linked to the parity group',
            '#00356B', null, 0, true, false, now(), now())
    RETURNING id`;
  const courseId = course!.id as number;

  const group = async (
    name: string,
    courseFk: number | null,
    description: string | null,
    examDate: string | null,
    days: string[] | null,
    perWeek: number,
    unlocked: number,
  ): Promise<number> => {
    const [row] = await sql`
      INSERT INTO teacher_groups (teacher_id, course_id, name, description, sat_exam_date,
                                  schedule_days, lessons_per_week, unlocked_lesson_count,
                                  is_active, created_at, updated_at)
      VALUES (${teacherId}, ${courseFk}, ${`${name} ${CLASSES_NEEDLE}`}, ${description},
              ${examDate}::date, ${days === null ? null : JSON.stringify(days)}::json,
              ${perWeek}, ${unlocked}, true, now(), now())
      RETURNING id`;
    return row!.id as number;
  };

  const groupId = await group(
    "Parity Group",
    courseId,
    "Morning group",
    "2026-12-05",
    ["monday", "wednesday"],
    2,
    // Deliberately not 2: the route reports this column, never the length of `lessons`.
    5,
  );
  const bareGroupId = await group("Parity Bare Group", null, null, null, null, 3, 0);
  const hiddenGroupId = await group(
    "Parity Hidden Group",
    null,
    "Left this one",
    null,
    null,
    1,
    0,
  );

  // Lesson 2 stays locked: an unlocked-only filter that leaked it would show up here, and
  // lesson 3 is written before lesson 1 so `lesson_order` and `id` disagree.
  for (const [order, unlocked] of [
    [3, true],
    [1, true],
    [2, false],
  ] as const) {
    await sql`
      INSERT INTO group_lessons (group_id, name, lesson_order, scheduled_date, is_conducted,
                                 is_unlocked, notes, created_at, updated_at)
      VALUES (${groupId}, ${`Week ${order}`}, ${order}, ${`2026-10-0${order}`}::date, false,
              ${unlocked}, ${unlocked ? null : "not yet"}, now(), now())`;
  }

  const joinCode = `PA${STAMP.toUpperCase()}`;
  const closedCode = `PZ${STAMP.toUpperCase()}`;
  const klass = async (name: string, code: string, active: boolean): Promise<number> => {
    const [row] = await sql`
      INSERT INTO counselor_classes (counselor_id, name, description, join_code, is_active,
                                     created_at, updated_at)
      VALUES (${counselorId}, ${`${name} ${CLASSES_NEEDLE}`}, ${`${name} description`},
              ${code}, ${active}, now(), now())
      RETURNING id`;
    return row!.id as number;
  };

  const classId = await klass("Parity Class", joinCode, true);
  await klass("Parity Closed Class", closedCode, false);

  classesFixture = {
    courseId,
    groupId,
    bareGroupId,
    hiddenGroupId,
    classId,
    joinCode,
    closedCode,
  };
}

async function dropClasses(): Promise<void> {
  // Groups, lessons, enrolments, classes and memberships all cascade from the two fixture
  // accounts, which the final `DELETE FROM users` takes. The course does not: its foreign key
  // is ON DELETE SET NULL, so it would outlive the run.
  await sql`DELETE FROM courses WHERE title LIKE ${`%${CLASSES_NEEDLE}%`}`;
  classesFixture = null;
}

/** Three enrolments for this side's student — the last one inactive, so it must stay hidden. */
async function enrolInClasses(side: Side): Promise<void> {
  const f = classesFixture!;
  // Written one statement at a time: the response is ordered by enrolment id, so the order the
  // rows are inserted in is the order the two sides must both produce.
  for (const [groupId, active] of [
    [f.groupId, true],
    [f.bareGroupId, true],
    [f.hiddenGroupId, false],
  ] as const) {
    await sql`
      INSERT INTO group_enrollments (group_id, student_id, is_active, created_at, updated_at)
      SELECT ${groupId}, id, ${active}, now(), now() FROM users WHERE email = ${classesEmail(side)}
      ON CONFLICT (group_id, student_id) DO NOTHING`;
  }
}

/** A FREE plan is not enough to join a class; this is the upgrade the paywall step waits for. */
async function payForClasses(side: Side): Promise<void> {
  await sql`
    INSERT INTO subscriptions (user_id, plan, status, starts_at, expires_at)
    SELECT id, 'PREMIUM', 'ACTIVE', now(), now() + interval '30 days'
    FROM users WHERE email = ${classesEmail(side)}
    ON CONFLICT (user_id) DO UPDATE
      SET plan = 'PREMIUM', status = 'ACTIVE', expires_at = EXCLUDED.expires_at`;
}

// ---------------------------------------------------------------------------------------------
// counselor fixture — the head counselor's own portal
// ---------------------------------------------------------------------------------------------

/**
 * The other half of counselor.py: six routes behind `HeadCounselorUser`, every one of them
 * scoped to `counselor_id == me`. That scoping is what makes this module easy to compare —
 * each side registers its *own* head counselor, so `GET /classes` can only ever answer with
 * the rows that side made, and the two lists line up once ids, timestamps and the minted join
 * codes are masked.
 *
 * What each side gets:
 *   - a head counselor (registered, then promoted in SQL, then logged in),
 *   - a plain student and an admin, for the two guards — the admin matters because
 *     `require_roles(HEAD_COUNSELOR, ADMIN)` lets an admin in and then shows them nothing,
 *   - two seeded classes: a roster class with five members chosen so that *every* sort the
 *     leaderboard offers is a total order, and a second class with one member, which the
 *     delete steps soft-delete.
 *
 * One rival head counselor and one rival class are shared: every route answers 404 for them,
 * so neither side can change what the other sees.
 *
 * The five members are not arbitrary. `GET /classes/{id}/leaderboard` has no ORDER BY at all
 * (counselor.py:324-330) — the only order it has is the stable sort that follows, so any tie
 * falls through to whatever order Postgres happened to return. A tie would compare two
 * implementations against a coin flip, so no two members share a key under any of the four
 * sorts: latest_score, total_tests_taken, current_streak_days, and the productivity blend are
 * all distinct, and so is the productivity order the roster route sorts by.
 *
 *   member      score  tests  minutes  streak  productivity  plan              active?
 *   Ace          1520     12      900      25            95  PREMIUM, 30 days  yes
 *   Grinder       900     40     1200       2            66  BASIC, no expiry  yes
 *   Fresher       600      3      120       9            23  FREE              no
 *   Lapsed        200      1       30       1             4  PREMIUM, expired  no
 *   Unmeasured      -      -        -       -             0  (no row)          no
 *
 * Lapsed scores 200, below the 400 floor, so `max(0, …)` clamps its score contribution to
 * zero without colliding with Unmeasured's zero in the `sort_by=score` order. Two of the
 * three `member_count`/`active_member_count` filters are exercised by that table: FREE is
 * skipped by the `plan != 'FREE'` test, Unmeasured by the join that has no row to match, and
 * Grinder's NULL `expires_at` takes the `expires_at IS NULL` branch that a "still valid"
 * comparison alone would drop.
 */
const COUNSELOR_NEEDLE = `counselor-${STAMP}`;
const counselorEmail = (side: Side, slug: string) =>
  `parity-${STAMP}-${side.name}-${slug}@test.com`;
/** Eight characters of [A-Z0-9] — the shape `normalise` masks, so seeded and minted codes hide alike. */
const counselorCode = (side: Side, n: number) =>
  `${STAMP.toUpperCase().padEnd(6, "X").slice(0, 6)}${side.name === "old" ? "O" : "N"}${n}`;

const asCounselor = (side: Side): ReqOptions => ({ auth: side.counselorToken! });
const asCounselorStudent = (side: Side): ReqOptions => ({
  auth: side.counselorStudent!,
});
const asCounselorAdmin = (side: Side): ReqOptions => ({
  auth: side.counselorAdmin!,
});

interface CounselorFixture {
  rivalClassId: number; // owned by nobody either side can speak as
}
let counselorFixture: CounselorFixture | null = null;

/** The password column is NOT NULL and none of the seeded rows ever log in. */
const COUNSELOR_DEAD_HASH =
  "$2b$12$parityfixtureaccountthatneverlogsinxxxxxxxxxxxxxxxxxxxxx";

const HOUR_MS = 3_600_000;
/** An absolute instant, so the seeded order is exact rather than "whatever now() was". */
const hoursAgo = (n: number): string =>
  new Date(Date.now() - n * HOUR_MS).toISOString();

interface CounselorAnalytics {
  tests: number;
  answered: number;
  minutes: number;
  first: number;
  highest: number;
  latest: number;
  average: number;
  streak: number;
  longest: number;
  lastActivityHours: number | null;
}

interface CounselorMember {
  slug: string;
  name: string;
  phone: string | null;
  avatar: string | null;
  joinedHours: number;
  plan: "FREE" | "BASIC" | "PREMIUM" | null;
  status: "ACTIVE" | "EXPIRED";
  /** Hours from now — negative is in the future; `null` is a subscription that never expires. */
  expiresHours: number | null;
  sa: CounselorAnalytics | null;
}

/**
 * `joined_at` runs the other way from productivity on purpose: the SQL orders the roster
 * newest-first and Python then re-sorts it by score, so a port that forgot the second sort —
 * or used an unstable one — would come back in exactly this reversed order and be caught.
 *
 * `average_score` is a double precision column; 1310.5 and 845.25 keep a real fraction on the
 * wire, while Lapsed's 200 is the integral case where Python prints `200.0` and JavaScript
 * prints `200`. The harness compares parsed JSON, so those two agree — the pair is here to
 * document that the difference is a rendering one and never reaches a client's `===`.
 */
const COUNSELOR_MEMBERS: CounselorMember[] = [
  {
    slug: "ace",
    name: "Parity Ace",
    phone: "+998900000001",
    avatar: "https://cdn.example.test/parity-ace.png",
    joinedHours: 50,
    plan: "PREMIUM",
    status: "ACTIVE",
    expiresHours: -720,
    sa: {
      tests: 12,
      answered: 540,
      minutes: 900,
      first: 1100,
      highest: 1520,
      latest: 1520,
      average: 1310.5,
      streak: 25,
      longest: 30,
      lastActivityHours: 24,
    },
  },
  {
    slug: "grinder",
    name: "Parity Grinder",
    phone: "+998900000002",
    avatar: null,
    joinedHours: 40,
    plan: "BASIC",
    status: "ACTIVE",
    expiresHours: null,
    sa: {
      tests: 40,
      answered: 1800,
      minutes: 1200,
      first: 700,
      highest: 980,
      latest: 900,
      average: 845.25,
      streak: 2,
      longest: 14,
      lastActivityHours: 48,
    },
  },
  {
    slug: "fresher",
    name: "Parity Fresher",
    phone: null,
    avatar: null,
    joinedHours: 30,
    plan: "FREE",
    status: "ACTIVE",
    expiresHours: -720,
    sa: {
      tests: 3,
      answered: 90,
      minutes: 120,
      first: 560,
      highest: 640,
      latest: 600,
      average: 612.5,
      streak: 9,
      longest: 9,
      lastActivityHours: null,
    },
  },
  {
    slug: "lapsed",
    name: "Parity Lapsed",
    phone: "+998900000004",
    avatar: null,
    joinedHours: 20,
    plan: "PREMIUM",
    status: "EXPIRED",
    expiresHours: 24,
    sa: {
      tests: 1,
      answered: 20,
      minutes: 30,
      first: 200,
      highest: 200,
      latest: 200,
      average: 200,
      streak: 1,
      longest: 1,
      lastActivityHours: 216,
    },
  },
  {
    slug: "unmeasured",
    name: "Parity Unmeasured",
    phone: null,
    avatar: null,
    joinedHours: 10,
    plan: null,
    status: "ACTIVE",
    expiresHours: null,
    sa: null,
  },
];

/** One student row plus whatever analytics and subscription the member is supposed to have. */
async function counselorStudentRow(
  side: Side,
  m: CounselorMember,
): Promise<number> {
  const [row] = await sql`
    INSERT INTO users (email, password_hash, full_name, phone, avatar_url, role, is_active,
                       is_verified, total_points, level, personal_code, created_at, updated_at)
    VALUES (${counselorEmail(side, m.slug)}, ${COUNSELOR_DEAD_HASH}, ${m.name}, ${m.phone},
            ${m.avatar}, 'STUDENT', true, true, 0, 1,
            upper(substr(md5(random()::text), 1, 8)), now(), now())
    RETURNING id`;
  const studentId = row!.id as number;

  if (m.sa) {
    await sql`
      INSERT INTO student_analytics (user_id, total_tests_taken, total_questions_answered,
                                     total_study_time_minutes, first_score, highest_score,
                                     latest_score, average_score, current_streak_days,
                                     longest_streak_days, last_activity_date, last_calculated_at)
      VALUES (${studentId}, ${m.sa.tests}, ${m.sa.answered}, ${m.sa.minutes}, ${m.sa.first},
              ${m.sa.highest}, ${m.sa.latest}, ${m.sa.average}, ${m.sa.streak}, ${m.sa.longest},
              ${m.sa.lastActivityHours === null ? null : hoursAgo(m.sa.lastActivityHours)}::timestamptz,
              now())`;
  }
  if (m.plan !== null) {
    await sql`
      INSERT INTO subscriptions (user_id, plan, status, starts_at, expires_at, created_at, updated_at)
      VALUES (${studentId}, ${sql.unsafe(`'${m.plan}'`)}, ${sql.unsafe(`'${m.status}'`)},
              ${hoursAgo(2160)}::timestamptz,
              ${m.expiresHours === null ? null : hoursAgo(m.expiresHours)}::timestamptz,
              now(), now())`;
  }
  return studentId;
}

async function prepareCounselor(): Promise<void> {
  const [rival] = await sql`
    INSERT INTO users (email, password_hash, full_name, role, is_active, is_verified,
                       total_points, level, personal_code, created_at, updated_at)
    VALUES (${`parity-${STAMP}-counselor-rival@test.com`}, ${COUNSELOR_DEAD_HASH},
            'Parity Rival Counselor', 'HEAD_COUNSELOR', true, true, 0, 1,
            upper(substr(md5(random()::text), 1, 8)), now(), now())
    RETURNING id`;
  const [cls] = await sql`
    INSERT INTO counselor_classes (counselor_id, name, description, join_code, is_active,
                                   created_at, updated_at)
    VALUES (${rival!.id}, ${`Parity Rival Class ${COUNSELOR_NEEDLE}`}, ${"Not yours"},
            ${`${STAMP.toUpperCase().padEnd(6, "X").slice(0, 6)}RV`}, true, now(), now())
    RETURNING id`;
  counselorFixture = { rivalClassId: cls!.id as number };
}

async function dropCounselor(): Promise<void> {
  // Classes, memberships, analytics rows and subscriptions all hang off a user with
  // ON DELETE CASCADE, and every one of those users is a `parity-<stamp>-…@test.com` that the
  // final DELETE in cleanup() takes. There is nothing of this fixture that outlives them.
  counselorFixture = null;
}

/** The two classes this side owns, written straight to the database with a known shape. */
async function seedCounselorClasses(side: Side): Promise<void> {
  const [counselor] = await sql`
    SELECT id FROM users WHERE email = ${counselorEmail(side, "counselor")}`;
  const counselorId = counselor!.id as number;

  const klass = async (
    name: string,
    description: string | null,
    code: string,
    createdHours: number,
  ): Promise<number> => {
    const [row] = await sql`
      INSERT INTO counselor_classes (counselor_id, name, description, join_code, is_active,
                                     created_at, updated_at)
      VALUES (${counselorId}, ${`${name} ${COUNSELOR_NEEDLE}`}, ${description}, ${code}, true,
              ${hoursAgo(createdHours)}::timestamptz, ${hoursAgo(createdHours)}::timestamptz)
      RETURNING id`;
    return row!.id as number;
  };

  // Newest first, so the roster class leads and the doomed one trails.
  const rosterId = await klass("Parity Roster", "Five students", counselorCode(side, 1), 48);
  const doomedId = await klass("Parity Doomed", null, counselorCode(side, 2), 72);

  for (const m of COUNSELOR_MEMBERS) {
    const studentId = await counselorStudentRow(side, m);
    await sql`
      INSERT INTO counselor_class_members (class_id, student_id, joined_at, created_at, updated_at)
      VALUES (${rosterId}, ${studentId}, ${hoursAgo(m.joinedHours)}::timestamptz, now(), now())`;
  }

  // The doomed class keeps one member, so the soft delete can be shown to leave the roster
  // standing rather than to empty it.
  const soloId = await counselorStudentRow(side, {
    slug: "solo",
    name: "Parity Solo",
    phone: null,
    avatar: null,
    joinedHours: 12,
    plan: null,
    status: "ACTIVE",
    expiresHours: null,
    sa: null,
  });
  await sql`
    INSERT INTO counselor_class_members (class_id, student_id, joined_at, created_at, updated_at)
    VALUES (${doomedId}, ${soloId}, ${hoursAgo(12)}::timestamptz, now(), now())`;

  side.counselorClassId = rosterId;
  side.counselorDoomedId = doomedId;
}

/**
 * A description of a thousand-and-one characters is the point of one step and noise in every
 * line of the diff; its length says the same thing in eleven.
 */
const describeLength = (c: Captured): Captured => {
  if (!c.body || typeof c.body !== "object" || Array.isArray(c.body)) return c;
  const body = c.body as Record<string, unknown>;
  const description = body.description;
  if (typeof description !== "string") return c;
  return {
    ...c,
    body: { ...body, description: `<${description.length} characters>` },
  };
};

// ---------------------------------------------------------------------------------------------
// organizations fixture — learning centres, their classes and their assignments
// ---------------------------------------------------------------------------------------------

/**
 * Twelve routes, and every one of them scopes itself to `organization_members.user_id == me`,
 * so each side builds its own organization through the API and can only ever see what it
 * built. The one thing that is global is `organizations.slug`, which carries a unique index:
 * the two sides therefore have to ask for *different* slugs, and `withoutSideName` masks the
 * difference back out before the bodies are compared — the same trick the `content` module
 * uses for the same reason.
 *
 * Each side registers four accounts, because the guards have four outcomes worth pinning:
 *
 *   owner     the creator; `POST /organizations` makes them a member with role `owner`
 *   teacher   added as a `teacher`, which `_verify_org_admin` treats exactly like an owner
 *   student   added as a `student`: a member, never an admin, and with a narrowed view of
 *             both `/classes` and `/assignments`
 *   outsider  never a member, so every route is a 404 — in two different wordings
 *
 * The shared half of the fixture is one `tests` row, and per side three attempts belonging to
 * that side's student. `GET /classes/{id}/students` and `GET /dashboard` both read the whole
 * of a student's attempt history rather than anything scoped to the organization, so without
 * those rows the two most arithmetic routes in the file would only ever be compared on zero.
 * The scores are 1000 and 1400 completed plus 1500 still in progress: the average is exactly
 * 1200, the latest completed is 1400, and the unfinished row is what proves the status filter
 * is doing something — its 1500 is the newest score of all. 1200 is also the case where Python
 * prints `1200.0` and JavaScript prints `1200`; both sides are parsed as JSON before they are
 * compared, so the two agree here exactly as a JSON-parsing client would.
 */
const ORG_NEEDLE = `org-${STAMP}`;
const orgEmail = (side: Side, slug: string) =>
  `parity-${STAMP}-${side.name}-${slug}@test.com`;
/** The one globally unique string in the module, so it carries the side and is masked again. */
const orgSlug = (side: Side, slug: string) =>
  `parity-${STAMP}-${side.name}-${slug}`;

const asOrgOwner = (side: Side): ReqOptions => ({ auth: side.orgOwner! });
const asOrgTeacher = (side: Side): ReqOptions => ({ auth: side.orgTeacher! });
const asOrgStudent = (side: Side): ReqOptions => ({ auth: side.orgStudent! });
const asOrgOutsider = (side: Side): ReqOptions => ({
  auth: side.orgOutsider!,
});

/** An id no row will ever have, for the "does this route admit what exists?" steps. */
const ORG_MISSING = 999999999;

/**
 * `list_organization_members` has no ORDER BY (organizations.py:210-221), so the order it
 * answers in is whatever the sequential scan yields — and that is *not* insertion order.
 * `dropOrganizations` deletes this module's membership rows at the end of every run, so by the
 * time the next run inserts its three, the page has reclaimed slots in it and Postgres fills
 * them in whatever order they happen to be free. The port pins the query to the row id, which
 * is the order the rows were written; FastAPI's order is undefined rather than different, so
 * comparing it verbatim tests the free space map, not the port. Both sides insert owner, then
 * teacher, then student, so sorting each side by its own membership id normalises to that.
 */
function membersById(c: Captured): Captured {
  const body = c.body as { members?: unknown } | null;
  if (!body || !Array.isArray(body.members)) return c;
  const members = [...(body.members as { id: number }[])].sort((a, b) => a.id - b.id);
  return { ...c, body: { ...body, members } };
}

/**
 * A page of an unordered query is worse still: *which* row is the second one is undefined, so
 * there is nothing to sort. What is still worth comparing is the envelope — the count, the echo
 * of the page parameters, how many rows came back — and that the row that did come back has the
 * same shape on both sides. The identity of that row is deliberately dropped.
 */
function membersPageShape(c: Captured): Captured {
  const body = c.body as { members?: unknown } | null;
  if (!body || !Array.isArray(body.members)) return c;
  const members = body.members as Record<string, unknown>[];
  return {
    ...c,
    body: {
      ...body,
      members: members.map((m) => ({ keys: Object.keys(m).sort() })),
    },
  };
}

/** The `tests` row every seeded attempt points at; one for the whole run, not one per side. */
let orgFixtureTestId: number | null = null;

async function prepareOrganizations(): Promise<void> {
  const [test] = await sql`
    INSERT INTO tests (title, description, test_type, time_limit_minutes, is_published,
                       is_premium, order_index)
    VALUES (${`Parity Org Test ${ORG_NEEDLE}`}, 'Attempt target', 'FULL_TEST', 180, false,
            false, 0)
    RETURNING id`;
  orgFixtureTestId = test!.id as number;
}

/**
 * None of the five organization tables names an ON DELETE action, so nothing cascades and the
 * rows have to come out in dependency order. The attempts are the exception: their foreign key
 * to `tests` is ON DELETE CASCADE, so dropping the fixture test takes them with it.
 */
async function dropOrganizations(): Promise<void> {
  const orgRows = await sql`
    SELECT id FROM organizations WHERE slug LIKE ${`parity-${STAMP}-%`}`;
  const orgIds = orgRows.map((r) => r.id as number);
  if (orgIds.length > 0) {
    const classRows = await sql`SELECT id FROM classes WHERE organization_id = ANY(${orgIds})`;
    const classIds = classRows.map((r) => r.id as number);
    const assignmentRows = await sql`
      SELECT id FROM assignments WHERE organization_id = ANY(${orgIds})`;
    const assignmentIds = assignmentRows.map((r) => r.id as number);
    if (assignmentIds.length > 0) {
      await sql`DELETE FROM assignment_submissions WHERE assignment_id = ANY(${assignmentIds})`;
      await sql`DELETE FROM student_assignments WHERE assignment_id = ANY(${assignmentIds})`;
    }
    await sql`DELETE FROM assignments WHERE organization_id = ANY(${orgIds})`;
    if (classIds.length > 0)
      await sql`DELETE FROM class_students WHERE class_id = ANY(${classIds})`;
    await sql`DELETE FROM classes WHERE organization_id = ANY(${orgIds})`;
    await sql`DELETE FROM organization_members WHERE organization_id = ANY(${orgIds})`;
    await sql`DELETE FROM organizations WHERE id = ANY(${orgIds})`;
  }
  await sql`DELETE FROM tests WHERE title LIKE ${`%${ORG_NEEDLE}`}`;
  orgFixtureTestId = null;
}

/** Three attempts for this side's organization student: two finished, one still running. */
async function seedOrgAttempts(side: Side): Promise<void> {
  const attempt = async (
    status: string,
    startedHours: number,
    completedHours: number | null,
    score: number,
  ) => {
    await sql`
      INSERT INTO test_attempts (user_id, test_id, status, started_at, completed_at,
                                 current_question_number, total_score, created_at, updated_at)
      VALUES (${side.orgStudentId!}, ${orgFixtureTestId!}, ${sql.unsafe(`'${status}'`)},
              ${hoursAgo(startedHours)}::timestamptz,
              ${completedHours === null ? null : hoursAgo(completedHours)}::timestamptz,
              1, ${score}, now(), now())`;
  };
  await attempt("COMPLETED", 72, 71, 1000);
  await attempt("COMPLETED", 48, 47, 1400);
  await attempt("IN_PROGRESS", 24, null, 1500);
}

// ---------------------------------------------------------------------------------------------
// payments — the Payme integration
// ---------------------------------------------------------------------------------------------

/**
 * Three routes: a public status probe, the checkout-order creator, and the JSON-RPC webhook
 * Payme itself calls. The webhook is the only place in the platform where an outside party
 * writes to the database, and "the same call answered twice gives the same bytes" is a
 * protocol requirement there rather than a nicety — Payme replays anything it is unsure of,
 * and a second answer that disagrees with the first fails their certification. So every
 * state-changing method below is sent twice.
 *
 * Both servers have to be started with the same three variables:
 *
 *   PAYME_MERCHANT_ID=parity_merchant PAYME_KEY=parity_key PAYME_TEST_MODE=true
 *
 * backend/.env carries none of them, and with the key blank `_verify_payme_auth` stops checking
 * the HMAC at all and just asks whether ENVIRONMENT is "development" (payments.py:84). That
 * backdoor is worth a unit test; it is not what this module is for, and a run that took it on
 * both sides would be comparing the signature path against nothing.
 */
const PAYME_KEY = "parity_key";

const paymentsEmail = (side: Side) =>
  `parity-${STAMP}-${side.name}-payments@test.com`;
/** `auth: true` is an admin by the time this module runs; the payer is always its own student. */
const asPayer = (side: Side): ReqOptions => ({ auth: side.paymentsStudent! });

/**
 * Payme sends `Basic base64(login:key)` and the login half is ignored — payments.py:87 splits
 * on the first colon and compares only what follows it.
 */
const basicAuth = (login: string, key: string): Record<string, string> => ({
  authorization: `Basic ${btoa(`${login}:${key}`)}`,
});
const PAYME_AUTH = basicAuth("Paycom", PAYME_KEY);

/**
 * Transaction ids belong to Payme, so the harness invents its own — and they have to carry the
 * side's name. Both servers share one database, and every lookup by `payme_transaction_id`
 * goes through `scalar_one_or_none()`: two rows holding the same id would raise
 * MultipleResultsFound rather than answer.
 */
const txnFor = (side: Side, label: string) =>
  `parity-${STAMP}-${side.name}-${label}`;

/** The promo code this side spends, and gets back when its transaction is cancelled. */
const promoCodeFor = (side: Side) =>
  `PP${STAMP}${side.name}`.toUpperCase();

const BASIC_TIYIN = 359_000 * 100;
const PREMIUM_TIYIN = 1_399_000 * 100;
/** 25% off Standard divides exactly; arguing about rounding is `bun test`'s job, not this one. */
const PROMO_PERCENT = 25;
const PROMO_TIYIN = BASIC_TIYIN - Math.trunc((BASIC_TIYIN * PROMO_PERCENT) / 100);
/** An id far above anything this database will ever reach, but still inside int4. */
const MISSING_ORDER_ID = "2147483600";

/**
 * The window GetStatement is asked for. Fixed once, so both sides send the identical request;
 * an hour either side of the run covers it with room to spare.
 */
const PAYMENTS_FROM = Date.now() - 3_600_000;
const PAYMENTS_TO = Date.now() + 3_600_000;

/**
 * What a side owns privately and the other side cannot reproduce: its transaction ids, which
 * carry its name, and Payme's millisecond clocks. `normalise()` already masks order ids —
 * `order_id` is numeric in the create response and a digit-string in `account`, and both are
 * covered there — so the only thing left is this.
 *
 * A zero clock stays a zero: "no perform time yet" is a fact about the state machine, not
 * noise, and the difference between 0 and a real timestamp is exactly what CheckTransaction is
 * being asked. `redirect_url` is decoded rather than dropped, because the base64 is the only
 * place the merchant id, the amount actually being charged and the sandbox-versus-live host
 * are visible, and all three have to match; only the order id inside it is masked.
 */
const MS_KEYS = new Set(["create_time", "perform_time", "cancel_time", "time"]);

function scrubPayme(side: Side, c: Captured): Captured {
  const prefix = `parity-${STAMP}-${side.name}`;
  const scrubString = (v: string): string => {
    const checkout = /^https:\/\/(test|checkout)\.paycom\.uz\/([A-Za-z0-9+/=]+)$/.exec(v);
    if (checkout) {
      let decoded: string;
      try {
        decoded = atob(checkout[2]!);
      } catch {
        decoded = checkout[2]!;
      }
      return `https://${checkout[1]}.paycom.uz/${decoded.replace(/ac\.order_id=\d+/, "ac.order_id=<id>")}`;
    }
    return v.split(prefix).join("<side>");
  };
  const walk = (v: unknown, key = ""): unknown => {
    if (typeof v === "string") return scrubString(v);
    if (typeof v === "number" && MS_KEYS.has(key) && v !== 0) return "<ms>";
    if (Array.isArray(v)) return v.map((x) => walk(x, key));
    if (v && typeof v === "object")
      return Object.fromEntries(
        Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, walk(x, k)]),
      );
    return v;
  };
  return { ...c, body: walk(c.body) };
}

/**
 * One JSON-RPC call, already scrubbed. The `id` is echoed back verbatim, so it is a string
 * here: `normalise()` masks a numeric `id` to `<id>`, which would hide whether the echo
 * happened at all.
 */
function payme(
  side: Side,
  requestId: unknown,
  method: string,
  params: unknown,
  headers: Record<string, string> = PAYME_AUTH,
): Promise<Captured> {
  return req(side, "POST", "/payments/payme", {
    json: { jsonrpc: "2.0", id: requestId, method, params },
    headers,
  }).then((c) => scrubPayme(side, c));
}

/** `{account: {order_id}, amount}`, the shape the first two methods address an order with. */
const orderParams = (orderId: number | string, amount: number) => ({
  account: { order_id: String(orderId) },
  amount,
});

/** Create one checkout order for this side's payer, remembering its id in creation order. */
async function createOrder(
  side: Side,
  json: Record<string, unknown>,
): Promise<Captured> {
  const c = await req(side, "POST", "/payments/create", {
    ...asPayer(side),
    json,
  });
  const id = (c.body as { order_id?: unknown } | null)?.order_id;
  if (typeof id === "number") side.paymentsOrderIds.push(id);
  return scrubPayme(side, c);
}

/** The nth successful create of this run, by the order the steps made them. */
const orderNo = (side: Side, n: number): number => {
  const id = side.paymentsOrderIds[n];
  if (id === undefined) throw new Error(`payments order ${n} was never created`);
  return id;
};

/** There is no route that mints a promo code, so it goes straight into the table. */
async function preparePaymentsPromo(side: Side): Promise<void> {
  await sql`
    INSERT INTO promo_codes (code, description, discount_percent, is_active,
                             created_by_user_id, created_at, updated_at)
    SELECT ${promoCodeFor(side)}, ${`parity ${STAMP}`}, ${PROMO_PERCENT}, true,
           id, now(), now()
    FROM users WHERE email = ${paymentsEmail(side)}
    ON CONFLICT (code) DO NOTHING`;
}

async function dropPayments(): Promise<void> {
  // Orders cascade from their user, which the final `DELETE FROM users` takes — but promo codes
  // do not: `created_by_user_id` carries no ON DELETE rule, so a leftover code would block that
  // delete outright. And an order still pointing at a code has to go before the code does.
  await sql`
    DELETE FROM payment_orders
    WHERE user_id IN (SELECT id FROM users WHERE email LIKE ${`parity-${STAMP}-%@test.com`})`;
  await sql`DELETE FROM promo_codes WHERE code LIKE ${`PP${STAMP.toUpperCase()}%`}`;
}

// ---------------------------------------------------------------------------------------------
// trial fixture — the logged-out exam's own test, and the mock ladder around it
// ---------------------------------------------------------------------------------------------

/**
 * The trial is the module where the *data* decides the answer. /trial/catalog and the
 * /trial/start guard read every published mock-course test in the database and give a guest the
 * first GUEST_FREE_MOCK_COUNT of them, so a run that leaned on whichever mocks happen to be
 * published would be asking a different question on every machine. Everything below is created
 * before any step runs — so both sides see one identical database — and dropped again at the end.
 *
 * Three tests come out of it: the one the guest actually walks, deliberately NOT in the mock
 * course so the free-window guard is skipped and the happy path does not depend on how many
 * mocks this database already holds; a published test with no modules at all, which is an
 * IndexError in the Python; and a mock-course test that is provably locked (see TRIAL_MOCK_BASE).
 */
const TRIAL_TITLE = `Trial Parity ${STAMP}`;

/**
 * The walkable test. Reading & Writing carries all three Module 2 difficulties, and each one has
 * its own question count and time limit, because that is the only way to see which one the
 * adaptive rule picked: `normalise()` masks the module id, so `question_count` and
 * `time_limit_minutes` are the entire signal. Math has no EASIER Module 2 on purpose — failing
 * Math Module 1 asks for one, finds nothing, and has to take the `candidates[0]` fallback.
 */
const TRIAL_PLAN = [
  ["rw-m1", "READING_WRITING", "MODULE_1", "STANDARD", 6, 30],
  ["rw-m2-easier", "READING_WRITING", "MODULE_2", "EASIER", 2, 21],
  ["rw-m2-standard", "READING_WRITING", "MODULE_2", "STANDARD", 3, 22],
  ["rw-m2-harder", "READING_WRITING", "MODULE_2", "HARDER", 4, 23],
  ["math-m1", "MATH", "MODULE_1", "STANDARD", 2, 35],
  ["math-m2", "MATH", "MODULE_2", "STANDARD", 3, 36],
] as const;

/** Option D is image-only, which is the shape the admin UI writes and the guest view must keep. */
const TRIAL_OPTIONS = JSON.stringify([
  { id: "A", text: "3", image_url: null },
  { id: "B", text: "4", image_url: null },
  { id: "C", text: "5", image_url: null },
  { id: "D", text: "", image_url: "https://example.com/d.png" },
]);

/**
 * `_parse_test_number` reads the FIRST run of digits anywhere in the title, and STAMP is base36
 * — a stamp that happens to carry a digit would otherwise decide where these sort. So the number
 * is written at the front. The first five exist only to push the sixth past
 * GUEST_FREE_MOCK_COUNT: five fixture mocks ahead of it make it locked on an empty database and
 * on a database already full of real mocks alike, which is the only way the 403 is a constant.
 */
const TRIAL_MOCK_BASE = 9001;
const TRIAL_MOCK_COUNT = 6;

/**
 * `"   "` strips to "" and falls back to "Mehmon"; the surname has no such fallback and is cut
 * to 100 CODE POINTS. Everything after the stamp here is astral, so a port that sliced UTF-16
 * units would keep half as many characters — and the surname echoed by /results is where that
 * shows. It also tags every row this module writes, which is how dropTrial finds them again.
 */
const TRIAL_GUEST_SURNAME = `${STAMP} ${"\u{1D6A1}".repeat(120)}`;

interface TrialFixture {
  testId: number;
  emptyTestId: number;
  lockedTestId: number;
  /** A module on the locked test: a real id that the walked trial's token does not own. */
  lockedModuleId: number;
  passageId: number;
  moduleId: Map<string, number>;
  /** module label → its question ids, in question_number order. */
  questionIds: Map<string, number[]>;
}
let trialFixture: TrialFixture | null = null;

async function prepareTrial(): Promise<void> {
  const [passage] = await sql`
    INSERT INTO passages (title, content, source, author, word_count, genre, topic_tags)
    VALUES (${TRIAL_TITLE}, ${`A guest may read this one. ${STAMP}`}, 'Parity Weekly', 'A Guest', 7,
            'science', ${JSON.stringify(["trial"])}::jsonb)
    RETURNING id`;
  const [test] = await sql`
    INSERT INTO tests (title, description, test_type, time_limit_minutes, is_published, is_premium,
                       order_index, in_mock_course)
    VALUES (${TRIAL_TITLE}, 'Parity trial fixture', 'FULL_TEST', 134, true, false, 800, false)
    RETURNING id`;
  const [empty] = await sql`
    INSERT INTO tests (title, description, test_type, time_limit_minutes, is_published, is_premium,
                       order_index, in_mock_course)
    VALUES (${`${TRIAL_TITLE} Empty`}, 'Parity trial fixture with no modules', 'FULL_TEST', 134,
            true, false, 801, false)
    RETURNING id`;

  const testId = test!.id as number;
  const passageId = passage!.id as number;
  const moduleId = new Map<string, number>();
  const questionIds = new Map<string, number[]>();

  for (const [
    index,
    [label, section, module, difficulty, count, minutes],
  ] of TRIAL_PLAN.entries()) {
    const [row] = await sql`
      INSERT INTO test_modules (test_id, section, module, difficulty, time_limit_minutes, order_index)
      VALUES (${testId}, ${section}, ${module}, ${difficulty}, ${minutes}, ${index})
      RETURNING id`;
    const id = row!.id as number;
    moduleId.set(label, id);

    const ids: number[] = [];
    for (let i = 0; i < count; i += 1) {
      // The last Math Module 2 question is a grid-in: no options at all — which serialises as
      // `null` rather than `[]` — and two accepted spellings of the one answer.
      const gridIn = label === "math-m2" && i === count - 1;
      const [q] = await sql`
        INSERT INTO questions (module_id, question_number, question_text, question_type, passage_id,
                               question_image_url, options, correct_answer, explanation, difficulty,
                               domain, skill_tags, times_answered, times_correct)
        VALUES (${id}, ${i + 1}, ${`${label} q${i + 1} ${STAMP}`},
                ${
                  gridIn ? "STUDENT_PRODUCED_RESPONSE"
                  : section === "MATH" ? "MULTIPLE_CHOICE_MATH"
                  : "MULTIPLE_CHOICE"
                },
                ${label === "rw-m1" && i === 0 ? passageId : null},
                ${i === 1 ? "https://example.com/q.png" : null},
                ${gridIn ? null : TRIAL_OPTIONS}::jsonb,
                ${gridIn ? JSON.stringify(["4", "0.5"]) : JSON.stringify(["B"])}::jsonb,
                ${i === 0 ? "Because B is the choice that fits." : null},
                'MEDIUM',
                ${
                  i === 1 ? null
                  : section === "MATH" ? "ALGEBRA"
                  : "INFORMATION_AND_IDEAS"
                },
                ${JSON.stringify(["trial"])}::jsonb, 0, 0)
        RETURNING id`;
      ids.push(q!.id as number);
    }
    questionIds.set(label, ids);
  }

  let lockedTestId = 0;
  for (let n = 0; n < TRIAL_MOCK_COUNT; n += 1) {
    const last = n === TRIAL_MOCK_COUNT - 1;
    const [mock] = await sql`
      INSERT INTO tests (title, description, test_type, time_limit_minutes, is_published, is_premium,
                         order_index, in_mock_course)
      VALUES (${`${TRIAL_MOCK_BASE + n} ${TRIAL_TITLE} ${last ? "Locked" : "Decoy"}`},
              'Parity trial mock', 'FULL_TEST', ${130 + n}, true, false, ${900 + n}, true)
      RETURNING id`;
    if (last) lockedTestId = mock!.id as number;
  }
  const [lockedModule] = await sql`
    INSERT INTO test_modules (test_id, section, module, difficulty, time_limit_minutes, order_index)
    VALUES (${lockedTestId}, 'READING_WRITING', 'MODULE_1', 'STANDARD', 32, 0)
    RETURNING id`;

  trialFixture = {
    testId,
    emptyTestId: empty!.id as number,
    lockedTestId,
    lockedModuleId: lockedModule!.id as number,
    passageId,
    moduleId,
    questionIds,
  };
}

/**
 * Guest sessions first: `trial_attempts.test_id` is ON DELETE SET NULL, so dropping the tests
 * would orphan the rows rather than fail on them. They are found by the surname, which every
 * /start below sends — including the ones aimed at whatever test this database calls its hero.
 */
async function dropTrial(): Promise<void> {
  await sql`DELETE FROM trial_attempts WHERE guest_surname LIKE ${`${STAMP}%`}`;
  await sql`DELETE FROM tests WHERE title LIKE ${`%${TRIAL_TITLE}%`}`;
  await sql`DELETE FROM passages WHERE title = ${TRIAL_TITLE}`;
  trialFixture = null;
}

const trialEmail = (side: Side) => `parity-${STAMP}-${side.name}-trial@test.com`;
/** The claimant. `auth: true` is this run's main account, which plays the *other* account. */
const asClaimant = (side: Side): ReqOptions => ({ auth: side.trialStudent! });

function trialModuleId(label: string): number {
  const id = trialFixture?.moduleId.get(label);
  if (id === undefined) throw new Error(`trial fixture has no module ${label}`);
  return id;
}

/** One `{question_id, answer}`; `index` is the question's position inside its module. */
function trialAnswer(label: string, index: number, answer: string | null) {
  const id = trialFixture?.questionIds.get(label)?.[index];
  if (id === undefined)
    throw new Error(`trial fixture ${label} has no question ${index}`);
  return { question_id: id, answer };
}

/** The 32-hex session token: a fresh uuid every call, and nothing in `normalise` masks it. */
function maskTrialToken(c: Captured): Captured {
  const body = c.body as { token?: unknown } | null;
  if (!body || typeof body.token !== "string") return c;
  return { ...c, body: { ...body, token: "<token>" } };
}

/** POST /trial/start, always stamped, handing the caller the token it was given. */
async function startTrial(
  side: Side,
  json: Record<string, unknown>,
  keep?: (token: string) => void,
): Promise<Captured> {
  const c = await req(side, "POST", "/trial/start", {
    json: { surname: TRIAL_GUEST_SURNAME, ...json },
  });
  const token = (c.body as { token?: unknown } | null)?.token;
  if (typeof token === "string") keep?.(token);
  return maskTrialToken(c);
}

function trialToken(side: Side, which: "trialToken" | "trialReplayToken"): string {
  const token = side[which];
  if (!token) throw new Error(`${which} was never handed out`);
  return token;
}

const submitTrialModule = (
  side: Side,
  which: "trialToken" | "trialReplayToken",
  label: string,
  answers: { question_id: number; answer: string | null }[],
) =>
  req(
    side,
    "POST",
    `/trial/${trialToken(side, which)}/module/${trialModuleId(label)}/submit`,
    { json: { answers } },
  );

/** /trial/catalog lists every published mock in the database; keep this run's ladder. */
function onlyTrialMocks(c: Captured): Captured {
  const body = c.body as { items?: unknown } | null;
  if (!body || !Array.isArray(body.items)) return c;
  return {
    ...c,
    body: {
      ...body,
      items: (body.items as { title?: string }[]).filter((i) =>
        (i.title ?? "").includes(STAMP),
      ),
    },
  };
}

// ---------------------------------------------------------------------------------------------
// uploads — the one route that takes a file
// ---------------------------------------------------------------------------------------------

/**
 * Nothing is stored, so there is no fixture and no drop function: the route hands the bytes
 * straight back as a base64 `data:` URL and the admin UI writes that string into a column. What
 * is worth comparing is the decision tree in front of it — declared Content-Type, then SVG, then
 * size, then magic bytes, in that order — because each gate is reached only when the ones above
 * it pass, and the answer names which gate refused.
 */
const MAX_UPLOAD = 5 * 1024 * 1024;

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47];
const JPEG_MAGIC = [0xff, 0xd8, 0xff];
const GIF_MAGIC = [0x47, 0x49, 0x46, 0x38];
const RIFF_MAGIC = [0x52, 0x49, 0x46, 0x46];

/** A signature plus zero padding — the route never looks past the first four bytes. */
function imageBytes(signature: number[], size = signature.length): Uint8Array {
  const out = new Uint8Array(Math.max(size, signature.length));
  out.set(signature);
  return out;
}

const filePart = (bytes: Uint8Array, type: string, filename = "parity.bin") => ({
  filename,
  type,
  bytes,
});

const upload = (
  side: Side,
  form: Record<string, FormPart | FormPart[]>,
): Promise<Captured> =>
  req(side, "POST", "/uploads/image", { auth: true, form });

/**
 * A 5 MB upload answers with 6.7 MB of base64. Diffing that verbatim would be minutes of string
 * comparison to learn one thing, so the big steps keep the mime the server *detected*, the length
 * of the payload, and both ends of it — a different encoder, a dropped byte or a line break in
 * the middle all still show. The small uploads are compared whole.
 */
function dataUrlShape(c: Captured): Captured {
  const url = (c.body as { url?: unknown } | null)?.url;
  if (typeof url !== "string") return c;
  const comma = url.indexOf(",");
  const payload = url.slice(comma + 1);
  return {
    ...c,
    body: {
      prefix: url.slice(0, comma + 1),
      base64_length: payload.length,
      head: payload.slice(0, 24),
      tail: payload.slice(-24),
    },
  };
}

interface Step {
  module: string;
  name: string;
  run: (side: Side) => Promise<Captured>;
  /** Reduce the body before comparison (e.g. large lists). */
  project?: (c: Captured) => Captured;
  /** Only meaningful when both servers agree about serving a SPA build. */
  needsSameSpa?: boolean;
  /**
   * This step is *expected* to differ, because the port deliberately does not reproduce a
   * FastAPI crash or quirk, or deliberately answers a question FastAPI answered wrongly. The
   * text is the register entry; a step that stops differing is reported as a failure, so the
   * register cannot quietly go stale.
   */
  deviation?: string;
  /**
   * Whether this step must not be sent on this machine, and why. A step is skipped, not
   * failed: the reason is printed so a skipped step can never be read as a passing one.
   */
  skipWhen?: () => string | null;
}

/** One importable multiple-choice question, stamped so the cleanup can find it again. */
const bulkQuestion = (
  label: string,
  overrides: Record<string, unknown> = {},
) => ({
  question_text: `${label} ${STAMP}`,
  question_type: "multiple_choice",
  options: [
    { id: "A", text: "first" },
    { id: "B", text: "second" },
  ],
  correct_answer: ["A"],
  difficulty: "medium",
  domain: "algebra",
  ...overrides,
});

/**
 * A refresh JWT is `sub` + `type` + `exp` + `iat`, all at whole-second resolution and with no
 * `jti` (backend/app/core/security.py:43). Rotate one inside the second that issued it and the
 * replacement is the *same string* — same SHA-256, so the row that was revoked is the row that
 * was just written back, and the "old" token still refreshes. Both servers behave that way, so
 * whether a run sees it is a coin flip on where the second boundary falls. Waiting for the clock
 * to pass the current token's `iat` makes the rotation produce a genuinely different string.
 */
function jwtIat(token: string | null): number {
  const payload = token?.split(".")[1];
  if (!payload) return 0;
  try {
    const json = atob(payload.replace(/-/g, "+").replace(/_/g, "/"));
    const claims = JSON.parse(json) as { iat?: number };
    return typeof claims.iat === "number" ? claims.iat : 0;
  } catch {
    return 0;
  }
}

async function waitPastIat(token: string | null): Promise<void> {
  const iat = jwtIat(token);
  while (Math.floor(Date.now() / 1000) <= iat) await Bun.sleep(40);
}

// ---------------------------------------------------------------------------------------------
// teacher fixture — groups, their lessons and rosters, and the courses they unlock
// ---------------------------------------------------------------------------------------------

/**
 * Twenty-eight routes across three prefixes, and the guards do not follow the prefix: four of
 * the `/teacher/*` routes are `AdminUser`, and seven never pass `is_admin` down, so an admin is
 * refused on a group that `/admin/groups` lists for them. Five accounts per side pin that down:
 *
 *   tteacher   owns every group this module creates
 *   trival     a second teacher, so "Not your group" has somebody to refuse
 *   tadmin     the four AdminUser routes, and every `/admin/*` one
 *   tstudent   the roster member, the caller of `/groups/my`, the worked half of analytics
 *   tsecond    a second student: enrolled, removed, reactivated, and the idle half of analytics
 *
 * The content half is shared by both sides, because none of it is ever written to: one course
 * of two topics (three published lessons and one draft between them), a spare course, a mock
 * course, and three tests. Everything that *is* written — groups, lessons, enrolments, links,
 * grants — belongs to one side's own teacher, so the two sides never read each other's rows.
 *
 * Except on `/admin/groups`, `/admin/students` and `/admin/mock-tests`, which list the whole
 * database and therefore hand both sides the same rows, the other side's included. They are
 * projected down to this module's own anyway, so a failure names something this module did.
 *
 * Several lists here have no ORDER BY at all (`/admin/groups`, the roster, the enrolments
 * inside analytics). The projections sort by id where that matters; where it does not, the two
 * calls sit inside one step with nothing in between, so there is nothing to reorder them.
 */
const TEACHER_NEEDLE = `teacher-${STAMP}`;
const teacherEmail = (side: Side, slug: string) =>
  `parity-${STAMP}-${side.name}-${slug}@test.com`;

const asGroupTeacher = (side: Side): ReqOptions => ({ auth: side.teacherOwner! });
const asGroupRival = (side: Side): ReqOptions => ({ auth: side.teacherRival! });
const asGroupAdmin = (side: Side): ReqOptions => ({ auth: side.teacherAdmin! });
const asGroupStudent = (side: Side): ReqOptions => ({ auth: side.teacherStudent! });
const asGroupSecond = (side: Side): ReqOptions => ({ auth: side.teacherSecond! });

/** An id no row will ever have. */
const TEACHER_MISSING = 999999999;

/**
 * `date.today()` is the server's LOCAL date, not UTC's, and both servers share this machine —
 * so an exam date the harness sends has to be on the same local calendar, or the lessons the
 * create route generates would start a day out from the day it thinks today is.
 */
function teacherDate(offsetDays: number): string {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  const m = `${d.getMonth() + 1}`.padStart(2, "0");
  const day = `${d.getDate()}`.padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

interface TeacherFixture {
  courseId: number;
  spareCourseId: number;
  mockCourseId: number;
  topicOneId: number;
  examAId: number; // is_mock, so the picker takes it on the flag
  examZId: number; // published and not a mock by either test — the row the picker must drop
  mockTestId: number; // "mock" only in its title, and in_mock_course for the analytics count
}
let teacherFixture: TeacherFixture | null = null;

async function prepareTeacher(): Promise<void> {
  const course = async (title: string, isMock: boolean): Promise<number> => {
    const [row] = await sql`
      INSERT INTO courses (title, description, cover_color, order_index, is_published,
                           is_mock_course, is_book_course, created_at, updated_at)
      VALUES (${`${title} ${TEACHER_NEEDLE}`}, ${null}, '#00356B', 0, true, ${isMock}, false,
              now(), now())
      RETURNING id`;
    return row!.id as number;
  };
  const topic = async (courseId: number, title: string, order: number): Promise<number> => {
    const [row] = await sql`
      INSERT INTO course_topics (course_id, title, description, order_index, created_at,
                                 updated_at)
      VALUES (${courseId}, ${title}, ${null}, ${order}, now(), now())
      RETURNING id`;
    return row!.id as number;
  };
  const lesson = async (
    topicId: number,
    title: string,
    order: number,
    published: boolean,
  ): Promise<void> => {
    await sql`
      INSERT INTO topic_lessons (topic_id, title, description, order_index, is_published,
                                 created_at, updated_at)
      VALUES (${topicId}, ${title}, ${null}, ${order}, ${published}, now(), now())`;
  };
  const test = async (title: string, code: string | null, inMockCourse: boolean) => {
    const [row] = await sql`
      INSERT INTO tests (title, description, test_type, time_limit_minutes, is_published,
                         is_premium, order_index, is_mock, mock_code, in_mock_course,
                         created_at, updated_at)
      VALUES (${`${title} ${TEACHER_NEEDLE}`}, ${null}, 'FULL_TEST', 180, true, false, 0,
              ${code !== null}, ${code}, ${inMockCourse}, now(), now())
      RETURNING id`;
    return row!.id as number;
  };

  const courseId = await course("Parity Teacher Course", false);
  const topicOneId = await topic(courseId, "Parity Topic One", 1);
  const topicTwoId = await topic(courseId, "Parity Topic Two", 2);
  await lesson(topicOneId, "Parity Lesson A1", 1, true);
  await lesson(topicOneId, "Parity Lesson A2", 2, true);
  // Unpublished, and in the middle: the flat picker has to skip it without leaving a gap in
  // its 1-based numbering, and analytics has to leave it out of "every lesson of the topic".
  await lesson(topicOneId, "Parity Lesson A3 draft", 3, false);
  await lesson(topicTwoId, "Parity Lesson B1", 1, true);

  teacherFixture = {
    courseId,
    spareCourseId: await course("Parity Spare Course", false),
    mockCourseId: await course("Parity Mock Course", true),
    topicOneId,
    // Ten characters, so it cannot be mistaken for a join code and masked away; the same
    // string on both sides, and `uq_tests_mock_code` only ever sees this one row.
    examAId: await test("Parity Exam A", `${STAMP.toUpperCase().padEnd(8, "X").slice(0, 8)}TA`, false),
    examZId: await test("Parity Exam Z", null, false),
    mockTestId: await test("Parity mock paper", null, true),
  };
}

/**
 * `teacher_groups` cascades to its lessons, enrolments, links and test grants, and `courses`
 * cascades to topics, lessons, completions, homework and course enrolments. `user_test_access`
 * is the exception: it names no foreign key at all in this schema, so its rows have to be taken
 * out by hand, and before the tests they point at.
 */
async function dropTeacher(): Promise<void> {
  await sql`DELETE FROM teacher_groups WHERE name LIKE ${`%${TEACHER_NEEDLE}`}`;
  await sql`
    DELETE FROM user_test_access
    WHERE test_id IN (SELECT id FROM tests WHERE title LIKE ${`%${TEACHER_NEEDLE}`})`;
  await sql`DELETE FROM tests WHERE title LIKE ${`%${TEACHER_NEEDLE}`}`;
  await sql`DELETE FROM courses WHERE title LIKE ${`%${TEACHER_NEEDLE}`}`;
  teacherFixture = null;
}

/**
 * The analytics group, written straight to the database so every branch of the computation has
 * something fixed to read: two links (a regular course with its unlock window half open, and
 * the mock course), one student who has completed a lesson, submitted the first topic's
 * homework and sat the mock paper, and one who has done nothing at all — which is what puts
 * the idle one first, since the sort is worst-status first.
 *
 * The expected answer, for the reader: the regular course shows `total_lessons` 2 (the window,
 * not the course's three), `lessons_completed` 2 (the homework synthesised A2's completion),
 * `current_topic` "Parity Topic Two" (topic one is finished), `homework_avg` 70 and status
 * "active"; the mock course shows `total_lessons` 3 — the floor, even though one was unlocked.
 */
async function seedTeacherAnalytics(side: Side): Promise<void> {
  const f = teacherFixture!;
  const [group] = await sql`
    INSERT INTO teacher_groups (teacher_id, course_id, name, description, sat_exam_date,
                                schedule_days, lessons_per_week, unlocked_lesson_count,
                                is_active, created_at, updated_at)
    VALUES (${side.teacherOwnerId!}, ${null}, ${`Parity Analytics Group ${TEACHER_NEEDLE}`},
            ${null}, ${null}, ${null}, 2, 0, true, now(), now())
    RETURNING id`;
  const groupId = group!.id as number;

  // The worked student first, so the enrolment order and the status order disagree and the
  // sort has something to prove.
  for (const id of [side.teacherStudentId!, side.teacherSecondId!])
    await sql`
      INSERT INTO group_enrollments (group_id, student_id, is_active, created_at, updated_at)
      VALUES (${groupId}, ${id}, true, ${hoursAgo(72)}::timestamptz, now())`;
  await sql`
    INSERT INTO group_course_links (group_id, course_id, unlocked_lesson_count, created_at,
                                    updated_at)
    VALUES (${groupId}, ${f.courseId}, 2, now(), now()),
           (${groupId}, ${f.mockCourseId}, 1, now(), now())`;
  const [a1] = await sql`
    SELECT l.id FROM topic_lessons l
    WHERE l.topic_id = ${f.topicOneId} AND l.title = 'Parity Lesson A1'`;
  await sql`
    INSERT INTO lesson_completions (user_id, lesson_id, completed_at)
    VALUES (${side.teacherStudentId!}, ${a1!.id}, ${hoursAgo(30)}::timestamptz)`;
  // Homework on topic one marks *both* of its published lessons complete, the second one
  // without a completion row ever being written for it.
  await sql`
    INSERT INTO homework_attempts (user_id, topic_id, started_at, completed_at, score_correct,
                                   score_total)
    VALUES (${side.teacherStudentId!}, ${f.topicOneId}, ${hoursAgo(26)}::timestamptz,
            ${hoursAgo(25)}::timestamptz, 7, 10)`;
  await sql`
    INSERT INTO test_attempts (user_id, test_id, status, started_at, completed_at,
                               current_question_number, created_at, updated_at)
    VALUES (${side.teacherStudentId!}, ${f.mockTestId}, ${sql.unsafe("'COMPLETED'")},
            ${hoursAgo(28)}::timestamptz, ${hoursAgo(27)}::timestamptz, 1, now(), now())`;
  side.teacherAnalyticsId = groupId;
}

/**
 * The three global listings below hand both sides the same whole-table read, the other side's
 * rows included. Keeping only this module's — and sorting by id, since two of the three have
 * no ORDER BY — is what makes a failure name something this module did.
 */
function onlyTeacherGroups(c: Captured): Captured {
  if (!Array.isArray(c.body)) return c;
  const rows = (c.body as { id: number; name?: string }[]).filter((r) =>
    (r.name ?? "").includes(TEACHER_NEEDLE),
  );
  return { ...c, body: rows.sort((a, b) => a.id - b.id) };
}

function onlyTeacherStudents(c: Captured): Captured {
  if (!Array.isArray(c.body)) return c;
  const rows = (c.body as { id: number; email?: string }[]).filter((r) =>
    /-(?:tstudent|tsecond)@test\.com$/.test(r.email ?? ""),
  );
  return { ...c, body: rows.sort((a, b) => a.id - b.id) };
}

function onlyTeacherMocks(c: Captured): Captured {
  if (!Array.isArray(c.body)) return c;
  return {
    ...c,
    body: (c.body as { title?: string }[]).filter((r) =>
      (r.title ?? "").includes(TEACHER_NEEDLE),
    ),
  };
}

const registerPayload = (
  side: Side,
  overrides: Record<string, unknown> = {},
) => ({
  email: side.email,
  password: side.password,
  full_name: "Parity User",
  phone: "+998901234567",
  ...overrides,
});

/**
 * The Test Builder half of the `tests` module: everything behind `AdminUser`.
 *
 * Three shapes here cannot be compared as they arrive.
 *
 *   `/tests/admin/all` and the content audit read the *whole* table, so they hand both sides
 *   the developer's own rows as well as this run's. Every step below runs old-then-new with
 *   nothing in between, so the two calls see the same database and the aggregate counters do
 *   match — it is only the row lists that are narrowed to this run's own, because a stranger's
 *   blank question is not a contract.
 *
 *   The audit's outer `select(Test)` has no ORDER BY on the FastAPI side while the port pins
 *   `tests.id`; `/results/list` and `/results/export` order by `completed_at DESC` and nothing
 *   else. Both are sorted in the projection, on a key that is unique and ascending in creation
 *   order, so the comparison is about content rather than about Postgres's mood.
 *
 *   The CSV is a body `req()` would truncate at 200 characters, so its step asks for the text
 *   whole and the projection keeps the header and this run's rows.
 */
const testsEmail = (side: Side) =>
  `parity-${STAMP}-${side.name}-tsadmin@test.com`;
const asTestsAdmin = (side: Side): ReqOptions => ({ auth: side.testsAdmin! });

/** An id no row will ever have. */
const TESTS_MISSING = 999999999;

/**
 * The four options the multiple-choice question is written with. The PATCH step resends them
 * exactly as the API served them back — four keys, in the order Postgres chose to store them —
 * which is the one case `_collect_update_commands` has to call "unchanged" even though the two
 * dictionaries do not compare key for key.
 */
const TESTS_OPTIONS = [
  { id: "A", text: "first" },
  { id: "B", text: "second" },
  { id: "C", text: "third" },
  { id: "D", text: "fourth" },
];

/** `GET /tests/admin[/all]` — the counters are whole-table and match; the rows are narrowed. */
function onlyTestsFixture(c: Captured): Captured {
  const body = c.body as { items?: unknown } | null;
  if (!body || typeof body !== "object" || !Array.isArray(body.items)) return c;
  return {
    ...c,
    body: {
      ...body,
      items: (body.items as { title?: string; id: number; created_at?: string }[])
        .filter((t) => (t.title ?? "").includes(STAMP))
        // `ORDER BY created_at DESC` carries no tiebreaker, so two rows written inside the
        // same microsecond could come back either way round. Ids ascend with creation, so
        // this settles a tie the way the timestamps would have.
        .sort(
          (a, b) =>
            (b.created_at ?? "").localeCompare(a.created_at ?? "") || b.id - a.id,
        ),
    },
  };
}

/**
 * `GET /tests/admin/{id}` — the modules arrive in whatever order Postgres feels like on the
 * FastAPI side, because `selectinload(Test.modules)` carries no order_by, and a module that
 * has been UPDATED moves to the end of the heap and so changes places. The port pins
 * `test_modules.id`, which is the order they were created in. Sorted here, so the comparison
 * is about what each module holds rather than about where Postgres put its row versions.
 */
function onlyTestsBuilderRead(c: Captured): Captured {
  const body = c.body as { modules?: unknown } | null;
  if (!body || typeof body !== "object" || !Array.isArray(body.modules)) return c;
  const modules = [...(body.modules as { id: number }[])].sort((a, b) => a.id - b.id);
  return { ...c, body: { ...body, modules } };
}

/** The audit: this run's flagged modules, in module id order — see the note above. */
function onlyTestsAudit(c: Captured): Captured {
  const body = c.body as { results?: unknown } | null;
  if (!body || typeof body !== "object" || !Array.isArray(body.results)) return c;
  const ours = (body.results as { test_title?: string; module_id: number }[])
    .filter((r) => (r.test_title ?? "").includes(STAMP))
    .sort((a, b) => a.module_id - b.module_id);
  return { ...c, body: { ...body, results: ours } };
}

/** The JSON results dashboard: this run's seeded attempts, newest completion first. */
function onlyTestsResults(c: Captured): Captured {
  if (!Array.isArray(c.body)) return c;
  const rows = (c.body as { email?: string; completed_at?: string }[])
    .filter((r) => (r.email ?? "").includes(RESULTS_NEEDLE))
    .sort((a, b) => (b.completed_at ?? "").localeCompare(a.completed_at ?? ""));
  return { ...c, body: rows };
}

/** The same rows as a CSV: the header line, then this run's, in a fixed order. */
function onlyTestsCsv(c: Captured): Captured {
  if (typeof c.body !== "string") return c;
  const lines = c.body.split("\n");
  return {
    ...c,
    body: [
      lines[0] ?? "",
      ...lines.slice(1).filter((l) => l.includes(RESULTS_NEEDLE)).sort(),
    ],
  };
}

/**
 * A question the quality gate refuses to write — no stem, no options — put into the database
 * directly, because that is the only way one can exist. Rows like this predate the gate, and
 * they are the reason the publish check and the audit were added at all.
 */
async function seedBlankQuestion(side: Side): Promise<void> {
  const [row] = await sql`
    INSERT INTO questions (module_id, question_number, question_text, question_type, options,
                           correct_answer, difficulty, times_answered, times_correct)
    VALUES (${side.testsModuleId}, 9, '', 'MULTIPLE_CHOICE', ${JSON.stringify([])}::jsonb,
            ${JSON.stringify(["A"])}::jsonb, 'MEDIUM', 0, 0)
    RETURNING id`;
  side.testsBlankId = row!.id as number;
}

const steps: Step[] = [
  {
    module: "static",
    name: "GET /health",
    run: (s) => req(s, "GET", "/health", { root: true }),
  },

  {
    module: "auth",
    name: "register 201",
    run: async (s) => {
      const c = await req(s, "POST", "/auth/register", {
        json: registerPayload(s),
      });
      if (c.status === 201) s.userId = (c.body as { id: number }).id;
      return c;
    },
  },
  {
    module: "auth",
    name: "register duplicate 400",
    run: (s) => req(s, "POST", "/auth/register", { json: registerPayload(s) }),
  },
  {
    module: "auth",
    name: "register weak password 422",
    run: (s) =>
      req(s, "POST", "/auth/register", {
        json: registerPayload(s, { email: `x-${s.email}`, password: "weak" }),
      }),
  },
  {
    module: "auth",
    name: "register no digit 422",
    run: (s) =>
      req(s, "POST", "/auth/register", {
        json: registerPayload(s, {
          email: `x-${s.email}`,
          password: "NoDigitsHere!",
        }),
      }),
  },
  {
    module: "auth",
    name: "register invalid email 422",
    run: (s) =>
      req(s, "POST", "/auth/register", {
        json: registerPayload(s, { email: "not-an-email" }),
      }),
  },
  {
    module: "auth",
    // Drops full_name, not phone: phone is optional in the new API on purpose (the store builds
    // leave it out when blank) while the Python requires it, so a missing-phone case diverges.
    name: "register missing full_name 422",
    run: (s) => {
      const { full_name: _drop, ...rest } = registerPayload(s, {
        email: `x-${s.email}`,
      });
      return req(s, "POST", "/auth/register", { json: rest });
    },
  },
  {
    module: "auth",
    name: "register malformed JSON 422",
    run: (s) => req(s, "POST", "/auth/register", { raw: "{not json" }),
  },
  {
    module: "auth",
    name: "login 200",
    run: async (s) => {
      const c = await req(s, "POST", "/auth/login", {
        json: { email: s.email, password: s.password },
      });
      if (c.status === 200) {
        const b = c.body as { access_token: string; refresh_token: string };
        s.access = b.access_token;
        s.refreshBody = b.refresh_token;
      }
      return c;
    },
  },
  {
    module: "auth",
    name: "login wrong password 401",
    run: (s) =>
      req(s, "POST", "/auth/login", {
        json: { email: s.email, password: "Wrong1234!" },
      }),
  },
  {
    module: "auth",
    name: "login unknown 401",
    run: (s) =>
      req(s, "POST", "/auth/login", {
        json: { email: `nobody-${s.email}`, password: "Wrong1234!" },
      }),
  },
  {
    module: "auth",
    name: "login missing password 422",
    run: (s) => req(s, "POST", "/auth/login", { json: { email: s.email } }),
  },
  {
    module: "auth",
    name: "GET /auth/me",
    run: (s) => req(s, "GET", "/auth/me", { auth: true }),
  },
  {
    module: "auth",
    name: "GET /auth/me unauthenticated",
    run: (s) => req(s, "GET", "/auth/me"),
  },
  {
    module: "auth",
    name: "GET /auth/me garbage token",
    run: (s) => req(s, "GET", "/auth/me", { auth: "not.a.jwt" }),
  },
  /**
   * The Authorization header itself, not the token inside it. FastAPI's HTTPBearer splits the
   * header with `partition(" ")` and, since 0.106, answers "Not authenticated" both when there
   * is nothing to read and when the scheme is not Bearer — the older
   * "Invalid authentication credentials" message is gone. The scheme comparison is
   * case-insensitive, so a lowercase `bearer` is a real login, and because partition keeps the
   * whole remainder, `Bearer a b` hands `a b` to the decoder instead of truncating at `a`.
   */
  {
    module: "auth",
    name: "GET /auth/me Basic scheme 401",
    run: (s) => req(s, "GET", "/auth/me", { headers: { authorization: "Basic abc" } }),
  },
  {
    module: "auth",
    name: "GET /auth/me scheme-less header 401",
    run: (s) => req(s, "GET", "/auth/me", { headers: { authorization: "abc" } }),
  },
  {
    module: "auth",
    name: "GET /auth/me bare Bearer 401",
    run: (s) => req(s, "GET", "/auth/me", { headers: { authorization: "Bearer" } }),
  },
  {
    module: "auth",
    name: "GET /auth/me Bearer with empty credentials 401",
    run: (s) => req(s, "GET", "/auth/me", { headers: { authorization: "Bearer " } }),
  },
  {
    module: "auth",
    name: "GET /auth/me credentials containing a space 401",
    run: (s) => req(s, "GET", "/auth/me", { headers: { authorization: "Bearer a b" } }),
  },
  {
    module: "auth",
    name: "GET /auth/me lowercase bearer scheme 200",
    run: (s) =>
      req(s, "GET", "/auth/me", {
        headers: { authorization: `bearer ${s.access ?? ""}` },
      }),
  },
  {
    module: "auth",
    name: "refresh via cookie 200",
    run: async (s) => {
      s.staleRefresh = s.cookie;
      await waitPastIat(s.staleRefresh);
      const c = await req(s, "POST", "/auth/refresh", { cookie: true });
      if (c.status === 200)
        s.access = (c.body as { access_token: string }).access_token;
      return c;
    },
  },
  {
    module: "auth",
    name: "refresh rotated token 401",
    run: (s) =>
      req(s, "POST", "/auth/refresh", {
        json: { refresh_token: s.staleRefresh },
      }),
  },
  {
    module: "auth",
    name: "refresh empty body + cookie 200",
    run: (s) => req(s, "POST", "/auth/refresh", { json: {}, cookie: true }),
  },
  {
    module: "auth",
    name: "refresh no token 401",
    run: (s) => req(s, "POST", "/auth/refresh"),
  },
  {
    module: "auth",
    name: "refresh garbage 401",
    run: (s) =>
      req(s, "POST", "/auth/refresh", { json: { refresh_token: "garbage" } }),
  },
  {
    module: "auth",
    name: "change-password wrong current 400",
    run: (s) =>
      req(s, "POST", "/auth/change-password", {
        auth: true,
        json: { current_password: "Wrong1234!", new_password: "Parity5678!" },
      }),
  },
  {
    module: "auth",
    name: "change-password weak new 422",
    run: (s) =>
      req(s, "POST", "/auth/change-password", {
        auth: true,
        json: { current_password: s.password, new_password: "short" },
      }),
  },
  {
    module: "auth",
    name: "change-password 200",
    run: async (s) => {
      const c = await req(s, "POST", "/auth/change-password", {
        auth: true,
        json: { current_password: s.password, new_password: "Parity5678!" },
      });
      if (c.status === 200) s.password = "Parity5678!";
      return c;
    },
  },
  {
    module: "auth",
    name: "login with new password 200",
    run: async (s) => {
      const c = await req(s, "POST", "/auth/login", {
        json: { email: s.email, password: s.password },
      });
      if (c.status === 200)
        s.access = (c.body as { access_token: string }).access_token;
      return c;
    },
  },
  {
    module: "auth",
    name: "second login (extra session)",
    run: (s) =>
      req(s, "POST", "/auth/login", {
        json: { email: s.email, password: s.password },
      }),
  },
  {
    module: "auth",
    name: "logout-all 200",
    run: (s) => req(s, "POST", "/auth/logout-all", { auth: true }),
  },
  {
    module: "auth",
    name: "forgot-password known 200",
    run: (s) =>
      req(s, "POST", "/auth/forgot-password", { json: { email: s.email } }),
  },
  {
    module: "auth",
    name: "forgot-password unknown 200",
    run: (s) =>
      req(s, "POST", "/auth/forgot-password", {
        json: { email: `nobody-${s.email}` },
      }),
  },
  {
    module: "auth",
    name: "reset-password bad token 400",
    run: (s) =>
      req(s, "POST", "/auth/reset-password", {
        json: { token: "nope", new_password: "Parity9999!" },
      }),
  },
  {
    module: "auth",
    name: "reset-password weak 422",
    run: (s) =>
      req(s, "POST", "/auth/reset-password", {
        json: { token: "nope", new_password: "short" },
      }),
  },
  {
    module: "auth",
    name: "login again for logout",
    run: async (s) => {
      const c = await req(s, "POST", "/auth/login", {
        json: { email: s.email, password: s.password },
      });
      if (c.status === 200)
        s.access = (c.body as { access_token: string }).access_token;
      return c;
    },
  },
  {
    module: "auth",
    name: "logout via cookie 200",
    run: (s) => req(s, "POST", "/auth/logout", { cookie: true }),
  },
  {
    module: "auth",
    name: "logout no token 200",
    run: (s) => req(s, "POST", "/auth/logout"),
  },

  {
    module: "users",
    name: "GET /users/me",
    run: (s) => req(s, "GET", "/users/me", { auth: true }),
  },
  {
    module: "users",
    name: "PATCH /users/me phone",
    run: (s) =>
      req(s, "PATCH", "/users/me", {
        auth: true,
        json: { phone: "+998900000000" },
      }),
  },
  {
    module: "users",
    name: "PATCH /users/me null name",
    run: (s) =>
      req(s, "PATCH", "/users/me", { auth: true, json: { full_name: null } }),
  },
  {
    module: "users",
    name: "PATCH /users/me empty",
    run: (s) => req(s, "PATCH", "/users/me", { auth: true, json: {} }),
  },
  {
    module: "users",
    name: "PATCH /users/me too long 422",
    run: (s) =>
      req(s, "PATCH", "/users/me", {
        auth: true,
        json: { full_name: "x".repeat(256) },
      }),
  },
  {
    module: "users",
    name: "GET /users as student 403",
    run: (s) => req(s, "GET", "/users", { auth: true }),
  },
  {
    module: "users",
    name: "GET /users anonymous 401",
    run: (s) => req(s, "GET", "/users"),
  },
  {
    module: "users",
    name: "promote to admin + login (setup)",
    run: async (s) => {
      await sql`UPDATE users SET role = 'ADMIN' WHERE email = ${s.email}`;
      const c = await req(s, "POST", "/auth/login", {
        json: { email: s.email, password: s.password },
      });
      if (c.status === 200)
        s.access = (c.body as { access_token: string }).access_token;
      return c;
    },
  },
  {
    module: "users",
    name: "GET /users?search=own",
    run: (s) =>
      req(
        s,
        "GET",
        `/users?search=${encodeURIComponent(s.email)}&page_size=5`,
        { auth: true },
      ),
  },
  {
    module: "users",
    name: "GET /users?role=admin&search=own",
    run: (s) =>
      req(
        s,
        "GET",
        `/users?role=admin&is_active=true&search=${encodeURIComponent(s.email)}`,
        { auth: true },
      ),
  },
  // Pydantic reads a query bool case-insensitively from {true,false,1,0,yes,no,on,off,t,f,y,n}.
  {
    module: "users",
    name: "GET /users?is_active=Y",
    run: (s) =>
      req(
        s,
        "GET",
        `/users?is_active=Y&search=${encodeURIComponent(s.email)}`,
        { auth: true },
      ),
  },
  {
    module: "users",
    name: "GET /users?is_active=maybe 422",
    run: (s) => req(s, "GET", "/users?is_active=maybe", { auth: true }),
  },
  {
    module: "users",
    name: "GET /users?page_size=101 422",
    run: (s) => req(s, "GET", "/users?page_size=101", { auth: true }),
  },
  {
    module: "users",
    name: "GET /users?page=0 422",
    run: (s) => req(s, "GET", "/users?page=0", { auth: true }),
  },
  {
    module: "users",
    name: "GET /users/all (shape of first row)",
    run: (s) => req(s, "GET", "/users/all", { auth: true }),
    project: (c) => ({
      ...c,
      body: Array.isArray(c.body)
        ? {
            rows: c.body.length > 0 ? "≥1" : "0",
            keys: Object.keys(c.body[0] ?? {}).sort(),
          }
        : c.body,
    }),
  },
  {
    module: "users",
    name: "GET /users/:id own",
    run: (s) => req(s, "GET", `/users/${s.userId}`, { auth: true }),
  },
  {
    module: "users",
    name: "GET /users/999999999 404",
    run: (s) => req(s, "GET", "/users/999999999", { auth: true }),
  },
  {
    module: "users",
    name: "GET /users/abc 422",
    run: (s) => req(s, "GET", "/users/abc", { auth: true }),
  },
  {
    module: "users",
    name: "POST /users 201",
    run: async (s) => {
      const c = await req(s, "POST", "/users", {
        auth: true,
        json: {
          email: `${s.email.replace("@", "-made@")}`,
          password: "Made1234!",
          full_name: "Made",
          role: "teacher",
        },
      });
      if (c.status === 201) s.createdId = (c.body as { id: number }).id;
      return c;
    },
  },
  {
    module: "users",
    name: "POST /users duplicate 400",
    run: (s) =>
      req(s, "POST", "/users", {
        auth: true,
        json: {
          email: `${s.email.replace("@", "-made@")}`,
          password: "Made1234!",
        },
      }),
  },
  {
    module: "users",
    name: "POST /users bad role 422",
    run: (s) =>
      req(s, "POST", "/users", {
        auth: true,
        json: {
          email: `${s.email.replace("@", "-x@")}`,
          password: "Made1234!",
          role: "king",
        },
      }),
  },
  {
    module: "users",
    name: "PATCH /users/:id",
    run: (s) =>
      req(s, "PATCH", `/users/${s.createdId}`, {
        auth: true,
        json: { role: "head_counselor", is_active: false },
      }),
  },
  {
    module: "users",
    name: "DELETE /users/:self 400",
    run: (s) => req(s, "DELETE", `/users/${s.userId}`, { auth: true }),
  },
  {
    module: "users",
    name: "DELETE /users/:id 204",
    run: (s) => req(s, "DELETE", `/users/${s.createdId}`, { auth: true }),
  },
  {
    module: "users",
    name: "GET deleted user 404",
    run: (s) => req(s, "GET", `/users/${s.createdId}`, { auth: true }),
  },

  // --- attempts: the exam engine, walked end to end -----------------------------------------
  {
    module: "attempts",
    name: "account setup (register + login)",
    run: async (s) => {
      // Idempotent: when the auth module ran first the account already exists and this 400s
      // on both sides identically. Only the resulting token matters here.
      await req(s, "POST", "/auth/register", { json: registerPayload(s) });
      const c = await req(s, "POST", "/auth/login", {
        json: { email: s.email, password: s.password },
      });
      if (c.status === 200)
        s.access = (c.body as { access_token: string }).access_token;
      return c;
    },
    project: (c) => ({
      status: c.status,
      headers: {},
      body: { authenticated: c.status === 200 },
    }),
  },
  {
    module: "attempts",
    name: "POST /attempts 201",
    run: async (s) => {
      const c = await req(s, "POST", "/attempts", {
        auth: true,
        json: { test_id: fixture!.testId },
      });
      if (c.status === 201) s.attemptId = (c.body as { id: number }).id;
      return c;
    },
    project: labelled,
  },
  {
    module: "attempts",
    name: "POST /attempts again returns the same attempt",
    run: (s) =>
      req(s, "POST", "/attempts", {
        auth: true,
        json: { test_id: fixture!.testId },
      }),
    project: labelled,
  },
  {
    module: "attempts",
    name: "POST /attempts unknown test 404",
    run: (s) =>
      req(s, "POST", "/attempts", { auth: true, json: { test_id: 999999999 } }),
  },
  {
    module: "attempts",
    name: "POST /attempts no test_id 422",
    run: (s) => req(s, "POST", "/attempts", { auth: true, json: {} }),
  },
  {
    module: "attempts",
    name: "GET current-module (rw-m1)",
    run: (s) =>
      req(s, "GET", `/attempts/${s.attemptId}/current-module`, { auth: true }),
    project: (c) => ({
      ...labelled(c),
      body: headOf(labelIds(c.body), "questions"),
    }),
  },
  {
    module: "attempts",
    name: "submit rw-m1 7/10 → harder",
    run: (s) =>
      req(s, "POST", `/attempts/${s.attemptId}/submit-module`, {
        auth: true,
        json: submitBody("rw-m1", 7),
      }),
    project: labelled,
  },
  {
    module: "attempts",
    name: "re-submit rw-m1 is idempotent",
    run: (s) =>
      req(s, "POST", `/attempts/${s.attemptId}/submit-module`, {
        auth: true,
        json: submitBody("rw-m1", 7),
      }),
    project: labelled,
  },
  {
    module: "attempts",
    name: "submit the wrong module 400",
    run: (s) =>
      req(s, "POST", `/attempts/${s.attemptId}/submit-module`, {
        auth: true,
        json: submitBody("math-m1", 3),
      }),
    project: labelled,
  },
  {
    module: "attempts",
    name: "GET current-module (rw-m2-harder)",
    run: (s) =>
      req(s, "GET", `/attempts/${s.attemptId}/current-module`, { auth: true }),
    project: (c) => ({
      ...labelled(c),
      body: headOf(labelIds(c.body), "questions"),
    }),
  },
  {
    module: "attempts",
    name: "GET review before the test is finished 400",
    run: (s) =>
      req(s, "GET", `/attempts/${s.attemptId}/review`, { auth: true }),
  },
  {
    module: "attempts",
    name: "submit rw-m2-harder 3/10",
    run: (s) =>
      req(s, "POST", `/attempts/${s.attemptId}/submit-module`, {
        auth: true,
        json: submitBody("rw-m2-harder", 3),
      }),
    project: labelled,
  },
  {
    module: "attempts",
    name: "submit math-m1 2/8 → easier",
    run: (s) =>
      req(s, "POST", `/attempts/${s.attemptId}/submit-module`, {
        auth: true,
        json: submitBody("math-m1", 2),
      }),
    project: labelled,
  },
  {
    module: "attempts",
    name: "submit math-m2-easier 8/8 → completed",
    run: (s) =>
      req(s, "POST", `/attempts/${s.attemptId}/submit-module`, {
        auth: true,
        json: submitBody("math-m2-easier", 8),
      }),
    project: labelled,
  },
  {
    module: "attempts",
    name: "GET /attempts/:id (completed)",
    run: (s) => req(s, "GET", `/attempts/${s.attemptId}`, { auth: true }),
    project: (c) => sortDetailLists(labelled(c)),
  },
  {
    module: "attempts",
    name: "GET current-module after completion 400",
    run: (s) =>
      req(s, "GET", `/attempts/${s.attemptId}/current-module`, { auth: true }),
  },
  {
    module: "attempts",
    name: "GET /attempts?page_size=5",
    run: (s) => req(s, "GET", "/attempts?page_size=5", { auth: true }),
    project: (c) => ({ ...c, body: headOf(labelIds(c.body), "items") }),
  },
  {
    module: "attempts",
    name: "GET /attempts?status_filter=abandoned",
    run: (s) =>
      req(s, "GET", "/attempts?status_filter=abandoned", { auth: true }),
    project: (c) => ({ ...c, body: headOf(labelIds(c.body), "items") }),
  },
  {
    module: "attempts",
    name: "GET /attempts?page_size=101 422",
    run: (s) => req(s, "GET", "/attempts?page_size=101", { auth: true }),
  },
  {
    module: "attempts",
    name: "GET /attempts/:id/review",
    run: (s) =>
      req(s, "GET", `/attempts/${s.attemptId}/review`, { auth: true }),
    project: (c) => ({
      ...c,
      body: headOf(labelIds(c.body), "modules.[].questions"),
    }),
  },
  {
    module: "attempts",
    name: "POST /attempts/:id/practice-wrong",
    run: (s) =>
      req(s, "POST", `/attempts/${s.attemptId}/practice-wrong`, { auth: true }),
    // TestAttempt.answers has no order_by, so FastAPI hands these back in Postgres' physical
    // order — not a contract. Compare the set; both sides share the same fixture question ids.
    project: (c) => ({
      ...c,
      body: (() => {
        const body = c.body as Record<string, unknown>;
        const ids = body?.wrong_question_ids;
        return Array.isArray(ids)
          ? { ...body, wrong_question_ids: [...ids].sort((a, b) => a - b) }
          : body;
      })(),
    }),
  },
  {
    module: "attempts",
    name: "GET /attempts/999999999 404",
    run: (s) => req(s, "GET", "/attempts/999999999", { auth: true }),
  },
  {
    module: "attempts",
    name: "GET /attempts/abc 422",
    run: (s) => req(s, "GET", "/attempts/abc", { auth: true }),
  },
  {
    module: "attempts",
    name: "GET /attempts/:id anonymous 401",
    run: (s) => req(s, "GET", `/attempts/${s.attemptId}`),
  },
  {
    module: "attempts",
    name: "POST abandon on a finished attempt 404",
    run: (s) =>
      req(s, "POST", `/attempts/${s.attemptId}/abandon`, { auth: true }),
  },
  {
    module: "attempts",
    name: "POST /attempts scope=rw_only",
    run: async (s) => {
      const c = await req(s, "POST", "/attempts", {
        auth: true,
        json: { test_id: fixture!.testId, config: { scope: "rw_only" } },
      });
      if (c.status === 201) s.attemptId = (c.body as { id: number }).id;
      return c;
    },
    project: labelled,
  },
  {
    module: "attempts",
    name: "rw_only: submit rw-m1 9/10 → harder",
    run: (s) =>
      req(s, "POST", `/attempts/${s.attemptId}/submit-module`, {
        auth: true,
        json: submitBody("rw-m1", 9),
      }),
    project: labelled,
  },
  {
    module: "attempts",
    name: "rw_only: submit rw-m2-harder 9/10 ends the test",
    run: (s) =>
      req(s, "POST", `/attempts/${s.attemptId}/submit-module`, {
        auth: true,
        json: submitBody("rw-m2-harder", 9),
      }),
    project: labelled,
  },
  {
    module: "attempts",
    name: "POST /attempts scope=single_module",
    run: async (s) => {
      const c = await req(s, "POST", "/attempts", {
        auth: true,
        json: {
          test_id: fixture!.testId,
          config: {
            scope: "single_module",
            section: "math",
            module: "module_1",
          },
        },
      });
      if (c.status === 201) s.attemptId = (c.body as { id: number }).id;
      return c;
    },
    project: labelled,
  },
  {
    module: "attempts",
    name: "single_module: one module ends the test",
    run: (s) =>
      req(s, "POST", `/attempts/${s.attemptId}/submit-module`, {
        auth: true,
        json: submitBody("math-m1", 6),
      }),
    project: labelled,
  },
  {
    module: "attempts",
    name: "DELETE /attempts/:id",
    run: (s) => req(s, "DELETE", `/attempts/${s.attemptId}`, { auth: true }),
  },
  {
    module: "attempts",
    name: "GET the deleted attempt 404",
    run: (s) => req(s, "GET", `/attempts/${s.attemptId}`, { auth: true }),
  },

  // --- tests: the catalogue, the mock ladder and the premium gate ---------------------------
  {
    module: "tests",
    name: "plain student + login (setup)",
    run: async (s) => {
      // Register first so --module tests stands on its own; when the auth module already ran
      // this is a duplicate 400, which is why only the login below is compared. The users
      // module leaves the account an admin, and an admin walks past every gate these routes
      // exist to enforce — so hand the role back before asking about them.
      await req(s, "POST", "/auth/register", { json: registerPayload(s) });
      await sql`UPDATE users SET role = 'STUDENT' WHERE email = ${s.email}`;
      await setSubscription(s, null);
      const c = await req(s, "POST", "/auth/login", {
        json: { email: s.email, password: s.password },
      });
      if (c.status !== 200)
        throw new Error(`setup login failed with ${c.status}`);
      s.access = (c.body as { access_token: string }).access_token;
      return c;
    },
  },
  {
    module: "tests",
    name: "GET /tests",
    run: (s) => req(s, "GET", "/tests", { auth: true }),
  },
  {
    module: "tests",
    name: "GET /tests anonymous 401",
    run: (s) => req(s, "GET", "/tests"),
  },
  {
    module: "tests",
    name: "GET /tests?test_type=section_test",
    run: (s) => req(s, "GET", "/tests?test_type=section_test", { auth: true }),
  },
  {
    module: "tests",
    name: "GET /tests?section=math",
    run: (s) => req(s, "GET", "/tests?section=math", { auth: true }),
  },
  {
    module: "tests",
    name: "GET /tests?is_premium=true",
    run: (s) => req(s, "GET", "/tests?is_premium=true", { auth: true }),
  },
  // Pydantic reads query bools case-insensitively from {true,false,1,0,yes,no,on,off,t,f,y,n}.
  {
    module: "tests",
    name: "GET /tests?is_premium=T",
    run: (s) => req(s, "GET", "/tests?is_premium=T", { auth: true }),
  },
  {
    module: "tests",
    name: "GET /tests?is_premium=n",
    run: (s) => req(s, "GET", "/tests?is_premium=n", { auth: true }),
  },
  {
    module: "tests",
    name: "GET /tests?is_premium=Off",
    run: (s) => req(s, "GET", "/tests?is_premium=Off", { auth: true }),
  },
  {
    module: "tests",
    name: "GET /tests?is_premium=2 422",
    run: (s) => req(s, "GET", "/tests?is_premium=2", { auth: true }),
  },
  {
    module: "tests",
    name: "GET /tests?is_premium= 422",
    run: (s) => req(s, "GET", "/tests?is_premium=", { auth: true }),
  },
  {
    module: "tests",
    name: "GET /tests?page=1&page_size=2",
    run: (s) => req(s, "GET", "/tests?page=1&page_size=2", { auth: true }),
  },
  {
    module: "tests",
    name: "GET /tests?page=2&page_size=2",
    run: (s) => req(s, "GET", "/tests?page=2&page_size=2", { auth: true }),
  },
  {
    module: "tests",
    name: "GET /tests?page=99 (empty page)",
    run: (s) => req(s, "GET", "/tests?page=99&page_size=2", { auth: true }),
  },
  {
    module: "tests",
    name: "GET /tests?test_type=nonsense 422",
    run: (s) => req(s, "GET", "/tests?test_type=nonsense", { auth: true }),
  },
  {
    module: "tests",
    name: "GET /tests?section=history 422",
    run: (s) => req(s, "GET", "/tests?section=history", { auth: true }),
  },
  {
    module: "tests",
    name: "GET /tests?page=0 422",
    run: (s) => req(s, "GET", "/tests?page=0", { auth: true }),
  },
  {
    module: "tests",
    name: "GET /tests?page_size=2001 422",
    run: (s) => req(s, "GET", "/tests?page_size=2001", { auth: true }),
  },
  {
    module: "tests",
    name: "GET /tests?page=one 422",
    run: (s) => req(s, "GET", "/tests?page=one", { auth: true }),
  },

  {
    module: "tests",
    name: "GET /tests/mock-course (free student)",
    run: (s) => req(s, "GET", "/tests/mock-course", { auth: true }),
  },
  {
    module: "tests",
    name: "GET /tests/mock-course (paid) unlocks all",
    run: async (s) => {
      await setSubscription(s, "future");
      return req(s, "GET", "/tests/mock-course", { auth: true });
    },
  },
  {
    module: "tests",
    name: "GET /tests/:premium (paid) 200",
    run: (s) => req(s, "GET", `/tests/${catalogue!.premiumId}`, { auth: true }),
  },
  {
    module: "tests",
    name: "GET /tests/mock-course (expired) relocks",
    run: async (s) => {
      await setSubscription(s, "past");
      return req(s, "GET", "/tests/mock-course", { auth: true });
    },
  },
  {
    module: "tests",
    name: "GET /tests/:premium (expired) 403",
    run: (s) => req(s, "GET", `/tests/${catalogue!.premiumId}`, { auth: true }),
  },
  {
    module: "tests",
    name: "GET /tests/:premium (no subscription) 403",
    run: async (s) => {
      await setSubscription(s, null);
      return req(s, "GET", `/tests/${catalogue!.premiumId}`, { auth: true });
    },
  },
  {
    module: "tests",
    name: "GET /tests/:id (72 questions, heads only)",
    run: (s) => req(s, "GET", `/tests/${fixture!.testId}`, { auth: true }),
    project: (c) => ({ ...c, body: headOf(c.body, "modules.[].questions") }),
  },
  {
    module: "tests",
    name: "GET /tests/:unpublished 404",
    run: (s) => req(s, "GET", `/tests/${catalogue!.draftId}`, { auth: true }),
  },
  {
    module: "tests",
    name: "GET /tests/999999999 404",
    run: (s) => req(s, "GET", "/tests/999999999", { auth: true }),
  },
  {
    module: "tests",
    name: "GET /tests/abc 422",
    run: (s) => req(s, "GET", "/tests/abc", { auth: true }),
  },
  // /{test_id} is declared before /admin in tests.py, so the path param swallows the literal
  // and an admin route answers 422 int_parsing. Reproduced, not fixed — mobile may rely on it.
  {
    module: "tests",
    name: "GET /tests/admin 422 (declaration order)",
    run: (s) => req(s, "GET", "/tests/admin", { auth: true }),
  },
  {
    module: "tests",
    name: "GET /tests/:id anonymous 401",
    run: (s) => req(s, "GET", `/tests/${fixture!.testId}`),
  },

  {
    module: "tests",
    name: "POST /tests/access-by-code (lowercase + padded)",
    run: (s) =>
      req(s, "POST", "/tests/access-by-code", {
        auth: true,
        json: { code: ` ${catalogue!.activeCode.toLowerCase()} ` },
      }),
  },
  {
    module: "tests",
    name: "POST /tests/access-by-code draft 404",
    run: (s) =>
      req(s, "POST", "/tests/access-by-code", {
        auth: true,
        json: { code: catalogue!.draftCode },
      }),
  },
  {
    module: "tests",
    name: "POST /tests/access-by-code unknown 404",
    run: (s) =>
      req(s, "POST", "/tests/access-by-code", {
        auth: true,
        json: { code: "NOSUCHCODE" },
      }),
  },
  {
    module: "tests",
    name: "POST /tests/access-by-code no code 422",
    run: (s) =>
      req(s, "POST", "/tests/access-by-code", { auth: true, json: {} }),
  },
  {
    module: "tests",
    name: "POST /tests/access-by-code wrong type 422",
    run: (s) =>
      req(s, "POST", "/tests/access-by-code", {
        auth: true,
        json: { code: 7 },
      }),
  },
  {
    module: "tests",
    name: "POST /tests/access-by-code anonymous 401",
    run: (s) =>
      req(s, "POST", "/tests/access-by-code", { json: { code: "NOSUCHCODE" } }),
  },

  // --- tests: the Test Builder, behind AdminUser ----------------------------------------------

  {
    module: "tests",
    name: "test builder admin (setup)",
    run: async (s) => {
      // A second account, because the catalogue steps above need their student to stay a
      // student: every 403 below is that same token being refused.
      await req(s, "POST", "/auth/register", {
        json: registerPayload(s, {
          email: testsEmail(s),
          full_name: "Parity Builder Admin",
        }),
      });
      await sql`UPDATE users SET role = 'ADMIN' WHERE email = ${testsEmail(s)}`;
      const c = await req(s, "POST", "/auth/login", {
        json: { email: testsEmail(s), password: s.password },
      });
      if (c.status !== 200)
        throw new Error(`builder admin login failed with ${c.status}`);
      s.testsAdmin = (c.body as { access_token: string }).access_token;
      return req(s, "GET", "/auth/me", asTestsAdmin(s));
    },
  },

  // --- the test itself --------------------------------------------------------------------

  {
    module: "tests",
    name: "POST /tests",
    run: async (s) => {
      const c = await req(s, "POST", "/tests", {
        ...asTestsAdmin(s),
        json: {
          title: `${FIXTURE_TITLE} Builder`,
          description: "Opened by the parity harness",
          test_type: "mini_test",
          time_limit_minutes: 20,
        },
      });
      s.testsCreatedId = (c.body as { id?: number }).id ?? null;
      return c;
    },
  },
  {
    module: "tests",
    name: "POST /tests as a student 403",
    run: (s) =>
      req(s, "POST", "/tests", {
        auth: true,
        json: { title: `${FIXTURE_TITLE} Refused`, test_type: "mini_test" },
      }),
  },
  {
    module: "tests",
    name: "POST /tests anonymous 401",
    run: (s) =>
      req(s, "POST", "/tests", {
        json: { title: `${FIXTURE_TITLE} Refused`, test_type: "mini_test" },
      }),
  },
  {
    module: "tests",
    name: "POST /tests without test_type 422",
    run: (s) =>
      req(s, "POST", "/tests", {
        ...asTestsAdmin(s),
        json: { title: `${FIXTURE_TITLE} Refused` },
      }),
  },
  {
    module: "tests",
    name: "POST /tests with a bad test_type 422",
    run: (s) =>
      req(s, "POST", "/tests", {
        ...asTestsAdmin(s),
        json: { title: `${FIXTURE_TITLE} Refused`, test_type: "pop_quiz" },
      }),
  },
  // `get_db` commits in its teardown, *after* the response has been serialised, and this route
  // neither flushes nor refreshes — so the `updated_at` it reports is the one the row had
  // before the PATCH. Both servers report the stale value; the next read shows the new one.
  {
    module: "tests",
    name: "PATCH /tests/:id",
    run: (s) =>
      req(s, "PATCH", `/tests/${s.testsCreatedId}`, {
        ...asTestsAdmin(s),
        json: { title: `${FIXTURE_TITLE} Builder Renamed`, is_premium: true },
      }),
  },
  {
    module: "tests",
    name: "PATCH /tests/:id resending the same values (no UPDATE)",
    run: (s) =>
      req(s, "PATCH", `/tests/${s.testsCreatedId}`, {
        ...asTestsAdmin(s),
        json: { title: `${FIXTURE_TITLE} Builder Renamed`, is_premium: true },
      }),
  },
  {
    module: "tests",
    name: "PATCH /tests/:missing 404",
    run: (s) =>
      req(s, "PATCH", `/tests/${TESTS_MISSING}`, {
        ...asTestsAdmin(s),
        json: { title: "nope" },
      }),
  },
  {
    module: "tests",
    name: "PATCH /tests/:id as a student 403",
    run: (s) =>
      req(s, "PATCH", `/tests/${s.testsCreatedId}`, {
        auth: true,
        json: { title: "nope" },
      }),
  },
  {
    module: "tests",
    name: "DELETE /tests/:id as a student 403",
    run: (s) => req(s, "DELETE", `/tests/${s.testsCreatedId}`, { auth: true }),
  },

  // --- modules -----------------------------------------------------------------------------

  {
    module: "tests",
    // `module.test_id = test_id` runs after the model is built, so the body's own test_id —
    // pointing at a test that does not exist — is thrown away rather than obeyed.
    name: "POST /tests/:id/modules (body test_id ignored)",
    run: async (s) => {
      const c = await req(s, "POST", `/tests/${s.testsCreatedId}/modules`, {
        ...asTestsAdmin(s),
        json: {
          section: "math",
          module: "module_1",
          difficulty: "standard",
          time_limit_minutes: 35,
          order_index: 0,
          test_id: TESTS_MISSING,
        },
      });
      s.testsModuleId = (c.body as { id?: number }).id ?? null;
      return c;
    },
  },
  {
    module: "tests",
    // uq_test_module_section_difficulty, uncaught on both sides: the IntegrityError reaches the
    // handler of last resort and comes back as plain text, not as the JSON envelope.
    name: "POST /tests/:id/modules duplicate (section, module, difficulty) 500",
    run: (s) =>
      req(s, "POST", `/tests/${s.testsCreatedId}/modules`, {
        ...asTestsAdmin(s),
        json: {
          section: "math",
          module: "module_1",
          difficulty: "standard",
          time_limit_minutes: 35,
        },
      }),
  },
  {
    module: "tests",
    name: "POST /tests/:missing/modules 404",
    run: (s) =>
      req(s, "POST", `/tests/${TESTS_MISSING}/modules`, {
        ...asTestsAdmin(s),
        json: {
          section: "math",
          module: "module_1",
          difficulty: "standard",
          time_limit_minutes: 35,
        },
      }),
  },
  {
    module: "tests",
    name: "POST /tests/:id/modules (a second one, for DELETE)",
    run: async (s) => {
      const c = await req(s, "POST", `/tests/${s.testsCreatedId}/modules`, {
        ...asTestsAdmin(s),
        json: {
          section: "reading_writing",
          module: "module_1",
          difficulty: "standard",
          time_limit_minutes: 32,
          order_index: 1,
        },
      });
      s.testsSpareModuleId = (c.body as { id?: number }).id ?? null;
      return c;
    },
  },
  // Unlike the test PATCH above, this one commits and refreshes, so the timestamp it reports
  // is the new one.
  {
    module: "tests",
    name: "PATCH /tests/modules/:id",
    run: (s) =>
      req(s, "PATCH", `/tests/modules/${s.testsModuleId}`, {
        ...asTestsAdmin(s),
        json: { time_limit_minutes: 40, explanation_video_url: "https://example.com/v" },
      }),
  },
  {
    module: "tests",
    name: "PATCH /tests/modules/:id resending the same values (no UPDATE)",
    run: (s) =>
      req(s, "PATCH", `/tests/modules/${s.testsModuleId}`, {
        ...asTestsAdmin(s),
        json: { time_limit_minutes: 40, explanation_video_url: "https://example.com/v" },
      }),
  },
  {
    module: "tests",
    name: "PATCH /tests/modules/:missing 404",
    run: (s) =>
      req(s, "PATCH", `/tests/modules/${TESTS_MISSING}`, {
        ...asTestsAdmin(s),
        json: { time_limit_minutes: 40 },
      }),
  },
  {
    module: "tests",
    name: "PATCH /tests/modules/:id as a student 403",
    run: (s) =>
      req(s, "PATCH", `/tests/modules/${s.testsModuleId}`, {
        auth: true,
        json: { time_limit_minutes: 40 },
      }),
  },

  // --- questions ---------------------------------------------------------------------------

  {
    module: "tests",
    name: "POST /tests/modules/:id/questions (multiple choice)",
    run: async (s) => {
      const c = await req(s, "POST", `/tests/modules/${s.testsModuleId}/questions`, {
        ...asTestsAdmin(s),
        json: {
          question_number: 1,
          question_text: "If 2x + 5 = 13, what is x?",
          question_type: "multiple_choice",
          options: TESTS_OPTIONS,
          correct_answer: ["B"],
          explanation: "2x = 8",
          difficulty: "medium",
          domain: "algebra",
          skill_tags: ["linear-equations"],
        },
      });
      s.testsQuestionId = (c.body as { id?: number }).id ?? null;
      return c;
    },
  },
  {
    module: "tests",
    // A grid-in is exempt from the option rule, and its constraints are stored under the field
    // names and served under the aliases — `min_value` in, `min` out.
    name: "POST /tests/modules/:id/questions (grid-in with constraints)",
    run: (s) =>
      req(s, "POST", `/tests/modules/${s.testsModuleId}/questions`, {
        ...asTestsAdmin(s),
        json: {
          question_number: 2,
          question_text: "What is 7 × 6?",
          question_type: "student_produced_response",
          correct_answer: ["42"],
          answer_constraints: {
            min: 0,
            max: 100,
            allow_fraction: false,
            allow_decimal: false,
          },
        },
      }),
  },
  {
    module: "tests",
    // uq_module_question_number — the other uncaught IntegrityError, and the other plain text.
    name: "POST /tests/modules/:id/questions duplicate number 500",
    run: (s) =>
      req(s, "POST", `/tests/modules/${s.testsModuleId}/questions`, {
        ...asTestsAdmin(s),
        json: {
          question_number: 1,
          question_text: "A second question one",
          question_type: "multiple_choice",
          options: TESTS_OPTIONS,
          correct_answer: ["A"],
        },
      }),
  },
  {
    module: "tests",
    name: "POST /tests/modules/:id/questions with one option 400",
    run: (s) =>
      req(s, "POST", `/tests/modules/${s.testsModuleId}/questions`, {
        ...asTestsAdmin(s),
        json: {
          question_number: 3,
          question_text: "Only one way to answer this",
          question_type: "multiple_choice",
          options: [{ id: "A", text: "first" }],
          correct_answer: ["A"],
        },
      }),
  },
  {
    module: "tests",
    name: "POST /tests/modules/:id/questions with a blank stem 400",
    run: (s) =>
      req(s, "POST", `/tests/modules/${s.testsModuleId}/questions`, {
        ...asTestsAdmin(s),
        json: {
          question_number: 3,
          question_text: "   ",
          question_type: "multiple_choice",
          options: TESTS_OPTIONS,
          correct_answer: ["A"],
        },
      }),
  },
  {
    module: "tests",
    // An `<img>` is all the stem a question needs: the tag is stripped for the text check and
    // then the raw string is read once more, looking for exactly that.
    name: "POST /tests/modules/:id/questions with an image-only stem 201",
    run: (s) =>
      req(s, "POST", `/tests/modules/${s.testsModuleId}/questions`, {
        ...asTestsAdmin(s),
        json: {
          question_number: 3,
          question_text: "<p><img src=\"https://example.com/q.png\" /></p>",
          question_type: "multiple_choice",
          options: TESTS_OPTIONS,
          correct_answer: ["A"],
        },
      }),
  },
  {
    module: "tests",
    name: "POST /tests/modules/:missing/questions 404",
    run: (s) =>
      req(s, "POST", `/tests/modules/${TESTS_MISSING}/questions`, {
        ...asTestsAdmin(s),
        json: {
          question_number: 1,
          question_text: "Nowhere to put this",
          question_type: "multiple_choice",
          options: TESTS_OPTIONS,
          correct_answer: ["A"],
        },
      }),
  },
  {
    module: "tests",
    name: "GET /tests/modules/:id/questions",
    run: (s) =>
      req(s, "GET", `/tests/modules/${s.testsModuleId}/questions`, asTestsAdmin(s)),
  },
  {
    module: "tests",
    // No 404 on this one: an unknown module is an empty list.
    name: "GET /tests/modules/:missing/questions (empty list)",
    run: (s) =>
      req(s, "GET", `/tests/modules/${TESTS_MISSING}/questions`, asTestsAdmin(s)),
  },
  {
    module: "tests",
    name: "GET /tests/questions/:id",
    run: (s) =>
      req(s, "GET", `/tests/questions/${s.testsQuestionId}`, asTestsAdmin(s)),
  },
  {
    module: "tests",
    name: "GET /tests/questions/:missing 404",
    run: (s) =>
      req(s, "GET", `/tests/questions/${TESTS_MISSING}`, asTestsAdmin(s)),
  },
  {
    module: "tests",
    name: "PATCH /tests/questions/:id",
    run: (s) =>
      req(s, "PATCH", `/tests/questions/${s.testsQuestionId}`, {
        ...asTestsAdmin(s),
        json: { explanation: "2x = 8, so x = 4", difficulty: "hard" },
      }),
  },
  {
    module: "tests",
    // The options come back from the server with their keys in the order Postgres stored them,
    // which is not the order they were sent in. Handing that array straight back has to count
    // as "unchanged" — `==` on two dicts ignores key order, and so must the port.
    name: "PATCH /tests/questions/:id resending its own options (no UPDATE)",
    run: async (s) => {
      const read = await req(s, "GET", `/tests/questions/${s.testsQuestionId}`, asTestsAdmin(s));
      const options = (read.body as { options?: unknown }).options ?? null;
      return req(s, "PATCH", `/tests/questions/${s.testsQuestionId}`, {
        ...asTestsAdmin(s),
        json: { options },
      });
    },
  },
  {
    module: "tests",
    // The gate reads the question the PATCH would leave behind: this one has no image, so
    // clearing its text would leave a student staring at nothing.
    name: "PATCH /tests/questions/:id clearing the text 400",
    run: (s) =>
      req(s, "PATCH", `/tests/questions/${s.testsQuestionId}`, {
        ...asTestsAdmin(s),
        json: { question_text: "" },
      }),
  },
  {
    module: "tests",
    name: "PATCH /tests/questions/:id options null 400",
    run: (s) =>
      req(s, "PATCH", `/tests/questions/${s.testsQuestionId}`, {
        ...asTestsAdmin(s),
        json: { options: null },
      }),
  },
  {
    module: "tests",
    name: "PATCH /tests/questions/:missing 404",
    run: (s) =>
      req(s, "PATCH", `/tests/questions/${TESTS_MISSING}`, {
        ...asTestsAdmin(s),
        json: { explanation: "nope" },
      }),
  },

  // --- the Test Builder's read, and the publish gate -----------------------------------------

  {
    module: "tests",
    // Handed the bare ORM object, so module_count, total_questions, is_accessible and each
    // module's question_count all stay at the schema's own defaults rather than being counted.
    name: "GET /tests/admin/:id (the builder read)",
    run: (s) =>
      req(s, "GET", `/tests/admin/${s.testsCreatedId}`, asTestsAdmin(s)),
    project: onlyTestsBuilderRead,
  },
  {
    module: "tests",
    name: "GET /tests/admin/:missing 404",
    run: (s) => req(s, "GET", `/tests/admin/${TESTS_MISSING}`, asTestsAdmin(s)),
  },
  {
    module: "tests",
    name: "GET /tests/admin/:id as a student 403",
    run: (s) => req(s, "GET", `/tests/admin/${s.testsCreatedId}`, { auth: true }),
  },
  {
    module: "tests",
    // The blank question is written straight to the database, because the gate above refuses
    // to create one — which is the whole point: rows like this predate the gate.
    name: "PATCH /tests/:id publishing over a blank question 400",
    run: async (s) => {
      await seedBlankQuestion(s);
      return req(s, "PATCH", `/tests/${s.testsCreatedId}`, {
        ...asTestsAdmin(s),
        json: { is_published: true },
      });
    },
  },
  {
    module: "tests",
    // `in_mock_course` is the second way to go live, and it is checked the same way.
    name: "PATCH /tests/:id in_mock_course over a blank question 400",
    run: (s) =>
      req(s, "PATCH", `/tests/${s.testsCreatedId}`, {
        ...asTestsAdmin(s),
        json: { in_mock_course: true },
      }),
  },
  {
    module: "tests",
    // An explicit false is not "going live", so the gate never runs and the blank stays.
    name: "PATCH /tests/:id is_published false skips the gate",
    run: (s) =>
      req(s, "PATCH", `/tests/${s.testsCreatedId}`, {
        ...asTestsAdmin(s),
        json: { is_published: false },
      }),
  },
  {
    module: "tests",
    name: "DELETE /tests/questions/:blank 204",
    run: (s) =>
      req(s, "DELETE", `/tests/questions/${s.testsBlankId}`, asTestsAdmin(s)),
  },
  {
    module: "tests",
    name: "DELETE /tests/questions/:blank again 404",
    run: (s) =>
      req(s, "DELETE", `/tests/questions/${s.testsBlankId}`, asTestsAdmin(s)),
  },
  {
    module: "tests",
    name: "PATCH /tests/:id publishing a clean test 200",
    run: (s) =>
      req(s, "PATCH", `/tests/${s.testsCreatedId}`, {
        ...asTestsAdmin(s),
        json: { is_published: true },
      }),
  },

  // --- mock codes ---------------------------------------------------------------------------

  {
    module: "tests",
    // A fresh eight-character code every time, so the two sides can never agree on the string
    // itself; that it is eight characters, that the status is "active" and that the row is now
    // a mock are the contract.
    name: "POST /tests/:id/generate-code",
    run: (s) =>
      req(s, "POST", `/tests/${s.testsCreatedId}/generate-code`, asTestsAdmin(s)),
  },
  {
    module: "tests",
    name: "POST /tests/:missing/generate-code 404",
    run: (s) =>
      req(s, "POST", `/tests/${TESTS_MISSING}/generate-code`, asTestsAdmin(s)),
  },
  {
    module: "tests",
    // The membership check runs before the SELECT, so a bad status on a test that does not
    // exist is a 400 about the status, not a 404 about the test.
    name: "PATCH /tests/:missing/mock-status with a bad status 400",
    run: (s) =>
      req(s, "PATCH", `/tests/${TESTS_MISSING}/mock-status`, {
        ...asTestsAdmin(s),
        json: { status: "retired" },
      }),
  },
  {
    module: "tests",
    name: "PATCH /tests/:missing/mock-status with a good status 404",
    run: (s) =>
      req(s, "PATCH", `/tests/${TESTS_MISSING}/mock-status`, {
        ...asTestsAdmin(s),
        json: { status: "active" },
      }),
  },
  {
    module: "tests",
    // The echo reads `mock_code` off the instance that was loaded, which this route never
    // touches — so it is the code generate-code minted two steps ago.
    name: "PATCH /tests/:id/mock-status",
    run: (s) =>
      req(s, "PATCH", `/tests/${s.testsCreatedId}/mock-status`, {
        ...asTestsAdmin(s),
        json: { status: "expired" },
      }),
  },
  {
    module: "tests",
    name: "PATCH /tests/:id/mock-status without a status 422",
    run: (s) =>
      req(s, "PATCH", `/tests/${s.testsCreatedId}/mock-status`, {
        ...asTestsAdmin(s),
        json: {},
      }),
  },

  // --- the hero test --------------------------------------------------------------------------

  {
    module: "tests",
    name: "PATCH /tests/:unpublished/set-hero 400",
    run: (s) =>
      req(s, "PATCH", `/tests/${catalogue!.draftId}/set-hero`, asTestsAdmin(s)),
  },
  {
    module: "tests",
    // Every other hero flag is cleared first, so the second side's call also un-features the
    // first side's test — which is exactly what the route promises: only one hero.
    name: "PATCH /tests/:id/set-hero",
    run: (s) =>
      req(s, "PATCH", `/tests/${s.testsCreatedId}/set-hero`, asTestsAdmin(s)),
  },
  {
    module: "tests",
    // No title in this response, and no publish check — just the flag off, and safe to repeat.
    name: "DELETE /tests/:id/set-hero",
    run: (s) =>
      req(s, "DELETE", `/tests/${s.testsCreatedId}/set-hero`, asTestsAdmin(s)),
  },
  {
    module: "tests",
    name: "DELETE /tests/:id/set-hero again",
    run: (s) =>
      req(s, "DELETE", `/tests/${s.testsCreatedId}/set-hero`, asTestsAdmin(s)),
  },
  {
    module: "tests",
    name: "PATCH /tests/:missing/set-hero 404",
    run: (s) =>
      req(s, "PATCH", `/tests/${TESTS_MISSING}/set-hero`, asTestsAdmin(s)),
  },
  {
    module: "tests",
    name: "DELETE /tests/:missing/set-hero 404",
    run: (s) =>
      req(s, "DELETE", `/tests/${TESTS_MISSING}/set-hero`, asTestsAdmin(s)),
  },

  // --- the admin catalogue and the content audit ----------------------------------------------

  {
    module: "tests",
    // The default page is twenty rows; this run's tests are the newest, so they are on it —
    // and `total` is a whole-table count that both sides read from the same database.
    name: "GET /tests/admin/all",
    run: (s) => req(s, "GET", "/tests/admin/all", asTestsAdmin(s)),
    project: onlyTestsFixture,
  },
  {
    module: "tests",
    name: "GET /tests/admin/all?page_size=100",
    run: (s) => req(s, "GET", "/tests/admin/all?page_size=100", asTestsAdmin(s)),
    project: onlyTestsFixture,
  },
  {
    module: "tests",
    name: "GET /tests/admin/all?is_published=false&page_size=100",
    run: (s) =>
      req(s, "GET", "/tests/admin/all?is_published=false&page_size=100", asTestsAdmin(s)),
    project: onlyTestsFixture,
  },
  {
    module: "tests",
    name: "GET /tests/admin/all?test_type=mini_test&page_size=100",
    run: (s) =>
      req(s, "GET", "/tests/admin/all?test_type=mini_test&page_size=100", asTestsAdmin(s)),
    project: onlyTestsFixture,
  },
  {
    module: "tests",
    name: "GET /tests/admin/all?is_published= 422",
    run: (s) => req(s, "GET", "/tests/admin/all?is_published=", asTestsAdmin(s)),
  },
  {
    module: "tests",
    name: "GET /tests/admin/all?page_size=501 422",
    run: (s) => req(s, "GET", "/tests/admin/all?page_size=501", asTestsAdmin(s)),
  },
  {
    module: "tests",
    name: "GET /tests/admin/all as a student 403",
    run: (s) => req(s, "GET", "/tests/admin/all", { auth: true }),
  },
  {
    module: "tests",
    name: "GET /tests/admin/content-audit/blank-questions",
    run: (s) =>
      req(s, "GET", "/tests/admin/content-audit/blank-questions", asTestsAdmin(s)),
    project: onlyTestsAudit,
  },
  {
    module: "tests",
    name: "GET /tests/admin/content-audit/blank-questions as a student 403",
    run: (s) =>
      req(s, "GET", "/tests/admin/content-audit/blank-questions", { auth: true }),
  },

  // --- the results dashboard ------------------------------------------------------------------

  {
    module: "tests",
    name: "GET /tests/results/list",
    run: (s) => req(s, "GET", "/tests/results/list", asTestsAdmin(s)),
    project: onlyTestsResults,
  },
  {
    module: "tests",
    name: "GET /tests/results/list?mock_only=true",
    run: (s) =>
      req(s, "GET", "/tests/results/list?mock_only=true", asTestsAdmin(s)),
    project: onlyTestsResults,
  },
  {
    module: "tests",
    name: "GET /tests/results/list?mock_only=maybe 422",
    run: (s) =>
      req(s, "GET", "/tests/results/list?mock_only=maybe", asTestsAdmin(s)),
  },
  {
    module: "tests",
    name: "GET /tests/results/list as a student 403",
    run: (s) => req(s, "GET", "/tests/results/list", { auth: true }),
  },
  {
    module: "tests",
    // The CSV is hand-built: nothing is ever quoted, and the comma in this run's test title is
    // replaced with a space rather than escaped.
    name: "GET /tests/results/export",
    run: (s) =>
      req(s, "GET", "/tests/results/export", { ...asTestsAdmin(s), text: true }),
    project: onlyTestsCsv,
  },
  {
    module: "tests",
    name: "GET /tests/results/export?mock_only=true",
    run: (s) =>
      req(s, "GET", "/tests/results/export?mock_only=true", {
        ...asTestsAdmin(s),
        text: true,
      }),
    project: onlyTestsCsv,
  },
  {
    module: "tests",
    name: "GET /tests/results/export as a student 403",
    run: (s) => req(s, "GET", "/tests/results/export", { auth: true }),
  },

  // --- tearing the test down again ------------------------------------------------------------

  {
    module: "tests",
    name: "DELETE /tests/modules/:spare 204",
    run: (s) =>
      req(s, "DELETE", `/tests/modules/${s.testsSpareModuleId}`, asTestsAdmin(s)),
  },
  {
    module: "tests",
    name: "DELETE /tests/modules/:spare again 404",
    run: (s) =>
      req(s, "DELETE", `/tests/modules/${s.testsSpareModuleId}`, asTestsAdmin(s)),
  },
  {
    module: "tests",
    name: "DELETE /tests/:id 204",
    run: (s) => req(s, "DELETE", `/tests/${s.testsCreatedId}`, asTestsAdmin(s)),
  },
  {
    module: "tests",
    // The modules and the questions went with it, through the foreign keys.
    name: "GET /tests/admin/:id after the delete 404",
    run: (s) =>
      req(s, "GET", `/tests/admin/${s.testsCreatedId}`, asTestsAdmin(s)),
  },
  {
    module: "tests",
    name: "GET /tests/modules/:id/questions after the delete (empty list)",
    run: (s) =>
      req(s, "GET", `/tests/modules/${s.testsModuleId}/questions`, asTestsAdmin(s)),
  },
  {
    module: "tests",
    name: "DELETE /tests/:missing 404",
    run: (s) => req(s, "DELETE", `/tests/${TESTS_MISSING}`, asTestsAdmin(s)),
  },

  {
    module: "static",
    name: "GET /r/does-not-exist 404",
    run: (s) => req(s, "GET", "/r/does-not-exist", { root: true }),
  },
  {
    module: "static",
    name: "GET /static/nope 404",
    run: (s) => req(s, "GET", "/static/nope.png", { root: true }),
  },
  {
    module: "static",
    name: "GET /api/v1/nothing",
    run: (s) => req(s, "GET", "/nothing"),
  },
  {
    module: "static",
    name: "OPTIONS preflight (CORS)",
    run: (s) => req(s, "OPTIONS", "/auth/login", { preflight: true }),
  },
  {
    module: "static",
    name: "OPTIONS without Origin 405",
    run: (s) => req(s, "OPTIONS", "/auth/login"),
  },
  {
    module: "static",
    name: "GET on a POST route 405",
    run: (s) => req(s, "GET", "/auth/login"),
  },
  // With a build present both servers register a GET catch-all, so a POST to a non-API path is
  // a 405; with no build it is a 404. Which of the two is correct depends on the deploy, not
  // on the port, so this only runs when both sides are in the same state.
  {
    module: "static",
    name: "POST /whatever (404 or 405)",
    run: (s) => req(s, "POST", "/whatever", { root: true, json: {} }),
    needsSameSpa: true,
  },
  // -------------------------------------------------------------------------------------------
  // passages — every route is admin-only
  // -------------------------------------------------------------------------------------------
  {
    module: "passages",
    name: "admin + login (setup)",
    run: async (s) => {
      // Registering first lets --module passages stand on its own; a duplicate is a 400 and is
      // not compared, only the login below is.
      await req(s, "POST", "/auth/register", { json: registerPayload(s) });
      await sql`UPDATE users SET role = 'ADMIN' WHERE email = ${s.email}`;
      const c = await req(s, "POST", "/auth/login", {
        json: { email: s.email, password: s.password },
      });
      if (c.status !== 200)
        throw new Error(`setup login failed with ${c.status}`);
      s.access = (c.body as { access_token: string }).access_token;
      return c;
    },
  },
  {
    module: "passages",
    name: "GET /passages?search=<marker> (newest first)",
    run: (s) =>
      req(
        s,
        "GET",
        `/passages?search=${passageFixture!.marker}&page_size=100`,
        { auth: true },
      ),
  },
  {
    module: "passages",
    name: "GET /passages?search=<needle> (content + author columns)",
    run: (s) =>
      req(
        s,
        "GET",
        `/passages?search=${passageFixture!.needle}&page_size=100`,
        { auth: true },
      ),
  },
  {
    module: "passages",
    name: "GET /passages?search=UPPER (ilike is case-insensitive)",
    run: (s) =>
      req(
        s,
        "GET",
        `/passages?search=${passageFixture!.marker.toUpperCase()}`,
        { auth: true },
      ),
  },
  {
    module: "passages",
    name: "GET /passages page 2 of 3, page_size 1",
    run: (s) =>
      req(
        s,
        "GET",
        `/passages?search=${passageFixture!.marker}&page=2&page_size=1`,
        { auth: true },
      ),
  },
  {
    module: "passages",
    name: "GET /passages page past the end",
    run: (s) =>
      req(
        s,
        "GET",
        `/passages?search=${passageFixture!.marker}&page=9&page_size=1`,
        { auth: true },
      ),
  },
  {
    module: "passages",
    name: "GET /passages?page=0 422",
    run: (s) => req(s, "GET", "/passages?page=0", { auth: true }),
  },
  {
    module: "passages",
    name: "GET /passages?page_size=101 422",
    run: (s) => req(s, "GET", "/passages?page_size=101", { auth: true }),
  },
  {
    module: "passages",
    name: "GET /passages?page=one 422",
    run: (s) => req(s, "GET", "/passages?page=one", { auth: true }),
  },
  {
    module: "passages",
    name: "GET /passages anonymous 401",
    run: (s) => req(s, "GET", "/passages"),
  },
  {
    module: "passages",
    name: "GET /passages/:id (figures, tags, timestamps)",
    run: (s) =>
      req(s, "GET", `/passages/${passageFixture!.alphaId}`, { auth: true }),
  },
  {
    module: "passages",
    name: "GET /passages/999999999 404",
    run: (s) => req(s, "GET", "/passages/999999999", { auth: true }),
  },
  {
    module: "passages",
    name: "GET /passages/abc 422",
    run: (s) => req(s, "GET", "/passages/abc", { auth: true }),
  },
  {
    module: "passages",
    name: "POST /passages 201",
    run: async (s) => {
      const c = await req(s, "POST", "/passages", {
        auth: true,
        json: {
          title: `Created ${passageFixture!.marker}`,
          content: `  one\ttwo\n\nthree ${passageFixture!.marker}  `,
          genre: "science",
        },
      });
      if (c.status === 201) s.passageId = (c.body as { id: number }).id;
      return c;
    },
  },
  {
    module: "passages",
    name: "POST /passages ignores a client word_count",
    run: (s) =>
      req(s, "POST", "/passages", {
        auth: true,
        json: {
          content: `counted ${passageFixture!.marker}`,
          word_count: 9999,
        },
      }),
  },
  {
    module: "passages",
    name: "POST /passages no content 422",
    run: (s) =>
      req(s, "POST", "/passages", { auth: true, json: { title: "x" } }),
  },
  {
    module: "passages",
    name: "POST /passages null content 422",
    run: (s) =>
      req(s, "POST", "/passages", { auth: true, json: { content: null } }),
  },
  {
    module: "passages",
    name: "POST /passages figure without url 422",
    run: (s) =>
      req(s, "POST", "/passages", {
        auth: true,
        json: {
          content: `figured ${passageFixture!.marker}`,
          figures: [{ alt: "no url" }],
        },
      }),
  },
  {
    module: "passages",
    name: "POST /passages with figures",
    deviation:
      "FastAPI hands SQLAlchemy a list of PassageFigure models for a JSON column and 500s; the port stores them and answers 201.",
    run: (s) =>
      req(s, "POST", "/passages", {
        auth: true,
        json: {
          content: `figured ${passageFixture!.marker}`,
          figures: [{ url: "https://example.com/f.png" }],
        },
      }),
  },
  {
    module: "passages",
    name: "PATCH /passages/:id title only",
    run: (s) =>
      req(s, "PATCH", `/passages/${s.passageId}`, {
        auth: true,
        json: { title: `Renamed ${passageFixture!.marker}` },
      }),
  },
  {
    module: "passages",
    name: "PATCH /passages/:id source null",
    run: (s) =>
      req(s, "PATCH", `/passages/${s.passageId}`, {
        auth: true,
        json: { source: null },
      }),
  },
  {
    module: "passages",
    name: "PATCH /passages/:id new content recounts",
    run: (s) =>
      req(s, "PATCH", `/passages/${s.passageId}`, {
        auth: true,
        json: { content: `one two three four ${passageFixture!.marker}` },
      }),
  },
  {
    module: "passages",
    name: "PATCH /passages/:id empty content keeps word_count",
    run: (s) =>
      req(s, "PATCH", `/passages/${s.passageId}`, {
        auth: true,
        json: { content: "" },
      }),
  },
  {
    module: "passages",
    name: "PATCH /passages/:id figures then null",
    run: async (s) => {
      await req(s, "PATCH", `/passages/${s.passageId}`, {
        auth: true,
        json: { figures: [{ url: "x.png", caption: "C" }] },
      });
      return req(s, "PATCH", `/passages/${s.passageId}`, {
        auth: true,
        json: { figures: null },
      });
    },
  },
  {
    module: "passages",
    name: "PATCH /passages/:id word_count is not a field",
    run: (s) =>
      req(s, "PATCH", `/passages/${s.passageId}`, {
        auth: true,
        json: { word_count: 42 },
      }),
  },
  {
    module: "passages",
    name: "PATCH /passages/999999999 404",
    run: (s) =>
      req(s, "PATCH", "/passages/999999999", {
        auth: true,
        json: { title: "x" },
      }),
  },
  {
    module: "passages",
    // Both sides crash on the NOT NULL constraint, and both answer the way Starlette's
    // ServerErrorMiddleware does: plain text, no JSON envelope.
    name: "PATCH /passages/:id content null 500",
    run: (s) =>
      req(s, "PATCH", `/passages/${s.passageId}`, {
        auth: true,
        json: { content: null },
      }),
  },
  {
    module: "passages",
    name: "DELETE /passages/:id 204",
    run: (s) => req(s, "DELETE", `/passages/${s.passageId}`, { auth: true }),
  },
  {
    module: "passages",
    name: "DELETE /passages/:id again 404",
    run: (s) => req(s, "DELETE", `/passages/${s.passageId}`, { auth: true }),
  },
  {
    module: "passages",
    name: "GET deleted passage 404",
    run: (s) => req(s, "GET", `/passages/${s.passageId}`, { auth: true }),
  },
  // -------------------------------------------------------------------------------------------
  // questions — the bank. Every read is scoped to a fixture both sides share, so the ids are the
  // same on both; the two unscoped reads (`test_id=0`, `/stats`) come before the first import,
  // because one side's import would otherwise move the other side's totals. Writes go to a
  // per-side module and are read back with the ids stripped.
  // -------------------------------------------------------------------------------------------
  {
    module: "questions",
    name: "admin + login (setup)",
    run: async (s) => {
      await req(s, "POST", "/auth/register", { json: registerPayload(s) });
      await sql`UPDATE users SET role = 'ADMIN' WHERE email = ${s.email}`;
      const c = await req(s, "POST", "/auth/login", {
        json: { email: s.email, password: s.password },
      });
      if (c.status !== 200)
        throw new Error(`setup login failed with ${c.status}`);
      s.access = (c.body as { access_token: string }).access_token;
      return c;
    },
  },
  {
    module: "questions",
    name: "GET /questions anonymous 401",
    run: (s) => req(s, "GET", "/questions"),
  },
  {
    module: "questions",
    name: "GET /questions?test_id=0 (falsy, so it filters nothing)",
    run: (s) =>
      req(s, "GET", "/questions?test_id=0&page_size=3", { auth: true }),
  },
  {
    module: "questions",
    name: "GET /questions/stats",
    run: (s) => req(s, "GET", "/questions/stats", { auth: true }),
  },
  {
    module: "questions",
    name: "GET /questions?test_id=<fixture> page 1",
    run: (s) =>
      req(s, "GET", `/questions?test_id=${fixture!.testId}&page_size=5`, {
        auth: true,
      }),
  },
  {
    module: "questions",
    name: "GET /questions?test_id=<fixture> page 2",
    run: (s) =>
      req(
        s,
        "GET",
        `/questions?test_id=${fixture!.testId}&page=2&page_size=5`,
        { auth: true },
      ),
  },
  {
    module: "questions",
    name: "GET /questions page past the end",
    run: (s) =>
      req(
        s,
        "GET",
        `/questions?test_id=${fixture!.testId}&page=99&page_size=5`,
        { auth: true },
      ),
  },
  {
    module: "questions",
    name: "GET /questions?page=0 422",
    run: (s) => req(s, "GET", "/questions?page=0", { auth: true }),
  },
  {
    module: "questions",
    name: "GET /questions?page_size=0 422",
    run: (s) => req(s, "GET", "/questions?page_size=0", { auth: true }),
  },
  {
    module: "questions",
    name: "GET /questions?page_size=101 422",
    run: (s) => req(s, "GET", "/questions?page_size=101", { auth: true }),
  },
  {
    module: "questions",
    name: "GET /questions?test_id=abc 422",
    run: (s) => req(s, "GET", "/questions?test_id=abc", { auth: true }),
  },
  {
    module: "questions",
    name: "GET /questions?domain=algebra (api spelling)",
    run: (s) =>
      req(
        s,
        "GET",
        `/questions?test_id=${fixture!.testId}&domain=algebra&page_size=2`,
        { auth: true },
      ),
  },
  {
    module: "questions",
    name: "GET /questions?domain=ALGEBRA (database label)",
    run: (s) =>
      req(
        s,
        "GET",
        `/questions?test_id=${fixture!.testId}&domain=ALGEBRA&page_size=2`,
        { auth: true },
      ),
  },
  {
    module: "questions",
    name: "GET /questions?section=math&difficulty=medium",
    run: (s) =>
      req(
        s,
        "GET",
        `/questions?test_id=${fixture!.testId}&section=math&difficulty=medium&page_size=2`,
        { auth: true },
      ),
  },
  {
    module: "questions",
    name: "GET /questions?section=READING_WRITING&question_type=multiple_choice",
    run: (s) =>
      req(
        s,
        "GET",
        `/questions?test_id=${fixture!.testId}&section=READING_WRITING&question_type=multiple_choice&page_size=2`,
        {
          auth: true,
        },
      ),
  },
  // The four filters below are plain `str` parameters that the route feeds straight into the
  // enum, so an unknown value raises inside the handler and Starlette answers with plain text.
  // The port reproduces that deliberately; see the deviations register.
  {
    module: "questions",
    name: "GET /questions?domain=nonsense 500",
    run: (s) => req(s, "GET", "/questions?domain=nonsense", { auth: true }),
  },
  {
    module: "questions",
    name: "GET /questions?section=history 500",
    run: (s) => req(s, "GET", "/questions?section=history", { auth: true }),
  },
  {
    module: "questions",
    name: "GET /questions?difficulty=impossible 500",
    run: (s) =>
      req(s, "GET", "/questions?difficulty=impossible", { auth: true }),
  },
  {
    module: "questions",
    name: "GET /questions?question_type=essay 500",
    run: (s) => req(s, "GET", "/questions?question_type=essay", { auth: true }),
  },
  {
    module: "questions",
    name: "GET /questions?search=#<id> (lookup by id)",
    run: (s) => {
      const id = fixture!.questions.get(fixture!.id.get("rw-m1")!)![0]!;
      return req(s, "GET", `/questions?search=%23${id}`, { auth: true });
    },
  },
  {
    module: "questions",
    name: "GET /questions?search=#notanumber (falls through to the text search)",
    run: (s) =>
      req(s, "GET", "/questions?search=%23notanumber&page_size=2", {
        auth: true,
      }),
  },
  {
    module: "questions",
    name: "GET /questions?search=<needle> lower case",
    run: (s) =>
      req(
        s,
        "GET",
        `/questions?search=${questionBank!.hiddenNeedle}&page_size=5`,
        { auth: true },
      ),
  },
  {
    module: "questions",
    name: "GET /questions?search=<NEEDLE> upper case (ilike)",
    run: (s) =>
      req(
        s,
        "GET",
        `/questions?search=${questionBank!.hiddenNeedle.toUpperCase()}&page_size=5`,
        { auth: true },
      ),
  },
  {
    module: "questions",
    name: "GET /questions?test_id=<unpublished> as an admin",
    run: (s) =>
      req(s, "GET", `/questions?test_id=${questionBank!.hiddenTestId}`, {
        auth: true,
      }),
  },
  {
    module: "questions",
    name: "GET /questions?test_id=<unpublished> as a student (hidden)",
    run: async (s) => {
      // The role is read from the database on every request, not from the token, so demoting
      // this side's own user is enough — and it is put back before the step returns.
      await sql`UPDATE users SET role = 'STUDENT' WHERE email = ${s.email}`;
      try {
        return await req(
          s,
          "GET",
          `/questions?test_id=${questionBank!.hiddenTestId}`,
          { auth: true },
        );
      } finally {
        await sql`UPDATE users SET role = 'ADMIN' WHERE email = ${s.email}`;
      }
    },
  },
  {
    module: "questions",
    name: "GET /questions?course_import_only=true",
    run: (s) =>
      req(
        s,
        "GET",
        `/questions?test_id=${fixture!.testId}&course_import_only=true&page_size=2`,
        { auth: true },
      ),
  },
  {
    module: "questions",
    name: "GET /questions?course_import_only=false",
    run: (s) =>
      req(
        s,
        "GET",
        `/questions?test_id=${fixture!.testId}&course_import_only=false&page_size=2`,
        { auth: true },
      ),
  },
  {
    module: "questions",
    name: "GET /questions?course_import_only=maybe 422",
    run: (s) =>
      req(s, "GET", "/questions?course_import_only=maybe", { auth: true }),
  },
  {
    module: "questions",
    name: "GET /questions?source=official",
    run: (s) =>
      req(
        s,
        "GET",
        `/questions?test_id=${fixture!.testId}&source=official&page_size=2`,
        { auth: true },
      ),
  },
  {
    module: "questions",
    name: "GET /questions?source=platform",
    run: (s) =>
      req(
        s,
        "GET",
        `/questions?test_id=${fixture!.testId}&source=platform&page_size=2`,
        { auth: true },
      ),
  },
  {
    module: "questions",
    name: "GET /questions?source=weird (an unknown source filters nothing)",
    run: (s) =>
      req(
        s,
        "GET",
        `/questions?test_id=${fixture!.testId}&source=weird&page_size=2`,
        { auth: true },
      ),
  },
  {
    module: "questions",
    name: "GET /questions/export?search=<needle>",
    run: (s) =>
      req(
        s,
        "GET",
        `/questions/export?limit=5&search=${questionBank!.hiddenNeedle}`,
        { auth: true },
      ),
  },
  {
    module: "questions",
    name: "GET /questions/export (the passage is left-joined)",
    run: (s) =>
      req(s, "GET", "/questions/export?limit=10&search=perspective", {
        auth: true,
      }),
  },
  {
    module: "questions",
    name: "GET /questions/export?limit=0 422",
    run: (s) => req(s, "GET", "/questions/export?limit=0", { auth: true }),
  },
  {
    module: "questions",
    name: "GET /questions/export?limit=501 422",
    run: (s) => req(s, "GET", "/questions/export?limit=501", { auth: true }),
  },
  {
    module: "questions",
    name: "GET /questions/export?section=history 500",
    run: (s) =>
      req(s, "GET", "/questions/export?limit=1&section=history", {
        auth: true,
      }),
  },
  {
    module: "questions",
    name: "POST /questions/bulk unknown module 404",
    run: (s) =>
      req(s, "POST", "/questions/bulk", {
        auth: true,
        json: { module_id: 999999999, questions: [] },
      }),
  },
  {
    module: "questions",
    name: "POST /questions/bulk empty list",
    run: (s) =>
      req(s, "POST", "/questions/bulk", {
        auth: true,
        json: { module_id: questionBank!.moduleId[s.name], questions: [] },
      }),
  },
  {
    module: "questions",
    name: "POST /questions/bulk two good and one blank (the skip leaves a hole)",
    run: (s) =>
      req(s, "POST", "/questions/bulk", {
        auth: true,
        json: {
          module_id: questionBank!.moduleId[s.name],
          questions: [
            bulkQuestion("one"),
            bulkQuestion("two", { question_text: "" }),
            bulkQuestion("three"),
          ],
        },
      }),
  },
  {
    module: "questions",
    name: "POST /questions/bulk image-only stem, grid-in, too few options",
    run: (s) =>
      req(s, "POST", "/questions/bulk", {
        auth: true,
        json: {
          module_id: questionBank!.moduleId[s.name],
          questions: [
            bulkQuestion("image", {
              question_text: "",
              question_image_url: "https://example.com/q.png",
            }),
            {
              question_text: `grid ${STAMP}`,
              question_type: "student_produced_response",
              correct_answer: ["7"],
              difficulty: "easy",
            },
            bulkQuestion("lonely", {
              options: [{ id: "A", text: "only one" }],
            }),
          ],
        },
      }),
  },
  {
    module: "questions",
    name: "POST /questions/bulk an option whose text is a number",
    run: (s) =>
      req(s, "POST", "/questions/bulk", {
        auth: true,
        json: {
          module_id: questionBank!.moduleId[s.name],
          questions: [
            bulkQuestion("numeric", {
              options: [
                { id: "A", text: 5 },
                { id: "B", text: 6 },
              ],
            }),
            bulkQuestion("survivor"),
          ],
        },
      }),
  },
  {
    module: "questions",
    name: "POST /questions/bulk no difficulty (falls back to MEDIUM)",
    run: (s) =>
      req(s, "POST", "/questions/bulk", {
        auth: true,
        json: {
          module_id: questionBank!.moduleId[s.name],
          questions: [
            {
              question_text: `nodiff ${STAMP}`,
              question_type: "multiple_choice",
              correct_answer: ["A"],
              options: [
                { id: "A", text: "a" },
                { id: "B", text: "b" },
              ],
            },
          ],
        },
      }),
  },
  {
    module: "questions",
    name: "POST /questions/bulk unknown question_type 422",
    run: (s) =>
      req(s, "POST", "/questions/bulk", {
        auth: true,
        json: {
          module_id: questionBank!.moduleId[s.name],
          questions: [bulkQuestion("essay", { question_type: "essay" })],
        },
      }),
  },
  {
    module: "questions",
    name: "POST /questions/bulk correct_answer not a list 422",
    run: (s) =>
      req(s, "POST", "/questions/bulk", {
        auth: true,
        json: {
          module_id: questionBank!.moduleId[s.name],
          questions: [bulkQuestion("answer", { correct_answer: "A" })],
        },
      }),
  },
  {
    module: "questions",
    name: "POST /questions/bulk options not a list 422",
    run: (s) =>
      req(s, "POST", "/questions/bulk", {
        auth: true,
        json: {
          module_id: questionBank!.moduleId[s.name],
          questions: [bulkQuestion("opts", { options: { A: "a" } })],
        },
      }),
  },
  {
    module: "questions",
    name: "POST /questions/bulk module_id as a string 422",
    run: (s) =>
      req(s, "POST", "/questions/bulk", {
        auth: true,
        json: { module_id: "abc", questions: [] },
      }),
  },
  {
    module: "questions",
    name: "POST /questions/bulk as a student 403",
    run: async (s) => {
      await sql`UPDATE users SET role = 'STUDENT' WHERE email = ${s.email}`;
      try {
        return await req(s, "POST", "/questions/bulk", {
          auth: true,
          json: { module_id: questionBank!.moduleId[s.name], questions: [] },
        });
      } finally {
        await sql`UPDATE users SET role = 'ADMIN' WHERE email = ${s.email}`;
      }
    },
  },
  {
    module: "questions",
    name: "GET /questions?test_id=<own import target> (the rows that landed)",
    project: withoutIds,
    run: (s) =>
      req(
        s,
        "GET",
        `/questions?test_id=${questionBank!.testId[s.name]}&page_size=50`,
        { auth: true },
      ),
  },

  // -------------------------------------------------------------------------------------------
  // drills — practice mode. Every /create here pins its pool with the fixture's private tag,
  // so the random draw has exactly the requested number of interchangeable questions to
  // choose from and the two servers cannot disagree by luck. /daily is the one route whose
  // draw is genuinely unconstrained, so only its shape is compared.
  // -------------------------------------------------------------------------------------------
  {
    module: "drills",
    name: "student + login (setup)",
    run: async (s) => {
      // Registering first lets --module drills stand on its own; a duplicate is a 400 and is
      // not compared. The users and questions modules leave the account an admin, so hand the
      // role back — not because drills check it, but so the run does not depend on what ran
      // before it.
      await req(s, "POST", "/auth/register", { json: registerPayload(s) });
      await sql`UPDATE users SET role = 'STUDENT' WHERE email = ${s.email}`;
      const c = await req(s, "POST", "/auth/login", {
        json: { email: s.email, password: s.password },
      });
      if (c.status !== 200)
        throw new Error(`setup login failed with ${c.status}`);
      s.access = (c.body as { access_token: string }).access_token;
      return c;
    },
  },
  {
    module: "drills",
    name: "GET /drills/domains",
    run: (s) => req(s, "GET", "/drills/domains", { auth: true }),
  },
  {
    module: "drills",
    name: "GET /drills/domains anonymous 401",
    run: (s) => req(s, "GET", "/drills/domains"),
  },
  {
    module: "drills",
    name: "GET /drills/skills",
    run: (s) => req(s, "GET", "/drills/skills", { auth: true }),
  },
  {
    module: "drills",
    name: "GET /drills/skills?source=official",
    run: (s) => req(s, "GET", "/drills/skills?source=official", { auth: true }),
  },
  {
    module: "drills",
    name: "GET /drills/skills?source=platform",
    run: (s) => req(s, "GET", "/drills/skills?source=platform", { auth: true }),
  },
  // Anything that is neither "official" nor "platform" is no filter at all, not a 422.
  {
    module: "drills",
    name: "GET /drills/skills?source=nonsense",
    run: (s) => req(s, "GET", "/drills/skills?source=nonsense", { auth: true }),
  },
  {
    module: "drills",
    name: "GET /drills/skills anonymous 401",
    run: (s) => req(s, "GET", "/drills/skills"),
  },
  {
    module: "drills",
    name: "POST /drills/create (domain + tag)",
    project: withoutDrillSession,
    run: async (s) => {
      const c = await req(s, "POST", "/drills/create", {
        auth: true,
        json: {
          domains: ["advanced_math"],
          skill_tags: [drillFixture!.tag],
          question_count: 5,
        },
      });
      if (c.status === 200)
        s.drillToken = (c.body as { session_token: string }).session_token;
      return c;
    },
  },
  {
    module: "drills",
    name: "POST /drills/create (section + difficulty)",
    project: withoutDrillSession,
    run: (s) =>
      req(s, "POST", "/drills/create", {
        auth: true,
        json: {
          section: "math",
          difficulty: "medium",
          skill_tags: [drillFixture!.tag],
          question_count: 5,
        },
      }),
  },
  {
    module: "drills",
    // The picker sends this sentinel back for a domain whose questions carry no tags. Only
    // two of them exist, so this is also the short-pool path: the widen re-queries the same
    // filtered set, finds nothing more, and hands back a drill smaller than the one asked for.
    name: "POST /drills/create (__domain__ sentinel, short pool)",
    project: withoutDrillSession,
    run: (s) =>
      req(s, "POST", "/drills/create", {
        auth: true,
        json: {
          skill_tags: ["__domain__problem_solving_data_analysis"],
          question_count: 5,
        },
      }),
  },
  {
    module: "drills",
    // An unknown domain is dropped rather than refused, and a list of nothing but unknown
    // domains stops filtering altogether — so the tag is what shapes this pool.
    name: "POST /drills/create unknown domain is dropped",
    project: withoutDrillSession,
    run: (s) =>
      req(s, "POST", "/drills/create", {
        auth: true,
        json: {
          domains: ["not_a_domain"],
          skill_tags: [drillFixture!.tag],
          question_count: 5,
        },
      }),
  },
  {
    module: "drills",
    name: "POST /drills/create bad section 400",
    run: (s) =>
      req(s, "POST", "/drills/create", {
        auth: true,
        json: { section: "chemistry" },
      }),
  },
  {
    module: "drills",
    // Section is checked before difficulty, so a request wrong in both ways reports the section.
    name: "POST /drills/create bad section and difficulty 400",
    run: (s) =>
      req(s, "POST", "/drills/create", {
        auth: true,
        json: { section: "chemistry", difficulty: "impossible" },
      }),
  },
  {
    module: "drills",
    name: "POST /drills/create bad difficulty 400",
    run: (s) =>
      req(s, "POST", "/drills/create", {
        auth: true,
        json: { difficulty: "impossible" },
      }),
  },
  {
    module: "drills",
    name: "POST /drills/create question_count=4 422",
    run: (s) =>
      req(s, "POST", "/drills/create", {
        auth: true,
        json: { question_count: 4 },
      }),
  },
  {
    module: "drills",
    name: "POST /drills/create question_count=51 422",
    run: (s) =>
      req(s, "POST", "/drills/create", {
        auth: true,
        json: { question_count: 51 },
      }),
  },
  {
    module: "drills",
    name: "POST /drills/create no match 404",
    run: (s) =>
      req(s, "POST", "/drills/create", {
        auth: true,
        json: { skill_tags: [`${drillFixture!.tag}-absent`] },
      }),
  },
  {
    module: "drills",
    // Nothing in the fixture is flagged official, so that filter empties the pool.
    name: "POST /drills/create source=official 404",
    run: (s) =>
      req(s, "POST", "/drills/create", {
        auth: true,
        json: {
          skill_tags: [drillFixture!.tag],
          source: "official",
          question_count: 5,
        },
      }),
  },
  {
    module: "drills",
    name: "POST /drills/create anonymous 401",
    run: (s) => req(s, "POST", "/drills/create", { json: {} }),
  },
  {
    module: "drills",
    // No token: the drill is still scored and still recorded, the answer key just stays shut.
    name: "POST /drills/submit without the token",
    run: (s) =>
      req(s, "POST", "/drills/submit", {
        auth: true,
        json: {
          answers: drillFixture!.questionIds.map((question_id) => ({
            question_id,
            answer: "Z",
          })),
        },
      }),
  },
  {
    module: "drills",
    // The ids are sorted into the signature, so this side's own token covers exactly this set
    // however it was ordered when it was drawn — and the key comes back.
    name: "POST /drills/submit with the token",
    run: (s) =>
      req(s, "POST", "/drills/submit", {
        auth: true,
        json: {
          answers: drillFixture!.questionIds.map((question_id) => ({
            question_id,
            answer: "Z",
          })),
          session_token: s.drillToken,
        },
      }),
  },
  {
    module: "drills",
    // A token is not a bearer of arbitrary ids: change the set and it stops matching.
    name: "POST /drills/submit token for another set",
    run: (s) =>
      req(s, "POST", "/drills/submit", {
        auth: true,
        json: {
          answers: drillFixture!.questionIds
            .slice(0, 3)
            .map((question_id) => ({ question_id, answer: "Z" })),
          session_token: s.drillToken,
        },
      }),
  },
  {
    module: "drills",
    // Every way of being malformed is the same silent "no", never a crash.
    name: "POST /drills/submit garbled token",
    run: (s) =>
      req(s, "POST", "/drills/submit", {
        auth: true,
        json: {
          answers: [{ question_id: drillFixture!.questionIds[0], answer: "A" }],
          session_token: "abc.def",
        },
      }),
  },
  {
    module: "drills",
    // enumerate() keeps counting past an id it cannot find, so the results are numbered 1, 3.
    name: "POST /drills/submit with a vanished question",
    run: (s) =>
      req(s, "POST", "/drills/submit", {
        auth: true,
        json: {
          answers: [
            { question_id: drillFixture!.questionIds[0], answer: "Z" },
            { question_id: 987654321, answer: "Z" },
            { question_id: drillFixture!.questionIds[1], answer: null },
          ],
        },
      }),
  },
  {
    module: "drills",
    name: "POST /drills/submit empty 400",
    run: (s) =>
      req(s, "POST", "/drills/submit", { auth: true, json: { answers: [] } }),
  },
  {
    module: "drills",
    // Fifty-one answers, all duplicates: the size is checked first, so this is the size error.
    name: "POST /drills/submit 51 answers 400",
    run: (s) =>
      req(s, "POST", "/drills/submit", {
        auth: true,
        json: {
          answers: Array.from({ length: 51 }, () => ({
            question_id: drillFixture!.questionIds[0],
            answer: "A",
          })),
        },
      }),
  },
  {
    module: "drills",
    name: "POST /drills/submit duplicate ids 400",
    run: (s) =>
      req(s, "POST", "/drills/submit", {
        auth: true,
        json: {
          answers: [
            { question_id: drillFixture!.questionIds[0], answer: "A" },
            { question_id: drillFixture!.questionIds[0], answer: "B" },
          ],
        },
      }),
  },
  {
    module: "drills",
    name: "POST /drills/submit missing answers 422",
    run: (s) =>
      req(s, "POST", "/drills/submit", {
        auth: true,
        json: { is_daily: false },
      }),
  },
  {
    module: "drills",
    // `answer` carries no default, so leaving it out is a 422 rather than a null answer.
    name: "POST /drills/submit answer missing 422",
    run: (s) =>
      req(s, "POST", "/drills/submit", {
        auth: true,
        json: { answers: [{ question_id: 1 }] },
      }),
  },
  {
    module: "drills",
    name: "POST /drills/submit anonymous 401",
    run: (s) => req(s, "POST", "/drills/submit", { json: { answers: [] } }),
  },
  {
    module: "drills",
    name: "GET /drills/history",
    run: (s) => req(s, "GET", "/drills/history", { auth: true }),
  },
  {
    module: "drills",
    name: "GET /drills/history?limit=1",
    run: (s) => req(s, "GET", "/drills/history?limit=1", { auth: true }),
  },
  {
    module: "drills",
    name: "GET /drills/history?limit=0 422",
    run: (s) => req(s, "GET", "/drills/history?limit=0", { auth: true }),
  },
  {
    module: "drills",
    name: "GET /drills/history?limit=101 422",
    run: (s) => req(s, "GET", "/drills/history?limit=101", { auth: true }),
  },
  {
    module: "drills",
    name: "GET /drills/history anonymous 401",
    run: (s) => req(s, "GET", "/drills/history"),
  },
  {
    module: "drills",
    // The route reads the weak domains out of student_analytics and builds a drill from them,
    // so the analytics row is this step's real input — and a run that also walked the exam
    // engine would have put the fixture test's domains in there too, widening the pool past
    // the point where a random draw can be compared. So pin it: advanced_math under the 60%
    // line, algebra comfortably above it, and the drill that comes back is the fixture five.
    name: "GET /drills/weak-areas",
    project: withoutDrillSession,
    run: async (s) => {
      const performance = JSON.stringify({
        advanced_math: { count: 5, correct: 0, accuracy: 0.0 },
        algebra: { count: 5, correct: 5, accuracy: 1.0 },
      });
      await sql`
        INSERT INTO student_analytics (user_id, total_tests_taken, total_questions_answered,
                                       total_study_time_minutes, current_streak_days,
                                       longest_streak_days, domain_performance, last_calculated_at)
        SELECT id, 0, 0, 0, 0, 0, ${performance}::jsonb, NOW() FROM users WHERE email = ${s.email}
        ON CONFLICT (user_id) DO UPDATE SET domain_performance = EXCLUDED.domain_performance`;
      return req(s, "GET", "/drills/weak-areas", { auth: true });
    },
  },
  {
    module: "drills",
    name: "GET /drills/weak-areas?question_count=4 422",
    run: (s) =>
      req(s, "GET", "/drills/weak-areas?question_count=4", { auth: true }),
  },
  {
    module: "drills",
    name: "GET /drills/weak-areas?question_count=31 422",
    run: (s) =>
      req(s, "GET", "/drills/weak-areas?question_count=31", { auth: true }),
  },
  {
    module: "drills",
    name: "GET /drills/weak-areas anonymous 401",
    run: (s) => req(s, "GET", "/drills/weak-areas"),
  },
  {
    module: "drills",
    name: "GET /drills/daily (fresh)",
    project: drillShape,
    run: (s) => req(s, "GET", "/drills/daily", { auth: true }),
  },
  {
    module: "drills",
    name: "POST /drills/submit is_daily",
    run: (s) =>
      req(s, "POST", "/drills/submit", {
        auth: true,
        json: {
          answers: drillFixture!.questionIds.map((question_id) => ({
            question_id,
            answer: "Z",
          })),
          session_token: s.drillToken,
          is_daily: true,
        },
      }),
  },
  // Nothing is drawn on the done branch, so this one compares whole.
  {
    module: "drills",
    name: "GET /drills/daily (done)",
    run: (s) => req(s, "GET", "/drills/daily", { auth: true }),
  },
  {
    module: "drills",
    name: "GET /drills/daily anonymous 401",
    run: (s) => req(s, "GET", "/drills/daily"),
  },

  // -------------------------------------------------------------------------------------------
  // analytics — the student dashboard, study plans, notifications and the admin reports. The
  // whole-database aggregates compare themselves: both servers read the same rows back to back,
  // so a count can only differ if the port counts differently. Everything per-user is seeded
  // identically for the two accounts, and the routes that rank students against each other run
  // with the other side's account parked out of the student role.
  // -------------------------------------------------------------------------------------------
  {
    module: "analytics",
    name: "student + fixtures (setup)",
    run: async (s) => {
      await req(s, "POST", "/auth/register", { json: registerPayload(s) });
      await sql`UPDATE users SET role = 'STUDENT' WHERE email = ${s.email}`;
      const c = await req(s, "POST", "/auth/login", {
        json: { email: s.email, password: s.password },
      });
      if (c.status !== 200)
        throw new Error(`setup login failed with ${c.status}`);
      s.access = (c.body as { access_token: string }).access_token;
      await seedAnalytics(s);
      return c;
    },
  },
  {
    module: "analytics",
    name: "GET /analytics/public/stats (no token)",
    run: (s) => req(s, "GET", "/analytics/public/stats"),
  },
  {
    module: "analytics",
    name: "GET /analytics/me (nothing cached yet)",
    run: (s) => req(s, "GET", "/analytics/me", { auth: true }),
  },
  {
    module: "analytics",
    name: "GET /analytics/me anonymous 401",
    run: (s) => req(s, "GET", "/analytics/me"),
  },
  {
    module: "analytics",
    name: "GET /analytics/me/domain-performance",
    run: (s) =>
      req(s, "GET", "/analytics/me/domain-performance", { auth: true }),
  },
  {
    module: "analytics",
    name: "POST /analytics/me/refresh",
    run: (s) => req(s, "POST", "/analytics/me/refresh", { auth: true }),
  },
  {
    module: "analytics",
    name: "GET /analytics/me (after the refresh)",
    run: (s) => req(s, "GET", "/analytics/me", { auth: true }),
  },
  {
    module: "analytics",
    name: "GET /analytics/me/score-history",
    run: (s) => req(s, "GET", "/analytics/me/score-history", { auth: true }),
  },
  {
    module: "analytics",
    name: "GET /analytics/me/score-history?limit=1",
    run: (s) =>
      req(s, "GET", "/analytics/me/score-history?limit=1", { auth: true }),
  },
  {
    module: "analytics",
    name: "GET /analytics/me/score-history?limit=0 422",
    run: (s) =>
      req(s, "GET", "/analytics/me/score-history?limit=0", { auth: true }),
  },
  {
    module: "analytics",
    name: "GET /analytics/me/score-history?limit=101 422",
    run: (s) =>
      req(s, "GET", "/analytics/me/score-history?limit=101", { auth: true }),
  },
  {
    module: "analytics",
    name: "GET /analytics/me/score-history?limit=abc 422",
    run: (s) =>
      req(s, "GET", "/analytics/me/score-history?limit=abc", { auth: true }),
  },
  {
    module: "analytics",
    name: "GET /analytics/leaderboard",
    run: (s) =>
      aloneOnTheBoard(s, () =>
        req(s, "GET", "/analytics/leaderboard", { auth: true }),
      ),
  },
  {
    module: "analytics",
    name: "GET /analytics/leaderboard?sort_by=points",
    run: (s) =>
      aloneOnTheBoard(s, () =>
        req(s, "GET", "/analytics/leaderboard?sort_by=points&limit=10", {
          auth: true,
        }),
      ),
  },
  {
    module: "analytics",
    name: "GET /analytics/leaderboard?sort_by=streak",
    run: (s) =>
      aloneOnTheBoard(s, () =>
        req(s, "GET", "/analytics/leaderboard?sort_by=streak", { auth: true }),
      ),
  },
  {
    module: "analytics",
    name: "GET /analytics/leaderboard?sort_by=grades 422",
    run: (s) =>
      req(s, "GET", "/analytics/leaderboard?sort_by=grades", { auth: true }),
  },
  {
    module: "analytics",
    name: "GET /analytics/leaderboard?limit=0 422",
    run: (s) => req(s, "GET", "/analytics/leaderboard?limit=0", { auth: true }),
  },
  {
    module: "analytics",
    name: "GET /analytics/leaderboard anonymous 401",
    run: (s) => req(s, "GET", "/analytics/leaderboard"),
  },
  {
    module: "analytics",
    name: "GET /analytics/notifications",
    run: (s) => req(s, "GET", "/analytics/notifications", { auth: true }),
  },
  {
    module: "analytics",
    // The filter applies to the list and not to the badge: unread_count counts them all.
    name: "GET /analytics/notifications?unread_only=true",
    run: (s) =>
      req(s, "GET", "/analytics/notifications?unread_only=true", {
        auth: true,
      }),
  },
  {
    module: "analytics",
    name: "GET /analytics/notifications?unread_only=yes",
    run: (s) =>
      req(s, "GET", "/analytics/notifications?unread_only=yes", { auth: true }),
  },
  {
    module: "analytics",
    name: "GET /analytics/notifications?unread_only=maybe 422",
    run: (s) =>
      req(s, "GET", "/analytics/notifications?unread_only=maybe", {
        auth: true,
      }),
  },
  {
    module: "analytics",
    name: "GET /analytics/notifications?limit=0 422",
    run: (s) =>
      req(s, "GET", "/analytics/notifications?limit=0", { auth: true }),
  },
  {
    module: "analytics",
    name: "POST /analytics/notifications/{id}/read",
    run: (s) =>
      req(
        s,
        "POST",
        `/analytics/notifications/${analyticsSeed[s.name]!.notificationIds[0]}/read`,
        { auth: true },
      ),
  },
  {
    module: "analytics",
    // Already read: the route re-stamps read_at rather than short-circuiting, and still says yes.
    name: "POST /analytics/notifications/{id}/read (again)",
    run: (s) =>
      req(
        s,
        "POST",
        `/analytics/notifications/${analyticsSeed[s.name]!.notificationIds[0]}/read`,
        { auth: true },
      ),
  },
  {
    module: "analytics",
    name: "POST /analytics/notifications/{someone else's}/read 404",
    run: (s) =>
      req(
        s,
        "POST",
        `/analytics/notifications/${otherSeed(s).notificationIds[0]}/read`,
        { auth: true },
      ),
  },
  {
    module: "analytics",
    name: "POST /analytics/notifications/abc/read 422",
    run: (s) =>
      req(s, "POST", "/analytics/notifications/abc/read", { auth: true }),
  },
  {
    module: "analytics",
    name: "GET /analytics/notifications (one fewer unread)",
    run: (s) => req(s, "GET", "/analytics/notifications", { auth: true }),
  },
  {
    module: "analytics",
    name: "POST /analytics/notifications/read-all",
    run: (s) =>
      req(s, "POST", "/analytics/notifications/read-all", { auth: true }),
  },
  {
    module: "analytics",
    name: "POST /analytics/notifications/read-all (nothing left)",
    run: (s) =>
      req(s, "POST", "/analytics/notifications/read-all", { auth: true }),
  },
  {
    module: "analytics",
    name: "GET /analytics/study-plans",
    run: (s) => req(s, "GET", "/analytics/study-plans", { auth: true }),
  },
  {
    module: "analytics",
    name: "GET /analytics/study-plans/{id}",
    run: (s) =>
      req(s, "GET", `/analytics/study-plans/${analyticsSeed[s.name]!.planId}`, {
        auth: true,
      }),
  },
  {
    module: "analytics",
    name: "GET /analytics/study-plans/{someone else's} 404",
    run: (s) =>
      req(s, "GET", `/analytics/study-plans/${otherSeed(s).planId}`, {
        auth: true,
      }),
  },
  {
    module: "analytics",
    name: "GET /analytics/study-plans/abc 422",
    run: (s) => req(s, "GET", "/analytics/study-plans/abc", { auth: true }),
  },
  {
    module: "analytics",
    // Completing what is already complete must not move the counter.
    name: "POST /study-plans/{id}/tasks/{done}/complete",
    run: (s) =>
      req(
        s,
        "POST",
        `/analytics/study-plans/${analyticsSeed[s.name]!.planId}/tasks/${analyticsSeed[s.name]!.taskIds[0]}/complete`,
        {
          auth: true,
        },
      ),
  },
  {
    module: "analytics",
    name: "POST /study-plans/{id}/tasks/{open}/complete",
    run: (s) =>
      req(
        s,
        "POST",
        `/analytics/study-plans/${analyticsSeed[s.name]!.planId}/tasks/${analyticsSeed[s.name]!.taskIds[1]}/complete`,
        {
          auth: true,
        },
      ),
  },
  {
    module: "analytics",
    // The plan is looked up first, so a wrong task under the right plan is "Task not found"…
    name: "POST /study-plans/{id}/tasks/{stranger}/complete 404",
    run: (s) =>
      req(
        s,
        "POST",
        `/analytics/study-plans/${analyticsSeed[s.name]!.planId}/tasks/${otherSeed(s).taskIds[0]}/complete`,
        {
          auth: true,
        },
      ),
  },
  {
    module: "analytics",
    // …and a wrong plan is "Study plan not found" whatever the task id says.
    name: "POST /study-plans/{stranger}/tasks/{id}/complete 404",
    run: (s) =>
      req(
        s,
        "POST",
        `/analytics/study-plans/${otherSeed(s).planId}/tasks/${analyticsSeed[s.name]!.taskIds[0]}/complete`,
        {
          auth: true,
        },
      ),
  },
  {
    module: "analytics",
    // Neither server is configured with an AI key, and the check comes before the parsing,
    // so this is the 503 branch on both sides and never an AI call.
    name: "POST /analytics/study-plans/generate 503",
    run: (s) =>
      req(s, "POST", "/analytics/study-plans/generate", {
        auth: true,
        json: { exam_date: "2027-05-01" },
      }),
  },
  {
    module: "analytics",
    name: "POST /analytics/study-plans/generate {} 422",
    run: (s) =>
      req(s, "POST", "/analytics/study-plans/generate", {
        auth: true,
        json: {},
      }),
  },
  {
    module: "analytics",
    name: "DELETE /analytics/study-plans/{id}",
    run: (s) =>
      req(
        s,
        "DELETE",
        `/analytics/study-plans/${analyticsSeed[s.name]!.planId}`,
        { auth: true },
      ),
  },
  {
    module: "analytics",
    name: "DELETE /analytics/study-plans/{id} (gone) 404",
    run: (s) =>
      req(
        s,
        "DELETE",
        `/analytics/study-plans/${analyticsSeed[s.name]!.planId}`,
        { auth: true },
      ),
  },
  {
    module: "analytics",
    name: "GET /analytics/students/{someone else} as a student 403",
    run: (s) =>
      req(s, "GET", `/analytics/students/${otherSeed(s).userId}`, {
        auth: true,
      }),
  },
  {
    module: "analytics",
    name: "GET /analytics/admin/dashboard as a student 403",
    run: (s) => req(s, "GET", "/analytics/admin/dashboard", { auth: true }),
  },
  {
    module: "analytics",
    name: "promote to admin + login (setup)",
    run: async (s) => {
      await sql`UPDATE users SET role = 'ADMIN' WHERE email = ${s.email}`;
      const c = await req(s, "POST", "/auth/login", {
        json: { email: s.email, password: s.password },
      });
      if (c.status !== 200)
        throw new Error(`admin login failed with ${c.status}`);
      s.access = (c.body as { access_token: string }).access_token;
      return c;
    },
  },
  {
    module: "analytics",
    name: "GET /analytics/students/{someone else} as an admin",
    run: (s) =>
      req(s, "GET", `/analytics/students/${otherSeed(s).userId}`, {
        auth: true,
      }),
  },
  {
    module: "analytics",
    // Nobody by that id: the dashboard is empty rather than a 404.
    name: "GET /analytics/students/987654321 (a stranger)",
    run: (s) => req(s, "GET", "/analytics/students/987654321", { auth: true }),
  },
  {
    module: "analytics",
    name: "GET /analytics/platform",
    run: (s) => req(s, "GET", "/analytics/platform", { auth: true }),
  },
  {
    module: "analytics",
    // The seeded row is daily, so asking for weekly leaves the history empty.
    name: "GET /analytics/platform?period_type=weekly&days=90",
    run: (s) =>
      req(s, "GET", "/analytics/platform?period_type=weekly&days=90", {
        auth: true,
      }),
  },
  {
    module: "analytics",
    name: "GET /analytics/platform?period_type=yearly 422",
    run: (s) =>
      req(s, "GET", "/analytics/platform?period_type=yearly", { auth: true }),
  },
  {
    module: "analytics",
    name: "GET /analytics/platform?days=0 422",
    run: (s) => req(s, "GET", "/analytics/platform?days=0", { auth: true }),
  },
  {
    module: "analytics",
    name: "GET /analytics/platform?days=366 422",
    run: (s) => req(s, "GET", "/analytics/platform?days=366", { auth: true }),
  },
  {
    module: "analytics",
    name: "GET /analytics/platform/score-distribution",
    run: (s) =>
      req(s, "GET", "/analytics/platform/score-distribution", { auth: true }),
  },
  {
    module: "analytics",
    name: "GET /analytics/admin/dashboard",
    run: (s) => req(s, "GET", "/analytics/admin/dashboard", { auth: true }),
  },
  {
    module: "analytics",
    name: "GET /analytics/admin/users?days=7",
    run: (s) => req(s, "GET", "/analytics/admin/users?days=7", { auth: true }),
  },
  {
    module: "analytics",
    name: "GET /analytics/admin/users?days=0 422",
    run: (s) => req(s, "GET", "/analytics/admin/users?days=0", { auth: true }),
  },
  {
    module: "analytics",
    name: "GET /analytics/admin/tests",
    run: (s) => req(s, "GET", "/analytics/admin/tests", { auth: true }),
  },
  {
    module: "analytics",
    name: "GET /analytics/admin/trends?days=7",
    run: (s) => req(s, "GET", "/analytics/admin/trends?days=7", { auth: true }),
  },
  {
    module: "analytics",
    name: "GET /analytics/admin/trends?days=6 422",
    run: (s) => req(s, "GET", "/analytics/admin/trends?days=6", { auth: true }),
  },
  {
    module: "analytics",
    name: "GET /analytics/admin/subscription-stats",
    deviation:
      "The port counts the manual-sales ledger alongside Payme, leaves free-week trials out of " +
      "paying subscribers, counts a person once however many sales they hold, buckets months in " +
      "Tashkent time, and measures the duration chart as time remaining; FastAPI reads " +
      "subscriptions and Payme orders only, in UTC months.",
    run: (s) =>
      req(s, "GET", "/analytics/admin/subscription-stats", { auth: true }),
  },
  {
    module: "analytics",
    name: "GET /analytics/admin/score-analytics",
    run: (s) =>
      req(s, "GET", "/analytics/admin/score-analytics", { auth: true }),
  },
  {
    module: "analytics",
    name: "GET /analytics/admin/score-analytics?sort_by=total_score&sort_order=asc",
    run: (s) =>
      req(
        s,
        "GET",
        "/analytics/admin/score-analytics?sort_by=total_score&sort_order=asc",
        { auth: true },
      ),
  },
  {
    module: "analytics",
    name: "GET /analytics/admin/score-analytics?page_size=1&page=2",
    run: (s) =>
      req(s, "GET", "/analytics/admin/score-analytics?page_size=1&page=2", {
        auth: true,
      }),
  },
  {
    module: "analytics",
    name: "GET /analytics/admin/score-analytics?min_score=1200",
    run: (s) =>
      req(s, "GET", "/analytics/admin/score-analytics?min_score=1200", {
        auth: true,
      }),
  },
  {
    module: "analytics",
    // Nothing scores under 100, so the summary has to survive an empty selection.
    name: "GET /analytics/admin/score-analytics?max_score=100",
    run: (s) =>
      req(s, "GET", "/analytics/admin/score-analytics?max_score=100", {
        auth: true,
      }),
  },
  {
    module: "analytics",
    name: "GET /analytics/admin/score-analytics?user_id={own}",
    run: (s) =>
      req(
        s,
        "GET",
        `/analytics/admin/score-analytics?user_id=${analyticsSeed[s.name]!.userId}`,
        { auth: true },
      ),
  },
  {
    module: "analytics",
    name: "GET /analytics/admin/score-analytics?test_id={fixture}",
    run: (s) =>
      req(
        s,
        "GET",
        `/analytics/admin/score-analytics?test_id=${fixture!.testId}`,
        { auth: true },
      ),
  },
  {
    module: "analytics",
    // An unparseable date is dropped rather than refused — Python's own try/except.
    name: "GET /analytics/admin/score-analytics?start_date=not-a-date",
    run: (s) =>
      req(s, "GET", "/analytics/admin/score-analytics?start_date=not-a-date", {
        auth: true,
      }),
  },
  {
    module: "analytics",
    name: "GET /analytics/admin/score-analytics?sort_by=email 422",
    run: (s) =>
      req(s, "GET", "/analytics/admin/score-analytics?sort_by=email", {
        auth: true,
      }),
  },
  {
    module: "analytics",
    name: "GET /analytics/admin/score-analytics?page=0 422",
    run: (s) =>
      req(s, "GET", "/analytics/admin/score-analytics?page=0", { auth: true }),
  },
  {
    module: "analytics",
    name: "GET /analytics/admin/score-analytics?page_size=101 422",
    run: (s) =>
      req(s, "GET", "/analytics/admin/score-analytics?page_size=101", {
        auth: true,
      }),
  },
  {
    module: "analytics",
    // Unfiltered, so the header row and the download headers are checked against the real query.
    name: "GET /analytics/admin/score-analytics/export (csv)",
    project: wholeTextRows,
    run: (s) =>
      req(s, "GET", "/analytics/admin/score-analytics/export", { auth: true }),
  },
  {
    module: "analytics",
    // One row, short enough to survive whole: this is where the row formatting is compared —
    // the name fallback, the score columns, the date format and the minutes.
    name: "GET /analytics/admin/score-analytics/export (one row)",
    run: (s) =>
      req(
        s,
        "GET",
        `/analytics/admin/score-analytics/export?user_id=${analyticsSeed[s.name]!.userId}&min_score=1250`,
        {
          auth: true,
        },
      ),
  },
  {
    module: "analytics",
    name: "GET /analytics/admin/score-analytics/export?format=pdf",
    run: (s) =>
      req(s, "GET", "/analytics/admin/score-analytics/export?format=pdf", {
        auth: true,
      }),
  },
  {
    module: "analytics",
    name: "GET /analytics/admin/score-analytics/export?format=xlsx 422",
    run: (s) =>
      req(s, "GET", "/analytics/admin/score-analytics/export?format=xlsx", {
        auth: true,
      }),
  },

  // -------------------------------------------------------------------------------------------
  // content — the lesson library. It runs last because its two reader accounts are students
  // like any other, and the leaderboard and the admin dashboard count students. The reader is
  // a dedicated account: every module before this one leaves the main account an admin, and an
  // admin walks straight past the premium gate. Every list read is scoped by `search=<marker>`
  // so its totals belong to this run, and the two unscoped admin reads come before the first
  // POST for the same reason. Nothing on the web or the mobile app calls /content today, so
  // this is the contract of a dormant module.
  // -------------------------------------------------------------------------------------------
  {
    module: "content",
    name: "reader account (setup)",
    run: async (s) => {
      await req(s, "POST", "/auth/register", {
        json: registerPayload(s, {
          email: contentEmail(s),
          full_name: "Parity Reader",
        }),
      });
      const c = await req(s, "POST", "/auth/login", {
        json: { email: contentEmail(s), password: s.password },
      });
      if (c.status !== 200)
        throw new Error(`reader login failed with ${c.status}`);
      s.contentAccess = (c.body as { access_token: string }).access_token;
      return c;
    },
  },
  {
    module: "content",
    name: "GET /content (order_index, then newest)",
    run: (s) =>
      req(
        s,
        "GET",
        `/content?search=${contentFixture!.marker}&page_size=100`,
        asReader(s),
      ),
  },
  {
    module: "content",
    name: "GET /content?search=<UPPER> (ilike is case-insensitive)",
    run: (s) =>
      req(
        s,
        "GET",
        `/content?search=${contentFixture!.marker.toUpperCase()}`,
        asReader(s),
      ),
  },
  {
    module: "content",
    // Only the video's description carries this phrase: `title.ilike | description.ilike`.
    name: "GET /content?search=<description only>",
    run: (s) =>
      req(
        s,
        "GET",
        "/content?search=fundamentals%20of%20reading%20closely",
        asReader(s),
      ),
  },
  {
    module: "content",
    name: "GET /content?section=math",
    run: (s) =>
      req(
        s,
        "GET",
        `/content?search=${contentFixture!.marker}&section=math`,
        asReader(s),
      ),
  },
  {
    module: "content",
    name: "GET /content?domain=craft_and_structure",
    run: (s) =>
      req(
        s,
        "GET",
        `/content?search=${contentFixture!.marker}&domain=craft_and_structure`,
        asReader(s),
      ),
  },
  {
    module: "content",
    name: "GET /content?content_type=lesson",
    run: (s) =>
      req(
        s,
        "GET",
        `/content?search=${contentFixture!.marker}&content_type=lesson`,
        asReader(s),
      ),
  },
  {
    module: "content",
    name: "GET /content?category_id=<fixture>",
    run: (s) =>
      req(
        s,
        "GET",
        `/content?search=${contentFixture!.marker}&category_id=${contentFixture!.categoryId}`,
        asReader(s),
      ),
  },
  {
    module: "content",
    // `if category_id:` — 0 is falsy, so this is the unfiltered list, not an empty one.
    name: "GET /content?category_id=0 (no filter)",
    run: (s) =>
      req(
        s,
        "GET",
        `/content?search=${contentFixture!.marker}&category_id=0`,
        asReader(s),
      ),
  },
  {
    module: "content",
    name: "GET /content page 2 of 3, page_size 1",
    run: (s) =>
      req(
        s,
        "GET",
        `/content?search=${contentFixture!.marker}&page=2&page_size=1`,
        asReader(s),
      ),
  },
  {
    module: "content",
    name: "GET /content page past the end",
    run: (s) =>
      req(
        s,
        "GET",
        `/content?search=${contentFixture!.marker}&page=9&page_size=1`,
        asReader(s),
      ),
  },
  {
    module: "content",
    name: "GET /content?page=0 422",
    run: (s) => req(s, "GET", "/content?page=0", asReader(s)),
  },
  {
    module: "content",
    name: "GET /content?page_size=101 422",
    run: (s) => req(s, "GET", "/content?page_size=101", asReader(s)),
  },
  {
    module: "content",
    name: "GET /content?section=bogus 422",
    run: (s) => req(s, "GET", "/content?section=bogus", asReader(s)),
  },
  {
    module: "content",
    name: "GET /content?domain=bogus 422",
    run: (s) => req(s, "GET", "/content?domain=bogus", asReader(s)),
  },
  {
    module: "content",
    name: "GET /content?content_type=bogus 422",
    run: (s) => req(s, "GET", "/content?content_type=bogus", asReader(s)),
  },
  {
    module: "content",
    name: "GET /content?category_id=abc 422",
    run: (s) => req(s, "GET", "/content?category_id=abc", asReader(s)),
  },
  {
    module: "content",
    name: "GET /content anonymous 401",
    run: (s) => req(s, "GET", "/content"),
  },
  {
    module: "content",
    // The child category is missing from this list and the roots' `children` are empty: the
    // branch that would attach a child to its parent is a bare `pass`. Reproduced, not fixed.
    name: "GET /content/categories (flat, published counts)",
    run: (s) => req(s, "GET", "/content/categories", asReader(s)),
  },
  {
    module: "content",
    name: "GET /content/categories anonymous 401",
    run: (s) => req(s, "GET", "/content/categories"),
  },
  {
    module: "content",
    name: "GET /content/:id (resources, tags, progress null)",
    run: (s) =>
      req(s, "GET", `/content/${contentFixture!.lessonId}`, asReader(s)),
  },
  {
    module: "content",
    name: "GET /content/999999999 404",
    run: (s) => req(s, "GET", "/content/999999999", asReader(s)),
  },
  {
    module: "content",
    name: "GET /content/abc 422",
    run: (s) => req(s, "GET", "/content/abc", asReader(s)),
  },
  {
    module: "content",
    // is_published is part of the lookup, so a draft is missing rather than forbidden.
    name: "GET /content/:draft 404",
    run: (s) =>
      req(s, "GET", `/content/${contentFixture!.draftId}`, asReader(s)),
  },
  {
    module: "content",
    name: "GET /content/:premium on a free plan 403",
    run: (s) =>
      req(s, "GET", `/content/${contentFixture!.premiumId}`, asReader(s)),
  },
  {
    module: "content",
    name: "GET /content/:premium with a subscription 200",
    run: async (s) => {
      await setContentSubscription(s, "future");
      return req(
        s,
        "GET",
        `/content/${contentFixture!.premiumId}`,
        asReader(s),
      );
    },
  },
  {
    module: "content",
    // A past expires_at is expired; a null one would have been "never expires".
    name: "GET /content/:premium once it has expired 403",
    run: async (s) => {
      await setContentSubscription(s, "past");
      return req(
        s,
        "GET",
        `/content/${contentFixture!.premiumId}`,
        asReader(s),
      );
    },
  },
  {
    module: "content",
    name: "POST /content/:id/progress (creates the record)",
    run: (s) =>
      req(s, "POST", `/content/${contentFixture!.lessonId}/progress`, {
        ...asReader(s),
        json: {
          progress_percent: 50,
          last_position_seconds: 300,
          time_spent_seconds: 120,
        },
      }),
  },
  {
    module: "content",
    name: "POST /content/:id/progress accumulates time",
    run: (s) =>
      req(s, "POST", `/content/${contentFixture!.lessonId}/progress`, {
        ...asReader(s),
        json: { time_spent_seconds: 60 },
      }),
  },
  {
    module: "content",
    name: "POST /content/:id/progress notes only",
    run: (s) =>
      req(s, "POST", `/content/${contentFixture!.lessonId}/progress`, {
        ...asReader(s),
        json: { notes: "halfway" },
      }),
  },
  {
    module: "content",
    // is_completed forces 100 and stamps completed_at, whatever percent came with it.
    name: "POST /content/:id/progress completes it",
    run: (s) =>
      req(s, "POST", `/content/${contentFixture!.lessonId}/progress`, {
        ...asReader(s),
        json: { is_completed: true, progress_percent: 7 },
      }),
  },
  {
    module: "content",
    name: "POST /content/:id/progress empty body",
    run: (s) =>
      req(s, "POST", `/content/${contentFixture!.lessonId}/progress`, {
        ...asReader(s),
        json: {},
      }),
  },
  {
    module: "content",
    // Only existence is checked here, so a draft nobody may read can still be progressed.
    name: "POST /content/:draft/progress 200",
    run: (s) =>
      req(s, "POST", `/content/${contentFixture!.draftId}/progress`, {
        ...asReader(s),
        json: { progress_percent: 5 },
      }),
  },
  {
    module: "content",
    name: "POST /content/999999999/progress 404",
    run: (s) =>
      req(s, "POST", "/content/999999999/progress", {
        ...asReader(s),
        json: { progress_percent: 5 },
      }),
  },
  {
    module: "content",
    name: "POST /content/:id/progress progress_percent=101 422",
    run: (s) =>
      req(s, "POST", `/content/${contentFixture!.lessonId}/progress`, {
        ...asReader(s),
        json: { progress_percent: 101 },
      }),
  },
  {
    module: "content",
    // `progress.total_time_seconds += None` — a TypeError Python never catches, so both sides
    // answer the way Starlette's ServerErrorMiddleware does: plain text, no JSON envelope.
    name: "POST /content/:id/progress time_spent_seconds=null 500",
    run: (s) =>
      req(s, "POST", `/content/${contentFixture!.lessonId}/progress`, {
        ...asReader(s),
        json: { time_spent_seconds: null },
      }),
  },
  {
    module: "content",
    name: "GET /content/:id (progress now embedded)",
    run: (s) =>
      req(s, "GET", `/content/${contentFixture!.lessonId}`, asReader(s)),
  },
  {
    module: "content",
    name: "GET /content/admin/all as a reader 403",
    run: (s) => req(s, "GET", "/content/admin/all", asReader(s)),
  },
  {
    module: "content",
    name: "POST /content as a reader 403",
    run: (s) =>
      req(s, "POST", "/content", {
        ...asReader(s),
        json: {
          title: "No",
          slug: `no-${STAMP}-${s.name}`,
          content_type: "lesson",
        },
      }),
  },
  {
    module: "content",
    name: "promote to admin + login (setup)",
    run: async (s) => {
      await req(s, "POST", "/auth/register", { json: registerPayload(s) });
      await sql`UPDATE users SET role = 'ADMIN' WHERE email = ${s.email}`;
      const c = await req(s, "POST", "/auth/login", {
        json: { email: s.email, password: s.password },
      });
      if (c.status !== 200)
        throw new Error(`admin login failed with ${c.status}`);
      s.access = (c.body as { access_token: string }).access_token;
      return c;
    },
  },
  {
    module: "content",
    name: "GET /content/admin/all (drafts included)",
    run: (s) =>
      req(s, "GET", "/content/admin/all?page_size=100", { auth: true }),
  },
  {
    module: "content",
    name: "GET /content/admin/all?is_published=false",
    run: (s) =>
      req(s, "GET", "/content/admin/all?is_published=false&page_size=100", {
        auth: true,
      }),
  },
  {
    module: "content",
    name: "GET /content/admin/all?is_published=maybe 422",
    run: (s) =>
      req(s, "GET", "/content/admin/all?is_published=maybe", { auth: true }),
  },
  {
    module: "content",
    name: "GET /content/admin/all?page=0 422",
    run: (s) => req(s, "GET", "/content/admin/all?page=0", { auth: true }),
  },
  {
    module: "content",
    // content_count is 0 without asking the database, and there is no `children` key at all:
    // this route answers with the flat ContentCategoryResponse, not the tree shape.
    name: "POST /content/categories 201",
    run: async (s) => {
      const c = await req(s, "POST", "/content/categories", {
        auth: true,
        json: {
          name: `Advanced Math ${STAMP}-${s.name}`,
          slug: `advanced-math-${STAMP}-${s.name}`,
          description: "Advanced math topics",
          section: "math",
          domain: "advanced_math",
        },
      });
      if (c.status === 201) s.contentCategoryId = (c.body as { id: number }).id;
      return c;
    },
    project: withoutSideName,
  },
  {
    module: "content",
    name: "POST /content/categories duplicate slug 400",
    run: (s) =>
      req(s, "POST", "/content/categories", {
        auth: true,
        json: {
          name: `Another ${STAMP}-${s.name}`,
          slug: `advanced-math-${STAMP}-${s.name}`,
        },
      }),
  },
  {
    module: "content",
    name: "POST /content/categories no slug 422",
    run: (s) =>
      req(s, "POST", "/content/categories", {
        auth: true,
        json: { name: "Nameless" },
      }),
  },
  {
    module: "content",
    // The extra key on the resource is dropped on the way in by ContentResource, not stored.
    name: "POST /content 201",
    run: async (s) => {
      const c = await req(s, "POST", "/content", {
        auth: true,
        json: {
          title: "Quadratic Equations",
          slug: `quadratic-equations-${STAMP}-${s.name}`,
          description: "A new lesson on quadratics",
          content_type: "lesson",
          body: "# Quadratic Equations",
          section: "math",
          domain: "algebra",
          category_id: s.contentCategoryId,
          skill_tags: ["quadratics"],
          is_published: true,
          estimated_time_minutes: 20,
          resources: [
            {
              title: "Worksheet",
              url: "https://example.com/q.pdf",
              type: "pdf",
              extra: "dropped",
            },
          ],
        },
      });
      if (c.status === 201) s.contentId = (c.body as { id: number }).id;
      return c;
    },
    project: withoutSideName,
  },
  {
    module: "content",
    name: "POST /content unpublished, same category",
    run: async (s) => {
      const c = await req(s, "POST", "/content", {
        auth: true,
        json: {
          title: "Quadratic Draft",
          slug: `quadratic-draft-${STAMP}-${s.name}`,
          content_type: "article",
          category_id: s.contentCategoryId,
        },
      });
      if (c.status === 201) s.contentDraftId = (c.body as { id: number }).id;
      return c;
    },
    project: withoutSideName,
  },
  {
    module: "content",
    name: "POST /content duplicate slug 400",
    run: (s) =>
      req(s, "POST", "/content", {
        auth: true,
        json: {
          title: "Clash",
          slug: `quadratic-equations-${STAMP}-${s.name}`,
          content_type: "lesson",
        },
      }),
  },
  {
    module: "content",
    name: "POST /content no content_type 422",
    run: (s) =>
      req(s, "POST", "/content", {
        auth: true,
        json: { title: "x", slug: "y" },
      }),
  },
  {
    module: "content",
    name: "POST /content bad content_type 422",
    run: (s) =>
      req(s, "POST", "/content", {
        auth: true,
        json: { title: "x", slug: "y", content_type: "webinar" },
      }),
  },
  {
    module: "content",
    name: "POST /content resource without a title 422",
    run: (s) =>
      req(s, "POST", "/content", {
        auth: true,
        json: {
          title: "x",
          slug: "y",
          content_type: "lesson",
          resources: [{ url: "u", type: "pdf" }],
        },
      }),
  },
  {
    module: "content",
    // Published contents only — this is the count PATCH /content/categories/{id} disagrees with.
    name: "GET /content/categories (the created categories too)",
    run: (s) => req(s, "GET", "/content/categories", asReader(s)),
    project: withoutSideName,
  },
  {
    module: "content",
    name: "PATCH /content/:id title + is_premium",
    run: (s) =>
      req(s, "PATCH", `/content/${s.contentId}`, {
        auth: true,
        json: { title: "Quadratic Equations, Revised", is_premium: true },
      }),
    project: withoutSideName,
  },
  {
    module: "content",
    name: "PATCH /content/:id description null",
    run: (s) =>
      req(s, "PATCH", `/content/${s.contentId}`, {
        auth: true,
        json: { description: null },
      }),
    project: withoutSideName,
  },
  {
    module: "content",
    name: "PATCH /content/999999999 404",
    run: (s) =>
      req(s, "PATCH", "/content/999999999", {
        auth: true,
        json: { title: "x" },
      }),
  },
  {
    module: "content",
    // Counted off the path id and including drafts, so this says 2 where the tree route says 1.
    name: "PATCH /content/categories/:id (content_count includes drafts)",
    run: (s) =>
      req(s, "PATCH", `/content/categories/${s.contentCategoryId}`, {
        auth: true,
        json: { icon: "sigma" },
      }),
    project: withoutSideName,
  },
  {
    module: "content",
    name: "PATCH /content/categories/999999999 404",
    run: (s) =>
      req(s, "PATCH", "/content/categories/999999999", {
        auth: true,
        json: { icon: "x" },
      }),
  },
  {
    module: "content",
    // /categories/{id} is declared before /{content_id}, but a bare /categories is one segment
    // and falls through to the content route — an int_parsing 422 on both sides.
    name: "PATCH /content/categories 422 (declaration order)",
    run: (s) =>
      req(s, "PATCH", "/content/categories", {
        auth: true,
        json: { icon: "x" },
      }),
  },
  {
    module: "content",
    // Both inbound keys are ON DELETE SET NULL: the two contents survive, orphaned.
    name: "DELETE /content/categories/:id 204",
    run: (s) =>
      req(s, "DELETE", `/content/categories/${s.contentCategoryId}`, {
        auth: true,
      }),
  },
  {
    module: "content",
    name: "DELETE /content/categories/:id again 404",
    run: (s) =>
      req(s, "DELETE", `/content/categories/${s.contentCategoryId}`, {
        auth: true,
      }),
  },
  {
    module: "content",
    name: "GET the orphaned content (category_id is null)",
    run: (s) => req(s, "GET", `/content/${s.contentId}`, { auth: true }),
    project: withoutSideName,
  },
  {
    module: "content",
    name: "DELETE /content/:id 204",
    run: (s) => req(s, "DELETE", `/content/${s.contentId}`, { auth: true }),
  },
  {
    module: "content",
    name: "DELETE /content/:id again 404",
    run: (s) => req(s, "DELETE", `/content/${s.contentId}`, { auth: true }),
  },
  {
    module: "content",
    name: "DELETE /content/:draft 204",
    run: (s) =>
      req(s, "DELETE", `/content/${s.contentDraftId}`, { auth: true }),
  },
  {
    module: "content",
    name: "DELETE a content that carries progress 204",
    run: async (s) => {
      const [row] = await sql`
        INSERT INTO contents (title, slug, content_type, is_published, is_premium, order_index,
                              created_at, updated_at)
        VALUES (${`Doomed ${STAMP}`}, ${`doomed-${STAMP}-${s.name}`}, 'ARTICLE', true, false, 0,
                now(), now())
        RETURNING id`;
      s.ownContentId = row!.id as number;
      await sql`
        INSERT INTO content_progress (user_id, content_id, is_completed, progress_percent,
                                      last_position_seconds, total_time_seconds, created_at, updated_at)
        SELECT id, ${s.ownContentId}, false, 25, 10, 30, now(), now()
        FROM users WHERE email = ${contentEmail(s)}`;
      return req(s, "DELETE", `/content/${s.ownContentId}`, { auth: true });
    },
  },
  {
    module: "content",
    deviation:
      "DELETE /content/{id} on a content that has progress rows: Content.progress_records has " +
      "no cascade, so SQLAlchemy orphans them with UPDATE content_progress SET content_id = NULL " +
      "and the NOT NULL column rejects it — after the 204 has already been written. FastAPI " +
      "reports a delete it did not perform; the port deletes the row and lets the FK's ON DELETE " +
      "CASCADE take the progress with it.",
    name: "GET that content after the 204",
    run: (s) => req(s, "GET", `/content/${s.ownContentId}`, { auth: true }),
    project: withoutSideName,
  },

  // -------------------------------------------------------------------------------------------
  // vocabulary — /books and /sets are open to anonymous callers; progress, import and delete
  // are not. Every list step runs before the import steps, so both sides see the same rows.
  // -------------------------------------------------------------------------------------------

  {
    module: "vocabulary",
    name: "student account (setup)",
    run: async (s) => {
      await req(s, "POST", "/auth/register", {
        json: registerPayload(s, {
          email: vocabEmail(s),
          full_name: "Parity Student",
        }),
      });
      const c = await req(s, "POST", "/auth/login", {
        json: { email: vocabEmail(s), password: s.password },
      });
      if (c.status !== 200)
        throw new Error(`student login failed with ${c.status}`);
      s.vocabStudent = (c.body as { access_token: string }).access_token;
      return c;
    },
  },
  {
    module: "vocabulary",
    name: "GET /vocabulary/books (no auth)",
    run: (s) => req(s, "GET", "/vocabulary/books"),
    // The shelf may already hold real books on this machine; only the fixture's are compared.
    project: onlyVocabFixtureBooks,
  },
  {
    module: "vocabulary",
    name: "GET /vocabulary/books/{id}",
    run: (s) => req(s, "GET", `/vocabulary/books/${vocabFixture!.bookId}`),
  },
  {
    module: "vocabulary",
    name: "GET /vocabulary/books/{unpublished} 404",
    run: (s) => req(s, "GET", `/vocabulary/books/${vocabFixture!.hiddenId}`),
  },
  {
    module: "vocabulary",
    name: "GET /vocabulary/books/99999999 404",
    run: (s) => req(s, "GET", "/vocabulary/books/99999999"),
  },
  {
    module: "vocabulary",
    name: "GET /vocabulary/books/abc 422",
    run: (s) => req(s, "GET", "/vocabulary/books/abc"),
  },
  {
    module: "vocabulary",
    name: "GET /vocabulary/sets/{id} with its words",
    run: (s) => req(s, "GET", `/vocabulary/sets/${vocabFixture!.setOneId}`),
  },
  {
    module: "vocabulary",
    name: "GET /vocabulary/sets/{empty} word_count 0",
    run: (s) => req(s, "GET", `/vocabulary/sets/${vocabFixture!.emptySetId}`),
  },
  {
    module: "vocabulary",
    // The route never looks at the book, so a set under an unpublished one is still readable.
    name: "GET /vocabulary/sets/{inside an unpublished book}",
    run: (s) => req(s, "GET", `/vocabulary/sets/${vocabFixture!.hiddenSetId}`),
  },
  {
    module: "vocabulary",
    name: "GET /vocabulary/sets/99999999 404",
    run: (s) => req(s, "GET", "/vocabulary/sets/99999999"),
  },
  {
    module: "vocabulary",
    name: "POST /vocabulary/sets/{id}/progress unauthenticated 401",
    run: (s) =>
      req(s, "POST", `/vocabulary/sets/${vocabFixture!.setOneId}/progress`, {
        json: { words_mastered: {} },
      }),
  },
  {
    module: "vocabulary",
    name: "POST /vocabulary/sets/{id}/progress creates",
    run: (s) =>
      req(s, "POST", `/vocabulary/sets/${vocabFixture!.setOneId}/progress`, {
        ...asStudent(s),
        json: { words_mastered: { "1": true } },
      }),
  },
  {
    module: "vocabulary",
    name: "POST /vocabulary/sets/{id}/progress updates",
    run: (s) =>
      req(s, "POST", `/vocabulary/sets/${vocabFixture!.setOneId}/progress`, {
        ...asStudent(s),
        json: { words_mastered: { "1": true, "2": true } },
      }),
  },
  {
    module: "vocabulary",
    name: "POST /vocabulary/sets/{id}/progress empty body 422",
    run: (s) =>
      req(
        s,
        "POST",
        `/vocabulary/sets/${vocabFixture!.setOneId}/progress`,
        asStudent(s),
      ),
  },
  {
    module: "vocabulary",
    // Pydantic reads booleans leniently: "yes", "off", 1 and 0 are all accepted values, so
    // `PyBool` in packages/contracts reproduces the whole table rather than `z.boolean()`.
    name: "POST /vocabulary/sets/{id}/progress coerces loose booleans",
    run: (s) =>
      req(s, "POST", `/vocabulary/sets/${vocabFixture!.setOneId}/progress`, {
        ...asStudent(s),
        json: { words_mastered: { "1": "yes", "2": "OFF", "3": 1, "4": 0 } },
      }),
  },
  {
    module: "vocabulary",
    name: "POST /vocabulary/sets/{id}/progress unreadable string 422 bool_parsing",
    run: (s) =>
      req(s, "POST", `/vocabulary/sets/${vocabFixture!.setOneId}/progress`, {
        ...asStudent(s),
        json: { words_mastered: { "1": "maybe" } },
      }),
  },
  {
    module: "vocabulary",
    name: "POST /vocabulary/sets/{id}/progress null 422 bool_type",
    run: (s) =>
      req(s, "POST", `/vocabulary/sets/${vocabFixture!.setOneId}/progress`, {
        ...asStudent(s),
        json: { words_mastered: { "1": null } },
      }),
  },
  {
    module: "vocabulary",
    name: "POST /vocabulary/import as a student 403",
    run: (s) =>
      req(s, "POST", "/vocabulary/import", {
        ...asStudent(s),
        json: { title: "Nope", sets: [] },
      }),
  },
  {
    module: "vocabulary",
    name: "DELETE /vocabulary/books/{id} as a student 403",
    run: (s) =>
      req(
        s,
        "DELETE",
        `/vocabulary/books/${vocabFixture!.bookId}`,
        asStudent(s),
      ),
  },
  {
    module: "vocabulary",
    name: "promote to admin + login (setup)",
    run: async (s) => {
      await req(s, "POST", "/auth/register", { json: registerPayload(s) });
      await sql`UPDATE users SET role = 'ADMIN' WHERE email = ${s.email}`;
      const c = await req(s, "POST", "/auth/login", {
        json: { email: s.email, password: s.password },
      });
      if (c.status !== 200)
        throw new Error(`admin login failed with ${c.status}`);
      s.access = (c.body as { access_token: string }).access_token;
      return c;
    },
  },
  {
    module: "vocabulary",
    name: "POST /vocabulary/import 201",
    run: async (s) => {
      const c = await req(s, "POST", "/vocabulary/import", {
        auth: true,
        json: {
          title: `Imported ${STAMP}-${s.name}`,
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
      });
      if (c.status === 201)
        s.vocabBookId = (c.body as { book_id: number }).book_id;
      return c;
    },
  },
  {
    module: "vocabulary",
    name: "GET the imported book",
    run: async (s) => {
      const c = await req(s, "GET", `/vocabulary/books/${s.vocabBookId}`);
      const sets = (c.body as { sets?: { id: number }[] } | null)?.sets;
      if (sets?.length) s.vocabSetId = sets[0]!.id;
      return c;
    },
    project: withoutSideName,
  },
  {
    module: "vocabulary",
    name: "GET the imported book's first set",
    run: (s) => req(s, "GET", `/vocabulary/sets/${s.vocabSetId}`),
  },
  {
    module: "vocabulary",
    name: "POST /vocabulary/import with no cover_color",
    run: (s) =>
      req(s, "POST", "/vocabulary/import", {
        auth: true,
        json: { title: `Plain ${STAMP}-${s.name}`, sets: [] },
      }),
  },
  {
    module: "vocabulary",
    name: "POST /vocabulary/import without sets 422",
    run: (s) =>
      req(s, "POST", "/vocabulary/import", {
        auth: true,
        json: { title: "Nope" },
      }),
  },
  {
    module: "vocabulary",
    name: "DELETE /vocabulary/books/{imported} 204",
    run: (s) =>
      req(s, "DELETE", `/vocabulary/books/${s.vocabBookId}`, { auth: true }),
  },
  {
    module: "vocabulary",
    name: "GET the deleted book 404",
    run: (s) => req(s, "GET", `/vocabulary/books/${s.vocabBookId}`),
  },
  {
    module: "vocabulary",
    name: "GET a set of the deleted book 404 (cascade)",
    run: (s) => req(s, "GET", `/vocabulary/sets/${s.vocabSetId}`),
  },
  {
    module: "vocabulary",
    name: "DELETE /vocabulary/books/99999999 404",
    run: (s) => req(s, "DELETE", "/vocabulary/books/99999999", { auth: true }),
  },

  // -------------------------------------------------------------------------------------------
  // math-vocab — every route wants a logged-in user, and the quiz is the only randomised body
  // in the harness: the four-word fixture unit is what makes it comparable at all. The two
  // sides answer with their own students, so their attempts and their unlock chains are
  // independent and can be walked step for step.
  // -------------------------------------------------------------------------------------------

  {
    module: "mathVocab",
    name: "student account (setup)",
    run: async (s) => {
      await req(s, "POST", "/auth/register", {
        json: registerPayload(s, {
          email: mathVocabEmail(s),
          full_name: "Parity Mathlete",
        }),
      });
      const c = await req(s, "POST", "/auth/login", {
        json: { email: mathVocabEmail(s), password: s.password },
      });
      if (c.status !== 200)
        throw new Error(`student login failed with ${c.status}`);
      s.mathVocabStudent = (c.body as { access_token: string }).access_token;
      return c;
    },
  },
  {
    module: "mathVocab",
    name: "GET /math-vocab/units unauthenticated 401",
    run: (s) => req(s, "GET", "/math-vocab/units"),
  },
  {
    module: "mathVocab",
    // Nothing passed yet: the first unit is unlocked because it is first, and every later one
    // waits on the unit before it.
    name: "GET /math-vocab/units — the chain still locked",
    run: (s) => req(s, "GET", "/math-vocab/units", asMathStudent(s)),
    project: onlyMathVocabFixture,
  },
  {
    module: "mathVocab",
    name: "GET /math-vocab/units/{id} with its words",
    run: (s) =>
      req(
        s,
        "GET",
        `/math-vocab/units/${mathVocabFixture!.readUnitId}`,
        asMathStudent(s),
      ),
  },
  {
    module: "mathVocab",
    // The route never consults the unlock chain, so a locked unit reads back all the same.
    name: "GET /math-vocab/units/{empty} words []",
    run: (s) =>
      req(
        s,
        "GET",
        `/math-vocab/units/${mathVocabFixture!.emptyUnitId}`,
        asMathStudent(s),
      ),
  },
  {
    module: "mathVocab",
    name: "GET /math-vocab/units/99999999 404",
    run: (s) => req(s, "GET", "/math-vocab/units/99999999", asMathStudent(s)),
  },
  {
    module: "mathVocab",
    name: "GET /math-vocab/units/abc 422",
    run: (s) => req(s, "GET", "/math-vocab/units/abc", asMathStudent(s)),
  },
  {
    module: "mathVocab",
    name: "POST /math-vocab/units/{3 words}/quiz 400",
    run: (s) =>
      req(
        s,
        "POST",
        `/math-vocab/units/${mathVocabFixture!.smallUnitId}/quiz`,
        asMathStudent(s),
      ),
  },
  {
    module: "mathVocab",
    name: "POST /math-vocab/units/{no words}/quiz 400",
    run: (s) =>
      req(
        s,
        "POST",
        `/math-vocab/units/${mathVocabFixture!.emptyUnitId}/quiz`,
        asMathStudent(s),
      ),
  },
  {
    module: "mathVocab",
    name: "POST /math-vocab/units/99999999/quiz 404",
    run: (s) =>
      req(s, "POST", "/math-vocab/units/99999999/quiz", asMathStudent(s)),
  },
  {
    module: "mathVocab",
    name: "POST /math-vocab/units/{id}/quiz 200",
    run: async (s) => {
      const c = await req(
        s,
        "POST",
        `/math-vocab/units/${mathVocabFixture!.quizUnitId}/quiz`,
        asMathStudent(s),
      );
      const id = (c.body as { attempt_id?: number } | null)?.attempt_id;
      if (typeof id === "number") s.mathVocabAttemptId = id;
      return c;
    },
    project: sortedQuiz,
  },
  {
    module: "mathVocab",
    // Three of the four right and the fourth answered with another word's definition: 75%,
    // which is over the bar and leaves exactly one row for the review to show.
    name: "POST .../submit 3 of 4",
    run: (s) =>
      req(
        s,
        "POST",
        `/math-vocab/units/${mathVocabFixture!.quizUnitId}/quiz/${s.mathVocabAttemptId}/submit`,
        { ...asMathStudent(s), json: { answers: mathVocabAnswers(3) } },
      ),
  },
  {
    module: "mathVocab",
    name: "GET /math-vocab/units — passing the first unit unlocks the second",
    run: (s) => req(s, "GET", "/math-vocab/units", asMathStudent(s)),
    project: onlyMathVocabFixture,
  },
  {
    module: "mathVocab",
    name: "GET .../review 200",
    run: (s) =>
      req(
        s,
        "GET",
        `/math-vocab/units/${mathVocabFixture!.quizUnitId}/quiz/${s.mathVocabAttemptId}/review`,
        asMathStudent(s),
      ),
  },
  {
    module: "mathVocab",
    name: "GET .../review unauthenticated 401",
    run: (s) =>
      req(
        s,
        "GET",
        `/math-vocab/units/${mathVocabFixture!.quizUnitId}/quiz/${s.mathVocabAttemptId}/review`,
      ),
  },
  {
    module: "mathVocab",
    name: "POST /math-vocab/units/{id}/quiz 200 (a second attempt)",
    run: async (s) => {
      const c = await req(
        s,
        "POST",
        `/math-vocab/units/${mathVocabFixture!.quizUnitId}/quiz`,
        asMathStudent(s),
      );
      const id = (c.body as { attempt_id?: number } | null)?.attempt_id;
      if (typeof id === "number") s.mathVocabFailAttemptId = id;
      return c;
    },
    project: sortedQuiz,
  },
  {
    module: "mathVocab",
    name: "POST .../submit 1 of 4",
    run: (s) =>
      req(
        s,
        "POST",
        `/math-vocab/units/${mathVocabFixture!.quizUnitId}/quiz/${s.mathVocabFailAttemptId}/submit`,
        { ...asMathStudent(s), json: { answers: mathVocabAnswers(1) } },
      ),
  },
  {
    module: "mathVocab",
    name: "GET .../review below the bar 403",
    run: (s) =>
      req(
        s,
        "GET",
        `/math-vocab/units/${mathVocabFixture!.quizUnitId}/quiz/${s.mathVocabFailAttemptId}/review`,
        asMathStudent(s),
      ),
  },
  {
    module: "mathVocab",
    name: "GET /math-vocab/units — a worse attempt does not lower the best",
    run: (s) => req(s, "GET", "/math-vocab/units", asMathStudent(s)),
    project: onlyMathVocabFixture,
  },
  {
    module: "mathVocab",
    // `dict[int, str]` keys are coerced the way Pydantic coerces any int: whitespace trimmed,
    // a leading `+` allowed, a float string accepted when nothing is left after the point.
    name: "POST .../submit with loosely-typed keys",
    run: (s) => {
      const w = mathVocabFixture!.wordIds;
      const d = mathVocabFixture!.definitions;
      return req(
        s,
        "POST",
        `/math-vocab/units/${mathVocabFixture!.quizUnitId}/quiz/${s.mathVocabAttemptId}/submit`,
        {
          ...asMathStudent(s),
          json: {
            answers: {
              [` ${w[0]} `]: d[0],
              [`+${w[1]}`]: d[1],
              [`${w[2]}.0`]: d[2],
              [`${w[3]}`]: d[0],
            },
          },
        },
      );
    },
  },
  {
    module: "mathVocab",
    name: "POST .../submit unreadable key 422 int_parsing",
    run: (s) =>
      req(
        s,
        "POST",
        `/math-vocab/units/${mathVocabFixture!.quizUnitId}/quiz/${s.mathVocabAttemptId}/submit`,
        { ...asMathStudent(s), json: { answers: { zz: "anything" } } },
      ),
  },
  {
    module: "mathVocab",
    // Values are not coerced the way keys are: an int is simply not a string.
    name: "POST .../submit non-string value 422 string_type",
    run: (s) =>
      req(
        s,
        "POST",
        `/math-vocab/units/${mathVocabFixture!.quizUnitId}/quiz/${s.mathVocabAttemptId}/submit`,
        {
          ...asMathStudent(s),
          json: { answers: { [`${mathVocabFixture!.wordIds[0]}`]: 5 } },
        },
      ),
  },
  {
    module: "mathVocab",
    name: "POST .../submit a list 422 dict_type",
    run: (s) =>
      req(
        s,
        "POST",
        `/math-vocab/units/${mathVocabFixture!.quizUnitId}/quiz/${s.mathVocabAttemptId}/submit`,
        { ...asMathStudent(s), json: { answers: [] } },
      ),
  },
  {
    module: "mathVocab",
    name: "POST .../submit without answers 422",
    run: (s) =>
      req(
        s,
        "POST",
        `/math-vocab/units/${mathVocabFixture!.quizUnitId}/quiz/${s.mathVocabAttemptId}/submit`,
        { ...asMathStudent(s), json: {} },
      ),
  },
  {
    module: "mathVocab",
    name: "POST .../submit with no body 422",
    run: (s) =>
      req(
        s,
        "POST",
        `/math-vocab/units/${mathVocabFixture!.quizUnitId}/quiz/${s.mathVocabAttemptId}/submit`,
        asMathStudent(s),
      ),
  },
  {
    module: "mathVocab",
    // The attempt is looked up by id *and* user *and* unit, so quoting the wrong unit hides it.
    name: "POST .../submit under the wrong unit 404",
    run: (s) =>
      req(
        s,
        "POST",
        `/math-vocab/units/${mathVocabFixture!.readUnitId}/quiz/${s.mathVocabAttemptId}/submit`,
        { ...asMathStudent(s), json: { answers: {} } },
      ),
  },
  {
    module: "mathVocab",
    name: "POST .../quiz/99999999/submit 404",
    run: (s) =>
      req(
        s,
        "POST",
        `/math-vocab/units/${mathVocabFixture!.quizUnitId}/quiz/99999999/submit`,
        { ...asMathStudent(s), json: { answers: {} } },
      ),
  },
  {
    module: "mathVocab",
    name: "POST .../quiz/abc/submit 422",
    run: (s) =>
      req(
        s,
        "POST",
        `/math-vocab/units/${mathVocabFixture!.quizUnitId}/quiz/abc/submit`,
        { ...asMathStudent(s), json: { answers: {} } },
      ),
  },
  {
    module: "mathVocab",
    name: "POST /math-vocab/admin/units as a student 403",
    run: (s) =>
      req(s, "POST", "/math-vocab/admin/units", {
        ...asMathStudent(s),
        json: { title: "Nope" },
      }),
  },
  {
    module: "mathVocab",
    // The guard is a dependency and the body is a parameter; FastAPI solves dependencies
    // first, so a missing body never gets as far as being reported.
    name: "POST /math-vocab/admin/units as a student, no body — still 403",
    run: (s) => req(s, "POST", "/math-vocab/admin/units", asMathStudent(s)),
  },
  {
    module: "mathVocab",
    name: "GET /math-vocab/admin/units as a student 403",
    run: (s) => req(s, "GET", "/math-vocab/admin/units", asMathStudent(s)),
  },
  {
    module: "mathVocab",
    name: "PATCH /math-vocab/admin/units/{id} as a student 403",
    run: (s) =>
      req(
        s,
        "PATCH",
        `/math-vocab/admin/units/${mathVocabFixture!.quizUnitId}`,
        {
          ...asMathStudent(s),
          json: { title: "Nope" },
        },
      ),
  },
  {
    module: "mathVocab",
    name: "DELETE /math-vocab/admin/units/{id} as a student 403",
    run: (s) =>
      req(
        s,
        "DELETE",
        `/math-vocab/admin/units/${mathVocabFixture!.quizUnitId}`,
        asMathStudent(s),
      ),
  },
  {
    module: "mathVocab",
    name: "POST /math-vocab/admin/units/{id}/words as a student 403",
    run: (s) =>
      req(
        s,
        "POST",
        `/math-vocab/admin/units/${mathVocabFixture!.quizUnitId}/words`,
        { ...asMathStudent(s), json: [] },
      ),
  },
  {
    module: "mathVocab",
    name: "promote to admin + login (setup)",
    run: async (s) => {
      await req(s, "POST", "/auth/register", { json: registerPayload(s) });
      await sql`UPDATE users SET role = 'ADMIN' WHERE email = ${s.email}`;
      const c = await req(s, "POST", "/auth/login", {
        json: { email: s.email, password: s.password },
      });
      if (c.status !== 200)
        throw new Error(`admin login failed with ${c.status}`);
      s.access = (c.body as { access_token: string }).access_token;
      return c;
    },
  },
  {
    module: "mathVocab",
    /**
     * A new unit lands at `max(order_index) + 1` over the whole table, and the two sides
     * create theirs one after the other — so the raw numbers cannot agree. What has to agree
     * is the step each side took from the largest index it could see: exactly one.
     */
    name: "POST /math-vocab/admin/units 201",
    run: async (s) => {
      const [row] = await sql`
        SELECT max(order_index) AS max_index FROM math_vocab_units`;
      const before = (row?.max_index as number | null) ?? 0;
      const c = await req(s, "POST", "/math-vocab/admin/units", {
        auth: true,
        json: { title: `Created ${STAMP}-${s.name}` },
      });
      const body = c.body as { id?: number; order_index?: number } | null;
      if (typeof body?.id === "number") s.mathVocabUnitId = body.id;
      if (typeof body?.order_index !== "number") return c;
      return {
        ...c,
        body: { ...body, order_index: body.order_index - before },
      };
    },
    project: withoutSideName,
  },
  {
    module: "mathVocab",
    name: "POST /math-vocab/admin/units without a title 422",
    run: (s) =>
      req(s, "POST", "/math-vocab/admin/units", { auth: true, json: {} }),
  },
  {
    module: "mathVocab",
    name: "POST /math-vocab/admin/units/{id}/words 201",
    run: (s) =>
      req(s, "POST", `/math-vocab/admin/units/${s.mathVocabUnitId}/words`, {
        auth: true,
        json: [
          {
            word: "cosine",
            definition: "the ratio of the adjacent side",
            example_sentence: "Cosine of zero is one.",
            part_of_speech: "noun",
          },
          { word: "integer", definition: "a whole number" },
          {
            word: "modulus",
            definition: "the remainder after division",
            example_sentence: null,
            part_of_speech: null,
          },
        ],
      }),
  },
  {
    module: "mathVocab",
    // An import replaces the unit's whole word list rather than adding to it.
    name: "POST /math-vocab/admin/units/{id}/words again, shorter",
    run: (s) =>
      req(s, "POST", `/math-vocab/admin/units/${s.mathVocabUnitId}/words`, {
        auth: true,
        json: [{ word: "integer", definition: "a whole number" }],
      }),
  },
  {
    module: "mathVocab",
    name: "POST /math-vocab/admin/units/{id}/words an object 422 list_type",
    run: (s) =>
      req(s, "POST", `/math-vocab/admin/units/${s.mathVocabUnitId}/words`, {
        auth: true,
        json: {},
      }),
  },
  {
    module: "mathVocab",
    // A bare list parameter, so the offending field is addressed by its index in the body.
    name: "POST /math-vocab/admin/units/{id}/words item without a definition 422",
    run: (s) =>
      req(s, "POST", `/math-vocab/admin/units/${s.mathVocabUnitId}/words`, {
        auth: true,
        json: [{ word: "integer" }],
      }),
  },
  {
    module: "mathVocab",
    name: "POST /math-vocab/admin/units/99999999/words 404",
    run: (s) =>
      req(s, "POST", "/math-vocab/admin/units/99999999/words", {
        auth: true,
        json: [],
      }),
  },
  {
    module: "mathVocab",
    name: "GET /math-vocab/admin/units",
    run: (s) => req(s, "GET", "/math-vocab/admin/units", { auth: true }),
    project: (c) => withoutSideName(onlyMathVocabFixture(c)),
  },
  {
    module: "mathVocab",
    name: "PATCH /math-vocab/admin/units/{id} 200",
    run: (s) =>
      req(s, "PATCH", `/math-vocab/admin/units/${s.mathVocabUnitId}`, {
        auth: true,
        json: { title: `Renamed ${STAMP}-${s.name}`, order_index: 42 },
      }),
    project: withoutSideName,
  },
  {
    module: "mathVocab",
    // `if data.title is not None` — an explicit null is a no-op, not a clear.
    name: "PATCH /math-vocab/admin/units/{id} with nulls changes nothing",
    run: (s) =>
      req(s, "PATCH", `/math-vocab/admin/units/${s.mathVocabUnitId}`, {
        auth: true,
        json: { title: null, order_index: null },
      }),
    project: withoutSideName,
  },
  {
    module: "mathVocab",
    name: "PATCH /math-vocab/admin/units/99999999 404",
    run: (s) =>
      req(s, "PATCH", "/math-vocab/admin/units/99999999", {
        auth: true,
        json: { title: "Nope" },
      }),
  },
  {
    module: "mathVocab",
    name: "DELETE /math-vocab/admin/units/{id} 204",
    run: (s) =>
      req(s, "DELETE", `/math-vocab/admin/units/${s.mathVocabUnitId}`, {
        auth: true,
      }),
  },
  {
    module: "mathVocab",
    name: "DELETE /math-vocab/admin/units/{id} again 404",
    run: (s) =>
      req(s, "DELETE", `/math-vocab/admin/units/${s.mathVocabUnitId}`, {
        auth: true,
      }),
  },
  {
    module: "mathVocab",
    name: "GET the deleted unit 404 (its words and attempts cascaded)",
    run: (s) =>
      req(s, "GET", `/math-vocab/units/${s.mathVocabUnitId}`, asMathStudent(s)),
  },

  // -------------------------------------------------------------------------------------------
  // books — a course with `is_book_course` set, read as a book. The interesting half is the
  // lock chain, which is recomputed from scratch on every read, and the admin half below it,
  // where the handlers check progressively less of the path they were given: chapters are
  // checked against the course, units only against the chapter, lessons only against the unit,
  // and the pool against nothing at all.
  // -------------------------------------------------------------------------------------------

  {
    module: "books",
    name: "books student account (setup)",
    run: async (s) => {
      await req(s, "POST", "/auth/register", {
        json: registerPayload(s, {
          email: booksEmail(s),
          full_name: "Parity Reader",
        }),
      });
      const c = await req(s, "POST", "/auth/login", {
        json: { email: booksEmail(s), password: s.password },
      });
      if (c.status !== 200)
        throw new Error(`student login failed with ${c.status}`);
      s.booksStudent = (c.body as { access_token: string }).access_token;
      return c;
    },
  },
  {
    module: "books",
    name: "GET /books unauthenticated 401",
    run: (s) => req(s, "GET", "/books"),
  },
  {
    module: "books",
    name: "GET /books — the unreleased book is hidden from a student",
    run: (s) => req(s, "GET", "/books", asBookStudent(s)),
    project: onlyBooksFixture,
  },
  {
    module: "books",
    // The route is registered as "" under the prefix, so the slash belongs to no route at all.
    name: "GET /books/ trailing slash",
    run: (s) => req(s, "GET", "/books/", asBookStudent(s)),
  },
  {
    module: "books",
    name: "GET /books/{a plain course} 404",
    run: (s) =>
      req(s, "GET", `/books/${booksFixture!.plainId}`, asBookStudent(s)),
  },
  {
    module: "books",
    name: "GET /books/99999999 404",
    run: (s) => req(s, "GET", "/books/99999999", asBookStudent(s)),
  },
  {
    module: "books",
    name: "GET /books/abc 422",
    run: (s) => req(s, "GET", "/books/abc", asBookStudent(s)),
  },
  {
    module: "books",
    name: "GET /books/{id} unauthenticated 401",
    run: (s) => req(s, "GET", `/books/${booksFixture!.bookId}`),
  },
  {
    module: "books",
    // Nothing finished yet: the easy lessons are open because they always are, medium waits
    // on them, and hard waits on medium.
    name: "GET /books/{id} — the chain still locked",
    run: (s) =>
      req(s, "GET", `/books/${booksFixture!.bookId}`, asBookStudent(s)),
  },
  {
    module: "books",
    // `list_books` filters on `is_published`; reading one book never does.
    name: "GET /books/{the unreleased one} 200",
    run: (s) =>
      req(s, "GET", `/books/${booksFixture!.hiddenId}`, asBookStudent(s)),
  },
  {
    module: "books",
    name: "POST .../complete the first easy lesson",
    run: (s) => {
      const f = booksFixture!;
      return req(
        s,
        "POST",
        completePath(f.bookId, f.chapterOneId, f.unitAId, f.easyOneId),
        asBookStudent(s),
      );
    },
  },
  {
    module: "books",
    // The insert is guarded by a lookup, so a second call answers the same and writes nothing.
    name: "POST .../complete the same lesson again",
    run: (s) => {
      const f = booksFixture!;
      return req(
        s,
        "POST",
        completePath(f.bookId, f.chapterOneId, f.unitAId, f.easyOneId),
        asBookStudent(s),
      );
    },
  },
  {
    module: "books",
    name: "POST .../complete the second easy lesson",
    run: (s) => {
      const f = booksFixture!;
      return req(
        s,
        "POST",
        completePath(f.bookId, f.chapterOneId, f.unitAId, f.easyTwoId),
        asBookStudent(s),
      );
    },
  },
  {
    module: "books",
    name: "GET /books/{id} — the easy lessons unlock medium, not hard",
    run: (s) =>
      req(s, "GET", `/books/${booksFixture!.bookId}`, asBookStudent(s)),
  },
  {
    module: "books",
    name: "POST .../complete the medium lesson",
    run: (s) => {
      const f = booksFixture!;
      return req(
        s,
        "POST",
        completePath(f.bookId, f.chapterOneId, f.unitAId, f.mediumId),
        asBookStudent(s),
      );
    },
  },
  {
    module: "books",
    name: "POST .../complete the hard lesson",
    run: (s) => {
      const f = booksFixture!;
      return req(
        s,
        "POST",
        completePath(f.bookId, f.chapterOneId, f.unitAId, f.hardId),
        asBookStudent(s),
      );
    },
  },
  {
    module: "books",
    // The empty unit stays out of `completed_units`, which wants `unit_total > 0`.
    name: "GET /books/{id} — a finished unit counts once",
    run: (s) =>
      req(s, "GET", `/books/${booksFixture!.bookId}`, asBookStudent(s)),
  },
  {
    module: "books",
    // Nothing about the route consults `is_published`; the lock chain is the only gate, and
    // it lives in the read, not here.
    name: "POST .../complete the unpublished draft 200",
    run: (s) => {
      const f = booksFixture!;
      return req(
        s,
        "POST",
        completePath(f.bookId, f.chapterOneId, f.unitAId, f.draftId),
        asBookStudent(s),
      );
    },
  },
  {
    module: "books",
    name: "POST .../complete under the wrong chapter 404",
    run: (s) => {
      const f = booksFixture!;
      return req(
        s,
        "POST",
        completePath(f.bookId, f.chapterTwoId, f.unitAId, f.easyOneId),
        asBookStudent(s),
      );
    },
  },
  {
    module: "books",
    name: "POST .../complete under the wrong unit 404",
    run: (s) => {
      const f = booksFixture!;
      return req(
        s,
        "POST",
        completePath(f.bookId, f.chapterOneId, f.unitBId, f.easyOneId),
        asBookStudent(s),
      );
    },
  },
  {
    module: "books",
    name: "POST .../complete lesson 99999999 404",
    run: (s) => {
      const f = booksFixture!;
      return req(
        s,
        "POST",
        completePath(f.bookId, f.chapterOneId, f.unitAId, 99999999),
        asBookStudent(s),
      );
    },
  },
  {
    module: "books",
    // Every declared parameter is validated before the handler answers, so both unreadable
    // segments are reported at once, in the order the handler declares them.
    name: "POST .../complete with two unreadable path params 422",
    run: (s) => {
      const f = booksFixture!;
      return req(
        s,
        "POST",
        `/books/abc/chapters/${f.chapterOneId}/units/zz/lessons/${f.easyOneId}/complete`,
        asBookStudent(s),
      );
    },
  },
  {
    module: "books",
    name: "POST .../complete unauthenticated 401",
    run: (s) => {
      const f = booksFixture!;
      return req(
        s,
        "POST",
        completePath(f.bookId, f.chapterOneId, f.unitAId, f.easyOneId),
      );
    },
  },
  {
    module: "books",
    name: "POST /books/{id}/chapters as a student 403",
    run: (s) =>
      req(s, "POST", `/books/${booksFixture!.bookId}/chapters`, {
        ...asBookStudent(s),
        json: { title: "Nope" },
      }),
  },
  {
    module: "books",
    // The guard is a dependency and the body a parameter, so a missing body never gets as far
    // as being reported.
    name: "POST /books/{id}/chapters as a student, no body — still 403",
    run: (s) =>
      req(
        s,
        "POST",
        `/books/${booksFixture!.bookId}/chapters`,
        asBookStudent(s),
      ),
  },
  {
    module: "books",
    name: "PATCH /books/{id}/chapters/{id} as a student 403",
    run: (s) => {
      const f = booksFixture!;
      return req(s, "PATCH", `/books/${f.bookId}/chapters/${f.chapterOneId}`, {
        ...asBookStudent(s),
        json: { title: "Nope" },
      });
    },
  },
  {
    module: "books",
    name: "DELETE /books/{id}/chapters/{id} as a student 403",
    run: (s) => {
      const f = booksFixture!;
      return req(
        s,
        "DELETE",
        `/books/${f.bookId}/chapters/${f.chapterOneId}`,
        asBookStudent(s),
      );
    },
  },
  {
    module: "books",
    name: "POST .../units as a student 403",
    run: (s) => {
      const f = booksFixture!;
      return req(
        s,
        "POST",
        `/books/${f.bookId}/chapters/${f.chapterOneId}/units`,
        { ...asBookStudent(s), json: { title: "Nope" } },
      );
    },
  },
  {
    module: "books",
    name: "POST .../lessons as a student 403",
    run: (s) => {
      const f = booksFixture!;
      return req(
        s,
        "POST",
        `/books/${f.bookId}/chapters/${f.chapterOneId}/units/${f.unitAId}/lessons`,
        { ...asBookStudent(s), json: { title: "Nope" } },
      );
    },
  },
  {
    module: "books",
    name: "POST .../pool/bulk as a student 403",
    run: (s) => {
      const f = booksFixture!;
      return req(
        s,
        "POST",
        `/books/${f.bookId}/chapters/${f.chapterOneId}/units/${f.unitAId}/pool/bulk`,
        { ...asBookStudent(s), json: { question_ids: [] } },
      );
    },
  },
  {
    module: "books",
    name: "DELETE .../pool/{question_id} as a student 403",
    run: (s) => {
      const f = booksFixture!;
      return req(
        s,
        "DELETE",
        `/books/${f.bookId}/chapters/${f.chapterOneId}/units/${f.unitAId}/pool/${f.questionIds[0]}`,
        asBookStudent(s),
      );
    },
  },
  {
    module: "books",
    name: "promote to admin + login (setup)",
    run: async (s) => {
      await req(s, "POST", "/auth/register", { json: registerPayload(s) });
      await sql`UPDATE users SET role = 'ADMIN' WHERE email = ${s.email}`;
      const c = await req(s, "POST", "/auth/login", {
        json: { email: s.email, password: s.password },
      });
      if (c.status !== 200)
        throw new Error(`admin login failed with ${c.status}`);
      s.access = (c.body as { access_token: string }).access_token;
      return c;
    },
  },
  {
    module: "books",
    name: "GET /books as an admin — the unreleased book is listed",
    run: (s) => req(s, "GET", "/books", { auth: true }),
    project: onlyBooksFixture,
  },
  {
    module: "books",
    // An admin sees the draft, nothing is ever locked for them — and because the completion
    // lookup is skipped entirely, nothing is ever marked finished either.
    name: "GET /books/{id} as an admin — the draft shows, nothing locks",
    run: (s) => req(s, "GET", `/books/${booksFixture!.bookId}`, { auth: true }),
  },
  {
    module: "books",
    name: "POST /books/{a plain course}/chapters 404",
    run: (s) =>
      req(s, "POST", `/books/${booksFixture!.plainId}/chapters`, {
        auth: true,
        json: { title: "Nope" },
      }),
  },
  {
    module: "books",
    name: "POST /books/99999999/chapters 404",
    run: (s) =>
      req(s, "POST", "/books/99999999/chapters", {
        auth: true,
        json: { title: "Nope" },
      }),
  },
  {
    module: "books",
    // No maximum is computed anywhere: the chapter lands at exactly the index it was given.
    name: "POST /books/{id}/chapters 201",
    run: async (s) => {
      const c = await req(
        s,
        "POST",
        `/books/${booksFixture!.bookId}/chapters`,
        {
          auth: true,
          json: {
            title: "Chapter Three",
            description: "made through the API",
            order_index: 2,
          },
        },
      );
      const id = (c.body as { id?: number } | null)?.id;
      if (typeof id === "number") s.booksChapterId = id;
      return c;
    },
  },
  {
    module: "books",
    name: "POST /books/{id}/chapters without a title 422",
    run: (s) =>
      req(s, "POST", `/books/${booksFixture!.bookId}/chapters`, {
        auth: true,
        json: {},
      }),
  },
  {
    module: "books",
    name: "PATCH /books/{id}/chapters/{id} 200",
    run: (s) =>
      req(
        s,
        "PATCH",
        `/books/${booksFixture!.bookId}/chapters/${s.booksChapterId}`,
        {
          auth: true,
          json: { title: "Chapter Three, renamed", order_index: 5 },
        },
      ),
  },
  {
    module: "books",
    // `exclude_none=True`, so an explicit null is a no-op rather than a clear — and a patch
    // with nothing left in it writes no row at all.
    name: "PATCH /books/{id}/chapters/{id} with nulls changes nothing",
    run: (s) =>
      req(
        s,
        "PATCH",
        `/books/${booksFixture!.bookId}/chapters/${s.booksChapterId}`,
        {
          auth: true,
          json: { title: null, description: null, order_index: null },
        },
      ),
  },
  {
    module: "books",
    // Unlike the routes below it, this one does check the chapter against the course.
    name: "PATCH .../chapters/{id} under the wrong course 404",
    run: (s) =>
      req(
        s,
        "PATCH",
        `/books/${booksFixture!.plainId}/chapters/${s.booksChapterId}`,
        { auth: true, json: { title: "Nope" } },
      ),
  },
  {
    module: "books",
    name: "PATCH .../chapters/99999999 404",
    run: (s) =>
      req(s, "PATCH", `/books/${booksFixture!.bookId}/chapters/99999999`, {
        auth: true,
        json: { title: "Nope" },
      }),
  },
  {
    module: "books",
    name: "POST .../chapters/{id}/units 201",
    run: async (s) => {
      const c = await req(
        s,
        "POST",
        `/books/${booksFixture!.bookId}/chapters/${s.booksChapterId}/units`,
        {
          auth: true,
          json: {
            title: "Unit C",
            description: "made through the API",
            order_index: 3,
          },
        },
      );
      const id = (c.body as { id?: number } | null)?.id;
      if (typeof id === "number") s.booksUnitId = id;
      return c;
    },
  },
  {
    module: "books",
    name: "POST .../chapters/99999999/units 404",
    run: (s) =>
      req(s, "POST", `/books/${booksFixture!.bookId}/chapters/99999999/units`, {
        auth: true,
        json: { title: "Nope" },
      }),
  },
  {
    module: "books",
    // From here down the course id in the path is parsed and then ignored, so a course that
    // is not even a book still reaches the unit.
    name: "PATCH .../units/{id} — the course id is never checked",
    run: (s) =>
      req(
        s,
        "PATCH",
        `/books/${booksFixture!.plainId}/chapters/${s.booksChapterId}/units/${s.booksUnitId}`,
        { auth: true, json: { title: "Unit C, renamed", order_index: 4 } },
      ),
  },
  {
    module: "books",
    // The chapter, on the other hand, is: the unit is looked up by id *and* topic.
    name: "PATCH .../units/{id} under the wrong chapter 404",
    run: (s) =>
      req(
        s,
        "PATCH",
        `/books/${booksFixture!.bookId}/chapters/${booksFixture!.chapterTwoId}/units/${s.booksUnitId}`,
        { auth: true, json: { title: "Nope" } },
      ),
  },
  {
    module: "books",
    name: "PATCH .../units/{id} with nulls changes nothing",
    run: (s) =>
      req(
        s,
        "PATCH",
        `/books/${booksFixture!.bookId}/chapters/${s.booksChapterId}/units/${s.booksUnitId}`,
        {
          auth: true,
          json: { title: null, description: null, order_index: null },
        },
      ),
  },
  {
    module: "books",
    name: "PATCH .../units/99999999 404",
    run: (s) =>
      req(
        s,
        "PATCH",
        `/books/${booksFixture!.bookId}/chapters/${s.booksChapterId}/units/99999999`,
        { auth: true, json: { title: "Nope" } },
      ),
  },
  {
    module: "books",
    // The created lesson is answered with the same model the book read uses, both flags off.
    name: "POST .../units/{id}/lessons 201",
    run: async (s) => {
      const c = await req(
        s,
        "POST",
        `/books/${booksFixture!.bookId}/chapters/${s.booksChapterId}/units/${s.booksUnitId}/lessons`,
        {
          auth: true,
          json: {
            title: "Lesson One",
            difficulty: "hard",
            video_url: "https://example.com/v.mp4",
            text_content: "Some text.",
            task_json: '{"kind":"drag"}',
            order_index: 1,
          },
        },
      );
      const id = (c.body as { id?: number } | null)?.id;
      if (typeof id === "number") s.booksLessonId = id;
      return c;
    },
  },
  {
    module: "books",
    // `difficulty` is a bare `str`, so a word the lock chain has never heard of is stored
    // happily — and, being neither medium nor hard, is never locked.
    name: "POST .../lessons with a nonsense difficulty and a lax boolean",
    run: (s) =>
      req(
        s,
        "POST",
        `/books/${booksFixture!.bookId}/chapters/${s.booksChapterId}/units/${s.booksUnitId}/lessons`,
        {
          auth: true,
          json: {
            title: "Lesson Two",
            difficulty: "banana",
            is_published: "no",
          },
        },
      ),
  },
  {
    module: "books",
    name: "POST .../lessons with an unreadable boolean 422",
    run: (s) =>
      req(
        s,
        "POST",
        `/books/${booksFixture!.bookId}/chapters/${s.booksChapterId}/units/${s.booksUnitId}/lessons`,
        { auth: true, json: { title: "Nope", is_published: "maybe" } },
      ),
  },
  {
    module: "books",
    name: "POST .../lessons without a title 422",
    run: (s) =>
      req(
        s,
        "POST",
        `/books/${booksFixture!.bookId}/chapters/${s.booksChapterId}/units/${s.booksUnitId}/lessons`,
        { auth: true, json: {} },
      ),
  },
  {
    module: "books",
    name: "POST .../units/99999999/lessons 404",
    run: (s) =>
      req(
        s,
        "POST",
        `/books/${booksFixture!.bookId}/chapters/${s.booksChapterId}/units/99999999/lessons`,
        { auth: true, json: { title: "Nope" } },
      ),
  },
  {
    module: "books",
    name: "PATCH .../lessons/{id} 200",
    run: (s) =>
      req(
        s,
        "PATCH",
        `/books/${booksFixture!.bookId}/chapters/${s.booksChapterId}/units/${s.booksUnitId}/lessons/${s.booksLessonId}`,
        {
          auth: true,
          json: {
            title: "Lesson One, renamed",
            difficulty: "easy",
            is_published: false,
            task_json: null,
          },
        },
      ),
  },
  {
    module: "books",
    name: "PATCH .../lessons/{id} with nulls changes nothing",
    run: (s) =>
      req(
        s,
        "PATCH",
        `/books/${booksFixture!.bookId}/chapters/${s.booksChapterId}/units/${s.booksUnitId}/lessons/${s.booksLessonId}`,
        {
          auth: true,
          json: { title: null, order_index: null, is_published: null },
        },
      ),
  },
  {
    module: "books",
    name: "PATCH .../lessons/{id} under the wrong unit 404",
    run: (s) =>
      req(
        s,
        "PATCH",
        `/books/${booksFixture!.bookId}/chapters/${s.booksChapterId}/units/${booksFixture!.unitBId}/lessons/${s.booksLessonId}`,
        { auth: true, json: { title: "Nope" } },
      ),
  },
  {
    module: "books",
    // The set of ids already pooled is read once and never grown, so the same id listed twice
    // is inserted twice and counted twice.
    name: "POST .../pool/bulk with a repeated id — added once per repeat",
    run: (s) => {
      const q = booksFixture!.questionIds;
      return req(
        s,
        "POST",
        `/books/${booksFixture!.bookId}/chapters/${s.booksChapterId}/units/${s.booksUnitId}/pool/bulk`,
        { auth: true, json: { question_ids: [q[0], q[1], q[0]] } },
      );
    },
  },
  {
    module: "books",
    name: "POST .../pool/bulk again — nothing new",
    run: (s) => {
      const q = booksFixture!.questionIds;
      return req(
        s,
        "POST",
        `/books/${booksFixture!.bookId}/chapters/${s.booksChapterId}/units/${s.booksUnitId}/pool/bulk`,
        { auth: true, json: { question_ids: [q[0], q[1]] } },
      );
    },
  },
  {
    module: "books",
    name: "POST .../pool/bulk with an empty list",
    run: (s) =>
      req(
        s,
        "POST",
        `/books/${booksFixture!.bookId}/chapters/${s.booksChapterId}/units/${s.booksUnitId}/pool/bulk`,
        { auth: true, json: { question_ids: [] } },
      ),
  },
  {
    module: "books",
    name: "POST .../pool/bulk without question_ids 422",
    run: (s) =>
      req(
        s,
        "POST",
        `/books/${booksFixture!.bookId}/chapters/${s.booksChapterId}/units/${s.booksUnitId}/pool/bulk`,
        { auth: true, json: {} },
      ),
  },
  {
    module: "books",
    name: "POST .../units/99999999/pool/bulk 404",
    run: (s) =>
      req(
        s,
        "POST",
        `/books/${booksFixture!.bookId}/chapters/${s.booksChapterId}/units/99999999/pool/bulk`,
        { auth: true, json: { question_ids: [] } },
      ),
  },
  {
    module: "books",
    name: "DELETE .../pool/{question_id} 204",
    run: (s) =>
      req(
        s,
        "DELETE",
        `/books/${booksFixture!.bookId}/chapters/${s.booksChapterId}/units/${s.booksUnitId}/pool/${booksFixture!.questionIds[0]}`,
        { auth: true },
      ),
  },
  {
    module: "books",
    // Nothing is looked up first — not the unit, not the row — so a delete that removes
    // nothing is indistinguishable from one that removed two rows a moment ago.
    name: "DELETE .../pool/{question_id} again — still 204",
    run: (s) =>
      req(
        s,
        "DELETE",
        `/books/${booksFixture!.bookId}/chapters/${s.booksChapterId}/units/${s.booksUnitId}/pool/${booksFixture!.questionIds[0]}`,
        { auth: true },
      ),
  },
  {
    module: "books",
    name: "DELETE .../units/99999999/pool/99999999 — still 204",
    run: (s) =>
      req(
        s,
        "DELETE",
        `/books/${booksFixture!.bookId}/chapters/${s.booksChapterId}/units/99999999/pool/99999999`,
        { auth: true },
      ),
  },
  {
    module: "books",
    name: "DELETE .../lessons/{id} 204",
    run: (s) =>
      req(
        s,
        "DELETE",
        `/books/${booksFixture!.bookId}/chapters/${s.booksChapterId}/units/${s.booksUnitId}/lessons/${s.booksLessonId}`,
        { auth: true },
      ),
  },
  {
    module: "books",
    name: "DELETE .../lessons/{id} again 404",
    run: (s) =>
      req(
        s,
        "DELETE",
        `/books/${booksFixture!.bookId}/chapters/${s.booksChapterId}/units/${s.booksUnitId}/lessons/${s.booksLessonId}`,
        { auth: true },
      ),
  },
  {
    module: "books",
    name: "DELETE .../units/{id} 204 (its lessons and pool cascade)",
    run: (s) =>
      req(
        s,
        "DELETE",
        `/books/${booksFixture!.bookId}/chapters/${s.booksChapterId}/units/${s.booksUnitId}`,
        { auth: true },
      ),
  },
  {
    module: "books",
    name: "DELETE .../units/{id} again 404",
    run: (s) =>
      req(
        s,
        "DELETE",
        `/books/${booksFixture!.bookId}/chapters/${s.booksChapterId}/units/${s.booksUnitId}`,
        { auth: true },
      ),
  },
  {
    module: "books",
    name: "DELETE .../chapters/{id} 204",
    run: (s) =>
      req(
        s,
        "DELETE",
        `/books/${booksFixture!.bookId}/chapters/${s.booksChapterId}`,
        { auth: true },
      ),
  },
  {
    module: "books",
    name: "DELETE .../chapters/{id} again 404",
    run: (s) =>
      req(
        s,
        "DELETE",
        `/books/${booksFixture!.bookId}/chapters/${s.booksChapterId}`,
        { auth: true },
      ),
  },
  {
    module: "books",
    // And the book is back to the shape the fixture built, which is what makes the whole
    // admin half above safe to run twice.
    name: "GET /books/{id} — the book after the admin half",
    run: (s) =>
      req(s, "GET", `/books/${booksFixture!.bookId}`, asBookStudent(s)),
  },

  // -------------------------------------------------------------------------------------------
  // courses — the video half of the platform: topics of lessons, each topic with a pool of
  // questions a student draws twenty of. Almost every read is a ladder recomputed from scratch
  // (enrolled? first topic? previous homework passed?), and almost every admin write checks less
  // of the path than it was given — completing a lesson ignores both the course and the topic
  // in its URL, and reviewing an attempt echoes the topic back without ever looking at it.
  // -------------------------------------------------------------------------------------------

  {
    module: "courses",
    name: "courses student account (setup)",
    run: async (s) => {
      const r = await req(s, "POST", "/auth/register", {
        json: registerPayload(s, {
          email: coursesEmail(s),
          full_name: "Parity Learner",
        }),
      });
      if (r.status === 201) s.coursesStudentId = (r.body as { id: number }).id;
      const c = await req(s, "POST", "/auth/login", {
        json: { email: coursesEmail(s), password: s.password },
      });
      if (c.status !== 200)
        throw new Error(`student login failed with ${c.status}`);
      s.coursesStudent = (c.body as { access_token: string }).access_token;
      return c;
    },
  },
  {
    module: "courses",
    name: "GET /courses unauthenticated 401",
    run: (s) => req(s, "GET", "/courses"),
  },
  {
    module: "courses",
    name: "GET /courses — the unpublished course is hidden from a student",
    run: (s) => req(s, "GET", "/courses", asLearner(s)),
    project: onlyCoursesFixture,
  },
  {
    module: "courses",
    // The route is registered as "" under the prefix, so the slash belongs to no route at all.
    name: "GET /courses/ trailing slash",
    run: (s) => req(s, "GET", "/courses/", asLearner(s)),
  },
  {
    module: "courses",
    name: "GET /courses/99999999 404",
    run: (s) => req(s, "GET", "/courses/99999999", asLearner(s)),
  },
  {
    module: "courses",
    name: "GET /courses/abc 422",
    run: (s) => req(s, "GET", "/courses/abc", asLearner(s)),
  },
  {
    module: "courses",
    // `lesson_count` here counts the draft too — the topic read below counts published only.
    name: "GET /courses/{id} — topic two is behind the paywall",
    run: (s) =>
      req(s, "GET", `/courses/${coursesFixture!.courseId}`, asLearner(s)),
  },
  {
    module: "courses",
    // `list_courses` filters on `is_published`; reading one course never does.
    name: "GET /courses/{the unpublished one} 200",
    run: (s) =>
      req(s, "GET", `/courses/${coursesFixture!.hiddenId}`, asLearner(s)),
  },
  {
    module: "courses",
    name: "GET /courses/{other course}/topics/{topic} 404",
    run: (s) =>
      req(
        s,
        "GET",
        `/courses/${coursesFixture!.otherId}/topics/${coursesFixture!.topicOneId}`,
        asLearner(s),
      ),
  },
  {
    module: "courses",
    name: "GET /courses/abc/topics/xyz 422 names both",
    run: (s) => req(s, "GET", "/courses/abc/topics/xyz", asLearner(s)),
  },
  {
    module: "courses",
    name: "GET .../topics/{one} — the first lesson is free, the second is not",
    run: (s) =>
      req(s, "GET", coursePath(coursesFixture!.topicOneId), asLearner(s)),
  },
  {
    module: "courses",
    // Position is counted per topic, not across the course, so topic two's only lesson is free
    // for exactly the same reason topic one's first one is.
    name: "GET .../topics/{two} — one free lesson again",
    run: (s) =>
      req(s, "GET", coursePath(coursesFixture!.topicTwoId), asLearner(s)),
  },
  {
    module: "courses",
    name: "POST .../lessons/{A}/complete — ten coins",
    run: (s) =>
      req(
        s,
        "POST",
        `${coursePath(coursesFixture!.topicOneId)}/lessons/${coursesFixture!.lessonAId}/complete`,
        asLearner(s),
      ),
  },
  {
    module: "courses",
    // The insert is guarded by a lookup, so a repeat answers with the first completion's
    // timestamp and pays nothing.
    name: "POST .../lessons/{A}/complete again — nothing",
    run: (s) =>
      req(
        s,
        "POST",
        `${coursePath(coursesFixture!.topicOneId)}/lessons/${coursesFixture!.lessonAId}/complete`,
        asLearner(s),
      ),
  },
  {
    module: "courses",
    // The course and topic in the path are parsed and then ignored: a lesson of topic one is
    // completed perfectly well through a URL naming a different course and topic two.
    name: "POST .../lessons/{A}/complete through the wrong course",
    run: (s) =>
      req(
        s,
        "POST",
        `/courses/${coursesFixture!.otherId}/topics/${coursesFixture!.topicTwoId}/lessons/${coursesFixture!.lessonAId}/complete`,
        asLearner(s),
      ),
  },
  {
    module: "courses",
    // And the lesson id is not checked either, so an unknown one is a foreign key violation
    // that nobody catches — a bare 500, on both sides.
    name: "POST .../lessons/99999999/complete 500",
    run: (s) =>
      req(
        s,
        "POST",
        `${coursePath(coursesFixture!.topicOneId)}/lessons/99999999/complete`,
        asLearner(s),
      ),
  },
  {
    module: "courses",
    name: "GET .../topics/{one} — lesson A now reads as completed",
    run: (s) =>
      req(s, "GET", coursePath(coursesFixture!.topicOneId), asLearner(s)),
  },
  {
    module: "courses",
    name: "POST .../topics/{two}/homework/start 403 — past the free window",
    run: (s) =>
      req(
        s,
        "POST",
        `${coursePath(coursesFixture!.topicTwoId)}/homework/start`,
        asLearner(s),
      ),
  },
  {
    module: "courses",
    name: "POST .../topics/{elsewhere}/homework/start 404",
    run: (s) =>
      req(
        s,
        "POST",
        `/courses/${coursesFixture!.otherId}/topics/${coursesFixture!.topicTwoId}/homework/start`,
        asLearner(s),
      ),
  },
  {
    module: "courses",
    // Six rows in the pool, two of them blank: the draw is four, and never a blank one.
    name: "POST .../topics/{one}/homework/start — the blanks are skipped",
    run: async (s) => {
      const c = await req(
        s,
        "POST",
        `${coursePath(coursesFixture!.topicOneId)}/homework/start`,
        asLearner(s),
      );
      const body = c.body as { attempt_id?: number; question_ids?: number[] };
      if (c.status === 200) {
        s.coursesAttemptId = body.attempt_id!;
        s.coursesQuestionIds = [...body.question_ids!].sort((a, b) => a - b);
      }
      return c;
    },
    project: sortedQuestionIds,
  },
  {
    module: "courses",
    name: "GET .../homework/{attempt}/questions",
    run: (s) =>
      req(
        s,
        "GET",
        `${coursePath(coursesFixture!.topicOneId)}/homework/${s.coursesAttemptId}/questions`,
        asLearner(s),
      ),
    project: sortedById,
  },
  {
    module: "courses",
    // Three right out of four, whichever three the draw happened to put first by id — 75%,
    // which is the pass mark with room to spare.
    name: "POST .../homework/{attempt}/submit",
    run: (s) =>
      req(
        s,
        "POST",
        `${coursePath(coursesFixture!.topicOneId)}/homework/${s.coursesAttemptId}/submit`,
        {
          ...asLearner(s),
          json: {
            answers: s.coursesQuestionIds.map((question_id, i) => ({
              question_id,
              answer: i < 3 ? "A" : "B",
            })),
          },
        },
      ),
  },
  {
    module: "courses",
    // The lookup requires `completed_at IS NULL`, so the attempt is gone the moment it is in.
    name: "POST .../homework/{attempt}/submit again 404",
    run: (s) =>
      req(
        s,
        "POST",
        `${coursePath(coursesFixture!.topicOneId)}/homework/${s.coursesAttemptId}/submit`,
        { ...asLearner(s), json: { answers: [] } },
      ),
  },
  {
    module: "courses",
    name: "POST .../topics/{two}/homework/{attempt}/submit 404 — wrong topic",
    run: (s) =>
      req(
        s,
        "POST",
        `${coursePath(coursesFixture!.topicTwoId)}/homework/${s.coursesAttemptId}/submit`,
        { ...asLearner(s), json: { answers: [] } },
      ),
  },
  {
    module: "courses",
    name: "GET .../homework/attempts",
    run: (s) =>
      req(
        s,
        "GET",
        `${coursePath(coursesFixture!.topicOneId)}/homework/attempts`,
        asLearner(s),
      ),
    project: maskTimeSpent,
  },
  {
    module: "courses",
    name: "GET .../homework/{attempt}/review",
    run: (s) =>
      req(
        s,
        "GET",
        `${coursePath(coursesFixture!.topicOneId)}/homework/${s.coursesAttemptId}/review`,
        asLearner(s),
      ),
  },
  {
    module: "courses",
    // The topic is never looked up, so whatever the path says is what comes back.
    name: "GET .../topics/{two}/homework/{attempt}/review echoes topic two",
    run: (s) =>
      req(
        s,
        "GET",
        `${coursePath(coursesFixture!.topicTwoId)}/homework/${s.coursesAttemptId}/review`,
        asLearner(s),
      ),
  },
  {
    module: "courses",
    // Submitting the homework marks every published lesson of the topic finished — the draft
    // is left alone, and so is topic two's lesson.
    name: "GET .../topics/{one} — the submit completed the lessons",
    run: (s) =>
      req(s, "GET", coursePath(coursesFixture!.topicOneId), asLearner(s)),
  },
  {
    module: "courses",
    // A passed homework is not a substitute for an enrolment: the paywall is checked first and
    // topic two stays shut.
    name: "GET /courses/{id} — passing topic one does not open topic two",
    run: (s) =>
      req(s, "GET", `/courses/${coursesFixture!.courseId}`, asLearner(s)),
  },

  {
    module: "courses",
    name: "POST /courses as a student 403",
    run: (s) =>
      req(s, "POST", "/courses", {
        ...asLearner(s),
        json: { title: "Nope" },
      }),
  },
  {
    module: "courses",
    name: "DELETE /courses/{id} as a student 403",
    run: (s) =>
      req(s, "DELETE", `/courses/${coursesFixture!.courseId}`, asLearner(s)),
  },
  {
    module: "courses",
    name: "GET /courses/{id}/enrollments as a student 403",
    run: (s) =>
      req(
        s,
        "GET",
        `/courses/${coursesFixture!.courseId}/enrollments`,
        asLearner(s),
      ),
  },
  {
    module: "courses",
    name: "GET /courses/{id}/progress as a student 403",
    run: (s) =>
      req(
        s,
        "GET",
        `/courses/${coursesFixture!.courseId}/progress`,
        asLearner(s),
      ),
  },
  {
    module: "courses",
    // Registered before `/{course_id}`, so "admin" is not read as a course id. The harness
    // never calls it as an admin: it would rewrite the stored options of every pooled
    // multiple-choice question in the database.
    name: "POST /courses/admin/shuffle-pool-options as a student 403",
    run: (s) =>
      req(s, "POST", "/courses/admin/shuffle-pool-options", asLearner(s)),
  },

  {
    module: "courses",
    name: "promote to admin + login (setup)",
    run: async (s) => {
      await req(s, "POST", "/auth/register", { json: registerPayload(s) });
      await sql`UPDATE users SET role = 'ADMIN' WHERE email = ${s.email}`;
      const c = await req(s, "POST", "/auth/login", {
        json: { email: s.email, password: s.password },
      });
      if (c.status !== 200)
        throw new Error(`admin login failed with ${c.status}`);
      s.access = (c.body as { access_token: string }).access_token;
      return c;
    },
  },
  {
    module: "courses",
    name: "GET /courses as an admin — the unpublished course is listed",
    run: (s) => req(s, "GET", "/courses", { auth: true }),
    project: onlyCoursesFixture,
  },
  {
    module: "courses",
    // An admin is treated as enrolled, so nothing is ever locked or paywalled for them.
    name: "GET /courses/{id} as an admin — nothing locks",
    run: (s) => req(s, "GET", `/courses/${coursesFixture!.courseId}`, { auth: true }),
  },
  // An attempt belongs to the student who started it, and an admin is not a special case:
  // both reads look it up by id *and* user, so for anyone else it simply is not there.
  {
    module: "courses",
    name: "GET .../homework/{attempt}/questions as the wrong user 404",
    run: (s) =>
      req(
        s,
        "GET",
        `${coursePath(coursesFixture!.topicOneId)}/homework/${s.coursesAttemptId}/questions`,
        { auth: true },
      ),
  },
  {
    module: "courses",
    name: "GET .../homework/{attempt}/review as the wrong user 404",
    run: (s) =>
      req(
        s,
        "GET",
        `${coursePath(coursesFixture!.topicOneId)}/homework/${s.coursesAttemptId}/review`,
        { auth: true },
      ),
  },
  {
    module: "courses",
    name: "POST .../topics/{two}/homework/start 400 — the pool is empty",
    run: (s) =>
      req(
        s,
        "POST",
        `${coursePath(coursesFixture!.topicTwoId)}/homework/start`,
        { auth: true },
      ),
  },
  {
    module: "courses",
    // The same 400, and deliberately so: a pool of nothing but unusable questions must not
    // hand back a homework of nothing.
    name: "POST .../topics/{three}/homework/start 400 — every question is blank",
    run: (s) =>
      req(
        s,
        "POST",
        `${coursePath(coursesFixture!.topicThreeId)}/homework/start`,
        { auth: true },
      ),
  },
  {
    module: "courses",
    name: "GET .../topics/{one}/pool — stems cut to a hundred characters",
    run: (s) =>
      req(s, "GET", `${coursePath(coursesFixture!.topicOneId)}/pool`, {
        auth: true,
      }),
  },

  {
    module: "courses",
    name: "POST /courses 201",
    run: async (s) => {
      const c = await req(s, "POST", "/courses", {
        auth: true,
        json: {
          title: `Parity Created ${COURSES_NEEDLE}`,
          description: "Created through the admin API",
          order_index: 7,
        },
      });
      if (c.status === 201) {
        s.coursesCourseId = (c.body as { id: number }).id;
        coursesCreated.push(s.coursesCourseId!);
      }
      return c;
    },
  },
  {
    module: "courses",
    name: "POST /courses without a title 422",
    run: (s) => req(s, "POST", "/courses", { auth: true, json: {} }),
  },
  {
    module: "courses",
    // `model_dump(exclude_none=True)` on an empty patch leaves nothing to set, so the handler
    // issues no UPDATE at all and answers with the row as it stands.
    name: "PATCH /courses/{created} with an empty body",
    run: (s) =>
      req(s, "PATCH", `/courses/${s.coursesCourseId}`, {
        auth: true,
        json: {},
      }),
  },
  {
    module: "courses",
    name: "PATCH /courses/{created} — an explicit null is not a change",
    run: (s) =>
      req(s, "PATCH", `/courses/${s.coursesCourseId}`, {
        auth: true,
        json: {
          title: `Parity Renamed ${COURSES_NEEDLE}`,
          description: null,
          is_published: false,
        },
      }),
  },
  {
    module: "courses",
    name: "PATCH /courses/99999999 404",
    run: (s) =>
      req(s, "PATCH", "/courses/99999999", {
        auth: true,
        json: { title: "Nowhere" },
      }),
  },
  {
    module: "courses",
    name: "POST /courses/{created}/topics 201",
    run: async (s) => {
      const c = await req(s, "POST", `/courses/${s.coursesCourseId}/topics`, {
        auth: true,
        json: {
          title: "Created Topic",
          description: "Made through the admin API",
          order_index: 0,
        },
      });
      if (c.status === 201) s.coursesTopicId = (c.body as { id: number }).id;
      return c;
    },
  },
  {
    module: "courses",
    name: "POST /courses/99999999/topics 404",
    run: (s) =>
      req(s, "POST", "/courses/99999999/topics", {
        auth: true,
        json: { title: "Nowhere" },
      }),
  },
  {
    module: "courses",
    name: "PATCH /courses/{created}/topics/{created}",
    run: (s) =>
      req(
        s,
        "PATCH",
        `/courses/${s.coursesCourseId}/topics/${s.coursesTopicId}`,
        { auth: true, json: { title: "Created Topic renamed", order_index: null } },
      ),
  },
  {
    module: "courses",
    // A lesson create answers from the in-memory object, so its three student-facing flags are
    // whatever the schema defaults say — never this admin's real state.
    name: "POST .../topics/{created}/lessons 201",
    run: async (s) => {
      const c = await req(
        s,
        "POST",
        `/courses/${s.coursesCourseId}/topics/${s.coursesTopicId}/lessons`,
        {
          auth: true,
          json: {
            title: "Created Lesson",
            video_url: "https://videos.example/created",
            duration_minutes: 9,
            order_index: 0,
          },
        },
      );
      if (c.status === 201) s.coursesLessonId = (c.body as { id: number }).id;
      return c;
    },
  },
  {
    module: "courses",
    // The course id is never checked on a lesson write — only the topic is.
    name: "PATCH .../lessons/{created} through the wrong course",
    run: (s) =>
      req(
        s,
        "PATCH",
        `/courses/${coursesFixture!.otherId}/topics/${s.coursesTopicId}/lessons/${s.coursesLessonId}`,
        { auth: true, json: { description: "Now with a description", video_url: null } },
      ),
  },
  {
    module: "courses",
    name: "PATCH .../lessons/{created} through the wrong topic 404",
    run: (s) =>
      req(
        s,
        "PATCH",
        `/courses/${s.coursesCourseId}/topics/${coursesFixture!.topicOneId}/lessons/${s.coursesLessonId}`,
        { auth: true, json: { title: "Nowhere" } },
      ),
  },

  {
    module: "courses",
    name: "POST .../topics/{created}/pool 201",
    run: (s) =>
      req(
        s,
        "POST",
        `/courses/${s.coursesCourseId}/topics/${s.coursesTopicId}/pool`,
        { auth: true, json: { question_id: coursesFixture!.goodIds[0] } },
      ),
  },
  {
    module: "courses",
    name: "POST .../pool the same question again 400",
    run: (s) =>
      req(
        s,
        "POST",
        `/courses/${s.coursesCourseId}/topics/${s.coursesTopicId}/pool`,
        { auth: true, json: { question_id: coursesFixture!.goodIds[0] } },
      ),
  },
  {
    module: "courses",
    name: "POST .../pool with an unknown question 404",
    run: (s) =>
      req(
        s,
        "POST",
        `/courses/${s.coursesCourseId}/topics/${s.coursesTopicId}/pool`,
        { auth: true, json: { question_id: 99999999 } },
      ),
  },
  {
    module: "courses",
    // The set of ids already there grows as the list is walked, so a duplicate inside one
    // request is added once and skipped once.
    name: "POST .../pool/bulk — added, skipped and missing",
    run: (s) =>
      req(
        s,
        "POST",
        `/courses/${s.coursesCourseId}/topics/${s.coursesTopicId}/pool/bulk`,
        {
          auth: true,
          json: {
            question_ids: [
              coursesFixture!.goodIds[0],
              coursesFixture!.goodIds[1],
              coursesFixture!.goodIds[1],
              99999999,
            ],
          },
        },
      ),
  },
  {
    module: "courses",
    name: "GET .../topics/{created}/pool after the bulk add",
    run: (s) =>
      req(
        s,
        "GET",
        `/courses/${s.coursesCourseId}/topics/${s.coursesTopicId}/pool`,
        { auth: true },
      ),
  },
  {
    module: "courses",
    name: "DELETE .../pool/{question} 204",
    run: (s) =>
      req(
        s,
        "DELETE",
        `/courses/${s.coursesCourseId}/topics/${s.coursesTopicId}/pool/${coursesFixture!.goodIds[0]}`,
        { auth: true },
      ),
  },
  {
    module: "courses",
    name: "DELETE .../pool/{question} again 404",
    run: (s) =>
      req(
        s,
        "DELETE",
        `/courses/${s.coursesCourseId}/topics/${s.coursesTopicId}/pool/${coursesFixture!.goodIds[0]}`,
        { auth: true },
      ),
  },

  {
    module: "courses",
    name: "POST .../questions/import with nothing to import",
    run: (s) =>
      req(
        s,
        "POST",
        `/courses/${s.coursesCourseId}/topics/${s.coursesTopicId}/questions/import`,
        { auth: true, json: { questions: [] } },
      ),
  },
  {
    module: "courses",
    // Three items: a plain multiple choice, a grid-in sharing the first one's passage, and one
    // whose type is not in the map — a bare `str` in the request schema, so that is a per-item
    // error string and not a 422 for the whole request.
    name: "POST .../questions/import — two land, one is an error string",
    run: async (s) => {
      const passage_text = `  A passage worth sharing ${COURSES_NEEDLE}  `;
      const c = await req(
        s,
        "POST",
        `/courses/${s.coursesCourseId}/topics/${s.coursesTopicId}/questions/import`,
        {
          auth: true,
          json: {
            questions: [
              {
                question_text: `Imported question one ${COURSES_NEEDLE}`,
                question_type: "multiple_choice",
                options: [
                  { id: "A", text: "first", image_url: null },
                  { id: "B", text: "second", image_url: null },
                ],
                correct_answer: ["A"],
                difficulty: "hard",
                domain: "algebra",
                explanation: "The first one.",
                passage_text,
              },
              {
                question_text: `Imported question two ${COURSES_NEEDLE}`,
                question_type: "student_produced_response",
                options: null,
                correct_answer: ["7"],
                difficulty: "impossible",
                domain: "astrology",
                passage_text,
              },
              {
                question_text: `Imported question three ${COURSES_NEEDLE}`,
                question_type: "essay",
                options: null,
                correct_answer: ["A"],
              },
            ],
          },
        },
      );
      // The route names its hidden test after the course and topic it was called for; note the
      // id now so the cleanup can drop it, since nothing else refers to it.
      const prefix = `__import_c${s.coursesCourseId}_t${s.coursesTopicId}_`;
      const rows = await sql`SELECT id FROM tests WHERE starts_with(title, ${prefix})`;
      for (const row of rows) coursesImportTests.push(row.id as number);
      return c;
    },
  },
  {
    module: "courses",
    name: "POST .../questions/import through the wrong course 404",
    run: (s) =>
      req(
        s,
        "POST",
        `/courses/${coursesFixture!.otherId}/topics/${s.coursesTopicId}/questions/import`,
        { auth: true, json: { questions: [] } },
      ),
  },

  {
    module: "courses",
    name: "POST /courses/{created}/enroll 201",
    run: (s) =>
      req(s, "POST", `/courses/${s.coursesCourseId}/enroll`, {
        auth: true,
        json: { user_id: s.coursesStudentId },
      }),
  },
  {
    module: "courses",
    name: "POST /courses/{created}/enroll again 400",
    run: (s) =>
      req(s, "POST", `/courses/${s.coursesCourseId}/enroll`, {
        auth: true,
        json: { user_id: s.coursesStudentId },
      }),
  },
  {
    module: "courses",
    // A bare dict, so `enrolled_at` goes out as isoformat() — "+00:00", not the "Z" every
    // response_model produces.
    name: "GET /courses/{created}/enrollments",
    run: (s) =>
      req(s, "GET", `/courses/${s.coursesCourseId}/enrollments`, {
        auth: true,
      }),
  },
  {
    module: "courses",
    name: "GET /courses/{created}/progress",
    run: (s) =>
      req(s, "GET", `/courses/${s.coursesCourseId}/progress`, { auth: true }),
  },
  {
    module: "courses",
    name: "DELETE /courses/{created}/enroll/{user} 204",
    run: (s) =>
      req(
        s,
        "DELETE",
        `/courses/${s.coursesCourseId}/enroll/${s.coursesStudentId}`,
        { auth: true },
      ),
  },
  {
    module: "courses",
    name: "DELETE /courses/{created}/enroll/{user} again 404",
    run: (s) =>
      req(
        s,
        "DELETE",
        `/courses/${s.coursesCourseId}/enroll/${s.coursesStudentId}`,
        { auth: true },
      ),
  },

  {
    module: "courses",
    name: "DELETE .../lessons/{created} 204",
    run: (s) =>
      req(
        s,
        "DELETE",
        `/courses/${s.coursesCourseId}/topics/${s.coursesTopicId}/lessons/${s.coursesLessonId}`,
        { auth: true },
      ),
  },
  {
    module: "courses",
    name: "DELETE .../lessons/{created} again 404",
    run: (s) =>
      req(
        s,
        "DELETE",
        `/courses/${s.coursesCourseId}/topics/${s.coursesTopicId}/lessons/${s.coursesLessonId}`,
        { auth: true },
      ),
  },
  {
    module: "courses",
    name: "DELETE .../topics/{created} 204",
    run: (s) =>
      req(
        s,
        "DELETE",
        `/courses/${s.coursesCourseId}/topics/${s.coursesTopicId}`,
        { auth: true },
      ),
  },
  {
    module: "courses",
    name: "DELETE .../topics/{created} again 404",
    run: (s) =>
      req(
        s,
        "DELETE",
        `/courses/${s.coursesCourseId}/topics/${s.coursesTopicId}`,
        { auth: true },
      ),
  },
  {
    module: "courses",
    name: "DELETE /courses/{created} 204",
    run: (s) =>
      req(s, "DELETE", `/courses/${s.coursesCourseId}`, { auth: true }),
  },
  {
    module: "courses",
    name: "DELETE /courses/{created} again 404",
    run: (s) =>
      req(s, "DELETE", `/courses/${s.coursesCourseId}`, { auth: true }),
  },
  {
    module: "courses",
    // And the fixture course is back to the shape it was built in, which is what makes the
    // whole admin half above safe to run twice.
    name: "GET /courses/{id} after the admin half",
    run: (s) =>
      req(s, "GET", `/courses/${coursesFixture!.courseId}`, asLearner(s)),
  },
  // -------------------------------------------------------------------------------------------
  // classes — the "My classes" page: the groups a teacher enrolled this student into, and the
  // head counselor's class they joined with a code. Three routes, two files, and two different
  // serialisers: `/groups/my` is a Pydantic model (`Z` on its datetimes), while both counselor
  // routes are bare dicts that go out through jsonable_encoder (`+00:00`).
  // -------------------------------------------------------------------------------------------

  {
    module: "classes",
    name: "classes student account (setup)",
    run: async (s) => {
      const r = await req(s, "POST", "/auth/register", {
        json: registerPayload(s, {
          email: classesEmail(s),
          full_name: "Parity Class Member",
        }),
      });
      if (r.status === 201) s.classesStudentId = (r.body as { id: number }).id;
      const c = await req(s, "POST", "/auth/login", {
        json: { email: classesEmail(s), password: s.password },
      });
      if (c.status !== 200)
        throw new Error(`class member login failed with ${c.status}`);
      s.classesStudent = (c.body as { access_token: string }).access_token;
      return c;
    },
  },
  {
    module: "classes",
    name: "GET /groups/my unauthenticated 401",
    run: (s) => req(s, "GET", "/groups/my"),
  },
  {
    module: "classes",
    name: "GET /groups/my — enrolled in nothing yet",
    run: (s) => req(s, "GET", "/groups/my", asClassMember(s)),
  },
  {
    module: "classes",
    // The enrolments land here rather than in the fixture: they are the one part of the shape
    // that belongs to the side rather than to the shared teacher.
    name: "GET /groups/my — two active enrolments, the inactive one hidden",
    run: async (s) => {
      await enrolInClasses(s);
      return req(s, "GET", "/groups/my", asClassMember(s));
    },
  },
  {
    module: "classes",
    name: "GET /counselor/my-class — null, not 404, before joining",
    run: (s) => req(s, "GET", "/counselor/my-class", asClassMember(s)),
  },
  {
    module: "classes",
    name: "POST /counselor/join unauthenticated 401",
    run: (s) =>
      req(s, "POST", "/counselor/join", {
        json: { join_code: classesFixture!.joinCode },
      }),
  },
  {
    module: "classes",
    name: "POST /counselor/join with no body 422",
    run: (s) => req(s, "POST", "/counselor/join", asClassMember(s)),
  },
  {
    module: "classes",
    name: "POST /counselor/join {} 422",
    run: (s) =>
      req(s, "POST", "/counselor/join", { ...asClassMember(s), json: {} }),
  },
  {
    module: "classes",
    name: "POST /counselor/join with a non-string code 422",
    run: (s) =>
      req(s, "POST", "/counselor/join", {
        ...asClassMember(s),
        json: { join_code: 12345 },
      }),
  },
  {
    module: "classes",
    name: "POST /counselor/join unknown code 404",
    run: (s) =>
      req(s, "POST", "/counselor/join", {
        ...asClassMember(s),
        json: { join_code: "NOSUCHCODE" },
      }),
  },
  {
    module: "classes",
    // A FREE plan is the registration default, so this is the state the student is already in.
    name: "POST /counselor/join on a free plan 403",
    run: (s) =>
      req(s, "POST", "/counselor/join", {
        ...asClassMember(s),
        json: { join_code: classesFixture!.joinCode },
      }),
  },
  {
    module: "classes",
    name: "POST /counselor/join a deactivated class 404",
    run: async (s) => {
      await payForClasses(s);
      return req(s, "POST", "/counselor/join", {
        ...asClassMember(s),
        json: { join_code: classesFixture!.closedCode },
      });
    },
  },
  {
    module: "classes",
    // `.strip().upper()` on the way in, so a code typed out of a chat message still matches.
    name: "POST /counselor/join padded lower case 201",
    run: (s) =>
      req(s, "POST", "/counselor/join", {
        ...asClassMember(s),
        json: { join_code: `  ${classesFixture!.joinCode.toLowerCase()}  ` },
      }),
  },
  {
    module: "classes",
    name: "POST /counselor/join again 400",
    run: (s) =>
      req(s, "POST", "/counselor/join", {
        ...asClassMember(s),
        json: { join_code: classesFixture!.joinCode },
      }),
  },
  {
    module: "classes",
    name: "GET /counselor/my-class — the joined class",
    run: (s) => req(s, "GET", "/counselor/my-class", asClassMember(s)),
  },
  {
    module: "classes",
    // The role is read from the row, not from the token, so no re-login is needed either side.
    name: "POST /counselor/join as a teacher 403",
    run: async (s) => {
      await sql`UPDATE users SET role = 'TEACHER' WHERE email = ${classesEmail(s)}`;
      try {
        return await req(s, "POST", "/counselor/join", {
          ...asClassMember(s),
          json: { join_code: classesFixture!.joinCode },
        });
      } finally {
        await sql`UPDATE users SET role = 'STUDENT' WHERE email = ${classesEmail(s)}`;
      }
    },
  },
  {
    module: "classes",
    // Last classes step: closing the shared class is a one-way change, and both sides run it.
    name: "GET /counselor/my-class — null once the class is closed",
    run: async (s) => {
      await sql`UPDATE counselor_classes SET is_active = false WHERE id = ${classesFixture!.classId}`;
      return req(s, "GET", "/counselor/my-class", asClassMember(s));
    },
  },
  // -------------------------------------------------------------------------------------------
  // counselor — the head counselor's own portal: their classes, the roster, the leaderboard.
  // Six routes, all behind `require_roles(HEAD_COUNSELOR, ADMIN)` and all scoped to
  // `counselor_id == me`, which is why a class belonging to someone else is 404 and never 403 —
  // for an admin too. Read the fixture note above before changing a member: the leaderboard has
  // no ORDER BY, so every sort here is only deterministic because no two members tie.
  // -------------------------------------------------------------------------------------------

  {
    module: "counselor",
    name: "counselor accounts (setup)",
    run: async (s) => {
      const account = async (slug: string, name: string, role: string) => {
        await req(s, "POST", "/auth/register", {
          json: registerPayload(s, {
            email: counselorEmail(s, slug),
            full_name: name,
          }),
        });
        if (role !== "STUDENT")
          await sql`UPDATE users SET role = ${sql.unsafe(`'${role}'`)}
                    WHERE email = ${counselorEmail(s, slug)}`;
        const c = await req(s, "POST", "/auth/login", {
          json: { email: counselorEmail(s, slug), password: s.password },
        });
        if (c.status !== 200)
          throw new Error(`${slug} login failed with ${c.status}`);
        return c;
      };
      const student = await account("cstudent", "Parity Counselor Student", "STUDENT");
      s.counselorStudent = (student.body as { access_token: string }).access_token;
      const admin = await account("cadmin", "Parity Counselor Admin", "ADMIN");
      s.counselorAdmin = (admin.body as { access_token: string }).access_token;
      const counselor = await account("counselor", "Parity Head Counselor", "HEAD_COUNSELOR");
      s.counselorToken = (counselor.body as { access_token: string }).access_token;
      return counselor;
    },
  },
  {
    module: "counselor",
    name: "GET /counselor/classes unauthenticated 401",
    run: (s) => req(s, "GET", "/counselor/classes"),
  },
  {
    module: "counselor",
    name: "GET /counselor/classes as a student 403",
    run: (s) => req(s, "GET", "/counselor/classes", asCounselorStudent(s)),
  },
  {
    module: "counselor",
    name: "GET /counselor/classes — nothing opened yet",
    run: (s) => req(s, "GET", "/counselor/classes", asCounselor(s)),
  },
  {
    module: "counselor",
    // An admin passes the role guard and then sees an empty list, because the query filters on
    // their own id. The portal is open to them; the data is not.
    name: "GET /counselor/classes as an admin — their own, which is none",
    run: (s) => req(s, "GET", "/counselor/classes", asCounselorAdmin(s)),
  },
  {
    module: "counselor",
    name: "GET /counselor/classes — two seeded classes with their counts",
    run: async (s) => {
      await seedCounselorClasses(s);
      return req(s, "GET", "/counselor/classes", asCounselor(s));
    },
  },
  {
    module: "counselor",
    name: "POST /counselor/classes unauthenticated 401",
    run: (s) =>
      req(s, "POST", "/counselor/classes", { json: { name: "Nope" } }),
  },
  {
    module: "counselor",
    // The guard is a dependency, so it answers before the body is ever looked at: no name, and
    // still a 403 rather than a 422.
    name: "POST /counselor/classes as a student 403",
    run: (s) => req(s, "POST", "/counselor/classes", asCounselorStudent(s)),
  },
  {
    module: "counselor",
    name: "POST /counselor/classes 201",
    run: async (s) => {
      const c = await req(s, "POST", "/counselor/classes", {
        ...asCounselor(s),
        json: {
          name: `Parity Opened ${COUNSELOR_NEEDLE}`,
          description: "Opened through the API",
        },
      });
      if (c.status === 201) s.counselorCreatedId = (c.body as { id: number }).id;
      return c;
    },
  },
  {
    module: "counselor",
    // `description` has a default of None, so leaving it out is a null column rather than a 422.
    name: "POST /counselor/classes without a description 201",
    run: (s) =>
      req(s, "POST", "/counselor/classes", {
        ...asCounselor(s),
        json: { name: `Parity Bare ${COUNSELOR_NEEDLE}` },
      }),
  },
  {
    module: "counselor",
    name: "POST /counselor/classes {} 422",
    run: (s) => req(s, "POST", "/counselor/classes", { ...asCounselor(s), json: {} }),
  },
  {
    module: "counselor",
    name: "POST /counselor/classes empty name 422",
    run: (s) =>
      req(s, "POST", "/counselor/classes", { ...asCounselor(s), json: { name: "" } }),
  },
  {
    module: "counselor",
    name: "POST /counselor/classes 256-character name 422",
    run: (s) =>
      req(s, "POST", "/counselor/classes", {
        ...asCounselor(s),
        json: { name: "n".repeat(256) },
      }),
  },
  {
    module: "counselor",
    // `ClassCreate.description` is bounded at 1000; its `ClassUpdate` twin is not, which the
    // PATCH step below relies on.
    name: "POST /counselor/classes 1001-character description 422",
    run: (s) =>
      req(s, "POST", "/counselor/classes", {
        ...asCounselor(s),
        json: { name: "Too much prose", description: "d".repeat(1001) },
      }),
  },
  {
    module: "counselor",
    name: "POST /counselor/classes with a numeric name 422",
    run: (s) =>
      req(s, "POST", "/counselor/classes", { ...asCounselor(s), json: { name: 5 } }),
  },
  {
    module: "counselor",
    // Four classes now: the two just opened lead, because the seeded pair were written with a
    // created_at two and three days in the past.
    name: "GET /counselor/classes — four, newest first",
    run: (s) => req(s, "GET", "/counselor/classes", asCounselor(s)),
  },

  {
    module: "counselor",
    name: "PATCH /counselor/classes/{id} unauthenticated 401",
    run: (s) =>
      req(s, "PATCH", `/counselor/classes/${s.counselorClassId}`, {
        json: { name: "Hijacked" },
      }),
  },
  {
    module: "counselor",
    name: "PATCH /counselor/classes/{id} as a student 403",
    run: (s) =>
      req(s, "PATCH", `/counselor/classes/${s.counselorClassId}`, {
        ...asCounselorStudent(s),
        json: { name: "Hijacked" },
      }),
  },
  {
    module: "counselor",
    // Both fields default to None and both are applied `if … is not None`, so an empty body
    // changes nothing — and `active_member_count` comes back 0 even though two of the five
    // members are on a paid plan, because this route never counts them.
    name: "PATCH /counselor/classes/{id} {} — a no-op that still answers",
    run: (s) =>
      req(s, "PATCH", `/counselor/classes/${s.counselorClassId}`, {
        ...asCounselor(s),
        json: {},
      }),
  },
  {
    module: "counselor",
    name: "PATCH /counselor/classes/{id} rename",
    run: (s) =>
      req(s, "PATCH", `/counselor/classes/${s.counselorClassId}`, {
        ...asCounselor(s),
        json: { name: `Parity Renamed ${COUNSELOR_NEEDLE}` },
      }),
  },
  {
    module: "counselor",
    // An explicit null is indistinguishable from an absent field here, so there is no way to
    // clear a description through this API at all.
    name: "PATCH /counselor/classes/{id} null description — still a no-op",
    run: (s) =>
      req(s, "PATCH", `/counselor/classes/${s.counselorClassId}`, {
        ...asCounselor(s),
        json: { description: null },
      }),
  },
  {
    module: "counselor",
    // The empty string is not None, so this is the only way to blank one.
    name: "PATCH /counselor/classes/{id} empty description — blanked",
    run: (s) =>
      req(s, "PATCH", `/counselor/classes/${s.counselorClassId}`, {
        ...asCounselor(s),
        json: { description: "" },
      }),
  },
  {
    module: "counselor",
    // Accepted, because `ClassUpdate.description` carries no Field and therefore no bound —
    // the same thousand-and-one characters the create route refused.
    name: "PATCH /counselor/classes/{id} 1001-character description 200",
    run: (s) =>
      req(s, "PATCH", `/counselor/classes/${s.counselorDoomedId}`, {
        ...asCounselor(s),
        json: { description: "d".repeat(1001) },
      }),
    project: describeLength,
  },
  {
    module: "counselor",
    name: "PATCH /counselor/classes/{id} empty name 422",
    run: (s) =>
      req(s, "PATCH", `/counselor/classes/${s.counselorClassId}`, {
        ...asCounselor(s),
        json: { name: "" },
      }),
  },
  {
    module: "counselor",
    name: "PATCH /counselor/classes/{id} 256-character name 422",
    run: (s) =>
      req(s, "PATCH", `/counselor/classes/${s.counselorClassId}`, {
        ...asCounselor(s),
        json: { name: "n".repeat(256) },
      }),
  },
  {
    module: "counselor",
    name: "PATCH /counselor/classes/{someone else's} 404",
    run: (s) =>
      req(s, "PATCH", `/counselor/classes/${counselorFixture!.rivalClassId}`, {
        ...asCounselor(s),
        json: { name: `Parity Theft ${COUNSELOR_NEEDLE}` },
      }),
  },
  {
    module: "counselor",
    // An admin is inside the guard and still outside the data: ownership, not role, is what
    // this route answers on.
    name: "PATCH /counselor/classes/{another counselor's} as an admin 404",
    run: (s) =>
      req(s, "PATCH", `/counselor/classes/${s.counselorClassId}`, {
        ...asCounselorAdmin(s),
        json: { name: `Parity Admin Theft ${COUNSELOR_NEEDLE}` },
      }),
  },
  {
    module: "counselor",
    name: "PATCH /counselor/classes/999999999 404",
    run: (s) =>
      req(s, "PATCH", "/counselor/classes/999999999", {
        ...asCounselor(s),
        json: { name: "Ghost" },
      }),
  },
  {
    module: "counselor",
    // A valid body on purpose: FastAPI collects every request error into one 422, so an invalid
    // body here would add a second entry the path check alone cannot produce.
    name: "PATCH /counselor/classes/abc 422",
    run: (s) =>
      req(s, "PATCH", "/counselor/classes/abc", {
        ...asCounselor(s),
        json: { name: "Ghost" },
      }),
  },

  {
    module: "counselor",
    name: "DELETE /counselor/classes/{id} unauthenticated 401",
    run: (s) => req(s, "DELETE", `/counselor/classes/${s.counselorDoomedId}`),
  },
  {
    module: "counselor",
    name: "DELETE /counselor/classes/{id} as a student 403",
    run: (s) =>
      req(s, "DELETE", `/counselor/classes/${s.counselorDoomedId}`, asCounselorStudent(s)),
  },
  {
    module: "counselor",
    name: "DELETE /counselor/classes/{someone else's} 404",
    run: (s) =>
      req(s, "DELETE", `/counselor/classes/${counselorFixture!.rivalClassId}`, asCounselor(s)),
  },
  {
    module: "counselor",
    name: "DELETE /counselor/classes/{id} 204",
    run: (s) =>
      req(s, "DELETE", `/counselor/classes/${s.counselorDoomedId}`, asCounselor(s)),
  },
  {
    module: "counselor",
    name: "GET /counselor/classes — the deleted class is gone",
    run: (s) => req(s, "GET", "/counselor/classes", asCounselor(s)),
  },
  {
    module: "counselor",
    // A soft delete, so the row and its one member are still there — only the list route
    // filters on `is_active`, and the lookup every other route shares does not.
    name: "GET /counselor/classes/{deleted}/students — still answers",
    run: (s) =>
      req(s, "GET", `/counselor/classes/${s.counselorDoomedId}/students`, asCounselor(s)),
  },
  {
    module: "counselor",
    name: "PATCH /counselor/classes/{deleted} — still writable",
    run: (s) =>
      req(s, "PATCH", `/counselor/classes/${s.counselorDoomedId}`, {
        ...asCounselor(s),
        json: { name: `Parity Doomed Renamed ${COUNSELOR_NEEDLE}` },
      }),
    project: describeLength,
  },
  {
    module: "counselor",
    // Idempotent by accident rather than by design: the lookup does not care that the flag is
    // already false, so a second delete is another 204.
    name: "DELETE /counselor/classes/{id} twice 204",
    run: (s) =>
      req(s, "DELETE", `/counselor/classes/${s.counselorDoomedId}`, asCounselor(s)),
  },
  {
    module: "counselor",
    name: "DELETE /counselor/classes/999999999 404",
    run: (s) => req(s, "DELETE", "/counselor/classes/999999999", asCounselor(s)),
  },
  {
    module: "counselor",
    name: "DELETE /counselor/classes/abc 422",
    run: (s) => req(s, "DELETE", "/counselor/classes/abc", asCounselor(s)),
  },

  {
    module: "counselor",
    name: "GET /counselor/classes/{id}/students unauthenticated 401",
    run: (s) => req(s, "GET", `/counselor/classes/${s.counselorClassId}/students`),
  },
  {
    module: "counselor",
    name: "GET /counselor/classes/{id}/students as a student 403",
    run: (s) =>
      req(s, "GET", `/counselor/classes/${s.counselorClassId}/students`, asCounselorStudent(s)),
  },
  {
    module: "counselor",
    // Five rows, ordered newest-joined in SQL and then re-sorted by productivity, which reverses
    // them exactly. Every subscription branch of `_sub_active` is represented.
    name: "GET /counselor/classes/{id}/students",
    run: (s) =>
      req(s, "GET", `/counselor/classes/${s.counselorClassId}/students`, asCounselor(s)),
  },
  {
    module: "counselor",
    name: "GET /counselor/classes/{someone else's}/students 404",
    run: (s) =>
      req(
        s,
        "GET",
        `/counselor/classes/${counselorFixture!.rivalClassId}/students`,
        asCounselor(s),
      ),
  },
  {
    module: "counselor",
    name: "GET /counselor/classes/999999999/students 404",
    run: (s) => req(s, "GET", "/counselor/classes/999999999/students", asCounselor(s)),
  },
  {
    module: "counselor",
    name: "GET /counselor/classes/abc/students 422",
    run: (s) => req(s, "GET", "/counselor/classes/abc/students", asCounselor(s)),
  },

  {
    module: "counselor",
    name: "GET /counselor/classes/{id}/leaderboard unauthenticated 401",
    run: (s) => req(s, "GET", `/counselor/classes/${s.counselorClassId}/leaderboard`),
  },
  {
    module: "counselor",
    name: "GET /counselor/classes/{id}/leaderboard as a student 403",
    run: (s) =>
      req(
        s,
        "GET",
        `/counselor/classes/${s.counselorClassId}/leaderboard`,
        asCounselorStudent(s),
      ),
  },
  {
    module: "counselor",
    // `rank` is `i + 1` over the sorted list — a row number, not a competition rank, so equal
    // scores would still be given different ranks.
    name: "GET /counselor/classes/{id}/leaderboard (default sort)",
    run: (s) =>
      req(s, "GET", `/counselor/classes/${s.counselorClassId}/leaderboard`, asCounselor(s)),
  },
  {
    module: "counselor",
    name: "GET /counselor/classes/{id}/leaderboard?sort_by=productivity",
    run: (s) =>
      req(
        s,
        "GET",
        `/counselor/classes/${s.counselorClassId}/leaderboard?sort_by=productivity`,
        asCounselor(s),
      ),
  },
  {
    module: "counselor",
    name: "GET /counselor/classes/{id}/leaderboard?sort_by=score",
    run: (s) =>
      req(
        s,
        "GET",
        `/counselor/classes/${s.counselorClassId}/leaderboard?sort_by=score`,
        asCounselor(s),
      ),
  },
  {
    module: "counselor",
    // The one sort that puts the highest scorer fourth: forty tests at nine hundred beats
    // twelve at fifteen-twenty.
    name: "GET /counselor/classes/{id}/leaderboard?sort_by=tests",
    run: (s) =>
      req(
        s,
        "GET",
        `/counselor/classes/${s.counselorClassId}/leaderboard?sort_by=tests`,
        asCounselor(s),
      ),
  },
  {
    module: "counselor",
    name: "GET /counselor/classes/{id}/leaderboard?sort_by=streak",
    run: (s) =>
      req(
        s,
        "GET",
        `/counselor/classes/${s.counselorClassId}/leaderboard?sort_by=streak`,
        asCounselor(s),
      ),
  },
  {
    module: "counselor",
    name: "GET /counselor/classes/{id}/leaderboard?sort_by=alphabet 422",
    run: (s) =>
      req(
        s,
        "GET",
        `/counselor/classes/${s.counselorClassId}/leaderboard?sort_by=alphabet`,
        asCounselor(s),
      ),
  },
  {
    module: "counselor",
    // An empty value is present, not absent, so it is measured against the pattern rather than
    // replaced by the default.
    name: "GET /counselor/classes/{id}/leaderboard?sort_by= 422",
    run: (s) =>
      req(
        s,
        "GET",
        `/counselor/classes/${s.counselorClassId}/leaderboard?sort_by=`,
        asCounselor(s),
      ),
  },
  {
    module: "counselor",
    name: "GET /counselor/classes/{id}/leaderboard?sort_by=Score 422",
    run: (s) =>
      req(
        s,
        "GET",
        `/counselor/classes/${s.counselorClassId}/leaderboard?sort_by=Score`,
        asCounselor(s),
      ),
  },
  {
    module: "counselor",
    // One member, no analytics row at all: zeros and nulls rather than a missing entry.
    name: "GET /counselor/classes/{deleted}/leaderboard",
    run: (s) =>
      req(s, "GET", `/counselor/classes/${s.counselorDoomedId}/leaderboard`, asCounselor(s)),
  },
  {
    module: "counselor",
    // Opened through the API and never joined: an empty list, not a 404.
    name: "GET /counselor/classes/{empty}/leaderboard",
    run: (s) =>
      req(s, "GET", `/counselor/classes/${s.counselorCreatedId}/leaderboard`, asCounselor(s)),
  },
  {
    module: "counselor",
    name: "GET /counselor/classes/{someone else's}/leaderboard 404",
    run: (s) =>
      req(
        s,
        "GET",
        `/counselor/classes/${counselorFixture!.rivalClassId}/leaderboard`,
        asCounselor(s),
      ),
  },
  {
    module: "counselor",
    name: "GET /counselor/classes/999999999/leaderboard 404",
    run: (s) => req(s, "GET", "/counselor/classes/999999999/leaderboard", asCounselor(s)),
  },
  {
    module: "counselor",
    name: "GET /counselor/classes/abc/leaderboard 422",
    run: (s) => req(s, "GET", "/counselor/classes/abc/leaderboard", asCounselor(s)),
  },

  // -------------------------------------------------------------------------------------------
  // organizations — learning centres, their classes and their assignments
  // -------------------------------------------------------------------------------------------

  {
    module: "organizations",
    name: "organization accounts (setup)",
    run: async (s) => {
      const account = async (slug: string, name: string) => {
        const r = await req(s, "POST", "/auth/register", {
          json: registerPayload(s, { email: orgEmail(s, slug), full_name: name }),
        });
        if (r.status !== 201)
          throw new Error(`${slug} register failed with ${r.status}`);
        const id = (r.body as { id: number }).id;
        const c = await req(s, "POST", "/auth/login", {
          json: { email: orgEmail(s, slug), password: s.password },
        });
        if (c.status !== 200) throw new Error(`${slug} login failed with ${c.status}`);
        return { id, token: (c.body as { access_token: string }).access_token, capture: c };
      };
      const owner = await account("oowner", "Parity Org Owner");
      s.orgOwner = owner.token;
      const teacher = await account("oteacher", "Parity Org Teacher");
      s.orgTeacher = teacher.token;
      s.orgTeacherId = teacher.id;
      const student = await account("ostudent", "Parity Org Student");
      s.orgStudent = student.token;
      s.orgStudentId = student.id;
      const outsider = await account("ooutsider", "Parity Org Outsider");
      s.orgOutsider = outsider.token;
      s.orgOutsiderId = outsider.id;
      return owner.capture;
    },
  },

  // --- GET /organizations, POST /organizations -------------------------------------------------

  {
    module: "organizations",
    name: "GET /organizations unauthenticated 401",
    run: (s) => req(s, "GET", "/organizations"),
  },
  {
    module: "organizations",
    // A brand new account belongs to nothing, and the route says so with an empty list rather
    // than a 404 — membership is the filter, not a precondition.
    name: "GET /organizations — a member of nothing",
    run: (s) => req(s, "GET", "/organizations", asOrgOwner(s)),
  },
  {
    module: "organizations",
    name: "POST /organizations unauthenticated 401",
    run: (s) => req(s, "POST", "/organizations", { json: { name: "Nope", slug: "nope" } }),
  },
  {
    module: "organizations",
    name: "POST /organizations {} 422",
    run: (s) => req(s, "POST", "/organizations", { ...asOrgOwner(s), json: {} }),
  },
  {
    module: "organizations",
    // `name` and `slug` are the only two fields carrying a max_length, so they are the only two
    // whose over-long values are a 422 rather than a database error.
    name: "POST /organizations name over 255 422",
    run: (s) =>
      req(s, "POST", "/organizations", {
        ...asOrgOwner(s),
        json: { name: "n".repeat(256), slug: orgSlug(s, "toolong") },
      }),
  },
  {
    module: "organizations",
    // `org_type` has no max_length and its column is varchar(50). The insert is flushed inside
    // the handler, so the overflow is the plain-text 500 Starlette writes — and the whole
    // transaction rolls back, which is why no organization is left behind by this step.
    name: "POST /organizations org_type over 50 — 500",
    run: (s) =>
      req(s, "POST", "/organizations", {
        ...asOrgOwner(s),
        json: {
          name: `Parity Overflow ${ORG_NEEDLE}`,
          slug: orgSlug(s, "overflow"),
          org_type: "t".repeat(60),
        },
      }),
  },
  {
    module: "organizations",
    name: "POST /organizations 201",
    project: withoutSideName,
    run: async (s) => {
      const c = await req(s, "POST", "/organizations", {
        ...asOrgOwner(s),
        json: {
          name: `Parity Learning Centre ${ORG_NEEDLE}`,
          slug: orgSlug(s, "centre"),
          description: "Opened through the API",
          org_type: "learning_center",
          email: "centre@example.com",
          phone: "+998901112233",
          address: "1 Parity Street",
        },
      });
      if (c.status === 201) s.orgId = (c.body as { id: number }).id;
      return c;
    },
  },
  {
    module: "organizations",
    // The uniqueness check is a SELECT rather than a caught IntegrityError, so this is the one
    // path where the duplicate is reported as a 400 instead of reaching the index.
    name: "POST /organizations duplicate slug 400",
    run: (s) =>
      req(s, "POST", "/organizations", {
        ...asOrgOwner(s),
        json: { name: `Parity Twin ${ORG_NEEDLE}`, slug: orgSlug(s, "centre") },
      }),
  },
  {
    module: "organizations",
    // Creating one made the caller its owner, in a second insert the commit was left to write.
    name: "GET /organizations — the one just created",
    project: withoutSideName,
    run: (s) => req(s, "GET", "/organizations", asOrgOwner(s)),
  },
  {
    module: "organizations",
    name: "GET /organizations as an outsider — still nothing",
    run: (s) => req(s, "GET", "/organizations", asOrgOutsider(s)),
  },

  // --- GET /organizations/{org_id} -------------------------------------------------------------

  {
    module: "organizations",
    name: "GET /organizations/{org_id} unauthenticated 401",
    run: (s) => req(s, "GET", `/organizations/${s.orgId}`),
  },
  {
    module: "organizations",
    name: "GET /organizations/{org_id} 200",
    project: withoutSideName,
    run: (s) => req(s, "GET", `/organizations/${s.orgId}`, asOrgOwner(s)),
  },
  {
    module: "organizations",
    // This route does its own membership check, and its wording is shorter than the helper's —
    // the same condition, two different sentences, kept as it is.
    name: "GET /organizations/{org_id} as an outsider 404",
    run: (s) => req(s, "GET", `/organizations/${s.orgId}`, asOrgOutsider(s)),
  },
  {
    module: "organizations",
    name: "GET /organizations/{missing} 404",
    run: (s) => req(s, "GET", `/organizations/${ORG_MISSING}`, asOrgOwner(s)),
  },
  {
    module: "organizations",
    name: "GET /organizations/abc 422",
    run: (s) => req(s, "GET", "/organizations/abc", asOrgOwner(s)),
  },

  // --- POST /organizations/{org_id}/members ----------------------------------------------------

  {
    module: "organizations",
    name: "POST /organizations/{org_id}/members unauthenticated 401",
    run: (s) => req(s, "POST", `/organizations/${s.orgId}/members?user_id=1`),
  },
  {
    module: "organizations",
    // The query string is validated before the handler runs, so a bad `user_id` answers 422
    // even for somebody who is not a member and would otherwise get the 404.
    name: "POST /organizations/{org_id}/members?user_id= 422",
    run: (s) =>
      req(s, "POST", `/organizations/${s.orgId}/members?user_id=`, asOrgOwner(s)),
  },
  {
    module: "organizations",
    name: "POST /organizations/{org_id}/members?user_id=abc 422",
    run: (s) =>
      req(s, "POST", `/organizations/${s.orgId}/members?user_id=abc`, asOrgOwner(s)),
  },
  {
    module: "organizations",
    name: "POST /organizations/{org_id}/members as an outsider 404",
    run: (s) =>
      req(
        s,
        "POST",
        `/organizations/${s.orgId}/members?user_id=${s.orgTeacherId}`,
        asOrgOutsider(s),
      ),
  },
  {
    module: "organizations",
    // Neither parameter given: the handler falls past both branches into its own 400.
    name: "POST /organizations/{org_id}/members with neither 400",
    run: (s) => req(s, "POST", `/organizations/${s.orgId}/members`, asOrgOwner(s)),
  },
  {
    module: "organizations",
    // `if user_id:` is a truthiness test, so a literal zero is not "user zero" — it falls
    // through to the email branch, which has nothing either.
    name: "POST /organizations/{org_id}/members?user_id=0 400",
    run: (s) =>
      req(s, "POST", `/organizations/${s.orgId}/members?user_id=0`, asOrgOwner(s)),
  },
  {
    module: "organizations",
    name: "POST /organizations/{org_id}/members?user_id={missing} 404",
    run: (s) =>
      req(
        s,
        "POST",
        `/organizations/${s.orgId}/members?user_id=${ORG_MISSING}`,
        asOrgOwner(s),
      ),
  },
  {
    module: "organizations",
    name: "POST /organizations/{org_id}/members?email=nobody 404",
    run: (s) =>
      req(
        s,
        "POST",
        `/organizations/${s.orgId}/members?email=nobody-${STAMP}@example.com`,
        asOrgOwner(s),
      ),
  },
  {
    module: "organizations",
    // A 200 rather than a 201, and `teacher` is a role `_verify_org_admin` accepts — everything
    // below that the teacher is allowed to do follows from this one line.
    name: "POST /organizations/{org_id}/members?user_id=…&role=teacher 200",
    run: (s) =>
      req(
        s,
        "POST",
        `/organizations/${s.orgId}/members?user_id=${s.orgTeacherId}&role=teacher`,
        asOrgOwner(s),
      ),
  },
  {
    module: "organizations",
    name: "POST /organizations/{org_id}/members?email=…&role=student 200",
    run: (s) =>
      req(
        s,
        "POST",
        `/organizations/${s.orgId}/members?email=${encodeURIComponent(orgEmail(s, "ostudent"))}&role=student`,
        asOrgOwner(s),
      ),
  },
  {
    module: "organizations",
    name: "POST /organizations/{org_id}/members — already a member 400",
    run: (s) =>
      req(
        s,
        "POST",
        `/organizations/${s.orgId}/members?user_id=${s.orgTeacherId}`,
        asOrgOwner(s),
      ),
  },
  {
    module: "organizations",
    // The insert is left for the commit, which FastAPI runs after the response is already on
    // the wire, so a `role` longer than the column's fifty characters is reported as success
    // and stored nowhere. The next step is what proves the row is not there.
    name: "POST /organizations/{org_id}/members role over 50 — 200 and no row",
    run: (s) =>
      req(
        s,
        "POST",
        `/organizations/${s.orgId}/members?user_id=${s.orgOutsiderId}&role=${"r".repeat(60)}`,
        asOrgOwner(s),
      ),
  },
  {
    module: "organizations",
    name: "GET /organizations as the outsider the last step 'added'",
    run: (s) => req(s, "GET", "/organizations", asOrgOutsider(s)),
  },

  // --- GET /organizations/{org_id}/members -----------------------------------------------------

  {
    module: "organizations",
    name: "GET /organizations/{org_id}/members unauthenticated 401",
    run: (s) => req(s, "GET", `/organizations/${s.orgId}/members`),
  },
  {
    module: "organizations",
    name: "GET /organizations/{org_id}/members 200",
    run: (s) => req(s, "GET", `/organizations/${s.orgId}/members`, asOrgOwner(s)),
    project: membersById,
  },
  {
    module: "organizations",
    // A teacher is an admin as far as this file is concerned.
    name: "GET /organizations/{org_id}/members as the teacher 200",
    run: (s) => req(s, "GET", `/organizations/${s.orgId}/members`, asOrgTeacher(s)),
    project: membersById,
  },
  {
    module: "organizations",
    name: "GET /organizations/{org_id}/members as the student 403",
    run: (s) => req(s, "GET", `/organizations/${s.orgId}/members`, asOrgStudent(s)),
  },
  {
    module: "organizations",
    name: "GET /organizations/{org_id}/members as an outsider 404",
    run: (s) => req(s, "GET", `/organizations/${s.orgId}/members`, asOrgOutsider(s)),
  },
  {
    module: "organizations",
    name: "GET /organizations/{org_id}/members?role=student",
    run: (s) =>
      req(s, "GET", `/organizations/${s.orgId}/members?role=student`, asOrgOwner(s)),
  },
  {
    module: "organizations",
    // `if role:` again — an empty parameter is no filter, not a filter on the empty string.
    name: "GET /organizations/{org_id}/members?role= — every member",
    run: (s) => req(s, "GET", `/organizations/${s.orgId}/members?role=`, asOrgOwner(s)),
    project: membersById,
  },
  {
    module: "organizations",
    name: "GET /organizations/{org_id}/members?role=nobody — an empty page",
    run: (s) =>
      req(s, "GET", `/organizations/${s.orgId}/members?role=nobody`, asOrgOwner(s)),
  },
  {
    module: "organizations",
    name: "GET /organizations/{org_id}/members?page=2&page_size=1",
    run: (s) =>
      req(
        s,
        "GET",
        `/organizations/${s.orgId}/members?page=2&page_size=1`,
        asOrgOwner(s),
      ),
    project: membersPageShape,
  },
  {
    module: "organizations",
    name: "GET /organizations/{org_id}/members?page=0 422",
    run: (s) =>
      req(s, "GET", `/organizations/${s.orgId}/members?page=0`, asOrgOwner(s)),
  },
  {
    module: "organizations",
    name: "GET /organizations/{org_id}/members?page_size=101 422",
    run: (s) =>
      req(s, "GET", `/organizations/${s.orgId}/members?page_size=101`, asOrgOwner(s)),
  },
  {
    module: "organizations",
    name: "GET /organizations/{org_id}/members?page= 422",
    run: (s) =>
      req(s, "GET", `/organizations/${s.orgId}/members?page=`, asOrgOwner(s)),
  },

  // --- classes ---------------------------------------------------------------------------------

  {
    module: "organizations",
    name: "GET /organizations/{org_id}/classes — none yet",
    run: (s) => req(s, "GET", `/organizations/${s.orgId}/classes`, asOrgOwner(s)),
  },
  {
    module: "organizations",
    name: "GET /organizations/{org_id}/classes as an outsider 404",
    run: (s) => req(s, "GET", `/organizations/${s.orgId}/classes`, asOrgOutsider(s)),
  },
  {
    module: "organizations",
    name: "POST /organizations/{org_id}/classes unauthenticated 401",
    run: (s) =>
      req(s, "POST", `/organizations/${s.orgId}/classes`, { json: { name: "Nope" } }),
  },
  {
    module: "organizations",
    name: "POST /organizations/{org_id}/classes {} 422",
    run: (s) =>
      req(s, "POST", `/organizations/${s.orgId}/classes`, { ...asOrgOwner(s), json: {} }),
  },
  {
    module: "organizations",
    // A member, with a body that parses — so what stops them is the role and nothing else.
    name: "POST /organizations/{org_id}/classes as the student 403",
    run: (s) =>
      req(s, "POST", `/organizations/${s.orgId}/classes`, {
        ...asOrgStudent(s),
        json: { name: `Parity Class ${ORG_NEEDLE}` },
      }),
  },
  {
    module: "organizations",
    name: "POST /organizations/{org_id}/classes 201",
    run: async (s) => {
      const c = await req(s, "POST", `/organizations/${s.orgId}/classes`, {
        ...asOrgOwner(s),
        json: {
          name: `Parity Morning Class ${ORG_NEEDLE}`,
          description: "The class the roster steps read",
          schedule: "Mon/Wed 09:00",
          start_date: "2030-01-06T09:00:00",
          end_date: "2030-06-06T11:00:00",
        },
      });
      if (c.status === 201) s.orgClassId = (c.body as { id: number }).id;
      return c;
    },
  },
  {
    module: "organizations",
    // The teacher creating it is recorded as `teacher_id`, which is the caller and not a
    // parameter — a class always belongs to whoever opened it.
    name: "POST /organizations/{org_id}/classes as the teacher 201",
    run: (s) =>
      req(s, "POST", `/organizations/${s.orgId}/classes`, {
        ...asOrgTeacher(s),
        json: { name: `Parity Evening Class ${ORG_NEEDLE}` },
      }),
  },
  {
    module: "organizations",
    // `schedule` has no max_length and its column is varchar(255). This is the only write in
    // the file that is both flushed in-handler and left uncaught, so the overflow is a 500.
    name: "POST /organizations/{org_id}/classes schedule over 255 — 500",
    run: (s) =>
      req(s, "POST", `/organizations/${s.orgId}/classes`, {
        ...asOrgOwner(s),
        json: { name: `Parity Doomed ${ORG_NEEDLE}`, schedule: "s".repeat(300) },
      }),
  },
  {
    module: "organizations",
    name: "GET /organizations/{org_id}/classes — newest first",
    run: (s) => req(s, "GET", `/organizations/${s.orgId}/classes`, asOrgOwner(s)),
  },
  {
    module: "organizations",
    // A student sees the classes they are in, and they are in none of them yet.
    name: "GET /organizations/{org_id}/classes as the student — none of them",
    run: (s) => req(s, "GET", `/organizations/${s.orgId}/classes`, asOrgStudent(s)),
  },

  // --- class rosters ---------------------------------------------------------------------------

  {
    module: "organizations",
    name: "POST …/classes/{class_id}/students unauthenticated 401",
    run: (s) =>
      req(
        s,
        "POST",
        `/organizations/${s.orgId}/classes/${s.orgClassId}/students?student_id=1`,
      ),
  },
  {
    module: "organizations",
    name: "POST …/classes/{class_id}/students without student_id 422",
    run: (s) =>
      req(
        s,
        "POST",
        `/organizations/${s.orgId}/classes/${s.orgClassId}/students`,
        asOrgOwner(s),
      ),
  },
  {
    module: "organizations",
    // Two path parameters and one query parameter, and FastAPI reports them in that order —
    // both are invalid here, so the order is the whole point of the step.
    name: "POST …/classes/abc/students?student_id=abc 422",
    run: (s) =>
      req(
        s,
        "POST",
        `/organizations/${s.orgId}/classes/abc/students?student_id=abc`,
        asOrgOwner(s),
      ),
  },
  {
    module: "organizations",
    // The same collection, but with the query parameter absent rather than unparseable: the
    // bad path id and the missing `student_id` still come back as one 422, path issue first.
    name: "POST …/classes/abc/students without student_id 422",
    run: (s) =>
      req(s, "POST", `/organizations/${s.orgId}/classes/abc/students`, asOrgOwner(s)),
  },
  {
    module: "organizations",
    name: "POST …/classes/{class_id}/students as the student 403",
    run: (s) =>
      req(
        s,
        "POST",
        `/organizations/${s.orgId}/classes/${s.orgClassId}/students?student_id=${s.orgStudentId}`,
        asOrgStudent(s),
      ),
  },
  {
    module: "organizations",
    name: "POST …/classes/{class_id}/students — not a member 400",
    run: (s) =>
      req(
        s,
        "POST",
        `/organizations/${s.orgId}/classes/${s.orgClassId}/students?student_id=${s.orgOutsiderId}`,
        asOrgOwner(s),
      ),
  },
  {
    module: "organizations",
    name: "POST …/classes/{class_id}/students 200",
    run: (s) =>
      req(
        s,
        "POST",
        `/organizations/${s.orgId}/classes/${s.orgClassId}/students?student_id=${s.orgStudentId}`,
        asOrgOwner(s),
      ),
  },
  {
    module: "organizations",
    name: "POST …/classes/{class_id}/students twice 400",
    run: (s) =>
      req(
        s,
        "POST",
        `/organizations/${s.orgId}/classes/${s.orgClassId}/students?student_id=${s.orgStudentId}`,
        asOrgOwner(s),
      ),
  },
  {
    module: "organizations",
    // Neither class route checks that the class belongs to the organization, so this passes
    // the guard, writes a row against a class that does not exist, and is told it worked —
    // the foreign key only speaks up at the commit, by which time the 200 has been sent.
    name: "POST …/classes/{missing}/students — 200 and no row",
    run: (s) =>
      req(
        s,
        "POST",
        `/organizations/${s.orgId}/classes/${ORG_MISSING}/students?student_id=${s.orgStudentId}`,
        asOrgOwner(s),
      ),
  },
  {
    module: "organizations",
    name: "GET …/classes/{class_id}/students — the roster with its stats",
    run: async (s) => {
      await seedOrgAttempts(s);
      return req(
        s,
        "GET",
        `/organizations/${s.orgId}/classes/${s.orgClassId}/students`,
        asOrgOwner(s),
      );
    },
  },
  {
    module: "organizations",
    name: "GET …/classes/{class_id}/students as the student 403",
    run: (s) =>
      req(
        s,
        "GET",
        `/organizations/${s.orgId}/classes/${s.orgClassId}/students`,
        asOrgStudent(s),
      ),
  },
  {
    module: "organizations",
    // Same missing check on the way out: an unknown class is an empty roster, not a 404.
    name: "GET …/classes/{missing}/students — an empty roster",
    run: (s) =>
      req(
        s,
        "GET",
        `/organizations/${s.orgId}/classes/${ORG_MISSING}/students`,
        asOrgOwner(s),
      ),
  },
  {
    module: "organizations",
    name: "GET /organizations/{org_id}/classes as the student — now one",
    run: (s) => req(s, "GET", `/organizations/${s.orgId}/classes`, asOrgStudent(s)),
  },

  // --- assignments -----------------------------------------------------------------------------

  {
    module: "organizations",
    name: "GET /organizations/{org_id}/assignments — none yet",
    run: (s) => req(s, "GET", `/organizations/${s.orgId}/assignments`, asOrgOwner(s)),
  },
  {
    module: "organizations",
    name: "GET /organizations/{org_id}/assignments as an outsider 404",
    run: (s) =>
      req(s, "GET", `/organizations/${s.orgId}/assignments`, asOrgOutsider(s)),
  },
  {
    module: "organizations",
    name: "GET /organizations/{org_id}/assignments?class_id=abc 422",
    run: (s) =>
      req(s, "GET", `/organizations/${s.orgId}/assignments?class_id=abc`, asOrgOwner(s)),
  },
  {
    module: "organizations",
    name: "POST /organizations/{org_id}/assignments unauthenticated 401",
    run: (s) =>
      req(s, "POST", `/organizations/${s.orgId}/assignments`, {
        json: { title: "Nope", assignment_type: "homework" },
      }),
  },
  {
    module: "organizations",
    name: "POST /organizations/{org_id}/assignments {} 422",
    run: (s) =>
      req(s, "POST", `/organizations/${s.orgId}/assignments`, {
        ...asOrgOwner(s),
        json: {},
      }),
  },
  {
    module: "organizations",
    name: "POST /organizations/{org_id}/assignments as the student 403",
    run: (s) =>
      req(s, "POST", `/organizations/${s.orgId}/assignments`, {
        ...asOrgStudent(s),
        json: { title: `Parity Homework ${ORG_NEEDLE}`, assignment_type: "homework" },
      }),
  },
  {
    module: "organizations",
    // The bare form: no class, nobody named, and `content_ids` absent — which SQLAlchemy's JSON
    // column writes as the JSON value `null` rather than as SQL NULL.
    name: "POST /organizations/{org_id}/assignments 201",
    run: (s) =>
      req(s, "POST", `/organizations/${s.orgId}/assignments`, {
        ...asOrgOwner(s),
        json: {
          title: `Parity Reading ${ORG_NEEDLE}`,
          description: "Due first",
          assignment_type: "reading",
          due_date: "2030-01-01T00:00:00",
        },
      }),
  },
  {
    module: "organizations",
    // Named students *and* a class: the student rows are the deferred half of this write.
    name: "POST /organizations/{org_id}/assignments with a class and students 201",
    run: (s) =>
      req(s, "POST", `/organizations/${s.orgId}/assignments`, {
        ...asOrgTeacher(s),
        json: {
          title: `Parity Practice ${ORG_NEEDLE}`,
          description: "Due second",
          class_id: s.orgClassId,
          student_ids: [s.orgStudentId],
          assignment_type: "practice",
          content_ids: [],
          due_date: "2030-02-01T00:00:00",
          max_attempts: 3,
        },
      }),
  },
  {
    module: "organizations",
    // A duplicate in `student_ids` breaks `uq_student_assignment`, but that insert is left for
    // the commit: the caller is handed a 201 and an id, and the assignment it names is rolled
    // back along with the student rows. The id itself is still spent from the sequence.
    name: "POST /organizations/{org_id}/assignments duplicate student_ids — 201 and no row",
    run: (s) =>
      req(s, "POST", `/organizations/${s.orgId}/assignments`, {
        ...asOrgOwner(s),
        json: {
          title: `Parity Ghost ${ORG_NEEDLE}`,
          student_ids: [s.orgStudentId, s.orgStudentId],
          assignment_type: "homework",
          due_date: "2030-03-01T00:00:00",
        },
      }),
  },
  {
    module: "organizations",
    // `assignment_type` is the assignment's `schedule`: no max_length, a varchar(50) column,
    // and flushed in-handler — so this one is the 500 rather than the silent rollback.
    name: "POST /organizations/{org_id}/assignments assignment_type over 50 — 500",
    run: (s) =>
      req(s, "POST", `/organizations/${s.orgId}/assignments`, {
        ...asOrgOwner(s),
        json: {
          title: `Parity Overflow ${ORG_NEEDLE}`,
          assignment_type: "a".repeat(60),
        },
      }),
  },
  {
    module: "organizations",
    // No due date at all, which plain ASC ordering puts last in Postgres.
    name: "POST /organizations/{org_id}/assignments without a due date 201",
    run: (s) =>
      req(s, "POST", `/organizations/${s.orgId}/assignments`, {
        ...asOrgOwner(s),
        json: { title: `Parity Undated ${ORG_NEEDLE}`, assignment_type: "reading" },
      }),
  },
  {
    module: "organizations",
    name: "GET /organizations/{org_id}/assignments — three, undated last",
    run: (s) => req(s, "GET", `/organizations/${s.orgId}/assignments`, asOrgOwner(s)),
  },
  {
    module: "organizations",
    // A student sees only what is aimed at them: the class they are in, or their own name on
    // the assignment. The two unclassed ones are aimed at neither.
    name: "GET /organizations/{org_id}/assignments as the student — only theirs",
    run: (s) => req(s, "GET", `/organizations/${s.orgId}/assignments`, asOrgStudent(s)),
  },
  {
    module: "organizations",
    name: "GET /organizations/{org_id}/assignments?class_id={class_id}",
    run: (s) =>
      req(
        s,
        "GET",
        `/organizations/${s.orgId}/assignments?class_id=${s.orgClassId}`,
        asOrgOwner(s),
      ),
  },
  {
    module: "organizations",
    // `if class_id:` — zero is falsy, so this is not "class zero" but "no filter".
    name: "GET /organizations/{org_id}/assignments?class_id=0 — no filter",
    run: (s) =>
      req(s, "GET", `/organizations/${s.orgId}/assignments?class_id=0`, asOrgOwner(s)),
  },
  {
    module: "organizations",
    name: "GET /organizations/{org_id}/assignments?class_id={missing} — empty",
    run: (s) =>
      req(
        s,
        "GET",
        `/organizations/${s.orgId}/assignments?class_id=${ORG_MISSING}`,
        asOrgOwner(s),
      ),
  },

  // --- dashboard -------------------------------------------------------------------------------

  {
    module: "organizations",
    name: "GET /organizations/{org_id}/dashboard unauthenticated 401",
    run: (s) => req(s, "GET", `/organizations/${s.orgId}/dashboard`),
  },
  {
    module: "organizations",
    // Three members in three roles, two classes, one student, and that student's two finished
    // sittings averaging exactly 1200 — every field of the answer has something in it.
    name: "GET /organizations/{org_id}/dashboard 200",
    run: (s) => req(s, "GET", `/organizations/${s.orgId}/dashboard`, asOrgOwner(s)),
  },
  {
    module: "organizations",
    name: "GET /organizations/{org_id}/dashboard as the teacher 200",
    run: (s) => req(s, "GET", `/organizations/${s.orgId}/dashboard`, asOrgTeacher(s)),
  },
  {
    module: "organizations",
    name: "GET /organizations/{org_id}/dashboard as the student 403",
    run: (s) => req(s, "GET", `/organizations/${s.orgId}/dashboard`, asOrgStudent(s)),
  },
  {
    module: "organizations",
    name: "GET /organizations/{missing}/dashboard 404",
    run: (s) => req(s, "GET", `/organizations/${ORG_MISSING}/dashboard`, asOrgOwner(s)),
  },
  {
    module: "organizations",
    name: "GET /organizations/abc/dashboard 422",
    run: (s) => req(s, "GET", "/organizations/abc/dashboard", asOrgOwner(s)),
  },

  // -------------------------------------------------------------------------------------------
  // payments — the checkout order and the Payme JSON-RPC webhook. The one module where the
  // caller is a machine that retries: every state change below is sent a second time and has to
  // come back byte-identical. Read `_verify_payme_auth` in payments.py before touching this —
  // both servers must be launched with PAYME_MERCHANT_ID / PAYME_KEY / PAYME_TEST_MODE set, or
  // the run silently compares the development backdoor against itself.
  // -------------------------------------------------------------------------------------------

  {
    module: "payments",
    name: "payments payer account (setup)",
    run: async (s) => {
      const r = await req(s, "POST", "/auth/register", {
        json: registerPayload(s, {
          email: paymentsEmail(s),
          full_name: "Parity Payer",
        }),
      });
      if (r.status === 201) s.paymentsStudentId = (r.body as { id: number }).id;
      const c = await req(s, "POST", "/auth/login", {
        json: { email: paymentsEmail(s), password: s.password },
      });
      if (c.status !== 200)
        throw new Error(`payer login failed with ${c.status}`);
      s.paymentsStudent = (c.body as { access_token: string }).access_token;
      await preparePaymentsPromo(s);
      return c;
    },
  },
  {
    module: "payments",
    // The one route a logged-out visitor can reach, and the only way to confirm from outside
    // that a deploy went live instead of staying on the sandbox.
    name: "GET /payments/status",
    run: (s) => req(s, "GET", "/payments/status"),
  },
  {
    module: "payments",
    name: "POST /payments/create unauthenticated 401",
    run: (s) => req(s, "POST", "/payments/create", { json: { tier: "basic" } }),
  },
  {
    module: "payments",
    // "free" is a real SubscriptionPlan, so it passes validation and is rejected one layer
    // later, by hand, with a 400 — a different shape from the 422 below.
    name: "POST /payments/create tier=free 400",
    run: (s) => req(s, "POST", "/payments/create", { ...asPayer(s), json: { tier: "free" } }),
  },
  {
    module: "payments",
    name: "POST /payments/create tier=gold 422",
    run: (s) => req(s, "POST", "/payments/create", { ...asPayer(s), json: { tier: "gold" } }),
  },
  {
    module: "payments",
    name: "POST /payments/create with no tier 422",
    run: (s) => req(s, "POST", "/payments/create", { ...asPayer(s), json: {} }),
  },
  {
    module: "payments",
    // order 0 — the one the whole state machine below is walked on.
    name: "POST /payments/create tier=basic",
    run: (s) => createOrder(s, { tier: "basic" }),
  },
  {
    module: "payments",
    // order 1 — cancelled before it is ever performed, further down.
    name: "POST /payments/create tier=premium",
    run: (s) => createOrder(s, { tier: "premium" }),
  },
  {
    module: "payments",
    name: "POST /payments/create with an unknown promo code 400",
    run: (s) =>
      req(s, "POST", "/payments/create", {
        ...asPayer(s),
        json: { tier: "basic", promo_code: `NOSUCH${STAMP.toUpperCase()}` },
      }),
  },
  {
    module: "payments",
    // order 2 — 25% off, and the code is consumed by the same statement that reads it.
    name: "POST /payments/create with a live promo code",
    run: (s) => createOrder(s, { tier: "basic", promo_code: promoCodeFor(s) }),
  },
  {
    module: "payments",
    // Everything from here down is the webhook. Auth first: no header at all, then a header
    // with the wrong key, then the right key behind a login nobody checks.
    name: "payme without an Authorization header −32504",
    run: (s) =>
      payme(s, "rpc-auth-none", "CheckPerformTransaction", orderParams(orderNo(s, 0), BASIC_TIYIN), {}),
  },
  {
    module: "payments",
    name: "payme with the wrong key −32504",
    run: (s) =>
      payme(
        s,
        "rpc-auth-bad",
        "CheckPerformTransaction",
        orderParams(orderNo(s, 0), BASIC_TIYIN),
        basicAuth("Paycom", "not_the_key"),
      ),
  },
  {
    module: "payments",
    name: "payme with an unexpected login but the right key",
    run: (s) =>
      payme(
        s,
        "rpc-auth-login",
        "CheckPerformTransaction",
        orderParams(orderNo(s, 0), BASIC_TIYIN),
        basicAuth("someone-else", PAYME_KEY),
      ),
  },
  {
    module: "payments",
    name: "CheckPerformTransaction with no account −31050",
    run: (s) => payme(s, "rpc-cpt-noacct", "CheckPerformTransaction", { amount: BASIC_TIYIN }),
  },
  {
    module: "payments",
    name: "CheckPerformTransaction for an order that does not exist −31050",
    run: (s) =>
      payme(s, "rpc-cpt-ghost", "CheckPerformTransaction", orderParams(MISSING_ORDER_ID, BASIC_TIYIN)),
  },
  {
    module: "payments",
    name: "CheckPerformTransaction with the wrong amount −31001",
    run: (s) =>
      payme(s, "rpc-cpt-amount", "CheckPerformTransaction", orderParams(orderNo(s, 0), BASIC_TIYIN - 1)),
  },
  {
    module: "payments",
    name: "CheckPerformTransaction allowed",
    run: (s) =>
      payme(s, "rpc-cpt-ok", "CheckPerformTransaction", orderParams(orderNo(s, 0), BASIC_TIYIN)),
  },
  {
    module: "payments",
    name: "CreateTransaction with the wrong amount −31001",
    run: (s) =>
      payme(s, "rpc-ct-amount", "CreateTransaction", {
        ...orderParams(orderNo(s, 0), BASIC_TIYIN - 1),
        id: txnFor(s, "basic"),
        time: PAYMENTS_FROM,
      }),
  },
  {
    module: "payments",
    name: "CreateTransaction state 1",
    run: (s) =>
      payme(s, "rpc-ct-ok", "CreateTransaction", {
        ...orderParams(orderNo(s, 0), BASIC_TIYIN),
        id: txnFor(s, "basic"),
        time: PAYMENTS_FROM,
      }),
  },
  {
    module: "payments",
    // The replay. `create_time` has to be the one that was stored, not a fresh clock read —
    // which is why it is masked to `<ms>` rather than dropped: a server that answered `0` here
    // would still differ.
    name: "CreateTransaction replayed, same create_time",
    run: async (s) => {
      await settle();
      return payme(s, "rpc-ct-replay", "CreateTransaction", {
        ...orderParams(orderNo(s, 0), BASIC_TIYIN),
        id: txnFor(s, "basic"),
        time: PAYMENTS_FROM,
      });
    },
  },
  {
    module: "payments",
    name: "CreateTransaction for a second transaction on the same order −31099",
    run: (s) =>
      payme(s, "rpc-ct-second", "CreateTransaction", {
        ...orderParams(orderNo(s, 0), BASIC_TIYIN),
        id: txnFor(s, "rival"),
        time: PAYMENTS_FROM,
      }),
  },
  {
    module: "payments",
    // perform_time and cancel_time are 0, not null, and `reason` is null, not 0. Three fields
    // that every Payme integration gets wrong at least once.
    name: "CheckTransaction while pending",
    run: (s) => payme(s, "rpc-chk-pending", "CheckTransaction", { id: txnFor(s, "basic") }),
  },
  {
    module: "payments",
    // Still allowed: the only thing CheckPerformTransaction refuses is an order already paid.
    name: "CheckPerformTransaction with a transaction already open",
    run: (s) =>
      payme(s, "rpc-cpt-open", "CheckPerformTransaction", orderParams(orderNo(s, 0), BASIC_TIYIN)),
  },
  {
    module: "payments",
    name: "PerformTransaction for an unknown transaction −31003",
    run: (s) => payme(s, "rpc-pt-ghost", "PerformTransaction", { id: txnFor(s, "ghost") }),
  },
  {
    module: "payments",
    name: "PerformTransaction state 2",
    run: (s) => payme(s, "rpc-pt-ok", "PerformTransaction", { id: txnFor(s, "basic") }),
  },
  {
    module: "payments",
    // The second Perform must not move the clock, and must not grant another 30 days. The
    // subscription check two steps down is what proves the second half.
    name: "PerformTransaction replayed, same perform_time",
    run: async (s) => {
      await settle();
      return payme(s, "rpc-pt-replay", "PerformTransaction", { id: txnFor(s, "basic") });
    },
  },
  {
    module: "payments",
    name: "CheckPerformTransaction once the order is paid −31050",
    run: (s) =>
      payme(s, "rpc-cpt-paid", "CheckPerformTransaction", orderParams(orderNo(s, 0), BASIC_TIYIN)),
  },
  {
    module: "payments",
    name: "GET /users/me — the subscription Perform granted",
    run: async (s) => {
      await settle();
      return req(s, "GET", "/users/me", asPayer(s));
    },
    // The rest of the profile belongs to the users module; what this step is asking is whether
    // the webhook wrote a plan and a status, and the same ones.
    project: (c) => ({
      ...c,
      body: { subscription: (c.body as { subscription?: unknown }).subscription },
    }),
  },
  {
    module: "payments",
    name: "CheckTransaction once performed",
    run: (s) => payme(s, "rpc-chk-paid", "CheckTransaction", { id: txnFor(s, "basic") }),
  },
  {
    module: "payments",
    name: "GetStatement with no bounds −32602",
    run: (s) => payme(s, "rpc-stmt-nobounds", "GetStatement", {}),
  },
  {
    module: "payments",
    /**
     * GetStatement is the one method that ignores the account entirely: it reports every order
     * in the database with a transaction id inside the window. Both sides share one database,
     * so each would see the other's rows — and the old side, running first, would see fewer of
     * them than the new side does. Filtering to this side's own transactions is therefore done
     * here, inside `run`, where the side is in hand; `project` never receives it.
     */
    name: "GetStatement over the run's window",
    run: async (s) => {
      const c = await payme(s, "rpc-stmt", "GetStatement", {
        from: PAYMENTS_FROM,
        to: PAYMENTS_TO,
      });
      const body = c.body as { result?: { transactions?: { id?: string }[] } };
      const rows = body.result?.transactions ?? [];
      return {
        ...c,
        body: { ...body, result: { transactions: rows.filter((t) => t.id?.startsWith("<side>")) } },
      };
    },
  },
  {
    module: "payments",
    // Cancelling something already paid is a refund, not an error: state −2, and the 30 days
    // come back off the subscription.
    name: "CancelTransaction after perform, state −2",
    run: (s) => payme(s, "rpc-cancel-refund", "CancelTransaction", { id: txnFor(s, "basic"), reason: 5 }),
  },
  {
    module: "payments",
    name: "CancelTransaction replayed, same cancel_time",
    run: async (s) => {
      await settle();
      return payme(s, "rpc-cancel-replay", "CancelTransaction", { id: txnFor(s, "basic"), reason: 5 });
    },
  },
  {
    module: "payments",
    name: "CheckTransaction after the refund",
    run: (s) => payme(s, "rpc-chk-refunded", "CheckTransaction", { id: txnFor(s, "basic") }),
  },
  {
    module: "payments",
    name: "GET /users/me — the subscription the refund took back",
    run: async (s) => {
      await settle();
      return req(s, "GET", "/users/me", asPayer(s));
    },
    project: (c) => ({
      ...c,
      body: { subscription: (c.body as { subscription?: unknown }).subscription },
    }),
  },
  {
    module: "payments",
    // −31008 and not −31099: the cancelled-order check comes first in payments.py, so a
    // cancelled order reports itself cancelled rather than busy.
    name: "CreateTransaction on a cancelled order −31008",
    run: (s) =>
      payme(s, "rpc-ct-cancelled", "CreateTransaction", {
        ...orderParams(orderNo(s, 0), BASIC_TIYIN),
        id: txnFor(s, "revive"),
        time: PAYMENTS_FROM,
      }),
  },
  {
    module: "payments",
    name: "CreateTransaction on the premium order",
    run: (s) =>
      payme(s, "rpc-ct-premium", "CreateTransaction", {
        ...orderParams(orderNo(s, 1), PREMIUM_TIYIN),
        id: txnFor(s, "premium"),
        time: PAYMENTS_FROM,
      }),
  },
  {
    module: "payments",
    // Never performed, so this is a plain cancellation: state −1, and the subscription is left
    // exactly where the refund above left it.
    name: "CancelTransaction before perform, state −1",
    run: (s) => payme(s, "rpc-cancel-plain", "CancelTransaction", { id: txnFor(s, "premium"), reason: 3 }),
  },
  {
    module: "payments",
    name: "CheckTransaction on the order cancelled before perform",
    run: (s) => payme(s, "rpc-chk-void", "CheckTransaction", { id: txnFor(s, "premium") }),
  },
  {
    module: "payments",
    name: "PerformTransaction on a cancelled transaction −31008",
    run: (s) => payme(s, "rpc-pt-cancelled", "PerformTransaction", { id: txnFor(s, "premium") }),
  },
  {
    module: "payments",
    name: "CreateTransaction on the discounted order",
    run: (s) =>
      payme(s, "rpc-ct-promo", "CreateTransaction", {
        ...orderParams(orderNo(s, 2), PROMO_TIYIN),
        id: txnFor(s, "promo"),
        time: PAYMENTS_FROM,
      }),
  },
  {
    module: "payments",
    // Same code, same user, once Payme holds a transaction for the discounted order: that use
    // is in flight, so both servers refuse. Asked here rather than straight after the order:
    // before Payme binds it, the port lets a pupil's next checkout replace their own unpaid
    // order (placeOrderWithPromo), which the Python never did.
    name: "POST /payments/create reusing a spent promo code 400",
    run: (s) =>
      req(s, "POST", "/payments/create", {
        ...asPayer(s),
        json: { tier: "basic", promo_code: promoCodeFor(s) },
      }),
  },
  {
    module: "payments",
    // Cancelling releases the promo code back to unused.
    name: "CancelTransaction on the discounted order",
    run: (s) => payme(s, "rpc-cancel-promo", "CancelTransaction", { id: txnFor(s, "promo"), reason: 3 }),
  },
  {
    module: "payments",
    // And the proof: the same code that was refused above now works again. order 3.
    name: "POST /payments/create with the released promo code",
    run: async (s) => {
      await settle();
      return createOrder(s, { tier: "basic", promo_code: promoCodeFor(s) });
    },
  },
  {
    module: "payments",
    name: "an unknown JSON-RPC method −32300",
    run: (s) => payme(s, "rpc-unknown", "SettleUpOrElse", {}),
  },
  {
    module: "payments",
    // A JSON-RPC id that is a number rather than a string, and one that is absent altogether.
    // `normalise()` masks a numeric `id`, so what this step really compares is the error body
    // around it — but the absent-id case below is not masked, and null is what both must say.
    name: "payme with no id at all",
    run: (s) =>
      req(s, "POST", "/payments/payme", {
        json: { jsonrpc: "2.0", method: "CheckTransaction", params: { id: txnFor(s, "ghost") } },
        headers: PAYME_AUTH,
      }).then((c) => scrubPayme(s, c)),
  },

  // -------------------------------------------------------------------------------------------
  // trial — the exam a logged-out visitor may sit. A 32-hex token IS the session: no cookie, no
  // header, no expiry, and only /claim is authenticated. Two things make this module worth
  // walking end to end rather than probing. First, the trial scores itself: its own scaling
  // formula (no snap to ten) and its own answer comparison (stripped and upper-cased, where the
  // logged-in engine is exact), so every number below would move if the port reused the exam
  // engine. Second, the adaptive pick, the Module 2 fallback and the finalise pass are the only
  // places these branches are reachable at all from outside. Read the docblock at the top of
  // api/src/modules/trial/routes.ts first: the double-counted module and the review gate that
  // asks about the data rather than the caller are reproduced on purpose.
  // -------------------------------------------------------------------------------------------

  {
    module: "trial",
    // Two accounts: the one that claims the trial, and this run's main account, which plays the
    // stranger who also knows the token. Both are re-logged-in here so the module stands alone.
    name: "trial claimant account (setup)",
    run: async (s) => {
      await req(s, "POST", "/auth/register", { json: registerPayload(s) });
      const mine = await req(s, "POST", "/auth/login", {
        json: { email: s.email, password: s.password },
      });
      if (mine.status !== 200)
        throw new Error(`main login failed with ${mine.status}`);
      s.access = (mine.body as { access_token: string }).access_token;

      await req(s, "POST", "/auth/register", {
        json: registerPayload(s, {
          email: trialEmail(s),
          full_name: "Parity Guest",
        }),
      });
      const c = await req(s, "POST", "/auth/login", {
        json: { email: trialEmail(s), password: s.password },
      });
      if (c.status !== 200)
        throw new Error(`claimant login failed with ${c.status}`);
      s.trialStudent = (c.body as { access_token: string }).access_token;
      return c;
    },
  },
  {
    module: "trial",
    // The landing-page carousel: three rows ordered by (order_index, created_at), which is NOT
    // the order /catalog uses, so these three are not necessarily the three a guest may play.
    name: "GET /trial/mocks",
    run: (s) => req(s, "GET", "/trial/mocks"),
  },
  {
    module: "trial",
    // Read-only and deliberately not seeded: whatever this database features, both sides read
    // the same row. A second published hero test is a MultipleResultsFound nobody catches, and
    // the port reproduces it as the same plain-text 500 — so all three outcomes still compare.
    name: "GET /trial/hero",
    run: (s) => req(s, "GET", "/trial/hero"),
  },
  {
    module: "trial",
    name: "GET /trial/catalog — the run's own mock ladder",
    run: (s) => req(s, "GET", "/trial/catalog"),
    project: onlyTrialMocks,
  },
  {
    module: "trial",
    name: "POST /trial/start with no body 422",
    run: (s) => req(s, "POST", "/trial/start"),
  },
  {
    module: "trial",
    name: "POST /trial/start on a test that does not exist 404",
    run: (s) => startTrial(s, { test_id: 2147483600 }),
  },
  {
    module: "trial",
    // The guard is recomputed server-side on every call, so a locked id cannot be POSTed past
    // the catalog lock. Five fixture mocks sort ahead of this one, which is what makes it locked
    // whatever else the database holds.
    name: "POST /trial/start on a locked mock 403",
    run: (s) => startTrial(s, { test_id: trialFixture!.lockedTestId }),
  },
  {
    module: "trial",
    // `m1_modules[0]` on a test with no modules is an IndexError the Python never guards: a
    // plain-text 500 rather than a 404, and no trial row is written on either side.
    name: "POST /trial/start on a test with no modules 500",
    run: (s) => startTrial(s, { test_id: trialFixture!.emptyTestId }),
  },
  {
    module: "trial",
    // No test_id: the hero fallback. Whether this is a 404, a session on whatever is featured,
    // or the two-hero 500 is a property of the database, and the same one for both sides.
    name: "POST /trial/start with no test_id — the hero fallback",
    run: (s) => startTrial(s, {}),
  },
  {
    module: "trial",
    // The walk starts here. `name` is whitespace, so it strips to "" and falls back to "Mehmon";
    // the surname is 129 code points of mostly astral characters and is cut to 100 of them.
    // Neither shows in this response — /results is where the two land.
    name: "POST /trial/start on the fixture test",
    run: (s) =>
      startTrial(s, { name: "   ", test_id: trialFixture!.testId }, (t) => {
        s.trialToken = t;
      }),
  },
  {
    module: "trial",
    name: "GET /trial/{token}/results before the trial is finished 400",
    run: (s) =>
      req(s, "GET", `/trial/${trialToken(s, "trialToken")}/results`),
  },
  {
    module: "trial",
    // The not-completed check comes before the claim gate, so this is a 400 and not the 403.
    name: "GET /trial/{token}/review before the trial is finished 400",
    run: (s) => req(s, "GET", `/trial/${trialToken(s, "trialToken")}/review`),
  },
  {
    module: "trial",
    name: "GET /trial/{token}/module/{rw-m1}/questions",
    run: (s) =>
      req(
        s,
        "GET",
        `/trial/${trialToken(s, "trialToken")}/module/${trialModuleId("rw-m1")}/questions`,
      ),
  },
  {
    module: "trial",
    // A real module id on a different test. One 404 covers that and "no such module", so a guest
    // cannot probe another test's module ids through their own token.
    name: "GET /trial/{token}/module/{another test's}/questions 404",
    run: (s) =>
      req(
        s,
        "GET",
        `/trial/${trialToken(s, "trialToken")}/module/${trialFixture!.lockedModuleId}/questions`,
      ),
  },
  {
    module: "trial",
    // FastAPI validates every declared path parameter before the handler body runs, so the
    // module_id is rejected even though the token in front of it does not exist either.
    name: "GET /trial/{unknown}/module/abc/questions 422",
    run: (s) => req(s, "GET", "/trial/nosuchtoken/module/abc/questions"),
  },
  {
    module: "trial",
    name: "GET /trial/{unknown}/module/{id}/questions 404",
    run: (s) =>
      req(
        s,
        "GET",
        `/trial/nosuchtoken/module/${trialModuleId("rw-m1")}/questions`,
      ),
  },
  {
    module: "trial",
    name: "POST /trial/{token}/module/{rw-m1}/submit with no body 422",
    run: (s) =>
      req(
        s,
        "POST",
        `/trial/${trialToken(s, "trialToken")}/module/${trialModuleId("rw-m1")}/submit`,
      ),
  },
  {
    module: "trial",
    // Five of six, one of them answered " b " — the trial strips and upper-cases, so it counts,
    // where the logged-in engine would mark the same string wrong. The sixth question is left
    // out of the payload entirely and is stored as nothing at all. 5/6 is over 0.7, so the next
    // module is the HARDER one: the id is masked, and `question_count` is what says which row.
    name: "POST /trial/{token}/module/{rw-m1}/submit → harder",
    run: (s) =>
      submitTrialModule(s, "trialToken", "rw-m1", [
        trialAnswer("rw-m1", 0, "B"),
        trialAnswer("rw-m1", 1, " b "),
        trialAnswer("rw-m1", 2, "B"),
        trialAnswer("rw-m1", 3, "B"),
        trialAnswer("rw-m1", 4, "B"),
      ]),
  },
  {
    module: "trial",
    // An empty-string answer is stored as an answer, which is the one comparison in trial.py
    // with no truthiness guard in front of it — /review compares "" against the accepted list
    // for real. Module 2 of RW is done, so the next module is Math Module 1.
    name: "POST /trial/{token}/module/{rw-m2-harder}/submit → math",
    run: (s) =>
      submitTrialModule(s, "trialToken", "rw-m2-harder", [
        trialAnswer("rw-m2-harder", 0, "B"),
        trialAnswer("rw-m2-harder", 1, "A"),
        trialAnswer("rw-m2-harder", 2, ""),
      ]),
  },
  {
    module: "trial",
    // Both wrong: 0.0 asks for an EASIER Math Module 2, the fixture has none, and the fallback
    // takes any Module 2 in the section instead — the STANDARD one, 3 questions and 36 minutes.
    name: "POST /trial/{token}/module/{math-m1}/submit → the difficulty fallback",
    run: (s) =>
      submitTrialModule(s, "trialToken", "math-m1", [
        trialAnswer("math-m1", 0, "A"),
        trialAnswer("math-m1", 1, "A"),
      ]),
  },
  {
    module: "trial",
    // Math Module 2 falls through with no next module, so this call is also the finalise pass:
    // every module in modules_done is re-read and re-scored from the stored answers. The last
    // answer is a grid-in against two accepted spellings, again stripped before comparison.
    name: "POST /trial/{token}/module/{math-m2}/submit → done",
    run: (s) =>
      submitTrialModule(s, "trialToken", "math-m2", [
        trialAnswer("math-m2", 0, "B"),
        trialAnswer("math-m2", 1, null),
        trialAnswer("math-m2", 2, " 4 "),
      ]),
  },
  {
    module: "trial",
    name: "POST /trial/{token}/module/{math-m2}/submit once completed 400",
    run: (s) => submitTrialModule(s, "trialToken", "math-m2", []),
  },
  {
    module: "trial",
    name: "GET /trial/{token}/module/{rw-m1}/questions once completed 400",
    run: (s) =>
      req(
        s,
        "GET",
        `/trial/${trialToken(s, "trialToken")}/module/${trialModuleId("rw-m1")}/questions`,
      ),
  },
  {
    module: "trial",
    // The blurred summary: the scaled scores are withheld, score_data's `total_correct` is
    // renamed `correct_count`, and the two guest fields finally show the "Mehmon" fallback and
    // the surname cut to 100 code points rather than 100 UTF-16 units.
    name: "GET /trial/{token}/results",
    run: (s) => req(s, "GET", `/trial/${trialToken(s, "trialToken")}/results`),
  },
  {
    module: "trial",
    name: "GET /trial/{token}/review before the claim 403",
    run: (s) => req(s, "GET", `/trial/${trialToken(s, "trialToken")}/review`),
  },
  {
    module: "trial",
    name: "GET /trial/{unknown}/results 404",
    run: (s) => req(s, "GET", "/trial/nosuchtoken/results"),
  },
  {
    module: "trial",
    name: "POST /trial/{token}/claim unauthenticated 401",
    run: (s) => req(s, "POST", `/trial/${trialToken(s, "trialToken")}/claim`),
  },
  {
    module: "trial",
    name: "POST /trial/{unknown}/claim 404",
    run: (s) => req(s, "POST", "/trial/nosuchtoken/claim", asClaimant(s)),
  },
  {
    module: "trial",
    name: "POST /trial/{token}/claim",
    run: (s) =>
      req(s, "POST", `/trial/${trialToken(s, "trialToken")}/claim`, asClaimant(s)),
  },
  {
    module: "trial",
    // Re-claiming by the same account rewrites the same user_id and answers the same body.
    name: "POST /trial/{token}/claim again, same account",
    run: (s) =>
      req(s, "POST", `/trial/${trialToken(s, "trialToken")}/claim`, asClaimant(s)),
  },
  {
    module: "trial",
    // A 400 rather than a 403: the trial belongs to someone, and it is not this account.
    name: "POST /trial/{token}/claim from another account 400",
    run: (s) =>
      req(s, "POST", `/trial/${trialToken(s, "trialToken")}/claim`, {
        auth: true,
      }),
  },
  {
    module: "trial",
    // Everything the sign-up gate exists to protect, and the gate is the data rather than the
    // caller: this request carries no token of its own at all, only the guest session's. The
    // omitted question reads back as user_answer null / is_correct null, the empty-string one
    // as "" and false, and `summary` is recomputed here rather than read out of score_data.
    name: "GET /trial/{token}/review once claimed",
    run: (s) => req(s, "GET", `/trial/${trialToken(s, "trialToken")}/review`),
  },
  {
    module: "trial",
    // `status` is the literal "blurred" and stays that way after the claim: nothing in the
    // trial ever flips it, so the frontend unblurs on its own say-so.
    name: "GET /trial/{token}/results once claimed — still blurred",
    run: (s) => req(s, "GET", `/trial/${trialToken(s, "trialToken")}/results`),
  },
  {
    module: "trial",
    // A second session, for the module submitted twice.
    name: "POST /trial/start a second session",
    run: (s) =>
      startTrial(s, { name: "Replay", test_id: trialFixture!.testId }, (t) => {
        s.trialReplayToken = t;
      }),
  },
  {
    module: "trial",
    name: "POST /trial/{replay}/claim before it is finished 400",
    run: (s) =>
      req(
        s,
        "POST",
        `/trial/${trialToken(s, "trialReplayToken")}/claim`,
        asClaimant(s),
      ),
  },
  {
    module: "trial",
    name: "POST /trial/{replay}/module/{rw-m1}/submit → easier",
    run: (s) =>
      submitTrialModule(s, "trialReplayToken", "rw-m1", [
        trialAnswer("rw-m1", 0, "B"),
      ]),
  },
  {
    module: "trial",
    // The same module again. modules_done is appended to with no dedupe, the stored answers are
    // replaced rather than merged, and where the guest goes next is decided by the module just
    // submitted rather than by progress — so a second submit rewinds the test to the same place.
    name: "POST /trial/{replay}/module/{rw-m1}/submit a second time",
    run: (s) =>
      submitTrialModule(s, "trialReplayToken", "rw-m1", [
        trialAnswer("rw-m1", 0, "B"),
        trialAnswer("rw-m1", 1, "B"),
      ]),
  },
  {
    module: "trial",
    // Nothing checks that a module is the one the guest was sent to, so Math Module 2 can be
    // submitted straight out of order — and it is a Module 2 in Math, which ends the test.
    name: "POST /trial/{replay}/module/{math-m2}/submit → done",
    run: (s) => submitTrialModule(s, "trialReplayToken", "math-m2", []),
  },
  {
    module: "trial",
    // And the double count lands here: nine questions were in play, the finalise pass iterated
    // modules_done rather than its unique ids, and the summary reports fifteen.
    name: "GET /trial/{replay}/results — the module counted twice",
    run: (s) =>
      req(s, "GET", `/trial/${trialToken(s, "trialReplayToken")}/results`),
  },

  // -------------------------------------------------------------------------------------------
  // uploads — POST /uploads/image, admin only, and the only multipart route in the platform.
  // Nothing is stored: the bytes come back as a base64 `data:` URL that the admin UI writes
  // straight into a question column. What these steps pin down is the order of the four gates
  // (declared Content-Type, SVG, size, magic bytes) and the fact that the type the client
  // declares decides whether the upload is allowed while the type the server detects is the one
  // written into the URL — so a GIF announced as a PNG is accepted and labelled a GIF.
  // -------------------------------------------------------------------------------------------

  {
    module: "uploads",
    name: "promote to admin + login (setup)",
    run: async (s) => {
      await req(s, "POST", "/auth/register", { json: registerPayload(s) });
      await sql`UPDATE users SET role = 'ADMIN' WHERE email = ${s.email}`;
      const c = await req(s, "POST", "/auth/login", {
        json: { email: s.email, password: s.password },
      });
      if (c.status !== 200)
        throw new Error(`admin login failed with ${c.status}`);
      s.access = (c.body as { access_token: string }).access_token;
      return c;
    },
  },
  {
    module: "uploads",
    name: "POST /uploads/image unauthenticated 401",
    run: (s) =>
      req(s, "POST", "/uploads/image", {
        form: { file: filePart(imageBytes(PNG_MAGIC, 8), "image/png") },
      }),
  },
  {
    module: "uploads",
    // The role is read from the row on every request, so a demotion and a restore is enough.
    name: "POST /uploads/image as a student 403",
    run: async (s) => {
      await sql`UPDATE users SET role = 'STUDENT' WHERE email = ${s.email}`;
      try {
        return await upload(s, {
          file: filePart(imageBytes(PNG_MAGIC, 8), "image/png"),
        });
      } finally {
        await sql`UPDATE users SET role = 'ADMIN' WHERE email = ${s.email}`;
      }
    },
  },
  {
    module: "uploads",
    // No multipart body at all. Starlette parses nothing and Pydantic reports the field as
    // missing, which is the same 422 a well-formed form without the part gets.
    name: "POST /uploads/image with no body 422",
    run: (s) => req(s, "POST", "/uploads/image", { auth: true }),
  },
  {
    module: "uploads",
    name: "POST /uploads/image with a form that has no file part 422",
    run: (s) => upload(s, { other: "not the field" }),
  },
  {
    module: "uploads",
    // `file` as a plain form value rather than a file: a different 422, and Pydantic echoes the
    // string back as `input` with an empty ctx.error where the ValueError would not serialise.
    name: "POST /uploads/image with file as a string 422",
    run: (s) => upload(s, { file: "pretending to be a png" }),
  },
  {
    module: "uploads",
    name: "POST /uploads/image a png",
    run: (s) => upload(s, { file: filePart(imageBytes(PNG_MAGIC, 8), "image/png") }),
  },
  {
    module: "uploads",
    // Accepted on the declared type, labelled on the detected one: the data URL says image/gif.
    name: "POST /uploads/image gif bytes declared image/png",
    run: (s) => upload(s, { file: filePart(imageBytes(GIF_MAGIC, 6), "image/png") }),
  },
  {
    module: "uploads",
    // "RIFF" alone is the WebP check — the WEBP bytes at offset 8 are never looked at — so a
    // RIFF container that is really a .wav is accepted and labelled image/webp.
    name: "POST /uploads/image riff bytes declared image/webp",
    run: (s) =>
      upload(s, {
        file: filePart(imageBytes(RIFF_MAGIC, 12), "image/webp", "sound.wav"),
      }),
  },
  {
    module: "uploads",
    // The extension-versus-header pair, both directions. Every gate in the route turns on the
    // Content-Type the client declared for the part, and a form parser that re-derives it from
    // the filename disagrees with Python in both directions at once: it refuses this upload,
    // and it accepts the one below. Bun's own FormData does exactly that, which is why the
    // Hono side reads the body through lib/multipart.ts instead.
    name: "POST /uploads/image image/png named photo.bin",
    run: (s) =>
      upload(s, {
        file: filePart(imageBytes(PNG_MAGIC, 8), "image/png", "photo.bin"),
      }),
  },
  {
    module: "uploads",
    // The dangerous direction: a .png extension must not promote a text/plain part to an image.
    name: "POST /uploads/image text/plain named photo.png 400",
    run: (s) =>
      upload(s, {
        file: filePart(imageBytes(PNG_MAGIC, 8), "text/plain", "photo.png"),
      }),
  },
  {
    module: "uploads",
    // No extension to guess from at all, which is the case a guesser answers with an empty
    // string — falsy, and therefore "File must be an image" instead of this 200.
    name: "POST /uploads/image image/png with no filename extension",
    run: (s) =>
      upload(s, {
        file: filePart(imageBytes(PNG_MAGIC, 8), "image/png", "screenshot"),
      }),
  },
  {
    module: "uploads",
    // application/octet-stream is what a guesser falls back to, so this has to stay a refusal
    // for the right reason: the header says it, the extension is never consulted.
    name: "POST /uploads/image application/octet-stream named a.png 400",
    run: (s) =>
      upload(s, {
        file: filePart(imageBytes(PNG_MAGIC, 8), "application/octet-stream", "a.png"),
      }),
  },
  {
    module: "uploads",
    // The SVG gate is an equality test against two bare names, and the header value keeps its
    // parameters, so a charset gets past it. The bytes then fail the magic-byte table, which is
    // the only thing standing between this route and a scripted SVG. Reproduced, not fixed.
    name: "POST /uploads/image image/svg+xml with a charset parameter 400",
    run: (s) =>
      upload(s, {
        file: filePart(
          new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>"),
          "image/svg+xml; charset=utf-8",
          "x.svg",
        ),
      }),
  },
  {
    module: "uploads",
    // Same hole reached by a trailing space: the part header is never rstripped.
    name: "POST /uploads/image image/svg+xml with a trailing space 400",
    run: (s) =>
      upload(s, {
        file: filePart(
          new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>"),
          "image/svg+xml ",
          "x.svg",
        ),
      }),
  },
  {
    module: "uploads",
    // Starlette's form is a multi-dict and `form["file"]` hands back the last value, so a
    // repeated part is not an error: the jpeg silently wins and the gif is never read.
    name: "POST /uploads/image with the file part sent twice",
    run: (s) =>
      upload(s, {
        file: [
          filePart(imageBytes(GIF_MAGIC, 6), "image/gif", "first.gif"),
          filePart(imageBytes(JPEG_MAGIC, 6), "image/jpeg", "second.jpg"),
        ],
      }),
  },
  {
    module: "uploads",
    // Valid png bytes, but the declared type is checked first and never re-examined.
    name: "POST /uploads/image png bytes declared text/plain 400",
    run: (s) => upload(s, { file: filePart(imageBytes(PNG_MAGIC, 8), "text/plain") }),
  },
  {
    module: "uploads",
    name: "POST /uploads/image image/svg+xml 400",
    run: (s) =>
      upload(s, {
        file: filePart(
          new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>"),
          "image/svg+xml",
          "x.svg",
        ),
      }),
  },
  {
    module: "uploads",
    // The non-standard spelling is refused too; both are listed by hand in the Python.
    name: "POST /uploads/image image/svg 400",
    run: (s) =>
      upload(s, {
        file: filePart(
          new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>"),
          "image/svg",
          "x.svg",
        ),
      }),
  },
  {
    module: "uploads",
    // Zero bytes reach the magic-byte check and fail it, so the answer is about the format
    // rather than about the file being empty.
    name: "POST /uploads/image an empty file 400",
    run: (s) => upload(s, { file: filePart(new Uint8Array(0), "image/png") }),
  },
  {
    module: "uploads",
    name: "POST /uploads/image a pdf declared image/png 400",
    run: (s) =>
      upload(s, {
        file: filePart(new TextEncoder().encode("%PDF-1.7\n%…"), "image/png", "x.pdf"),
      }),
  },
  {
    module: "uploads",
    // The bound is exclusive: exactly 5 MB is accepted, and the answer is 6.7 MB of base64.
    name: "POST /uploads/image exactly 5 MB",
    run: (s) =>
      upload(s, { file: filePart(imageBytes(PNG_MAGIC, MAX_UPLOAD), "image/png") }),
    project: dataUrlShape,
  },
  {
    module: "uploads",
    name: "POST /uploads/image one byte over 5 MB 400",
    run: (s) =>
      upload(s, {
        file: filePart(imageBytes(PNG_MAGIC, MAX_UPLOAD + 1), "image/png"),
      }),
  },
  {
    module: "uploads",
    // Same oversized body, declared text/plain: the type gate answers first, so an upload that
    // is both too big and not an image is refused for not being an image.
    name: "POST /uploads/image oversized text/plain 400",
    run: (s) =>
      upload(s, {
        file: filePart(imageBytes([], MAX_UPLOAD + 1), "text/plain", "big.txt"),
      }),
  },

  // -------------------------------------------------------------------------------------------
  // teacher — groups, lessons, rosters, test access, course links and group analytics.
  //
  // The guards are the thing to watch: `/teacher/groups/{id}` refuses an admin who is not the
  // owner, while `/teacher/groups/{id}/students`, `…/courses` and `…/analytics` admit them, and
  // four of the `/teacher/*` routes are admin-only outright. Every one of those six contrasts
  // has its own step below, because none of them is guessable from the path.
  // -------------------------------------------------------------------------------------------

  {
    module: "teacher",
    name: "teacher accounts + analytics fixture (setup)",
    run: async (s) => {
      const account = async (slug: string, name: string, role: string) => {
        await req(s, "POST", "/auth/register", {
          json: registerPayload(s, { email: teacherEmail(s, slug), full_name: name }),
        });
        if (role !== "STUDENT")
          await sql`UPDATE users SET role = ${sql.unsafe(`'${role}'`)}
                    WHERE email = ${teacherEmail(s, slug)}`;
        const c = await req(s, "POST", "/auth/login", {
          json: { email: teacherEmail(s, slug), password: s.password },
        });
        if (c.status !== 200) throw new Error(`${slug} login failed with ${c.status}`);
        return (c.body as { access_token: string }).access_token;
      };
      s.teacherOwner = await account("tteacher", "Parity Group Teacher", "TEACHER");
      s.teacherRival = await account("trival", "Parity Rival Teacher", "TEACHER");
      s.teacherAdmin = await account("tadmin", "Parity Group Admin", "ADMIN");
      s.teacherStudent = await account("tstudent", "Parity Group Student", "STUDENT");
      s.teacherSecond = await account("tsecond", "Parity Second Student", "STUDENT");

      const idOf = async (slug: string): Promise<number> => {
        const [row] = await sql`SELECT id FROM users WHERE email = ${teacherEmail(s, slug)}`;
        return row!.id as number;
      };
      s.teacherOwnerId = await idOf("tteacher");
      s.teacherStudentId = await idOf("tstudent");
      s.teacherSecondId = await idOf("tsecond");
      await seedTeacherAnalytics(s);

      return req(s, "GET", "/auth/me", asGroupTeacher(s));
    },
  },

  // --- guards ---------------------------------------------------------------------------------

  {
    module: "teacher",
    name: "GET /teacher/groups unauthenticated 401",
    run: (s) => req(s, "GET", "/teacher/groups"),
  },
  {
    module: "teacher",
    name: "GET /teacher/groups as a student 403",
    run: (s) => req(s, "GET", "/teacher/groups", asGroupStudent(s)),
  },
  {
    module: "teacher",
    name: "POST /teacher/groups as a student 403",
    run: (s) =>
      req(s, "POST", "/teacher/groups", { ...asGroupStudent(s), json: { name: "No" } }),
  },
  {
    module: "teacher",
    name: "GET /admin/groups as a teacher 403",
    run: (s) => req(s, "GET", "/admin/groups", asGroupTeacher(s)),
  },
  {
    module: "teacher",
    name: "GET /groups/my unauthenticated 401",
    run: (s) => req(s, "GET", "/groups/my"),
  },
  {
    module: "teacher",
    name: "POST /teacher/groups without a name 422",
    run: (s) => req(s, "POST", "/teacher/groups", { ...asGroupTeacher(s), json: {} }),
  },
  {
    module: "teacher",
    name: "POST /teacher/groups malformed JSON 422",
    run: (s) => req(s, "POST", "/teacher/groups", { ...asGroupTeacher(s), raw: "{not json" }),
  },
  {
    module: "teacher",
    name: "POST /teacher/groups malformed JSON, unauthenticated",
    deviation:
      "FastAPI parses the body before it solves dependencies, so a broken body outranks a missing token and answers 422; the port validates after the guard and answers 401.",
    run: (s) => req(s, "POST", "/teacher/groups", { raw: "{not json" }),
  },

  // --- creating groups ------------------------------------------------------------------------

  {
    module: "teacher",
    // Two weekdays across ten days: the generated lessons are `Lesson 1…n`, numbered in date
    // order, and both sides read the same local calendar so they generate the same dates.
    name: "POST /teacher/groups with a schedule — the lessons are generated",
    run: async (s) => {
      const c = await req(s, "POST", "/teacher/groups", {
        ...asGroupTeacher(s),
        json: {
          name: `Parity Scheduled Group ${TEACHER_NEEDLE}`,
          description: "Mondays and Thursdays",
          course_id: teacherFixture!.courseId,
          sat_exam_date: teacherDate(10),
          schedule_days: ["monday", "thursday"],
          lessons_per_week: 3,
        },
      });
      s.teacherGroupId = (c.body as { id: number }).id;
      return c;
    },
  },
  {
    module: "teacher",
    name: "POST /teacher/groups with nothing but a name",
    run: async (s) => {
      const c = await req(s, "POST", "/teacher/groups", {
        ...asGroupTeacher(s),
        json: { name: `Parity Bare Group ${TEACHER_NEEDLE}` },
      });
      s.teacherBareId = (c.body as { id: number }).id;
      return c;
    },
  },
  {
    module: "teacher",
    name: "POST /teacher/groups with a schedule but no exam date — no lessons",
    run: async (s) => {
      const c = await req(s, "POST", "/teacher/groups", {
        ...asGroupTeacher(s),
        json: {
          name: `Parity Openended Group ${TEACHER_NEEDLE}`,
          schedule_days: ["monday", "tuesday", "wednesday", "thursday", "friday"],
        },
      });
      s.teacherOpenId = (c.body as { id: number }).id;
      return c;
    },
  },
  {
    module: "teacher",
    // `schedule_days` is a bare `list[str]` with no membership check, so a day that is not a
    // day is accepted and simply matches nothing.
    name: "POST /teacher/groups on a weekday that does not exist — no lessons",
    run: (s) =>
      req(s, "POST", "/teacher/groups", {
        ...asGroupTeacher(s),
        json: {
          name: `Parity Blursday Group ${TEACHER_NEEDLE}`,
          sat_exam_date: teacherDate(7),
          schedule_days: ["blursday"],
        },
      }),
  },
  {
    module: "teacher",
    name: "POST /teacher/groups — the one the delete steps take",
    run: async (s) => {
      const c = await req(s, "POST", "/teacher/groups", {
        ...asGroupTeacher(s),
        json: { name: `Parity Doomed Group ${TEACHER_NEEDLE}`, description: "Not for long" },
      });
      s.teacherDoomedId = (c.body as { id: number }).id;
      return c;
    },
  },

  // --- reading them ---------------------------------------------------------------------------

  {
    module: "teacher",
    name: "GET /teacher/groups — the owner's own, newest first",
    run: (s) => req(s, "GET", "/teacher/groups", asGroupTeacher(s)),
  },
  {
    module: "teacher",
    name: "GET /teacher/groups as the other teacher — none",
    run: (s) => req(s, "GET", "/teacher/groups", asGroupRival(s)),
  },
  {
    module: "teacher",
    name: "GET /teacher/groups/{id} as the owner",
    run: (s) => req(s, "GET", `/teacher/groups/${s.teacherGroupId}`, asGroupTeacher(s)),
  },
  {
    module: "teacher",
    name: "GET /teacher/groups/{id} as the other teacher 403",
    run: (s) => req(s, "GET", `/teacher/groups/${s.teacherGroupId}`, asGroupRival(s)),
  },
  {
    module: "teacher",
    // The route never computes `is_admin`, so an admin is "not the teacher" like anybody else —
    // even though `/admin/groups` lists this group for them, and `…/students` below lets them in.
    name: "GET /teacher/groups/{id} as an admin 403 — the guard skips is_admin",
    run: (s) => req(s, "GET", `/teacher/groups/${s.teacherGroupId}`, asGroupAdmin(s)),
  },
  {
    module: "teacher",
    name: "GET /teacher/groups/{id} that does not exist 404",
    run: (s) => req(s, "GET", `/teacher/groups/${TEACHER_MISSING}`, asGroupTeacher(s)),
  },
  {
    module: "teacher",
    name: "GET /teacher/groups/{id} with a word for an id 422",
    run: (s) => req(s, "GET", "/teacher/groups/abc", asGroupTeacher(s)),
  },

  // --- patching them --------------------------------------------------------------------------

  {
    module: "teacher",
    // `exclude_unset` leaves nothing to set, SQLAlchemy emits no UPDATE, and the row is
    // answered exactly as it was read.
    name: "PATCH /teacher/groups/{id} with an empty body — a no-op",
    run: (s) =>
      req(s, "PATCH", `/teacher/groups/${s.teacherGroupId}`, {
        ...asGroupTeacher(s),
        json: {},
      }),
  },
  {
    module: "teacher",
    name: "PATCH /teacher/groups/{id} name and description",
    run: (s) =>
      req(s, "PATCH", `/teacher/groups/${s.teacherGroupId}`, {
        ...asGroupTeacher(s),
        json: {
          name: `Parity Renamed Group ${TEACHER_NEEDLE}`,
          description: "Renamed once",
        },
      }),
  },
  {
    module: "teacher",
    name: "PATCH /teacher/groups/{id} unlocked_lesson_count",
    run: (s) =>
      req(s, "PATCH", `/teacher/groups/${s.teacherGroupId}`, {
        ...asGroupTeacher(s),
        json: { unlocked_lesson_count: 2 },
      }),
  },
  {
    module: "teacher",
    // `sat_exam_date` is nullable, so the explicit null that would be a 500 on `name` is simply
    // written here — and the lessons it generated stay behind.
    name: "PATCH /teacher/groups/{id} sat_exam_date to null",
    run: (s) =>
      req(s, "PATCH", `/teacher/groups/${s.teacherGroupId}`, {
        ...asGroupTeacher(s),
        json: { sat_exam_date: null },
      }),
  },
  {
    module: "teacher",
    name: "PATCH /teacher/groups/{id} with a string for lessons_per_week 422",
    run: (s) =>
      req(s, "PATCH", `/teacher/groups/${s.teacherGroupId}`, {
        ...asGroupTeacher(s),
        json: { lessons_per_week: "three" },
      }),
  },
  {
    module: "teacher",
    // Both are wrong at once, and FastAPI reports the path before the body — the order the
    // port has to reproduce, not just the set.
    name: "PATCH /teacher/groups/abc with a bad body — path error first",
    run: (s) =>
      req(s, "PATCH", "/teacher/groups/abc", {
        ...asGroupTeacher(s),
        json: { lessons_per_week: "three" },
      }),
  },
  {
    module: "teacher",
    name: "PATCH /teacher/groups/{id} as the other teacher 403",
    run: (s) =>
      req(s, "PATCH", `/teacher/groups/${s.teacherGroupId}`, {
        ...asGroupRival(s),
        json: { name: "Mine now" },
      }),
  },
  {
    module: "teacher",
    // The course relationship is read before the column is assigned, so the title in the answer
    // belongs to the course the group *had*. Here it had none, so `course_title` is null while
    // `course_id` already points at the spare course.
    name: "PATCH /teacher/groups/{id} course_id — the title is the previous course's",
    run: (s) =>
      req(s, "PATCH", `/teacher/groups/${s.teacherBareId}`, {
        ...asGroupTeacher(s),
        json: { course_id: teacherFixture!.spareCourseId },
      }),
  },
  {
    module: "teacher",
    name: "PATCH /teacher/groups/{id} course_id again — now the stale title is a real one",
    run: (s) =>
      req(s, "PATCH", `/teacher/groups/${s.teacherBareId}`, {
        ...asGroupTeacher(s),
        json: { course_id: teacherFixture!.courseId, unlocked_lesson_count: 1 },
      }),
  },

  // --- the course-lesson picker ---------------------------------------------------------------

  {
    module: "teacher",
    name: "GET …/course-lessons on a group with no course — []",
    run: (s) =>
      req(s, "GET", `/teacher/groups/${s.teacherOpenId}/course-lessons`, asGroupTeacher(s)),
  },
  {
    module: "teacher",
    // Four lessons in the course, one of them unpublished and in the middle: three come back,
    // numbered 1, 2, 3 with no gap where the draft was.
    name: "GET …/course-lessons — published only, flattened and renumbered",
    run: (s) =>
      req(s, "GET", `/teacher/groups/${s.teacherGroupId}/course-lessons`, asGroupTeacher(s)),
  },
  {
    module: "teacher",
    name: "GET …/course-lessons as the other teacher 403",
    run: (s) =>
      req(s, "GET", `/teacher/groups/${s.teacherGroupId}/course-lessons`, asGroupRival(s)),
  },
  {
    module: "teacher",
    name: "GET …/course-lessons on a group that does not exist 404",
    run: (s) =>
      req(s, "GET", `/teacher/groups/${TEACHER_MISSING}/course-lessons`, asGroupTeacher(s)),
  },

  // --- lessons --------------------------------------------------------------------------------

  {
    module: "teacher",
    name: "POST …/lessons",
    run: async (s) => {
      const c = await req(s, "POST", `/teacher/groups/${s.teacherBareId}/lessons`, {
        ...asGroupTeacher(s),
        json: {
          name: "Parity Lesson One",
          lesson_order: 1,
          scheduled_date: teacherDate(2),
          notes: "First",
        },
      });
      s.teacherLessonId = (c.body as { id: number }).id;
      return c;
    },
  },
  {
    module: "teacher",
    // `(group_id, lesson_order)` is unique and nothing looks first, so the duplicate reaches
    // the database and comes back as a plain-text 500 rather than a 400.
    name: "POST …/lessons re-using an order — a 500, not a 400",
    run: (s) =>
      req(s, "POST", `/teacher/groups/${s.teacherBareId}/lessons`, {
        ...asGroupTeacher(s),
        json: { name: "Parity Collision", lesson_order: 1, scheduled_date: teacherDate(3) },
      }),
  },
  {
    module: "teacher",
    name: "POST …/lessons with an empty body 422",
    run: (s) =>
      req(s, "POST", `/teacher/groups/${s.teacherBareId}/lessons`, {
        ...asGroupTeacher(s),
        json: {},
      }),
  },
  {
    module: "teacher",
    name: "POST …/lessons on someone else's group 403",
    run: (s) =>
      req(s, "POST", `/teacher/groups/${s.teacherBareId}/lessons`, {
        ...asGroupRival(s),
        json: { name: "Not yours", lesson_order: 9, scheduled_date: teacherDate(3) },
      }),
  },
  {
    module: "teacher",
    name: "POST …/lessons — a second one, for the unlock and for /groups/my",
    run: async (s) => {
      const c = await req(s, "POST", `/teacher/groups/${s.teacherBareId}/lessons`, {
        ...asGroupTeacher(s),
        json: { name: "Parity Lesson Two", lesson_order: 2, scheduled_date: teacherDate(4) },
      });
      s.teacherLessonTwoId = (c.body as { id: number }).id;
      return c;
    },
  },
  {
    module: "teacher",
    name: "PATCH …/lessons/{id}",
    run: (s) =>
      req(s, "PATCH", `/teacher/groups/${s.teacherBareId}/lessons/${s.teacherLessonId}`, {
        ...asGroupTeacher(s),
        json: { name: "Parity Lesson One, revised", is_conducted: true, notes: null },
      }),
  },
  {
    module: "teacher",
    name: "PATCH …/lessons/{id} that does not exist 404",
    run: (s) =>
      req(s, "PATCH", `/teacher/groups/${s.teacherBareId}/lessons/${TEACHER_MISSING}`, {
        ...asGroupTeacher(s),
        json: { name: "Nowhere" },
      }),
  },
  {
    module: "teacher",
    // The lesson exists; it is the pairing that does not. The route looks inside the group's own
    // list, so the answer is the same 404 as an id nobody has.
    name: "PATCH …/lessons/{id} through the wrong group 404",
    run: (s) =>
      req(s, "PATCH", `/teacher/groups/${s.teacherGroupId}/lessons/${s.teacherLessonId}`, {
        ...asGroupTeacher(s),
        json: { name: "Wrong group" },
      }),
  },
  {
    module: "teacher",
    // Unlocking also enrols the group's active students into the group's legacy course; the
    // roster is still empty here, so this is the quiet half of that branch.
    name: "PATCH …/lessons/{id} is_unlocked with nobody enrolled",
    run: (s) =>
      req(s, "PATCH", `/teacher/groups/${s.teacherBareId}/lessons/${s.teacherLessonTwoId}`, {
        ...asGroupTeacher(s),
        json: { is_unlocked: true },
      }),
  },
  {
    module: "teacher",
    name: "DELETE …/lessons/{id} 204",
    run: (s) =>
      req(
        s,
        "DELETE",
        `/teacher/groups/${s.teacherBareId}/lessons/${s.teacherLessonId}`,
        asGroupTeacher(s),
      ),
  },
  {
    module: "teacher",
    name: "DELETE …/lessons/{id} again 404",
    run: (s) =>
      req(
        s,
        "DELETE",
        `/teacher/groups/${s.teacherBareId}/lessons/${s.teacherLessonId}`,
        asGroupTeacher(s),
      ),
  },

  // --- the roster -----------------------------------------------------------------------------

  {
    module: "teacher",
    name: "GET …/students — nobody yet",
    run: (s) =>
      req(s, "GET", `/teacher/groups/${s.teacherBareId}/students`, asGroupTeacher(s)),
  },
  {
    module: "teacher",
    // `AdminUser`, under the `/teacher` prefix: the owning teacher cannot add to their own group.
    name: "POST …/students as the owning teacher 403",
    run: (s) =>
      req(s, "POST", `/teacher/groups/${s.teacherBareId}/students`, {
        ...asGroupTeacher(s),
        json: { user_id: s.teacherStudentId },
      }),
  },
  {
    module: "teacher",
    // `enrolled_at` here is the wall clock, not the row's `created_at`, and `is_active` is a
    // literal True — the response is built by hand, not read back.
    name: "POST …/students as an admin 201",
    run: (s) =>
      req(s, "POST", `/teacher/groups/${s.teacherBareId}/students`, {
        ...asGroupAdmin(s),
        json: { user_id: s.teacherStudentId },
      }),
  },
  {
    module: "teacher",
    name: "POST …/students the same student twice 400",
    run: (s) =>
      req(s, "POST", `/teacher/groups/${s.teacherBareId}/students`, {
        ...asGroupAdmin(s),
        json: { user_id: s.teacherStudentId },
      }),
  },
  {
    module: "teacher",
    name: "POST …/students with an unknown user 404",
    run: (s) =>
      req(s, "POST", `/teacher/groups/${s.teacherBareId}/students`, {
        ...asGroupAdmin(s),
        json: { user_id: TEACHER_MISSING },
      }),
  },
  {
    module: "teacher",
    name: "POST …/students with a teacher's id 400",
    run: (s) =>
      req(s, "POST", `/teacher/groups/${s.teacherBareId}/students`, {
        ...asGroupAdmin(s),
        json: { user_id: s.teacherOwnerId },
      }),
  },
  {
    module: "teacher",
    name: "POST …/students with an empty body 422",
    run: (s) =>
      req(s, "POST", `/teacher/groups/${s.teacherBareId}/students`, {
        ...asGroupAdmin(s),
        json: {},
      }),
  },
  {
    module: "teacher",
    name: "GET …/students — the enrolment's own clock",
    run: (s) =>
      req(s, "GET", `/teacher/groups/${s.teacherBareId}/students`, asGroupTeacher(s)),
  },
  {
    module: "teacher",
    name: "GET …/students as the other teacher 403",
    run: (s) => req(s, "GET", `/teacher/groups/${s.teacherBareId}/students`, asGroupRival(s)),
  },
  {
    module: "teacher",
    // This one *does* compute `is_admin`, so the admin refused on the group itself reads its
    // roster without trouble.
    name: "GET …/students as an admin 200 — the same admin the group refused",
    run: (s) => req(s, "GET", `/teacher/groups/${s.teacherBareId}/students`, asGroupAdmin(s)),
  },
  {
    module: "teacher",
    name: "POST …/students — a second student",
    run: (s) =>
      req(s, "POST", `/teacher/groups/${s.teacherBareId}/students`, {
        ...asGroupAdmin(s),
        json: { user_id: s.teacherSecondId },
      }),
  },
  {
    module: "teacher",
    name: "DELETE …/students/{id} as the owning teacher 403",
    run: (s) =>
      req(
        s,
        "DELETE",
        `/teacher/groups/${s.teacherBareId}/students/${s.teacherSecondId}`,
        asGroupTeacher(s),
      ),
  },
  {
    module: "teacher",
    name: "DELETE …/students/{id} as an admin 204",
    run: (s) =>
      req(
        s,
        "DELETE",
        `/teacher/groups/${s.teacherBareId}/students/${s.teacherSecondId}`,
        asGroupAdmin(s),
      ),
  },
  {
    module: "teacher",
    // A real delete, so the second attempt cannot find the row rather than finding it inactive.
    name: "DELETE …/students/{id} again 404",
    run: (s) =>
      req(
        s,
        "DELETE",
        `/teacher/groups/${s.teacherBareId}/students/${s.teacherSecondId}`,
        asGroupAdmin(s),
      ),
  },
  {
    module: "teacher",
    // Nothing in this file ever writes `is_active = false` on an enrolment, so the reactivation
    // branch is unreachable through the API; the harness writes the flag itself to reach it.
    name: "POST …/students reactivates a deactivated enrolment",
    run: async (s) => {
      await sql`
        UPDATE group_enrollments SET is_active = false
        WHERE group_id = ${s.teacherBareId!} AND student_id = ${s.teacherStudentId!}`;
      return req(s, "POST", `/teacher/groups/${s.teacherBareId}/students`, {
        ...asGroupAdmin(s),
        json: { user_id: s.teacherStudentId },
      });
    },
  },
  {
    module: "teacher",
    name: "GET …/students after the reactivation",
    run: (s) =>
      req(s, "GET", `/teacher/groups/${s.teacherBareId}/students`, asGroupTeacher(s)),
  },

  // --- the student's own view -----------------------------------------------------------------

  {
    module: "teacher",
    // Unlocked lessons only, and `unlocked_lesson_count` is the group's column rather than the
    // length of that list — the two disagree here on purpose.
    name: "GET /groups/my as the enrolled student",
    run: (s) => req(s, "GET", "/groups/my", asGroupStudent(s)),
  },
  {
    module: "teacher",
    name: "GET /groups/my as the student who was removed",
    run: (s) => req(s, "GET", "/groups/my", asGroupSecond(s)),
  },
  {
    module: "teacher",
    name: "GET /groups/my as the teacher — an empty list, not a 403",
    run: (s) => req(s, "GET", "/groups/my", asGroupTeacher(s)),
  },

  // --- the admin listings -----------------------------------------------------------------------

  {
    module: "teacher",
    name: "GET /admin/groups",
    project: onlyTeacherGroups,
    run: (s) => req(s, "GET", "/admin/groups", asGroupAdmin(s)),
  },
  {
    module: "teacher",
    name: "GET /admin/students",
    project: onlyTeacherStudents,
    run: (s) => req(s, "GET", "/admin/students", asGroupAdmin(s)),
  },
  {
    module: "teacher",
    name: "GET /admin/students as a student 403",
    run: (s) => req(s, "GET", "/admin/students", asGroupStudent(s)),
  },

  // --- test access, by group --------------------------------------------------------------------

  {
    module: "teacher",
    name: "GET /admin/groups/{id}/tests — none granted",
    run: (s) => req(s, "GET", `/admin/groups/${s.teacherGroupId}/tests`, asGroupAdmin(s)),
  },
  {
    module: "teacher",
    name: "GET /admin/groups/{id}/tests as a teacher 403",
    run: (s) => req(s, "GET", `/admin/groups/${s.teacherGroupId}/tests`, asGroupTeacher(s)),
  },
  {
    module: "teacher",
    name: "POST /admin/groups/{id}/tests 201",
    run: (s) =>
      req(s, "POST", `/admin/groups/${s.teacherGroupId}/tests`, {
        ...asGroupAdmin(s),
        json: { test_id: teacherFixture!.examAId },
      }),
  },
  {
    module: "teacher",
    // Still 201: the route is declared with that status and returning a plain dict does not
    // change it, so "nothing was written" and "a row was written" are told apart by the body.
    name: "POST /admin/groups/{id}/tests again — 201 Already assigned",
    run: (s) =>
      req(s, "POST", `/admin/groups/${s.teacherGroupId}/tests`, {
        ...asGroupAdmin(s),
        json: { test_id: teacherFixture!.examAId },
      }),
  },
  {
    module: "teacher",
    name: "POST /admin/groups/{id}/tests on an unknown group 404",
    run: (s) =>
      req(s, "POST", `/admin/groups/${TEACHER_MISSING}/tests`, {
        ...asGroupAdmin(s),
        json: { test_id: teacherFixture!.examAId },
      }),
  },
  {
    module: "teacher",
    name: "POST /admin/groups/{id}/tests with an unknown test 404",
    run: (s) =>
      req(s, "POST", `/admin/groups/${s.teacherGroupId}/tests`, {
        ...asGroupAdmin(s),
        json: { test_id: TEACHER_MISSING },
      }),
  },
  {
    module: "teacher",
    name: "POST /admin/groups/{id}/tests with an empty body 422",
    run: (s) =>
      req(s, "POST", `/admin/groups/${s.teacherGroupId}/tests`, {
        ...asGroupAdmin(s),
        json: {},
      }),
  },
  {
    module: "teacher",
    name: "GET /admin/groups/{id}/tests after the grant",
    run: (s) => req(s, "GET", `/admin/groups/${s.teacherGroupId}/tests`, asGroupAdmin(s)),
  },
  {
    module: "teacher",
    // No existence check on the read side: an id nobody has simply has no grants.
    name: "GET /admin/groups/{id}/tests on an unknown group — [] not 404",
    run: (s) => req(s, "GET", `/admin/groups/${TEACHER_MISSING}/tests`, asGroupAdmin(s)),
  },
  {
    module: "teacher",
    name: "DELETE /admin/groups/{id}/tests/{test_id} — 200 with a body, not 204",
    run: (s) =>
      req(
        s,
        "DELETE",
        `/admin/groups/${s.teacherGroupId}/tests/${teacherFixture!.examAId}`,
        asGroupAdmin(s),
      ),
  },
  {
    module: "teacher",
    name: "DELETE /admin/groups/{id}/tests/{test_id} again 404",
    run: (s) =>
      req(
        s,
        "DELETE",
        `/admin/groups/${s.teacherGroupId}/tests/${teacherFixture!.examAId}`,
        asGroupAdmin(s),
      ),
  },

  // --- test access, by user -----------------------------------------------------------------

  {
    module: "teacher",
    name: "POST /admin/users/{id}/tests 201",
    run: (s) =>
      req(s, "POST", `/admin/users/${s.teacherStudentId}/tests`, {
        ...asGroupAdmin(s),
        json: { test_id: teacherFixture!.examZId },
      }),
  },
  {
    module: "teacher",
    name: "POST /admin/users/{id}/tests again — 201 Already assigned",
    run: (s) =>
      req(s, "POST", `/admin/users/${s.teacherStudentId}/tests`, {
        ...asGroupAdmin(s),
        json: { test_id: teacherFixture!.examZId },
      }),
  },
  {
    module: "teacher",
    name: "POST /admin/users/{id}/tests for an unknown user 404",
    run: (s) =>
      req(s, "POST", `/admin/users/${TEACHER_MISSING}/tests`, {
        ...asGroupAdmin(s),
        json: { test_id: teacherFixture!.examZId },
      }),
  },
  {
    module: "teacher",
    name: "POST /admin/users/{id}/tests with an unknown test 404",
    run: (s) =>
      req(s, "POST", `/admin/users/${s.teacherStudentId}/tests`, {
        ...asGroupAdmin(s),
        json: { test_id: TEACHER_MISSING },
      }),
  },
  {
    module: "teacher",
    // No response model: the grants come back as bare `{test_id}` objects, nothing else.
    name: "GET /admin/users/{id}/tests",
    run: (s) => req(s, "GET", `/admin/users/${s.teacherStudentId}/tests`, asGroupAdmin(s)),
  },
  {
    module: "teacher",
    name: "GET /admin/users/{id}/tests for an unknown user — [] not 404",
    run: (s) => req(s, "GET", `/admin/users/${TEACHER_MISSING}/tests`, asGroupAdmin(s)),
  },
  {
    module: "teacher",
    name: "DELETE /admin/users/{id}/tests/{test_id} 200",
    run: (s) =>
      req(
        s,
        "DELETE",
        `/admin/users/${s.teacherStudentId}/tests/${teacherFixture!.examZId}`,
        asGroupAdmin(s),
      ),
  },
  {
    module: "teacher",
    name: "DELETE /admin/users/{id}/tests/{test_id} again 404",
    run: (s) =>
      req(
        s,
        "DELETE",
        `/admin/users/${s.teacherStudentId}/tests/${teacherFixture!.examZId}`,
        asGroupAdmin(s),
      ),
  },

  // --- the mock picker ------------------------------------------------------------------------

  {
    module: "teacher",
    // The column and the title are both accepted, so "Parity Exam A" comes in on its `is_mock`
    // flag and "Parity mock paper" on the word in its title; "Parity Exam Z" is neither.
    name: "GET /admin/mock-tests",
    project: onlyTeacherMocks,
    run: (s) => req(s, "GET", "/admin/mock-tests", asGroupAdmin(s)),
  },
  {
    module: "teacher",
    name: "GET /admin/mock-tests as a teacher 403",
    run: (s) => req(s, "GET", "/admin/mock-tests", asGroupTeacher(s)),
  },

  // --- group ↔ course links -------------------------------------------------------------------

  {
    module: "teacher",
    name: "GET …/courses — nothing linked",
    run: (s) => req(s, "GET", `/teacher/groups/${s.teacherGroupId}/courses`, asGroupTeacher(s)),
  },
  {
    module: "teacher",
    name: "GET …/courses as the other teacher 403",
    run: (s) => req(s, "GET", `/teacher/groups/${s.teacherGroupId}/courses`, asGroupRival(s)),
  },
  {
    module: "teacher",
    name: "GET …/courses as an admin 200 — is_admin again",
    run: (s) => req(s, "GET", `/teacher/groups/${s.teacherGroupId}/courses`, asGroupAdmin(s)),
  },
  {
    module: "teacher",
    name: "POST …/courses as the owning teacher 403",
    run: (s) =>
      req(s, "POST", `/teacher/groups/${s.teacherGroupId}/courses`, {
        ...asGroupTeacher(s),
        json: { course_id: teacherFixture!.spareCourseId },
      }),
  },
  {
    module: "teacher",
    // A negative unlock count is stored exactly as sent; only the PATCH below clamps.
    name: "POST …/courses with a negative unlock count 201",
    run: (s) =>
      req(s, "POST", `/teacher/groups/${s.teacherGroupId}/courses`, {
        ...asGroupAdmin(s),
        json: { course_id: teacherFixture!.spareCourseId, unlocked_lesson_count: -5 },
      }),
  },
  {
    module: "teacher",
    name: "POST …/courses linking the same course twice 400",
    run: (s) =>
      req(s, "POST", `/teacher/groups/${s.teacherGroupId}/courses`, {
        ...asGroupAdmin(s),
        json: { course_id: teacherFixture!.spareCourseId },
      }),
  },
  {
    module: "teacher",
    name: "POST …/courses with an unknown course 404",
    run: (s) =>
      req(s, "POST", `/teacher/groups/${s.teacherGroupId}/courses`, {
        ...asGroupAdmin(s),
        json: { course_id: TEACHER_MISSING },
      }),
  },
  {
    module: "teacher",
    name: "GET …/courses after the link",
    run: (s) => req(s, "GET", `/teacher/groups/${s.teacherGroupId}/courses`, asGroupTeacher(s)),
  },
  {
    module: "teacher",
    name: "PATCH …/courses/{course_id} with a negative count — clamped to zero",
    run: (s) =>
      req(
        s,
        "PATCH",
        `/teacher/groups/${s.teacherGroupId}/courses/${teacherFixture!.spareCourseId}`,
        { ...asGroupAdmin(s), json: { unlocked_lesson_count: -3 } },
      ),
  },
  {
    module: "teacher",
    name: "PATCH …/courses/{course_id} to a real count",
    run: (s) =>
      req(
        s,
        "PATCH",
        `/teacher/groups/${s.teacherGroupId}/courses/${teacherFixture!.spareCourseId}`,
        { ...asGroupTeacher(s), json: { unlocked_lesson_count: 4 } },
      ),
  },
  {
    module: "teacher",
    name: "PATCH …/courses/{course_id} that is not linked 404",
    run: (s) =>
      req(
        s,
        "PATCH",
        `/teacher/groups/${s.teacherGroupId}/courses/${teacherFixture!.courseId}`,
        { ...asGroupAdmin(s), json: { unlocked_lesson_count: 1 } },
      ),
  },
  {
    module: "teacher",
    name: "PATCH …/courses/{course_id} as the other teacher 403",
    run: (s) =>
      req(
        s,
        "PATCH",
        `/teacher/groups/${s.teacherGroupId}/courses/${teacherFixture!.spareCourseId}`,
        { ...asGroupRival(s), json: { unlocked_lesson_count: 1 } },
      ),
  },
  {
    module: "teacher",
    name: "DELETE …/courses/{course_id} as the owning teacher 403",
    run: (s) =>
      req(
        s,
        "DELETE",
        `/teacher/groups/${s.teacherGroupId}/courses/${teacherFixture!.spareCourseId}`,
        asGroupTeacher(s),
      ),
  },
  {
    module: "teacher",
    name: "DELETE …/courses/{course_id} as an admin 204",
    run: (s) =>
      req(
        s,
        "DELETE",
        `/teacher/groups/${s.teacherGroupId}/courses/${teacherFixture!.spareCourseId}`,
        asGroupAdmin(s),
      ),
  },
  {
    module: "teacher",
    name: "DELETE …/courses/{course_id} again 404",
    run: (s) =>
      req(
        s,
        "DELETE",
        `/teacher/groups/${s.teacherGroupId}/courses/${teacherFixture!.spareCourseId}`,
        asGroupAdmin(s),
      ),
  },

  // --- analytics ------------------------------------------------------------------------------

  {
    module: "teacher",
    // Neither analytics route checks that the group exists; the admin one therefore answers an
    // empty list where the teacher one, which has to load the group for its ownership check,
    // answers 404. Same computation, two different answers to the same missing id.
    name: "GET /admin/groups/{id}/analytics on an unknown group — [] not 404",
    run: (s) => req(s, "GET", `/admin/groups/${TEACHER_MISSING}/analytics`, asGroupAdmin(s)),
  },
  {
    module: "teacher",
    name: "GET /teacher/groups/{id}/analytics on an unknown group 404",
    run: (s) =>
      req(s, "GET", `/teacher/groups/${TEACHER_MISSING}/analytics`, asGroupTeacher(s)),
  },
  {
    module: "teacher",
    // The seeded group: two students, two links. The worked student's regular course shows the
    // unlock window rather than the course length, both its lessons complete (one of them only
    // because the topic's homework was submitted), topic two as current, 70 for the homework
    // and "active"; the mock course shows the floor of three. The idle student sorts first.
    name: "GET /admin/groups/{id}/analytics — the seeded figures",
    run: (s) => req(s, "GET", `/admin/groups/${s.teacherAnalyticsId}/analytics`, asGroupAdmin(s)),
  },
  {
    module: "teacher",
    name: "GET /teacher/groups/{id}/analytics as the owner — the same figures",
    run: (s) =>
      req(s, "GET", `/teacher/groups/${s.teacherAnalyticsId}/analytics`, asGroupTeacher(s)),
  },
  {
    module: "teacher",
    name: "GET /teacher/groups/{id}/analytics as the other teacher 403",
    run: (s) =>
      req(s, "GET", `/teacher/groups/${s.teacherAnalyticsId}/analytics`, asGroupRival(s)),
  },
  {
    module: "teacher",
    name: "GET /teacher/groups/{id}/analytics as an admin 200",
    run: (s) =>
      req(s, "GET", `/teacher/groups/${s.teacherAnalyticsId}/analytics`, asGroupAdmin(s)),
  },
  {
    module: "teacher",
    // A roster and a legacy `course_id`, but no links: the students still come back, each with
    // an empty `courses`, because the list is what the UI needs either way.
    name: "GET /admin/groups/{id}/analytics with a roster but no links",
    run: (s) => req(s, "GET", `/admin/groups/${s.teacherBareId}/analytics`, asGroupAdmin(s)),
  },
  {
    module: "teacher",
    name: "GET /admin/groups/{id}/analytics with nobody enrolled — []",
    run: (s) => req(s, "GET", `/admin/groups/${s.teacherGroupId}/analytics`, asGroupAdmin(s)),
  },

  // --- deleting a group -------------------------------------------------------------------------

  {
    module: "teacher",
    // `exclude_unset` cannot tell "leave it alone" from "set it to null", so an explicit null on
    // a NOT NULL column reaches the flush and comes back as a plain-text 500.
    name: "PATCH /teacher/groups/{id} name to null — a 500 from the column, not a 422",
    run: (s) =>
      req(s, "PATCH", `/teacher/groups/${s.teacherDoomedId}`, {
        ...asGroupTeacher(s),
        json: { name: null },
      }),
  },
  {
    module: "teacher",
    name: "GET /teacher/groups/{id} after the failed patch — unchanged",
    run: (s) => req(s, "GET", `/teacher/groups/${s.teacherDoomedId}`, asGroupTeacher(s)),
  },
  {
    module: "teacher",
    name: "DELETE /teacher/groups/{id} as the other teacher 403",
    run: (s) => req(s, "DELETE", `/teacher/groups/${s.teacherDoomedId}`, asGroupRival(s)),
  },
  {
    module: "teacher",
    name: "DELETE /teacher/groups/{id} 204 — a soft delete",
    run: (s) => req(s, "DELETE", `/teacher/groups/${s.teacherDoomedId}`, asGroupTeacher(s)),
  },
  {
    module: "teacher",
    name: "GET /teacher/groups/{id} after the delete — still there, is_active false",
    run: (s) => req(s, "GET", `/teacher/groups/${s.teacherDoomedId}`, asGroupTeacher(s)),
  },
  {
    module: "teacher",
    // Already inactive, so SQLAlchemy emits no UPDATE at all — and the answer is the same 204.
    name: "DELETE /teacher/groups/{id} again 204",
    run: (s) => req(s, "DELETE", `/teacher/groups/${s.teacherDoomedId}`, asGroupTeacher(s)),
  },
  {
    module: "teacher",
    name: "DELETE /teacher/groups/{id} that does not exist 404",
    run: (s) => req(s, "DELETE", `/teacher/groups/${TEACHER_MISSING}`, asGroupTeacher(s)),
  },

  // -------------------------------------------------------------------------------------------
  // importJson — two routes: paste a document, or read the instructions for producing one. The
  // schema route is documentation served as JSON, so it is compared verbatim; the import route
  // is compared twice over, once on what it reports and once on what the Test Builder reads
  // back out of the database afterwards.
  // -------------------------------------------------------------------------------------------

  {
    module: "importJson",
    name: "importer accounts (setup)",
    run: async (s) => {
      await req(s, "POST", "/auth/register", {
        json: registerPayload(s, {
          email: importEmail(s, "admin"),
          full_name: "Parity Importer",
        }),
      });
      await sql`UPDATE users SET role = 'ADMIN' WHERE email = ${importEmail(s, "admin")}`;
      const admin = await req(s, "POST", "/auth/login", {
        json: { email: importEmail(s, "admin"), password: s.password },
      });
      if (admin.status !== 200)
        throw new Error(`admin login failed with ${admin.status}`);
      s.importAdmin = (admin.body as { access_token: string }).access_token;

      await req(s, "POST", "/auth/register", {
        json: registerPayload(s, {
          email: importEmail(s, "student"),
          full_name: "Parity Non-Importer",
        }),
      });
      const student = await req(s, "POST", "/auth/login", {
        json: { email: importEmail(s, "student"), password: s.password },
      });
      if (student.status !== 200)
        throw new Error(`student login failed with ${student.status}`);
      s.importStudent = (student.body as { access_token: string }).access_token;
      return student;
    },
  },

  {
    module: "importJson",
    name: "GET /import/schema anonymous 401",
    run: (s) => req(s, "GET", "/import/schema"),
  },
  {
    module: "importJson",
    name: "GET /import/schema as a student 403",
    run: (s) => req(s, "GET", "/import/schema", asImportStudent(s)),
  },
  {
    module: "importJson",
    // The whole document, word for word: the admin page shows the prompt verbatim and the
    // model reads it verbatim, so a reworded sentence is a different instruction.
    name: "GET /import/schema — the prompt, the shape and the four examples",
    run: (s) => req(s, "GET", "/import/schema", asImportAdmin(s)),
  },
  {
    module: "importJson",
    name: "GET /import/schema/ trailing slash",
    run: (s) => req(s, "GET", "/import/schema/", asImportAdmin(s)),
  },

  {
    module: "importJson",
    name: "POST /import/json anonymous 401",
    run: (s) => req(s, "POST", "/import/json", { json: importHappyDoc() }),
  },
  {
    module: "importJson",
    name: "POST /import/json as a student 403",
    run: (s) =>
      req(s, "POST", "/import/json", {
        json: importHappyDoc(),
        ...asImportStudent(s),
      }),
  },

  // The 422s. `correct_answer` is `str | list[str] | None`, and Pydantic reads that as a
  // nullable wrapper around a two-member union: a bad value is reported once against `str` and
  // once against `list[str]`, and never against `None`. That exact shape — two issues, not one
  // and not three — is what the port had to reproduce rather than approximate.
  {
    module: "importJson",
    name: "POST /import/json missing title 422",
    run: (s) =>
      req(s, "POST", "/import/json", {
        json: { modules: [] },
        ...asImportAdmin(s),
      }),
  },
  {
    module: "importJson",
    name: "POST /import/json missing modules 422",
    run: (s) =>
      req(s, "POST", "/import/json", {
        json: { title: `${IMPORT_PREFIX} Nope` },
        ...asImportAdmin(s),
      }),
  },
  {
    module: "importJson",
    name: "POST /import/json question_number as a word 422",
    run: (s) =>
      req(s, "POST", "/import/json", {
        json: {
          title: `${IMPORT_PREFIX} Nope`,
          modules: [
            {
              section: "math",
              module: "module_1",
              time_limit_minutes: 35,
              questions: [{ question_number: "one", question_text: "x" }],
            },
          ],
        },
        ...asImportAdmin(s),
      }),
  },
  {
    module: "importJson",
    name: "POST /import/json correct_answer as a number 422 (both union members)",
    run: (s) =>
      req(s, "POST", "/import/json", {
        json: {
          title: `${IMPORT_PREFIX} Nope`,
          modules: [
            {
              section: "math",
              module: "module_1",
              time_limit_minutes: 35,
              questions: [
                { question_number: 1, question_text: "x", correct_answer: 7 },
              ],
            },
          ],
        },
        ...asImportAdmin(s),
      }),
  },
  {
    module: "importJson",
    name: "POST /import/json correct_answer as a list holding a number 422",
    run: (s) =>
      req(s, "POST", "/import/json", {
        json: {
          title: `${IMPORT_PREFIX} Nope`,
          modules: [
            {
              section: "math",
              module: "module_1",
              time_limit_minutes: 35,
              questions: [
                {
                  question_number: 1,
                  question_text: "x",
                  correct_answer: ["A", 2],
                },
              ],
            },
          ],
        },
        ...asImportAdmin(s),
      }),
  },
  {
    module: "importJson",
    name: "POST /import/json correct_answer as an object 422",
    run: (s) =>
      req(s, "POST", "/import/json", {
        json: {
          title: `${IMPORT_PREFIX} Nope`,
          modules: [
            {
              section: "math",
              module: "module_1",
              time_limit_minutes: 35,
              questions: [
                {
                  question_number: 1,
                  question_text: "x",
                  correct_answer: { answer: "A" },
                },
              ],
            },
          ],
        },
        ...asImportAdmin(s),
      }),
  },
  {
    module: "importJson",
    name: "POST /import/json an option with no text 422",
    run: (s) =>
      req(s, "POST", "/import/json", {
        json: {
          title: `${IMPORT_PREFIX} Nope`,
          modules: [
            {
              section: "math",
              module: "module_1",
              time_limit_minutes: 35,
              questions: [
                {
                  question_number: 1,
                  question_text: "x",
                  options: [{ id: "A" }],
                },
              ],
            },
          ],
        },
        ...asImportAdmin(s),
      }),
  },

  // The three hard errors. There is no safe default for "which half of the SAT is this".
  {
    module: "importJson",
    name: "POST /import/json unknown test_type 400",
    run: (s) =>
      req(s, "POST", "/import/json", {
        json: { ...importHappyDoc(), test_type: "pop_quiz" },
        ...asImportAdmin(s),
      }),
  },
  {
    module: "importJson",
    name: "POST /import/json unknown section 400",
    run: (s) =>
      req(s, "POST", "/import/json", {
        json: importRollbackDoc(),
        ...asImportAdmin(s),
      }),
  },
  {
    module: "importJson",
    // A `dict.get` in Python; a bare `map[key]` in JavaScript would answer this one with a
    // function off Object's prototype and write it to the database instead of refusing.
    name: "POST /import/json section named after an Object property 400",
    run: (s) =>
      req(s, "POST", "/import/json", {
        json: {
          title: `${IMPORT_PREFIX} Nope`,
          modules: [
            {
              section: "constructor",
              module: "module_1",
              time_limit_minutes: 32,
              questions: [],
            },
          ],
        },
        ...asImportAdmin(s),
      }),
  },
  {
    module: "importJson",
    name: "POST /import/json unknown module 400",
    run: (s) =>
      req(s, "POST", "/import/json", {
        json: {
          title: `${IMPORT_PREFIX} Nope`,
          modules: [
            {
              section: "math",
              module: "module_3",
              time_limit_minutes: 35,
              questions: [],
            },
          ],
        },
        ...asImportAdmin(s),
      }),
  },
  {
    module: "importJson",
    // The failure above happened after a module, a passage and a question had been written.
    // FastAPI's `get_db` rolls back on any exception; the port wraps the import in one
    // transaction for the same reason. Neither side may leave the half-written test behind.
    name: "the failed document left nothing behind (database)",
    run: async () => {
      const [t] = await sql`
        SELECT count(*)::int AS n FROM tests WHERE title = ${`${IMPORT_PREFIX} Rollback`}`;
      const [p] = await sql`
        SELECT count(*)::int AS n FROM passages WHERE title = ${`${IMPORT_PREFIX} Rollback`}`;
      return {
        status: 200,
        headers: {},
        body: { tests: t!.n as number, passages: p!.n as number },
      };
    },
  },

  // The happy path, read twice: what the importer reports, and what it actually wrote.
  {
    module: "importJson",
    name: "POST /import/json — the full document",
    run: async (s) => {
      const c = await req(s, "POST", "/import/json", {
        json: importHappyDoc(),
        ...asImportAdmin(s),
      });
      if (c.status === 200) {
        s.importTestId = (c.body as { test_id: number }).test_id;
        s.importTestIds.push(s.importTestId);
      }
      return c;
    },
  },
  {
    module: "importJson",
    name: "GET /tests/admin/{imported} — every row the importer wrote",
    run: (s) =>
      req(s, "GET", `/tests/admin/${s.importTestId}`, asImportAdmin(s)),
  },
  {
    module: "importJson",
    // Two questions quoted the same passage and one quoted another: three questions, two rows,
    // and the counts say which is which without the ids the diff masks away.
    name: "the imported passages (database)",
    run: async (s) => {
      const rows = await sql`
        SELECT p.title, p.content, count(q.id)::int AS questions
          FROM passages p
          JOIN questions q ON q.passage_id = p.id
          JOIN test_modules m ON m.id = q.module_id
         WHERE m.test_id = ${s.importTestId}
         GROUP BY p.id, p.title, p.content
         ORDER BY p.title, p.content`;
      return {
        status: 200,
        headers: {},
        body: rows.map((r) => ({
          title: r.title as string,
          content: r.content as string,
          questions: r.questions as number,
        })),
      };
    },
  },
  {
    module: "importJson",
    name: "POST /import/json — the same document twice over (the title is not unique)",
    run: (s) => keepImportedId(s, importHappyDoc()),
  },

  {
    module: "importJson",
    name: "POST /import/json — a module repeated, so one is dropped",
    run: async (s) => {
      const c = await req(s, "POST", "/import/json", {
        json: importHoleDoc(),
        ...asImportAdmin(s),
      });
      if (c.status === 200) {
        s.importHoleId = (c.body as { test_id: number }).test_id;
        s.importTestIds.push(s.importHoleId);
      }
      return c;
    },
  },
  {
    module: "importJson",
    // The third module keeps `order_index` 2 even though it is the second one written: the
    // importer indexes the document, not the rows.
    name: "GET /tests/admin/{holed} — order_index keeps the hole",
    run: (s) =>
      req(s, "GET", `/tests/admin/${s.importHoleId}`, asImportAdmin(s)),
  },
  {
    module: "importJson",
    name: "POST /import/json — an empty document is a test with no modules",
    run: (s) =>
      keepImportedId(s, { title: `${IMPORT_PREFIX} Empty`, modules: [] }),
  },
  {
    module: "importJson",
    name: "POST /import/json — an empty description falls back to the placeholder",
    run: (s) =>
      keepImportedId(s, {
        title: `${IMPORT_PREFIX} Placeholder`,
        description: "",
        modules: [],
      }),
  },
  {
    module: "importJson",
    // Every column the importer never names has to land on the model default, and the only
    // place that shows is the row itself: the response carries seven fields.
    name: "the rows the importer wrote (database)",
    run: async (s) => {
      // Both servers write to the same database, so this reads back the ids *this* side was
      // handed rather than everything under the prefix — otherwise the second side to run
      // would count the first side's rows as well.
      const rows = await sql`
        SELECT title, description, test_type::text AS test_type, is_published, is_premium,
               order_index, section::text AS section, time_limit_minutes, is_mock, mock_code,
               mock_status::text AS mock_status, in_mock_course, is_hero_test
          FROM tests
         WHERE id = ANY(${s.importTestIds})
         ORDER BY title, id`;
      return { status: 200, headers: {}, body: rows.map((r) => ({ ...r })) };
    },
  },

  // -------------------------------------------------------------------------------------------
  // officialQuestions — three routes: read the instructions, paste a batch, count the bank. The
  // import route is the inverse of the Test Builder's importer: a question it cannot place costs
  // that question and nothing else, so most of what follows is about the errors it *reports*
  // rather than the errors it raises.
  // -------------------------------------------------------------------------------------------

  {
    module: "officialQuestions",
    name: "official importer accounts (setup)",
    run: async (s) => {
      await req(s, "POST", "/auth/register", {
        json: registerPayload(s, {
          email: officialEmail(s, "admin"),
          full_name: "Parity Official Admin",
        }),
      });
      await sql`UPDATE users SET role = 'ADMIN' WHERE email = ${officialEmail(s, "admin")}`;
      const admin = await req(s, "POST", "/auth/login", {
        json: { email: officialEmail(s, "admin"), password: s.password },
      });
      if (admin.status !== 200)
        throw new Error(`admin login failed with ${admin.status}`);
      s.officialAdmin = (admin.body as { access_token: string }).access_token;

      await req(s, "POST", "/auth/register", {
        json: registerPayload(s, {
          email: officialEmail(s, "student"),
          full_name: "Parity Official Student",
        }),
      });
      const student = await req(s, "POST", "/auth/login", {
        json: { email: officialEmail(s, "student"), password: s.password },
      });
      if (student.status !== 200)
        throw new Error(`student login failed with ${student.status}`);
      s.officialStudent = (student.body as { access_token: string }).access_token;
      return student;
    },
  },

  {
    module: "officialQuestions",
    name: "GET /admin/official-questions/schema anonymous 401",
    run: (s) => req(s, "GET", "/admin/official-questions/schema"),
  },
  {
    module: "officialQuestions",
    name: "GET /admin/official-questions/schema as a student 403",
    run: (s) =>
      req(s, "GET", "/admin/official-questions/schema", asOfficialStudent(s)),
  },
  {
    module: "officialQuestions",
    // Word for word, including the topic list: the admin page shows the prompt verbatim and the
    // model is handed it verbatim, so a domain lost from the middle of it is a wrong tag later.
    name: "GET /admin/official-questions/schema — the prompt, the topics and the examples",
    run: (s) =>
      req(s, "GET", "/admin/official-questions/schema", asOfficialAdmin(s)),
  },
  {
    module: "officialQuestions",
    name: "GET /admin/official-questions/schema/ trailing slash",
    run: (s) =>
      req(s, "GET", "/admin/official-questions/schema/", asOfficialAdmin(s)),
  },

  {
    module: "officialQuestions",
    name: "POST /admin/official-questions/import anonymous 401",
    run: (s) =>
      req(s, "POST", "/admin/official-questions/import", {
        json: { questions: [officialMath()] },
      }),
  },
  {
    module: "officialQuestions",
    name: "POST /admin/official-questions/import as a student 403",
    run: (s) =>
      req(s, "POST", "/admin/official-questions/import", {
        json: { questions: [officialMath()] },
        ...asOfficialStudent(s),
      }),
  },

  {
    module: "officialQuestions",
    // The one refusal that takes the whole batch, and the one that is a sentence rather than a
    // list of issues: it is raised by the handler, after the validator was happy with `[]`.
    name: "POST /admin/official-questions/import an empty list 422",
    run: (s) =>
      req(s, "POST", "/admin/official-questions/import", {
        json: { questions: [] },
        ...asOfficialAdmin(s),
      }),
  },
  {
    module: "officialQuestions",
    name: "POST /admin/official-questions/import no questions key 422",
    run: (s) =>
      req(s, "POST", "/admin/official-questions/import", {
        json: {},
        ...asOfficialAdmin(s),
      }),
  },
  {
    module: "officialQuestions",
    // `question_text` may be empty — that is a reported error — but it may not be absent.
    name: "POST /admin/official-questions/import missing question_text 422",
    run: (s) => {
      const { question_text: _drop, ...rest } = officialMath();
      return req(s, "POST", "/admin/official-questions/import", {
        json: { questions: [rest] },
        ...asOfficialAdmin(s),
      });
    },
  },
  {
    module: "officialQuestions",
    name: "POST /admin/official-questions/import missing correct_answer 422",
    run: (s) => {
      const { correct_answer: _drop, ...rest } = officialMath();
      return req(s, "POST", "/admin/official-questions/import", {
        json: { questions: [rest] },
        ...asOfficialAdmin(s),
      });
    },
  },
  {
    module: "officialQuestions",
    // `list[str]`, not `str | list[str]` as the Test Builder's importer has it: a bare string is
    // a 422 here and an accepted answer there, and the two models are a screen apart.
    name: "POST /admin/official-questions/import correct_answer as a bare string 422",
    run: (s) =>
      req(s, "POST", "/admin/official-questions/import", {
        json: { questions: [officialMath({ correct_answer: "B" })] },
        ...asOfficialAdmin(s),
      }),
  },
  {
    module: "officialQuestions",
    // `list[dict] | None` — one real member under the nullable wrapper, so Pydantic reports the
    // bad element without tagging it with a member name, and the port has to do the same.
    name: "POST /admin/official-questions/import an option that is a bare string 422",
    run: (s) =>
      req(s, "POST", "/admin/official-questions/import", {
        json: { questions: [officialMath({ options: ["A"] })] },
        ...asOfficialAdmin(s),
      }),
  },
  {
    module: "officialQuestions",
    name: "POST /admin/official-questions/import skill_tags as a string 422",
    run: (s) =>
      req(s, "POST", "/admin/official-questions/import", {
        json: { questions: [officialMath({ skill_tags: "algebra" })] },
        ...asOfficialAdmin(s),
      }),
  },

  {
    module: "officialQuestions",
    name: "GET /admin/official-questions/stats anonymous 401",
    run: (s) => req(s, "GET", "/admin/official-questions/stats"),
  },
  {
    module: "officialQuestions",
    name: "GET /admin/official-questions/stats as a student 403",
    run: (s) =>
      req(s, "GET", "/admin/official-questions/stats", asOfficialStudent(s)),
  },
  {
    module: "officialQuestions",
    // Two counts over the whole table, not over the bank: the number this answers with includes
    // the developer's own rows. It is a plain read, and the runner calls the two sides with
    // nothing in between, so the same database answers both.
    name: "GET /admin/official-questions/stats — the whole question table",
    run: (s) =>
      req(s, "GET", "/admin/official-questions/stats", asOfficialAdmin(s)),
  },

  // The imports. Each of these clears this run's rows first, so both sides build the bank from
  // the same starting point and each reads back only what it wrote itself.
  {
    module: "officialQuestions",
    // The container is created here, the two modules under it, and every column neither the
    // handler nor the response ever mentions.
    name: "POST /admin/official-questions/import — a fresh bank, and every row of it (database)",
    run: (s) => officialRoundTrip(s, [[officialMath(), officialRw()]]),
  },
  {
    module: "officialQuestions",
    // The second batch re-reads the highest number in the module rather than counting its own
    // rows, so it carries on from where the first stopped — and the two sections count apart.
    name: "POST /admin/official-questions/import — a second batch appends (database)",
    run: (s) =>
      officialRoundTrip(s, [
        [officialMath(), officialRw(), officialMath()],
        [officialRw(), officialMath()],
      ]),
  },
  {
    module: "officialQuestions",
    // The point of the module: three of these six cannot be placed, and the other three land.
    // The labels count the document, so they skip 2, 4 and 5 rather than renumbering.
    name: "POST /admin/official-questions/import — the questions it refuses one at a time",
    run: (s) =>
      officialRoundTrip(s, [
        [
          officialMath(),
          officialMath({ section: "listening" }),
          officialRw(),
          officialMath({ domain: "phrenology" }),
          officialMath({ question_text: `   \n  ` }),
          officialRw(),
        ],
      ]),
  },
  {
    module: "officialQuestions",
    // `section` reaches a plain dict in Python. A bare `map[key]` in JavaScript would answer
    // this one with a function off Object's prototype and write the question to the bank.
    name: "POST /admin/official-questions/import section named after an Object property",
    run: (s) =>
      officialRoundTrip(s, [[officialMath({ section: "constructor" })]]),
  },
  {
    module: "officialQuestions",
    // Nothing was placed, so the container was never needed and was never created: the bank is
    // still absent afterwards, not standing empty.
    name: "POST /admin/official-questions/import — a batch in which everything fails",
    run: (s) =>
      officialRoundTrip(s, [
        [
          officialMath({ section: "listening" }),
          officialMath({ domain: "phrenology" }),
        ],
      ]),
  },
  {
    module: "officialQuestions",
    // The other half of the inversion: an unknown *section* or *domain* is reported, but an
    // unknown question type or difficulty is corrected in silence, and only the row shows it.
    name: "POST /admin/official-questions/import — the fields it corrects rather than reports",
    run: (s) =>
      officialRoundTrip(s, [
        [
          officialMath({ question_type: "essay", difficulty: "brutal" }),
          officialMath({ section: "  MATH ", domain: " Algebra  " }),
          officialRw({
            question_type: "student_produced_response",
            options: null,
            correct_answer: ["5"],
            explanation: null,
            skill_tags: [],
          }),
        ],
      ]),
  },
  {
    module: "officialQuestions",
    // And the counter moves by the number that landed, not by the number that was sent.
    name: "GET /admin/official-questions/stats after an import",
    run: async (s) => {
      await dropOfficialQuestions();
      await req(s, "POST", "/admin/official-questions/import", {
        json: {
          questions: [
            officialMath(),
            officialRw(),
            officialMath({ section: "listening" }),
          ],
        },
        ...asOfficialAdmin(s),
      });
      return req(s, "GET", "/admin/official-questions/stats", asOfficialAdmin(s));
    },
  },

  // -------------------------------------------------------------------------------------------
  // retag — the last of the prefix-less admin routers. What is compared here is the refusal and
  // the two read-only routes; the run itself is never started (see the fixtures above).
  // -------------------------------------------------------------------------------------------

  {
    module: "retag",
    name: "AI tagger accounts (setup)",
    run: async (s) => {
      await req(s, "POST", "/auth/register", {
        json: registerPayload(s, {
          email: retagEmail(s, "admin"),
          full_name: "Parity Retag Admin",
        }),
      });
      await sql`UPDATE users SET role = 'ADMIN' WHERE email = ${retagEmail(s, "admin")}`;
      const admin = await req(s, "POST", "/auth/login", {
        json: { email: retagEmail(s, "admin"), password: s.password },
      });
      if (admin.status !== 200)
        throw new Error(`admin login failed with ${admin.status}`);
      s.retagAdmin = (admin.body as { access_token: string }).access_token;

      await req(s, "POST", "/auth/register", {
        json: registerPayload(s, {
          email: retagEmail(s, "student"),
          full_name: "Parity Retag Student",
        }),
      });
      const student = await req(s, "POST", "/auth/login", {
        json: { email: retagEmail(s, "student"), password: s.password },
      });
      if (student.status !== 200)
        throw new Error(`student login failed with ${student.status}`);
      s.retagStudent = (student.body as { access_token: string }).access_token;
      return student;
    },
  },

  {
    module: "retag",
    name: "GET /admin/retag-questions/status anonymous 401",
    run: (s) => req(s, "GET", "/admin/retag-questions/status"),
  },
  {
    module: "retag",
    name: "GET /admin/retag-questions/status as a student 403",
    run: (s) => req(s, "GET", "/admin/retag-questions/status", asRetagStudent(s)),
  },
  {
    module: "retag",
    // Process state, not database state: an idle tagger on a server that has never run one.
    // Six fields in the order the Python's dict literal writes them.
    name: "GET /admin/retag-questions/status — an idle tagger",
    run: (s) => req(s, "GET", "/admin/retag-questions/status", asRetagAdmin(s)),
  },
  {
    module: "retag",
    name: "GET /admin/retag-questions/status/ trailing slash",
    run: (s) => req(s, "GET", "/admin/retag-questions/status/", asRetagAdmin(s)),
  },
  {
    module: "retag",
    // Twice in a row: the reader never resets it, so the second read is the first one again.
    name: "GET /admin/retag-questions/status twice — reading it changes nothing",
    run: async (s) => {
      await req(s, "GET", "/admin/retag-questions/status", asRetagAdmin(s));
      return req(s, "GET", "/admin/retag-questions/status", asRetagAdmin(s));
    },
  },

  {
    module: "retag",
    name: "POST /admin/retag-questions/preview anonymous 401",
    run: (s) => req(s, "POST", "/admin/retag-questions/preview"),
  },
  {
    module: "retag",
    name: "POST /admin/retag-questions/preview as a student 403",
    run: (s) =>
      req(s, "POST", "/admin/retag-questions/preview", asRetagStudent(s)),
  },
  {
    module: "retag",
    // Five counts over the whole questions table, computed in memory by two predicates rather
    // than by SQL. The runner calls the two sides back to back with nothing in between, so a
    // count of every row in the database is still a fair comparison — and it is the strictest
    // one available, because it says the two ports agree about every question there is.
    name: "POST /admin/retag-questions/preview — the five counts over the whole bank",
    run: (s) => req(s, "POST", "/admin/retag-questions/preview", asRetagAdmin(s)),
  },
  {
    module: "retag",
    // The handler declares no body, so one sent anyway is read by neither side.
    name: "POST /admin/retag-questions/preview with a body it never reads",
    run: (s) =>
      req(s, "POST", "/admin/retag-questions/preview", {
        json: { limit: 1, nonsense: true },
        ...asRetagAdmin(s),
      }),
  },
  {
    module: "retag",
    name: "POST /admin/retag-questions/preview/ trailing slash",
    run: (s) =>
      req(s, "POST", "/admin/retag-questions/preview/", asRetagAdmin(s)),
  },
  {
    module: "retag",
    // Twice, because a preview that changed anything would show up as a second answer that
    // differs from the first — on either side.
    name: "POST /admin/retag-questions/preview twice — it is a preview, not a dry run",
    run: async (s) => {
      await req(s, "POST", "/admin/retag-questions/preview", asRetagAdmin(s));
      return req(s, "POST", "/admin/retag-questions/preview", asRetagAdmin(s));
    },
  },

  // The start route. Anonymous and student callers are refused by the guard before anything is
  // read or scheduled, so those three are safe on any machine; everything after them posts as
  // an admin and is skipped wherever a key is configured.
  {
    module: "retag",
    name: "POST /admin/retag-questions anonymous 401",
    run: (s) => req(s, "POST", "/admin/retag-questions"),
  },
  {
    module: "retag",
    name: "POST /admin/retag-questions as a student 403",
    run: (s) => req(s, "POST", "/admin/retag-questions", asRetagStudent(s)),
  },
  {
    module: "retag",
    // The guard answers before the body is parsed, so the student is refused rather than
    // corrected — and before the key check, so they never learn whether one is configured.
    name: "POST /admin/retag-questions as a student with an unparseable limit 403",
    run: (s) =>
      req(s, "POST", "/admin/retag-questions", {
        json: { limit: "all of them" },
        ...asRetagStudent(s),
      }),
  },
  {
    module: "retag",
    name: "POST /admin/retag-questions as an admin with no key configured 503",
    skipWhen: aiConfigured,
    project: oneKeyName,
    run: (s) => req(s, "POST", "/admin/retag-questions", asRetagAdmin(s)),
  },
  {
    module: "retag",
    // `Body(default=RetagRequest())`: no body at all is the same as an empty object.
    name: "POST /admin/retag-questions with an empty object",
    skipWhen: aiConfigured,
    project: oneKeyName,
    run: (s) =>
      req(s, "POST", "/admin/retag-questions", { json: {}, ...asRetagAdmin(s) }),
  },
  {
    module: "retag",
    name: "POST /admin/retag-questions with an explicit null limit",
    skipWhen: aiConfigured,
    project: oneKeyName,
    run: (s) =>
      req(s, "POST", "/admin/retag-questions", {
        json: { limit: null },
        ...asRetagAdmin(s),
      }),
  },
  {
    module: "retag",
    name: "POST /admin/retag-questions with a limit, refused for the same reason",
    skipWhen: aiConfigured,
    project: oneKeyName,
    run: (s) =>
      req(s, "POST", "/admin/retag-questions", {
        json: { limit: 5 },
        ...asRetagAdmin(s),
      }),
  },
  {
    module: "retag",
    // Not strict mode: a numeric string is coerced to the int and the request gets as far as
    // the key check, exactly like a number would.
    name: "POST /admin/retag-questions with a numeric string limit",
    skipWhen: aiConfigured,
    project: oneKeyName,
    run: (s) =>
      req(s, "POST", "/admin/retag-questions", {
        json: { limit: "5" },
        ...asRetagAdmin(s),
      }),
  },
  {
    module: "retag",
    // The body is validated before the handler runs, so an unparseable limit is a 422 and not
    // the 503 the handler would have answered with.
    name: "POST /admin/retag-questions with an unparseable limit 422",
    skipWhen: aiConfigured,
    project: oneKeyName,
    run: (s) =>
      req(s, "POST", "/admin/retag-questions", {
        json: { limit: "all of them" },
        ...asRetagAdmin(s),
      }),
  },
  {
    module: "retag",
    name: "POST /admin/retag-questions with a fractional limit 422",
    skipWhen: aiConfigured,
    project: oneKeyName,
    run: (s) =>
      req(s, "POST", "/admin/retag-questions", {
        json: { limit: 2.5 },
        ...asRetagAdmin(s),
      }),
  },
  {
    module: "retag",
    name: "POST /admin/retag-questions with a negative limit",
    skipWhen: aiConfigured,
    project: oneKeyName,
    run: (s) =>
      req(s, "POST", "/admin/retag-questions", {
        json: { limit: -1 },
        ...asRetagAdmin(s),
      }),
  },
  {
    module: "retag",
    // A body of the wrong shape entirely: the default is a model, so a list is not one.
    name: "POST /admin/retag-questions with a list for a body",
    skipWhen: aiConfigured,
    project: oneKeyName,
    run: (s) =>
      req(s, "POST", "/admin/retag-questions", {
        json: [{ limit: 1 }],
        ...asRetagAdmin(s),
      }),
  },
  {
    module: "retag",
    // And after all of that, nothing was scheduled: the status is the idle one it started as.
    name: "GET /admin/retag-questions/status after a refused start",
    skipWhen: aiConfigured,
    run: async (s) => {
      await req(s, "POST", "/admin/retag-questions", asRetagAdmin(s));
      return req(s, "GET", "/admin/retag-questions/status", asRetagAdmin(s));
    },
  },
  {
    module: "retag",
    // Pydantic's lax int is Python's own: a numeric string with padding, a leading plus, leading
    // zeros or digit separators is a number, and the request reaches the key check.
    name: "POST /admin/retag-questions with a padded numeric string limit",
    skipWhen: aiConfigured,
    project: oneKeyName,
    run: (s) =>
      req(s, "POST", "/admin/retag-questions", {
        json: { limit: " 5 " },
        ...asRetagAdmin(s),
      }),
  },
  {
    module: "retag",
    name: "POST /admin/retag-questions with digit separators in the limit",
    skipWhen: aiConfigured,
    project: oneKeyName,
    run: (s) =>
      req(s, "POST", "/admin/retag-questions", {
        json: { limit: "1_000" },
        ...asRetagAdmin(s),
      }),
  },
  {
    module: "retag",
    // "5.00" is a whole number spelled with a point, which Python reads; "5.5" is not.
    name: "POST /admin/retag-questions with a whole-number string spelled with a point",
    skipWhen: aiConfigured,
    project: oneKeyName,
    run: (s) =>
      req(s, "POST", "/admin/retag-questions", {
        json: { limit: "5.00" },
        ...asRetagAdmin(s),
      }),
  },
  {
    module: "retag",
    name: "POST /admin/retag-questions with a fractional string limit 422",
    skipWhen: aiConfigured,
    project: oneKeyName,
    run: (s) =>
      req(s, "POST", "/admin/retag-questions", {
        json: { limit: "5.5" },
        ...asRetagAdmin(s),
      }),
  },
  {
    module: "retag",
    name: "POST /admin/retag-questions with a boolean limit",
    skipWhen: aiConfigured,
    project: oneKeyName,
    run: (s) =>
      req(s, "POST", "/admin/retag-questions", {
        json: { limit: true },
        ...asRetagAdmin(s),
      }),
  },
  {
    module: "retag",
    // JSON.stringify would write 2.0 as `2`, so the body goes out as text to keep the point.
    name: "POST /admin/retag-questions with a float limit that has no fraction",
    skipWhen: aiConfigured,
    project: oneKeyName,
    run: (s) =>
      req(s, "POST", "/admin/retag-questions", {
        raw: '{"limit": 2.0}',
        ...asRetagAdmin(s),
      }),
  },
  {
    module: "retag",
    name: "POST /admin/retag-questions with an object for a limit 422",
    skipWhen: aiConfigured,
    project: oneKeyName,
    run: (s) =>
      req(s, "POST", "/admin/retag-questions", {
        json: { limit: {} },
        ...asRetagAdmin(s),
      }),
  },
  {
    module: "retag",
    // A body of literal null is not a body FastAPI validates: it is the absent one, and the
    // field's own default stands in for it.
    name: "POST /admin/retag-questions with a null body",
    skipWhen: aiConfigured,
    project: oneKeyName,
    run: (s) =>
      req(s, "POST", "/admin/retag-questions", {
        raw: "null",
        ...asRetagAdmin(s),
      }),
  },

  // -------------------------------------------------------------------------------------------
  // ocr — the proxy to the Python sidecar, and the one route in front of it that is not proxied.
  // -------------------------------------------------------------------------------------------

  {
    module: "ocr",
    name: "OCR accounts (setup)",
    run: async (s) => {
      await req(s, "POST", "/auth/register", {
        json: registerPayload(s, {
          email: ocrEmail(s, "admin"),
          full_name: "Parity OCR Admin",
        }),
      });
      await sql`UPDATE users SET role = 'ADMIN' WHERE email = ${ocrEmail(s, "admin")}`;
      const admin = await req(s, "POST", "/auth/login", {
        json: { email: ocrEmail(s, "admin"), password: s.password },
      });
      if (admin.status !== 200)
        throw new Error(`admin login failed with ${admin.status}`);
      s.ocrAdmin = (admin.body as { access_token: string }).access_token;

      await req(s, "POST", "/auth/register", {
        json: registerPayload(s, {
          email: ocrEmail(s, "student"),
          full_name: "Parity OCR Student",
        }),
      });
      const student = await req(s, "POST", "/auth/login", {
        json: { email: ocrEmail(s, "student"), password: s.password },
      });
      if (student.status !== 200)
        throw new Error(`student login failed with ${student.status}`);
      s.ocrStudent = (student.body as { access_token: string }).access_token;
      return student;
    },
  },

  {
    module: "ocr",
    name: "GET /ocr/jobs anonymous 401",
    run: (s) => req(s, "GET", "/ocr/jobs"),
  },
  {
    module: "ocr",
    name: "GET /ocr/jobs as a student 403",
    run: (s) => req(s, "GET", "/ocr/jobs", asOcrStudent(s)),
  },
  {
    module: "ocr",
    // The list is scoped to the caller, and the caller was created seconds ago: an empty page
    // with the paging numbers around it, identical on both sides because it is the same query
    // asked of the same database by the same server.
    name: "GET /ocr/jobs — a reviewer with nothing to review",
    run: (s) => req(s, "GET", "/ocr/jobs", asOcrAdmin(s)),
  },
  {
    module: "ocr",
    name: "GET /ocr/jobs?page=2&page_size=5&status=completed",
    run: (s) =>
      req(s, "GET", "/ocr/jobs?page=2&page_size=5&status=completed", asOcrAdmin(s)),
  },
  {
    module: "ocr",
    // `Query(1, ge=1)` — the validation error is raised by the sidecar and travels back through
    // the proxy, so this is the 422 shape as much as it is the bound.
    name: "GET /ocr/jobs?page=0 422",
    run: (s) => req(s, "GET", "/ocr/jobs?page=0", asOcrAdmin(s)),
  },
  {
    module: "ocr",
    name: "GET /ocr/jobs?status=not-a-status 422",
    run: (s) => req(s, "GET", "/ocr/jobs?status=not-a-status", asOcrAdmin(s)),
  },
  {
    module: "ocr",
    // Starlette's slash redirect, with the absolute URL it builds from the Host header it was
    // handed. The proxy points that back at its own origin, and `render` masks both origins to
    // <base>, so what is compared is the path — which is what the redirect was about.
    name: "GET /ocr/jobs/ trailing slash 307",
    run: (s) => req(s, "GET", "/ocr/jobs/", asOcrAdmin(s)),
  },
  {
    module: "ocr",
    name: "GET /ocr/jobs/{id} that does not exist 404",
    run: (s) => req(s, "GET", "/ocr/jobs/2147483646", asOcrAdmin(s)),
  },
  {
    module: "ocr",
    name: "GET /ocr/jobs/abc 422",
    run: (s) => req(s, "GET", "/ocr/jobs/abc", asOcrAdmin(s)),
  },
  {
    module: "ocr",
    name: "GET /ocr/questions/{id} that does not exist 404",
    run: (s) => req(s, "GET", "/ocr/questions/2147483646", asOcrAdmin(s)),
  },
  {
    module: "ocr",
    // The progress socket is the one `/ocr` route the new side answers itself, so this is the
    // step that proves it answers nothing else. Starlette keeps websocket routes in a table of
    // their own, where an ordinary GET matches nothing; the Bun handler stands aside for a
    // request that is not an upgrade, and the proxy carries it to that same 404.
    name: "GET /ocr/jobs/1/ws without an upgrade 404",
    run: (s) => req(s, "GET", "/ocr/jobs/1/ws", asOcrAdmin(s)),
  },
  {
    module: "ocr",
    // And this is the upgrade, refused for want of a token. FastAPI's close code never leaves
    // the server — uvicorn has not finished the handshake, so it answers the upgrade request
    // with a plain 403 and throws the code away — which is why the new side answers 403 too
    // rather than opening a socket in order to shut it.
    name: "GET /ocr/jobs/1/ws upgrade without a token 403",
    run: (s) => req(s, "GET", "/ocr/jobs/1/ws", asHandshake),
  },
  {
    module: "ocr",
    name: "DELETE /ocr/jobs 405",
    run: (s) => req(s, "DELETE", "/ocr/jobs", asOcrAdmin(s)),
  },
  {
    module: "ocr",
    // A path neither server has ever heard of: the proxy forwards it blind and the sidecar's
    // own 404 comes back. Nothing in the new code decides this one.
    name: "GET /ocr/not-a-route 404",
    run: (s) => req(s, "GET", "/ocr/not-a-route", asOcrAdmin(s)),
  },
  {
    module: "ocr",
    name: "OPTIONS /ocr/upload preflight",
    run: (s) => req(s, "OPTIONS", "/ocr/upload", { preflight: true }),
  },
  {
    module: "ocr",
    name: "POST /ocr/upload anonymous 401",
    run: (s) => req(s, "POST", "/ocr/upload"),
  },
  {
    module: "ocr",
    name: "POST /ocr/upload without a file 422",
    run: (s) => req(s, "POST", "/ocr/upload", { form: {}, ...asOcrAdmin(s) }),
  },
  {
    module: "ocr",
    // The filename check is the first line of the handler, so this is a multipart body that
    // travels the whole way and is refused on arrival: nothing is written, and the boundary
    // having survived the hop is the thing being tested.
    name: "POST /ocr/upload with a file that is not a PDF 400",
    run: (s) =>
      req(s, "POST", "/ocr/upload", {
        form: {
          file: {
            filename: "notes.txt",
            type: "text/plain",
            bytes: new TextEncoder().encode("not a pdf"),
          },
          provider: "openrouter",
          quality: "fast",
        },
        ...asOcrAdmin(s),
      }),
  },

  {
    module: "ocr",
    name: "POST /courses/{id}/topics/{tid}/import-pdf anonymous 401",
    run: (s) => req(s, "POST", "/courses/2147483646/topics/2147483646/import-pdf"),
  },
  {
    module: "ocr",
    name: "POST /courses/{id}/topics/{tid}/import-pdf as a student 403",
    run: (s) =>
      req(s, "POST", "/courses/2147483646/topics/2147483646/import-pdf", asOcrStudent(s)),
  },
  {
    module: "ocr",
    name: "POST /courses/{id}/topics/{tid}/import-pdf without a file 422",
    run: (s) =>
      req(s, "POST", "/courses/2147483646/topics/2147483646/import-pdf", {
        form: {},
        ...asOcrAdmin(s),
      }),
  },
  {
    module: "ocr",
    // The topic is looked up before the PDF is read, so an id that belongs to nothing stops the
    // route dead — with the file still having made the trip.
    name: "POST /courses/{id}/topics/{tid}/import-pdf for a topic that does not exist 404",
    run: (s) =>
      req(s, "POST", "/courses/2147483646/topics/2147483646/import-pdf", {
        form: { file: parityPdf() },
        ...asOcrAdmin(s),
      }),
  },
];

// ---------------------------------------------------------------------------------------------
// Run
// ---------------------------------------------------------------------------------------------

async function cleanup(): Promise<void> {
  // First: a trial_attempts row points at a test, and its FK is ON DELETE SET NULL, so the
  // guest sessions have to go before dropTrial's own tests and before dropExam's.
  await dropTrial();
  await dropPayments();
  await dropCounselor();
  await dropOrganizations();
  // Before dropCourses and the exam's tests: the groups, their enrolments and their test
  // grants all point at rows those two take out.
  await dropTeacher();
  await dropClasses();
  await dropCourses();
  await dropBooks();
  await dropMathVocab();
  await dropVocabulary();
  await dropAnalytics();
  await dropContent();
  await dropDrills();
  await dropQuestionBank();
  await dropPassages();
  await dropImportJson();
  await dropOfficialQuestions();
  await dropCatalogue();
  await dropExam();
  await sql`DELETE FROM users WHERE email LIKE ${`parity-${STAMP}-%@test.com`}`;
}

async function main(): Promise<number> {
  const oldSide = makeSide("old", OLD_BASE);
  const newSide = makeSide("new", NEW_BASE);

  for (const side of [oldSide, newSide]) {
    try {
      const c = await req(side, "GET", "/health", { root: true });
      if (c.status !== 200) throw new Error(`status ${c.status}`);
    } catch (err) {
      console.error(
        `✖ ${side.name} server at ${side.base} is not reachable: ${err instanceof Error ? err.message : err}`,
      );
      return 2;
    }
  }

  // Does this side serve a SPA build? A path that is neither an API route nor a file comes
  // back as index.html when it does, and as JSON 404 when it does not.
  const servesSpa = async (side: Side): Promise<boolean> => {
    const c = await req(side, "GET", "/parity-spa-probe", { root: true });
    return c.status === 200;
  };
  const spaSkew = (await servesSpa(oldSide)) !== (await servesSpa(newSide));
  if (spaSkew) {
    console.log(
      "note: only one side is serving a SPA build — catch-all steps will be skipped.\n",
    );
  }

  const selected = ALL_MODULES ? steps : steps.filter((s) => MODULES.has(s.module));
  // Both the exam engine and the catalogue read the same fixture test.
  if (
    selected.some(
      (s) =>
        s.module === "attempts" ||
        s.module === "tests" ||
        s.module === "questions" ||
        s.module === "analytics",
    )
  )
    await prepareExam();
  if (selected.some((s) => s.module === "tests")) await prepareCatalogue();
  if (selected.some((s) => s.module === "passages")) await preparePassages();
  if (selected.some((s) => s.module === "questions"))
    await prepareQuestionBank();
  if (selected.some((s) => s.module === "drills")) await prepareDrills();
  if (selected.some((s) => s.module === "content")) await prepareContent();
  if (selected.some((s) => s.module === "vocabulary"))
    await prepareVocabulary();
  if (selected.some((s) => s.module === "mathVocab")) await prepareMathVocab();
  if (selected.some((s) => s.module === "books")) await prepareBooks();
  if (selected.some((s) => s.module === "courses")) await prepareCourses();
  if (selected.some((s) => s.module === "classes")) await prepareClasses();
  if (selected.some((s) => s.module === "counselor")) await prepareCounselor();
  if (selected.some((s) => s.module === "organizations"))
    await prepareOrganizations();
  if (selected.some((s) => s.module === "teacher")) await prepareTeacher();
  if (selected.some((s) => s.module === "trial")) await prepareTrial();
  let failures = 0;
  let skipped = 0;
  let deviations = 0;
  console.log(
    `parity: ${selected.length} steps, old=${OLD_BASE} new=${NEW_BASE}, stamp=${STAMP}\n`,
  );

  try {
    for (const step of selected) {
      if (step.needsSameSpa && spaSkew) {
        console.log(
          `⊘ [${step.module}] ${step.name} — skipped: SPA build present on one side only`,
        );
        skipped++;
        continue;
      }
      const forbidden = step.skipWhen?.();
      if (forbidden) {
        console.log(`⊘ [${step.module}] ${step.name} — skipped: ${forbidden}`);
        skipped++;
        continue;
      }
      await settle();
      let a: Captured;
      let b: Captured;
      try {
        a = await step.run(oldSide);
        b = await step.run(newSide);
      } catch (err) {
        failures++;
        console.log(
          `✖ [${step.module}] ${step.name}: request failed — ${err instanceof Error ? err.message : err}`,
        );
        continue;
      }
      if (step.project) {
        a = step.project(a);
        b = step.project(b);
      }
      const ra = render(a);
      const rb = render(b);
      if (step.deviation) {
        if (ra === rb) {
          failures++;
          console.log(
            `✖ [${step.module}] ${step.name} — the two sides now agree; the deviation register is stale`,
          );
        } else {
          deviations++;
          console.log(
            `≠ [${step.module}] ${step.name} (old ${a.status} / new ${b.status}) — known: ${step.deviation}`,
          );
          if (VERBOSE) for (const line of diffLines(ra, rb)) console.log(line);
        }
        continue;
      }
      if (ra === rb) {
        console.log(`✔ [${step.module}] ${step.name} (${a.status})`);
        if (VERBOSE) console.log(ra.replace(/^/gm, "    "));
      } else {
        failures++;
        console.log(
          `✖ [${step.module}] ${step.name} (old ${a.status} / new ${b.status})`,
        );
        for (const line of diffLines(ra, rb)) console.log(line);
        if (VERBOSE) {
          console.log("    old:", ra.replace(/\n/g, "\n    "));
          console.log("    new:", rb.replace(/\n/g, "\n    "));
        }
      }
    }
  } finally {
    await cleanup();
    await sql.end();
  }

  const compared = selected.length - skipped - deviations;
  const tail = [
    skipped > 0 ? `${skipped} skipped` : "",
    deviations > 0 ? `${deviations} known deviation(s)` : "",
  ]
    .filter(Boolean)
    .map((part) => `, ${part}`)
    .join("");
  console.log(
    `\n${failures === 0 ? "✔ parity clean" : `✖ ${failures} step(s) differ`} (${compared - failures}/${compared} identical${tail})`,
  );
  return failures === 0 ? 0 : 1;
}

process.exit(await main());

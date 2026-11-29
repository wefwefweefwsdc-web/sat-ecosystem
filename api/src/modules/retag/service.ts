/**
 * Port of backend/app/api/v1/endpoints/retag.py — the AI tagger behind /admin/ai-tagger.
 *
 * Most of the question bank was written before the official College Board topic list existed,
 * so its `skill_tags` say things like "reading-comprehension". This walks every question that
 * has a domain, asks the AI tagger model (AI_TAGGER_MODEL — pick one cheap and fast enough to run
 * over thousands of rows) to pick the one official topic that fits, and writes it back.
 *
 * Two things here are process state rather than database state, and both are ported as such.
 * `status` is a module-level object the handler hands straight back: it survives between
 * requests, the next run resets it rather than the reader does, and a restart loses it. And the
 * run itself is started and not awaited — `asyncio.create_task` in the Python — so the request
 * returns immediately and the work carries on behind it. Neither is how a job queue would be
 * built today; both are what the endpoint does, and the screen that polls it depends on them.
 */
import type { RetagPreview, RetagStatus } from "@sat/contracts";
import { eq, isNotNull } from "drizzle-orm";
import { settings } from "../../config";
import { db, schema } from "../../db/client";
import { chatCompletionsUrl } from "../../lib/ai";
import { dbDomainToApi } from "../../lib/enums";
import { ALL_OFFICIAL_TOPICS, DOMAIN_TOPICS } from "../../lib/satTopics";

const { questions } = schema;

/**
 * `_IMAGE_PLACEHOLDER` — the marks an OCR pass leaves where a figure it could not carry across
 * used to be. The lowercase alternatives in the Python are already covered by the ignore-case
 * flag; they are kept here anyway so the two patterns read as the same pattern.
 */
const IMAGE_PLACEHOLDER =
  /\[IMAGE\]|\[FIGURE\]|\[GRAPH\]|\[CHART\]|\[TABLE\]|\[DIAGRAM\]|\[image\]|\[figure\]|\[photo\]/i;

/** `_status` — one object for the whole process, mutated in place so every reader sees it. */
const status: RetagStatus = {
  running: false,
  done: 0,
  total: 0,
  errors: 0,
  skipped: 0,
  last_error: null,
};

export const retagStatus = (): RetagStatus => status;

/** The API spelling of a question's domain — `algebra`, which is how DOMAIN_TOPICS is keyed. */
type DbDomain = keyof typeof dbDomainToApi;
const domainOf = (raw: string | null): string | null =>
  raw === null ? null : (dbDomainToApi[raw as DbDomain] ?? raw);

/** `_has_official_tag` — a null, an empty list and a list of legacy tags all count as untagged. */
function hasOfficialTag(skillTags: unknown): boolean {
  if (!Array.isArray(skillTags) || skillTags.length === 0) return false;
  return skillTags.some((t) => typeof t === "string" && ALL_OFFICIAL_TOPICS.has(t));
}

/** One row, cut down to the columns the tagger actually reads. */
interface Taggable {
  question_text: string | null;
  domain: string | null;
}

/**
 * `_is_valid` — whether the model has enough to go on. A stem under ten characters is a
 * fragment an OCR pass gave up on, and a domain the topic list does not know has no candidate
 * topics at all.
 */
function isValid(q: Taggable): boolean {
  if (!q.question_text || !q.question_text.trim()) return false;
  if (q.question_text.trim().length < 10) return false;
  const domain = domainOf(q.domain);
  if (!domain) return false;
  return Object.prototype.hasOwnProperty.call(DOMAIN_TOPICS, domain);
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * httpx writes the message of the `HTTPStatusError` that `raise_for_status` raises, and that
 * message is what `str(exc)` puts in `last_error`. It is never compared against anything —
 * only a real provider outage produces it — but it is the one string a developer reads when a run
 * goes wrong at three in the morning, so it is reproduced rather than paraphrased.
 */
function httpxMessage(res: Response, url: string): string {
  const kind =
    res.status < 200
      ? "Informational response"
      : res.status < 400
        ? "Redirect response"
        : res.status < 500
          ? "Client error"
          : "Server error";
  return (
    `${kind} '${res.status} ${res.statusText}' for url '${url}'\n` +
    `For more information check: https://developer.mozilla.org/en-US/docs/Web/HTTP/Status/${res.status}`
  );
}

/**
 * `_classify_one`. Six attempts, because a free-tier provider rate-limits hard and a run over the
 * whole bank will hit it: a 429 waits out `Retry-After` and does not count as an error, while
 * any other failure gives up on that one question and does.
 *
 * The answer is matched loosely in both directions — the model returns "Words in Context" or
 * "the topic is words in context" about equally often — and an answer that matches nothing at
 * all falls back to the domain's first topic rather than leaving the question untagged.
 */
async function classifyOne(questionText: string, domain: string): Promise<string | null> {
  const topics = Object.prototype.hasOwnProperty.call(DOMAIN_TOPICS, domain)
    ? DOMAIN_TOPICS[domain]
    : undefined;
  if (!topics || topics.length === 0) return null;

  const topicsStr = topics.map((t) => `- ${t}`).join("\n");
  const prompt =
    "You are classifying SAT exam questions.\n\n" +
    "Choose the single best topic for this question from the list below.\n" +
    "Reply with ONLY the exact topic name. No explanation, no punctuation, nothing else.\n\n" +
    `Topics:\n${topicsStr}\n\n` +
    `Question: ${questionText.slice(0, 400)}`;

  const url = chatCompletionsUrl();
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${settings.ai_api_key}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: settings.ai_tagger_model,
          messages: [{ role: "user", content: prompt }],
          max_tokens: 60,
          temperature: 0.0,
        }),
        signal: AbortSignal.timeout(20_000),
      });

      if (res.status === 429) {
        const header = res.headers.get("retry-after");
        const wait =
          header === null ? Math.min(10 * 2 ** attempt, 120) : Number.parseInt(header, 10);
        status.last_error = `Rate limited — waiting ${wait}s (retry ${attempt + 1}/6)`;
        await sleep(wait * 1000);
        continue;
      }

      // `raise_for_status()`, caught by the `HTTPStatusError` arm below it: a 429 has already
      // been handled above, so anything left here costs this question and nothing more.
      if (!res.ok) {
        status.errors += 1;
        status.last_error = httpxMessage(res, url);
        return null;
      }

      const payload = (await res.json()) as { choices: { message: { content: string } }[] };
      const raw = payload.choices[0]!.message.content.trim();
      for (const t of topics) {
        const lower = t.toLowerCase();
        const answer = raw.toLowerCase();
        if (answer.includes(lower) || lower.includes(answer)) return t;
      }
      return topics[0]!;
    } catch (err) {
      status.errors += 1;
      status.last_error = err instanceof Error ? err.message : String(err);
      return null;
    }
  }

  status.errors += 1;
  status.last_error = "Gave up after 6 retries (persistent rate limit)";
  return null;
}

/** Python's `asyncio.Semaphore(3)`: three calls in flight, which the free tier tolerates. */
async function withConcurrency<T>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = next++;
      if (index >= items.length) return;
      await worker(items[index]!);
    }
  });
  await Promise.all(runners);
}

/**
 * `_run_retag`. Not awaited by the handler, so nothing above it ever sees what it throws; the
 * `finally` clearing `running` is all that stands between a crash in here and a tagger the
 * admin can never start again without restarting the server.
 */
export async function runRetag(limit: number | null = null): Promise<void> {
  status.running = true;
  status.done = 0;
  status.errors = 0;
  status.skipped = 0;
  status.last_error = null;

  try {
    const rows = await db
      .select({
        id: questions.id,
        question_text: questions.question_text,
        domain: questions.domain,
        skill_tags: questions.skill_tags,
      })
      .from(questions)
      .where(isNotNull(questions.domain));

    const toTag = rows.filter((q) => !hasOfficialTag(q.skill_tags));
    let valid = toTag.filter((q) => isValid(q));
    status.skipped = toTag.length - valid.length;

    if (limit && limit > 0) valid = valid.slice(0, limit);
    status.total = valid.length;
    if (valid.length === 0) return;

    await withConcurrency(valid, 3, async (q) => {
      const domain = domainOf(q.domain);
      const tag = domain === null ? null : await classifyOne(q.question_text ?? "", domain);
      if (tag) {
        await db
          .update(questions)
          .set({ skill_tags: [tag], updated_at: new Date().toISOString() })
          .where(eq(questions.id, q.id));
      }
      status.done += 1;
    });
  } finally {
    status.running = false;
  }
}

/**
 * `retag_preview` — what a run would do, without doing it. Every count is computed in memory
 * over the whole table rather than in SQL, exactly as the Python does it: `_has_official_tag`
 * and `_is_valid` are the same two predicates the run itself uses, and a `COUNT ... WHERE` that
 * disagreed with them by a single row would make the preview a lie.
 */
export async function retagPreview(): Promise<RetagPreview> {
  const all = await db
    .select({
      question_text: questions.question_text,
      domain: questions.domain,
      skill_tags: questions.skill_tags,
      question_image_url: questions.question_image_url,
    })
    .from(questions);

  const withDomain = all.filter((q) => q.domain !== null);
  const toTag = withDomain.filter((q) => !hasOfficialTag(q.skill_tags));
  const valid = toTag.filter((q) => isValid(q));

  const missingImages = all.filter(
    (q) => !q.question_image_url && q.question_text && IMAGE_PLACEHOLDER.test(q.question_text),
  ).length;

  return {
    total_questions: all.length,
    already_tagged: withDomain.length - toTag.length,
    needs_tagging: valid.length,
    invalid: toTag.length - valid.length,
    missing_images: missingImages,
  };
}

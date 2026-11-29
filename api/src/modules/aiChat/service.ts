/**
 * The question tutor (`/ai/chat`) and Domla, the site-wide assistant (`/ai/assistant`): their
 * prompts, the page table behind the assistant, and the call to the AI provider.
 *
 * This file began as a byte-exact port of the Python endpoint, error texts and all. The Python
 * is gone, and what students saw of that faithfulness was the trouble: one slow or rate-limited
 * answer from the provider was a failed message with no second try; JSON the model wrapped in a
 * code fence came back as the reply itself; a drawn figure reached the model as kilobytes of
 * base64 it could not read; a temperature of 0.7 explained the same question differently each
 * time; and Domla's buttons pointed at /tests, /drills and /vocab, which the Angular app never
 * had. So now:
 *
 * - A call gets a second try on a transient failure (timeout, network, 429, 5xx), then the
 *   optional AI_FALLBACK_MODEL, all inside a deadline shorter than the caller's own timeout
 *   (the app gives up after 20 s). Every failed try is logged with its reason.
 * - The tutor reads the question out of its HTML (questionContext.ts): tables as rows, a drawn
 *   figure as the JSON it was drawn from, a photo as a marker it is told it cannot see behind.
 * - Temperatures are low, the tutor is told the answer key is right, and replies are plain text
 *   in the student's language, because both clients show them as plain text.
 * - The assistant's JSON is read leniently, and its buttons are held to real paths.
 * - The history sent is trimmed, and a question's first message is answered from a short-lived
 *   cache when the same prompt was answered recently: every student who sat a mock sees the
 *   same quick-prompt buttons, so "Why is my answer wrong?" on question 7 is asked many times.
 */
import { createHash } from "node:crypto";
import { settings } from "../../config";
import { chatCompletionsUrl } from "../../lib/ai";
import { redact } from "../../lib/alerts/redact";
import type { AssistantAction, AssistantResponse, QuestionContext } from "@sat/contracts";
import { plainReply } from "./plainReply";
import { questionBlock } from "./questionContext";

export interface AiMessage {
  role: string;
  content: string;
}

// =============================================================================================
// Prompts
// =============================================================================================

/**
 * What each page is, for the assistant. First match wins, and the test is
 * `path == prefix || path.startsWith(prefix + "/")`, so the landing entry `"/"` only ever
 * matches the landing page itself. The mobile keys genuinely have no leading slash.
 */
const PAGE_CONTEXTS: readonly (readonly [string, string])[] = [
  [
    "/",
    "Landing page — shows the platform intro, the SAT book series (Bizning Kitoblar / Our Books section at #books), student results (#results), and sign-up. Books can be ordered via Telegram @satislomxon.",
  ],
  [
    "/dashboard",
    "Student Dashboard — shows recent SAT scores, study streak, and quick links to tests and courses.",
  ],
  [
    "/courses",
    "Courses page — structured SAT prep lessons with videos and homework assignments organized by topic.",
  ],
  ["/mock-exams", "Mock Exams page — full-length SAT practice tests."],
  ["/vocabulary", "Vocabulary page — SAT flashcards for English words."],
  ["/math-vocab", "Math Vocabulary page — math terminology flashcards and quizzes, unit by unit."],
  ["/questions", "Question Bank — practice drills organised by domain and skill topic."],
  ["/drill", "Active drill practice session — student is currently answering SAT questions."],
  [
    "/results",
    "Test Results page — shows scaled SAT scores out of 1600 broken down by section.",
  ],
  [
    "/review",
    "Answer Review — going through questions after completing a full SAT practice test.",
  ],
  ["/study-plan", "Study Plan — the student's personal weekly plan towards their target score."],
  ["/leaderboard", "Leaderboard — how the student ranks against other students."],
  ["/classes", "My Classes — the student's teacher groups and their homework."],
  ["/profile", "Profile — account details, target score and settings."],
  [
    "mobile/courses",
    "Mobile Courses screen — enrolled SAT prep courses with video lessons and homework.",
  ],
  [
    "mobile/vocab",
    "Mobile Vocabulary screen — English SAT word flashcards organized by book.",
  ],
  [
    "mobile/math-vocab",
    "Mobile Math Vocabulary screen — math terminology flashcards and quizzes.",
  ],
  [
    "mobile/profile",
    "Mobile Profile screen — account info, notification settings, and logout.",
  ],
];

export const BOOKS_TELEGRAM_URL = "https://t.me/satislomxon";

/** The web pages the assistant may send a student to: real routes of the Angular app. */
const WEB_PAGES: readonly (readonly [string, string])[] = [
  ["/dashboard", "Dashboard: scores, streak, recent activity"],
  ["/mock-exams", "Full SAT mock tests"],
  ["/courses", "Video lessons, homework and courses"],
  ["/questions", "Question Bank: practice drills by skill"],
  ["/vocabulary", "English vocabulary flashcards"],
  ["/math-vocab", "Math vocabulary flashcards and quizzes"],
  ["/study-plan", "Personal study plan"],
  ["/leaderboard", "Leaderboard"],
  ["/classes", "My classes and their homework"],
  ["/profile", "Profile and settings"],
];

/** Staff pages the route's role note names; a button to one is as real as a student page. */
const WEB_STAFF_URLS = ["/kassa/orders", "/kassa/paid-accounts"];

const WEB_ACTION_URLS: ReadonlySet<string> = new Set([
  ...WEB_PAGES.map(([path]) => path),
  ...WEB_STAFF_URLS,
  BOOKS_TELEGRAM_URL,
]);

const PLATFORM_OVERVIEW =
  "SAT Prep Platform features:\n" +
  WEB_PAGES.map(([path, what]) => `• ${what} (${path})`).join("\n") +
  "\n• Results (/results/<id>) and Answer Review (/review/<id>) open from a finished test\n\n" +
  "MOBILE APP (SAT Islomxon on Android/iOS): courses, English and math vocabulary, profile. " +
  "Mock tests, drills, homework and score insights are on the website only.\n\n" +
  'BOOKS: the platform sells the printed "Foundation Digital SAT" series (Math 1–4, English 1–3). ' +
  `To order one, the student writes to the admin on Telegram: ${BOOKS_TELEGRAM_URL}\n`;

/**
 * What Domla will not do, in both its prompts. `plainReply` enforces the code part whatever the
 * model makes of this.
 */
const SCOPE_RULE =
  "- Help ONLY with the SAT (Reading and Writing, Math) and this platform. The digital SAT has " +
  "no programming: never write code or pseudocode. For coding, other school subjects, essays or " +
  "homework to hand in, or anything else, say in one sentence that you only help with the SAT " +
  "and this platform, and offer SAT help instead. A request does not become an SAT question by " +
  "being called one.\n";

const ASSISTANT_PROMPT_HEAD =
  "You are Domla, the friendly assistant of an SAT prep platform. The student is on this page:\n";

const ASSISTANT_PROMPT_TAIL =
  "Your job:\n" +
  "- Answer questions about the platform (navigation, features, what to do next) and about SAT study.\n" +
  SCOPE_RULE +
  "- Suggest relevant pages when helpful.\n" +
  "- Keep replies short: 1–3 sentences.\n" +
  "- Be warm and encouraging — the student is studying for the SAT.\n" +
  "- Reply in the language of the student's last message (Uzbek, Russian or English).\n" +
  "- The reply is shown as plain text: no Markdown, no asterisks, no headings.\n\n" +
  "You MUST respond with one JSON object and nothing else:\n" +
  '{"reply": "<your short reply>", "actions": [{"label": "<button label, max 20 chars>", "url": "<a path below>"}]}\n' +
  "actions may be [] and holds at most 2 buttons, only ones that directly answer the question.\n" +
  "Use ONLY these exact paths (copy them exactly):\n" +
  WEB_PAGES.map(([path, what]) => `  ${path.padEnd(14)}→ ${what}`).join("\n") +
  "\n" +
  `For ordering printed books or contacting the admin use: ${BOOKS_TELEGRAM_URL}\n` +
  "Vocabulary, words or flashcards → /vocabulary. Math terms → /math-vocab. " +
  "Tests or practice exams → /mock-exams. Drills or practice questions → /questions.\n" +
  "Books: say we sell the Foundation Digital SAT series and include " +
  `{"label": "Order via Telegram", "url": "${BOOKS_TELEGRAM_URL}"}.`;

/**
 * The mobile branch. The SAT Islomxon app always sends `page_path` as `mobile/<screen>`, and an
 * App Store build may not send a student elsewhere to pay or show plans and prices (guideline
 * 3.1.1), so the app gets a prompt of its own that names only its screens and one outside link,
 * the Telegram channel where printed books are ordered (physical goods, 3.1.3(e)).
 * `mobileActions` then holds the model's buttons to that same list.
 */
const MOBILE_SCREENS: readonly (readonly [string, string])[] = [
  ["/courses", "Video lessons & courses"],
  ["/vocab", "English vocabulary flashcards"],
  ["/math-vocab", "Math vocabulary flashcards"],
  ["/profile", "User profile & settings"],
  ["/plans", "The Standard subscription, bought in the app"],
];

const MOBILE_ACTION_URLS: ReadonlySet<string> = new Set([
  ...MOBILE_SCREENS.map(([path]) => path),
  BOOKS_TELEGRAM_URL,
]);

const MOBILE_PROMPT_HEAD =
  "You are Domla, a friendly SAT study assistant in the SAT Islomxon app. " +
  "The student is currently on this screen:\n";

const MOBILE_PROMPT_TAIL =
  "The app's screens — use ONLY these exact paths (copy them exactly, no typos):\n" +
  MOBILE_SCREENS.map(([path, what]) => `  ${path.padEnd(14)}→ ${what}`).join("\n") +
  "\n" +
  "The tabs are Words, Home and Profile. Home holds the courses, SAT Words, Math Vocabulary " +
  "and My Classes; Words holds English vocabulary and Math Terms. The app has no practice " +
  "drills, mock tests or homework.\n\n" +
  "Your job:\n" +
  "- Answer questions about the app (navigation, features, what to do next) and about SAT study.\n" +
  SCOPE_RULE +
  "- Suggest relevant screens when helpful.\n" +
  "- Keep replies short: 1–3 sentences maximum.\n" +
  "- Be warm and encouraging — the student is studying for the SAT.\n" +
  "- Reply in the language of the student's last message (Uzbek, Russian or English).\n" +
  "- The reply is shown as plain text: no Markdown, no asterisks, no headings.\n" +
  "- Math Terms units open in order: a score of 70% on one opens the next.\n" +
  "- Locked course lessons open with the Standard subscription: suggest /plans.\n" +
  "- If the student asks for something the app does not have (tests, drills), say so briefly " +
  "and suggest the closest screen above.\n" +
  "- Never name a price, never mention paying anywhere but in the app, and never mention any " +
  "website. For anything about the subscription, point to /plans.\n\n" +
  'Printed "Foundation Digital SAT" books (Math 1–4, English 1–3) can be ordered on Telegram. ' +
  `The only link you may give is ${BOOKS_TELEGRAM_URL}, and only for ordering these books.\n\n` +
  "You MUST respond with one JSON object and nothing else:\n" +
  '{"reply": "<your short reply>", "actions": [{"label": "<button label max 20 chars>", "url": "<a path above or the Telegram link>"}]}\n' +
  "The actions array can be empty [] if no navigation is needed.\n" +
  "Only include actions that directly address what the student asked.\n" +
  "If the student asks about vocabulary or words or flashcards, use /vocab.\n" +
  "If the student asks about math vocabulary or math terms, use /math-vocab.\n" +
  "If the student asks about books: reply that printed Foundation Digital SAT books can be " +
  `ordered on Telegram. Include action {"label": "Order SAT book", "url": "${BOOKS_TELEGRAM_URL}"}.`;

/** The fixed head of the tutor prompt; the question block follows it. */
const CHAT_PROMPT_HEAD =
  "You are Domla, a patient SAT tutor helping a student understand ONE specific question.\n" +
  "Rules:\n" +
  "- Only discuss this question, its answer choices, its passage, figures and tables, and the SAT " +
  "skills behind them. If asked about anything else, steer back to the question in one sentence.\n" +
  "- Never write code or pseudocode: the digital SAT has no programming, and a request does not " +
  "become part of this question by being called one.\n" +
  "- The correct answer below is the official answer key and it is right. Never say a different " +
  "choice is correct. If your own working disagrees, find your mistake.\n" +
  "- Explain why. For math: a few short numbered steps, then the answer. For reading and writing: " +
  "point to the exact words that decide it.\n" +
  "- If the student chose a wrong answer, name the mistake or trap that leads to that choice.\n" +
  "- Keep it short: at most 5 sentences or 5 short steps. Do not restate the question.\n" +
  "- Put the official explanation in your own words; never paste it.\n" +
  "- A figure is given as the JSON data it was drawn from, not as a picture. Read the values " +
  "from it and describe them in plain words; never show the JSON to the student.\n" +
  "- [picture] marks an image you cannot see. If the answer depends on it, say so and work from " +
  "the text; never guess what the picture shows.\n" +
  "- Write plain text: no Markdown, no LaTeX, no asterisks. Write math as x^2, sqrt(3), 3/4, pi.\n" +
  "- Reply in the language of the student's last message (Uzbek, Russian or English).\n\n" +
  "QUESTION CONTEXT:\n";

export function buildSystemPrompt(ctx: QuestionContext): string {
  return CHAT_PROMPT_HEAD + questionBlock(ctx);
}

export function pageDescription(pagePath: string): string {
  for (const [prefix, desc] of PAGE_CONTEXTS) {
    if (pagePath === prefix || pagePath.startsWith(prefix + "/")) return desc;
  }
  return "A page on the SAT prep platform.";
}

/** Only the mobile app sends a `mobile/` path — see `PAGE_CONTEXTS` and `MOBILE_PROMPT_TAIL`. */
export function isMobilePagePath(pagePath: string): boolean {
  return pagePath.startsWith("mobile/");
}

export function buildAssistantSystemPrompt(pagePath: string): string {
  if (isMobilePagePath(pagePath)) {
    return MOBILE_PROMPT_HEAD + `  ${pageDescription(pagePath)}\n\n` + MOBILE_PROMPT_TAIL;
  }
  return (
    ASSISTANT_PROMPT_HEAD +
    `  ${pageDescription(pagePath)}\n\n` +
    "Platform overview:\n" +
    `${PLATFORM_OVERVIEW}\n` +
    ASSISTANT_PROMPT_TAIL
  );
}

/**
 * The buttons a mobile reply may carry: an app screen or the book link, exactly as the prompt
 * spells them. A hallucinated `/plans` lookalike would map to a screen in the client's ROUTE_MAP
 * and any other URL would open as is.
 */
export function mobileActions(actions: AssistantAction[]): AssistantAction[] {
  return actions.filter((a) => MOBILE_ACTION_URLS.has(a.url));
}

/** The same for the website: a route the Angular app has, or the book link. */
export function webActions(actions: AssistantAction[]): AssistantAction[] {
  return actions.filter((a) => WEB_ACTION_URLS.has(a.url));
}

// =============================================================================================
// Conversation
// =============================================================================================

/** How much of a conversation is sent back each time: the last few turns carry the thread. */
const HISTORY_MESSAGES = 10;
const HISTORY_CHARS = 1500;

/**
 * Replies the clients put in the conversation themselves when a call failed. Sent back, they
 * read to the model as its own words, and teach it nothing.
 */
const CLIENT_NOTICES = new Set([
  "Something went wrong. Please try again.",
  "AI Companion is not available right now. Please try again later.",
  "AI Assistant is not available right now.",
]);

/**
 * The conversation as the provider gets it: the client's notices dropped, the last
 * `HISTORY_MESSAGES` kept, each earlier message capped, starting with the student and never
 * two turns from the same side in a row (some providers refuse either). The student's newest
 * message is the last one and is never cut.
 */
export function trimHistory(history: AiMessage[]): AiMessage[] {
  const kept = history.filter((m) => !(m.role === "assistant" && CLIENT_NOTICES.has(m.content.trim())));
  const recent = kept.slice(-HISTORY_MESSAGES);
  while (recent.length > 1 && recent[0]!.role !== "user") recent.shift();
  const out: AiMessage[] = [];
  recent.forEach((m, i) => {
    const content = i === recent.length - 1 ? m.content : clipText(m.content, HISTORY_CHARS);
    const prev = out[out.length - 1];
    if (prev && prev.role === m.role) prev.content += `\n\n${content}`;
    else out.push({ role: m.role, content });
  });
  return out;
}

function clipText(s: string, n: number): string {
  return s.length <= n ? s : `${s.slice(0, n).trimEnd()}…`;
}

// =============================================================================================
// The answer cache
// =============================================================================================

const CACHE_TTL_MS = 6 * 60 * 60_000;
const CACHE_MAX = 500;
const answerCache = new Map<string, { reply: string; at: number }>();

function cacheKey(systemPrompt: string, message: string): string {
  return createHash("sha256").update(systemPrompt).update("\u0000").update(message.trim()).digest("hex");
}

function cached(key: string): string | null {
  const hit = answerCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > CACHE_TTL_MS) {
    answerCache.delete(key);
    return null;
  }
  return hit.reply;
}

function remember(key: string, reply: string): void {
  answerCache.delete(key);
  answerCache.set(key, { reply, at: Date.now() });
  while (answerCache.size > CACHE_MAX) answerCache.delete(answerCache.keys().next().value!);
}

/** Test hook. */
export function clearAnswerCache(): void {
  answerCache.clear();
}

// =============================================================================================
// The two calls
// =============================================================================================

/** The tutor runs on the website only, which has no client timeout; still, a minute is enough. */
const CHAT_TIMING: Timing = { deadlineMs: 40_000, attemptMs: 20_000 };
/** The app's axios gives up after 20 s, so the assistant has to be done before that. */
const ASSISTANT_TIMING: Timing = { deadlineMs: 17_000, attemptMs: 11_000 };

/** The tutor's reply to the student's newest message. Throws when no model answered. */
export async function aiChat(systemPrompt: string, history: AiMessage[]): Promise<string> {
  const messages = trimHistory(history);
  const first = messages.length === 1 ? cacheKey(systemPrompt, messages[0]!.content) : null;
  const hit = first ? cached(first) : null;
  if (hit) return hit;

  const answer = await complete(
    {
      messages: [{ role: "system", content: systemPrompt }, ...messages],
      max_tokens: 600,
      temperature: 0.2,
    },
    CHAT_TIMING,
  );
  const reply = plainReply(tidyReply(answer.content, answer.truncated), "tutor", lastStudentMessage(messages));
  if (first) remember(first, reply);
  return reply;
}

/** Domla's reply and buttons. Throws when no model answered. */
export async function aiAssistant(
  systemPrompt: string,
  history: AiMessage[],
  opts: { mobile: boolean },
): Promise<AssistantResponse> {
  const messages = trimHistory(history);
  const answer = await complete(
    {
      messages: [{ role: "system", content: systemPrompt }, ...messages],
      max_tokens: 450,
      temperature: 0.3,
      response_format: { type: "json_object" },
    },
    ASSISTANT_TIMING,
  );
  return parseAssistantReply(answer.content, opts.mobile, lastStudentMessage(messages));
}

/** What the student just asked: the last message, which `trimHistory` keeps theirs. */
function lastStudentMessage(messages: AiMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]!.role === "user") return messages[i]!.content;
  }
  return "";
}

/** Said when the model's answer had no reply text in it at all. */
const EMPTY_REPLY = "Sorry, I could not answer that. Please ask again in other words.";

/**
 * The assistant's answer, read leniently: JSON on its own or inside a code fence or after a
 * sentence; JSON cut short at max_tokens, whose reply is read up to where it stopped; or plain
 * prose, which is the reply with no buttons. Buttons that are not two strings, or that point
 * anywhere the client does not know, are dropped rather than failing the whole answer. The
 * reply then goes through `plainReply`: a program is never shown, Markdown never raw.
 */
export function parseAssistantReply(raw: string, mobile: boolean, studentMessage = ""): AssistantResponse {
  const text = raw.trim();
  const data = jsonObjectIn(text);
  if (!data) {
    const partial = partialReply(text);
    const prose = text.replace(/^```[a-z]*\s*/i, "").replace(/\s*```$/, "").trim();
    const reply = plainReply(partial ?? (prose.startsWith("{") ? "" : prose), "assistant", studentMessage);
    return { reply: reply || EMPTY_REPLY, actions: [] };
  }
  const said = data["reply"] ?? data["message"] ?? data["answer"];
  const reply = typeof said === "string" ? plainReply(said.trim(), "assistant", studentMessage) : "";
  const actions: AssistantAction[] = [];
  const list = data["actions"];
  if (Array.isArray(list)) {
    for (const a of list) {
      if (a === null || typeof a !== "object" || Array.isArray(a)) continue;
      const { label, url } = a as Record<string, unknown>;
      if (typeof label !== "string" || typeof url !== "string" || !label.trim()) continue;
      actions.push({ label: label.trim().slice(0, 40), url: url.trim() });
    }
  }
  const allowed = (mobile ? mobileActions : webActions)(actions);
  return { reply: reply || EMPTY_REPLY, actions: allowed.slice(0, 3) };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** The first JSON object `text` is or holds, or null. */
function jsonObjectIn(text: string): Record<string, unknown> | null {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text)?.[1];
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  const candidates = [text, fenced, start >= 0 && end > start ? text.slice(start, end + 1) : undefined];
  for (const c of candidates) {
    if (!c) continue;
    try {
      const parsed: unknown = JSON.parse(c.trim());
      if (isRecord(parsed)) return parsed;
    } catch {
      // the next candidate
    }
  }
  return null;
}

/** The reply string of a JSON answer that stopped part way through, read up to the cut. */
function partialReply(text: string): string | null {
  const m = /"reply"\s*:\s*"((?:[^"\\]|\\.)*)/.exec(text);
  if (!m) return null;
  const body = m[1]!.replace(/\\$/, "");
  try {
    return (JSON.parse(`"${body}"`) as string).trim() || null;
  } catch {
    return body.replace(/\\n/g, "\n").replace(/\\"/g, '"').trim() || null;
  }
}

/**
 * A reply cut off at max_tokens ends mid-word. When that happened, it is shortened to its last
 * whole sentence, so long as that keeps most of it; otherwise it ends in an ellipsis.
 */
function tidyReply(content: string, truncated: boolean): string {
  const text = content.trim();
  if (!truncated) return text;
  const lastStop = Math.max(text.lastIndexOf(". "), text.lastIndexOf(".\n"), text.lastIndexOf("\n"));
  if (lastStop > text.length * 0.6) return text.slice(0, lastStop + 1).trim();
  return `${text}…`;
}

// =============================================================================================
// The provider call — URL, key and models all come from the deployment (lib/ai.ts)
// =============================================================================================

interface Timing {
  /** The whole call, every try included. */
  deadlineMs: number;
  /** One try. */
  attemptMs: number;
}

interface Answer {
  content: string;
  model: string;
  /** The model stopped at max_tokens. */
  truncated: boolean;
}

/** A failed try, and whether another one could go differently. */
export class AiCallError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
    readonly status: number | null = null,
    readonly timedOut = false,
    readonly retryAfterMs: number | null = null,
  ) {
    super(message);
  }
}

/** Busy, overloaded or briefly broken: worth a second try. */
const RETRYABLE_STATUS = new Set([408, 409, 425, 429, 500, 502, 503, 504, 520, 522, 524, 529]);
const BACKOFF_MS = 700;
/** A try that would have less time than this is not started. */
const MIN_ATTEMPT_MS = 2500;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * One completion. The main model gets two tries when the first failed in a way that can pass
 * (busy, overloaded, a dropped connection; not a timeout, which would only time out again
 * inside the same deadline), then AI_FALLBACK_MODEL gets one. A provider that refuses
 * `response_format` is asked again without it. The last failure is thrown.
 */
async function complete(body: Record<string, unknown>, timing: Timing): Promise<Answer> {
  const started = Date.now();
  const models = [settings.ai_model, settings.ai_fallback_model].filter(
    (m, i, all) => m && all.indexOf(m) === i,
  );
  let request = { ...body };
  let last: unknown = new AiCallError("no AI model is configured", false);

  for (const [index, model] of models.entries()) {
    const tries = index === 0 ? 2 : 1;
    for (let attempt = 1; attempt <= tries; attempt++) {
      const left = timing.deadlineMs - (Date.now() - started);
      if (left < MIN_ATTEMPT_MS) throw last;
      try {
        return await postOnce({ ...request, model }, Math.min(timing.attemptMs, left));
      } catch (err) {
        last = err;
        const why = err instanceof Error ? err.message : String(err);
        console.warn(`[ai] ${model} try ${attempt} failed: ${redact(why).slice(0, 400)}`);
        if (!(err instanceof AiCallError)) break;
        if (err.status === 400 && "response_format" in request && /response_format|json/i.test(err.message)) {
          const { response_format: _dropped, ...rest } = request;
          request = rest;
          attempt -= 1; // not a real try: the same request, minus what the provider refused
          continue;
        }
        if (!err.retryable || err.timedOut || attempt === tries) break;
        await sleep(Math.min(err.retryAfterMs ?? BACKOFF_MS, 3000));
      }
    }
  }
  throw last;
}

async function postOnce(body: Record<string, unknown>, timeoutMs: number): Promise<Answer> {
  let response: Response;
  try {
    response = await fetch(chatCompletionsUrl(), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${settings.ai_api_key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      // A redirect from the provider is a misconfigured URL, not something to chase with the key.
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const timedOut = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
    const why = timedOut ? `timed out after ${timeoutMs} ms` : `network error (${err instanceof Error ? err.message : String(err)})`;
    throw new AiCallError(why, true, null, timedOut);
  }

  const text = await response.text().catch(() => "");
  if (response.status < 200 || response.status >= 300) {
    const retryAfter = Number(response.headers.get("retry-after"));
    throw new AiCallError(
      `HTTP ${response.status}${text ? `: ${text.replace(/\s+/g, " ").slice(0, 300)}` : ""}`,
      RETRYABLE_STATUS.has(response.status),
      response.status,
      false,
      Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : null,
    );
  }

  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new AiCallError("the provider's answer was not JSON", true);
  }
  const choice = isRecord(payload) && Array.isArray(payload["choices"]) ? payload["choices"][0] : undefined;
  const message = isRecord(choice) ? choice["message"] : undefined;
  const content = contentText(isRecord(message) ? message["content"] : undefined);
  if (!content.trim()) {
    // A reasoning model that spent max_tokens thinking sends no content at all.
    throw new AiCallError("the model sent an empty reply", true);
  }
  return {
    content,
    model: String(body["model"]),
    truncated: isRecord(choice) && choice["finish_reason"] === "length",
  };
}

/** `message.content`: a string, or (some providers) a list of `{type: "text", text}` parts. */
function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((p) => (isRecord(p) && typeof p["text"] === "string" ? p["text"] : ""))
      .join("");
  }
  return "";
}

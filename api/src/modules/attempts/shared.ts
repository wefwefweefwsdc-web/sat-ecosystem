/**
 * The page a parent opens.
 *
 * A pupil finishes a mock sat under a school's code, taps Share on their results, and sends the
 * link home. Whoever opens it sees that one score report and nothing else. There is no account,
 * no login and no session — the token in the URL *is* the authorisation, which is why every
 * refusal below answers the same 404 and why the response carries no-store and noindex.
 *
 * Server-rendered HTML rather than an Angular route, deliberately. The SPA's auth interceptor
 * redirects a 401 to /login?expired=true (core/auth/auth.interceptor.ts) and a parent has no
 * account to sign in with, so a parent who landed on an Angular page would be bounced to a login
 * form they can never pass. A static document also needs no bundle, no font and no script, which
 * matters on the phone at the other end of an SMS.
 *
 * Nothing in here may throw. This is reached through the SPA catch-all, outside the API router,
 * so an ApiError would be turned into a JSON body by onError and rendered as raw text in a
 * browser tab. Every failure path returns a Response.
 */
import { and, eq, isNull, sql } from "drizzle-orm";
import { db, schema } from "../../db/client";
import { DOMAIN_LABELS, MATH_DOMAINS, RW_DOMAINS, fallbackLabel } from "../../lib/scoreReportEmail";
import { domainBreakdown } from "./service";

const { attempt_answers, test_attempts, tests, users } = schema;

/**
 * What a token has to look like before it is worth a query. tokenUrlsafe(16) produces 22
 * base64url characters; the range is wide enough to survive the length changing later.
 */
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{16,64}$/;

export interface SharedResult {
  attempt_id: number;
  student_name: string;
  test_title: string;
  completed_at: string | null;
  total_score: number | null;
  reading_writing_scaled_score: number | null;
  math_scaled_score: number | null;
  breakdown: { domain: string; correct: number; total: number; percentage: number }[] | null;
}

/**
 * The one query behind the page, and every condition in it is load-bearing:
 * revoked links stop working, expired links stop working, and an attempt that is not finished
 * has no score to show. Expiry is a predicate evaluated here rather than a scheduled job,
 * because there is no scheduler anywhere in this API.
 *
 * The projection is a positive list written for this page, not toAttemptResponse with fields
 * removed. The attempt row carries a redeemable trial code on it; a parent's page assembled by
 * omission is one careless spread away from handing that to a stranger.
 */
export async function sharedResult(token: string): Promise<SharedResult | null> {
  if (!TOKEN_SHAPE.test(token)) return null;

  const [row] = await db
    .select({
      attempt_id: test_attempts.id,
      completed_at: test_attempts.completed_at,
      total_score: test_attempts.total_score,
      reading_writing_scaled_score: test_attempts.reading_writing_scaled_score,
      math_scaled_score: test_attempts.math_scaled_score,
      student_name: users.full_name,
      test_title: tests.title,
    })
    .from(test_attempts)
    .innerJoin(users, eq(users.id, test_attempts.user_id))
    .innerJoin(tests, eq(tests.id, test_attempts.test_id))
    .where(
      and(
        eq(test_attempts.share_token, token),
        isNull(test_attempts.share_revoked_at),
        sql`${test_attempts.share_expires_at} > now()`,
        eq(test_attempts.status, "COMPLETED"),
      ),
    )
    .limit(1);
  if (!row) return null;

  const answers = await db
    .select({ question_id: attempt_answers.question_id, is_correct: attempt_answers.is_correct })
    .from(attempt_answers)
    .where(eq(attempt_answers.attempt_id, row.attempt_id))
    .orderBy(attempt_answers.id);

  return {
    ...row,
    // users.full_name is nullable in the schema. A parent opening this from an SMS already
    // knows whose result it is; a heading reading "null" would only look broken.
    student_name: row.student_name ?? "O'quvchi",
    breakdown: await domainBreakdown(answers),
  };
}

/** Every one of these strings reaches the page inside a text node or an attribute. */
function esc(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** 20 sentyabr, 2026 — no Intl locale data is guaranteed in the container, so it is spelled out. */
const MONTHS_UZ = [
  "yanvar", "fevral", "mart", "aprel", "may", "iyun",
  "iyul", "avgust", "sentabr", "oktabr", "noyabr", "dekabr",
];

function formatDate(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getUTCDate()} ${MONTHS_UZ[d.getUTCMonth()]}, ${d.getUTCFullYear()}`;
}

const NAVY = "#00356B";

/**
 * The shell both pages share.
 *
 * The og: tags are generic and identical on every result, and that is the point. WhatsApp and
 * Telegram fetch and unfurl every link pasted into a chat, so a preview carrying the pupil's
 * name and score would show that score to everyone in any group the link was ever forwarded to,
 * without anybody opening it. The page itself is the only place the score appears.
 */
function page(title: string, body: string): string {
  return `<!doctype html>
<html lang="uz">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="robots" content="noindex, nofollow, noarchive, nosnippet">
<meta name="referrer" content="no-referrer">
<meta property="og:title" content="SAT Ecosystem">
<meta property="og:description" content="Natijani ko'rish uchun havolani oching.">
<style>
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body {
    margin: 0; padding: 24px 16px 48px;
    background: #f1f5f9; color: #0f172a;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
    line-height: 1.55; -webkit-text-size-adjust: 100%;
  }
  .wrap { max-width: 640px; margin: 0 auto; }
  .card {
    background: #fff; border-radius: 16px; padding: 24px;
    box-shadow: 0 1px 3px rgba(15,23,42,.08), 0 8px 24px rgba(15,23,42,.06);
  }
  .brand { font-size: 13px; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; color: ${NAVY}; margin: 0 0 20px; }
  h1 { font-size: 22px; line-height: 1.25; margin: 0 0 4px; color: #0f172a; }
  .meta { font-size: 14px; color: #64748b; margin: 0 0 24px; }
  .total { text-align: center; padding: 24px 16px; border-radius: 12px; background: ${NAVY}; color: #fff; margin-bottom: 16px; }
  .total .n { font-size: 52px; font-weight: 800; line-height: 1; letter-spacing: -.02em; font-variant-numeric: tabular-nums; }
  .total .l { font-size: 13px; opacity: .85; margin-top: 6px; letter-spacing: .04em; text-transform: uppercase; }
  .halves { display: flex; gap: 12px; margin-bottom: 28px; }
  .half { flex: 1; text-align: center; padding: 16px 8px; border: 1px solid #e2e8f0; border-radius: 12px; }
  .half .n { font-size: 28px; font-weight: 700; color: ${NAVY}; font-variant-numeric: tabular-nums; }
  .half .l { font-size: 12px; color: #64748b; margin-top: 4px; }
  h2 { font-size: 15px; margin: 0 0 12px; color: #0f172a; }
  table { width: 100%; border-collapse: collapse; margin-bottom: 24px; }
  td { padding: 10px 0; border-bottom: 1px solid #f1f5f9; font-size: 14px; vertical-align: middle; }
  td.n { text-align: right; font-weight: 600; white-space: nowrap; font-variant-numeric: tabular-nums; }
  .bar { height: 6px; border-radius: 3px; background: #e2e8f0; margin-top: 6px; overflow: hidden; }
  .bar span { display: block; height: 6px; border-radius: 3px; background: ${NAVY}; }
  .note { font-size: 13px; color: #64748b; margin: 0; }
  .foot { text-align: center; font-size: 12px; color: #94a3b8; margin-top: 24px; }
  @media (max-width: 420px) { .halves { flex-direction: column; } }
</style>
</head>
<body>
<div class="wrap">
${body}
</div>
</body>
</html>
`;
}

export function renderSharedResult(r: SharedResult): string {
  const date = formatDate(r.completed_at);
  const rw = r.reading_writing_scaled_score;
  const math = r.math_scaled_score;

  const rows = (keys: Set<string>): string =>
    (r.breakdown ?? [])
      .filter((d) => keys.has(d.domain))
      .map(
        (d) => `      <tr>
        <td>${esc(DOMAIN_LABELS[d.domain] ?? fallbackLabel(d.domain))}
          <div class="bar"><span style="width:${Math.max(0, Math.min(100, d.percentage))}%"></span></div>
        </td>
        <td class="n">${d.correct}/${d.total}</td>
      </tr>`,
      )
      .join("\n");

  const section = (title: string, keys: Set<string>): string => {
    const body = rows(keys);
    return body ? `    <h2>${esc(title)}</h2>\n    <table>\n${body}\n    </table>\n` : "";
  };

  return page(
    "SAT natijasi",
    `<div class="card">
    <p class="brand">SAT Ecosystem</p>
    <h1>${esc(r.student_name)}</h1>
    <p class="meta">${esc(r.test_title)}${date ? ` &middot; ${esc(date)}` : ""}</p>

    <div class="total">
      <div class="n">${r.total_score ?? "&mdash;"}</div>
      <div class="l">Umumiy ball (400&ndash;1600)</div>
    </div>

    <div class="halves">
      <div class="half"><div class="n">${rw ?? "&mdash;"}</div><div class="l">Reading &amp; Writing</div></div>
      <div class="half"><div class="n">${math ?? "&mdash;"}</div><div class="l">Math</div></div>
    </div>

${section("Reading & Writing bo'limlari", RW_DOMAINS)}${section("Math bo'limlari", MATH_DOMAINS)}    <p class="note">Bu farzandingiz maktabda ishlagan sinov SAT imtihonining natijasi. Har bir qatorda
      to'g'ri javoblar soni va mavzu bo'yicha foiz ko'rsatilgan.</p>
  </div>
  <p class="foot">SAT Ecosystem &middot; satecosystem.uz</p>`,
  );
}

/**
 * One page for every refusal — missing token, wrong shape, unknown token, expired, revoked,
 * unfinished attempt. Telling them apart would let anyone holding a guess find out whether a
 * token exists, and there is nothing a parent could do differently with the distinction anyway.
 */
export function renderSharedNotFound(): string {
  return page(
    "Havola topilmadi",
    `<div class="card">
    <p class="brand">SAT Ecosystem</p>
    <h1>Havola ishlamayapti</h1>
    <p class="note">Bu havola eskirgan, o'chirilgan yoki noto'g'ri nusxalangan bo'lishi mumkin.
      Farzandingizdan yangi havola yuborishini so'rang.</p>
  </div>
  <p class="foot">SAT Ecosystem &middot; satecosystem.uz</p>`,
  );
}

/**
 * Private and never stored: this URL is a bearer credential, so a shared cache holding the page
 * would serve one family's report to the next request that guessed the same path. no-referrer
 * keeps the token out of the Referer header of anything the page links to.
 */
export const SHARED_HEADERS: Record<string, string> = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "private, no-store, max-age=0",
  "referrer-policy": "no-referrer",
  "x-robots-tag": "noindex, nofollow, noarchive, nosnippet",
  "x-content-type-options": "nosniff",
  "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:",
};

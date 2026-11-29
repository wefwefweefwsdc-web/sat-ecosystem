/**
 * Nothing that leaves this process for Telegram may carry a secret.
 *
 * An error message is not a controlled string. `serverError(`Failed to send email: ${e.message}`)`
 * carries whatever Resend's client put in `e.message`; a Postgres connection failure puts the
 * whole DSN — password included — into `err.message`; a fetch that fails against a signed URL
 * puts the signature in. None of those were written by us, and the chat we send them to is a
 * different trust boundary from the container log.
 *
 * So the rule here is the crude one that cannot be reasoned around: take every secret this
 * process actually holds, and blank it out of the assembled text as a literal substring, last,
 * after everything else has been composed. It over-matches rather than under-matches, and a
 * mangled alert is a far better outcome than a leaked key.
 *
 * Two things worth knowing about the list:
 *
 *  - The database password appears in two spellings. `config.ts` builds `databaseUrl` with
 *    `encodeURIComponent(settings.postgres_password)`, so a password with a `@` or a `/` in it
 *    reaches the driver percent-encoded — and that encoded form is what a postgres.js error
 *    message quotes back. Both go on the list.
 *  - The `>= 8` length floor keeps a short or empty value (`PAYME_KEY=""` on a dev box,
 *    `JWT_ALGORITHM=HS256`) from turning into a filter that blanks half the alert.
 */
import { databaseUrl, settings } from "../../config";

const PLACEHOLDER = "[redacted]";

/** Below this, a "secret" is more likely to be a common word than a credential. */
const MIN_LENGTH = 8;

/**
 * Env names whose value is a credential by convention. This is a second net under the named
 * settings below: Railway's service has variables this codebase never reads (a tunnel token, a
 * spare inference key), and one of those can still end up inside a stack frame or an error body.
 */
const SECRET_NAME = /(SECRET|PASSWORD|TOKEN|API_KEY|_KEY$|CREDENTIAL|DSN)/i;

let cached: string[] | null = null;

function collect(): string[] {
  const found = new Set<string>();

  const add = (value: string | undefined | null) => {
    if (typeof value === "string" && value.length >= MIN_LENGTH) found.add(value);
  };

  add(settings.jwt_secret_key);
  add(settings.postgres_password);
  add(settings.resend_api_key);
  add(settings.ai_api_key);
  add(settings.payme_key);
  add(settings.multicard_secret);

  // The percent-encoded spelling, which is what the driver and its errors see.
  try {
    const parsed = new URL(databaseUrl);
    add(parsed.password);
    add(decodeURIComponent(parsed.password));
  } catch {
    // A DSN we cannot parse is not a reason to skip every other secret on the list.
  }

  for (const [name, value] of Object.entries(process.env)) {
    if (SECRET_NAME.test(name)) add(value);
  }

  // Longest first: a value that contains another (a DSN holding its own password) has to be
  // replaced before the shorter one turns it into a string no longer matching the longer.
  return [...found].sort((a, b) => b.length - a.length);
}

/**
 * Replace every known secret in `text` with `[redacted]`. Call it once, on the finished
 * message — applying it per-field would miss a secret that only appears across a join.
 */
export function redact(text: string): string {
  cached ??= collect();
  let out = text;
  for (const secret of cached) {
    if (out.includes(secret)) out = out.split(secret).join(PLACEHOLDER);
  }
  return out;
}

/** Test hook: the list is built once and cached, so a test that changes the env must clear it. */
export function resetRedactionCache(): void {
  cached = null;
}

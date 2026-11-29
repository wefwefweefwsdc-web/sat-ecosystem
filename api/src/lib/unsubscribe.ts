/**
 * Unsubscribe links for the bulk emails: the discount offer, the free-week reminder and the
 * admin's broadcast. Password resets and score reports are not bulk and never carry one.
 *
 * Gmail and Yahoo expect a sender of thousands a day to offer RFC 8058's one-click unsubscribe:
 * a `List-Unsubscribe` header naming an HTTPS address and `List-Unsubscribe-Post` saying it takes
 * a POST. The mail client POSTs there with no cookies and no login, so the address itself has
 * to say who is leaving - hence a token, signed so that nobody can unsubscribe someone else by
 * changing the number.
 *
 * The token is stateless (`<user id>.<signature>`) and never expires: a link in a six-month-old
 * email must still work. It is keyed off JWT_SECRET_KEY through a derived key, so rotating that
 * secret retires every outstanding link, which is the right failure: the email's own page then
 * says the link is not valid, and the account's next email carries a fresh one.
 *
 * Two addresses from one token. The header points at the API, which acts on a POST; the footer
 * link points at the site's /unsubscribe page, which asks before it acts - a link scanner that
 * follows every link in an email must never unsubscribe anyone by doing so.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { settings } from "../config";

/** 22 base64url characters is 132 bits of the HMAC, far past guessing. */
const SIGNATURE_LENGTH = 22;

const TOKEN = /^([1-9]\d{0,9})\.([A-Za-z0-9_-]+)$/;

/** Derived once per call so a test that swaps the secret sees the new one. */
function sign(userId: number): string {
  const key = createHmac("sha256", settings.jwt_secret_key).update("email-unsubscribe/v1").digest();
  return createHmac("sha256", key).update(String(userId)).digest("base64url").slice(0, SIGNATURE_LENGTH);
}

export function unsubscribeToken(userId: number): string {
  return `${userId}.${sign(userId)}`;
}

/** The user id a token was signed for, or null for anything else. */
export function readUnsubscribeToken(token: string | null | undefined): number | null {
  const match = TOKEN.exec((token ?? "").trim());
  if (!match) return null;
  const userId = Number(match[1]);
  if (!Number.isSafeInteger(userId) || userId > 2_147_483_647) return null;
  const want = Buffer.from(sign(userId));
  const got = Buffer.from(match[2]!);
  return want.length === got.length && timingSafeEqual(want, got) ? userId : null;
}

function site(): string {
  return settings.frontend_url.replace(/\/+$/, "");
}

/** The footer link: the site's page, which asks before it unsubscribes. */
export function unsubscribePageUrl(userId: number): string {
  return `${site()}/unsubscribe?t=${unsubscribeToken(userId)}`;
}

/** The header's address: the API itself, which a mail client POSTs to. */
export function oneClickUnsubscribeUrl(userId: number): string {
  return `${site()}${settings.api_v1_prefix}/email/unsubscribe?t=${unsubscribeToken(userId)}`;
}

/** The two headers RFC 8058 asks for, for deliverEmail's `headers`. */
export function listUnsubscribeHeaders(userId: number): Record<string, string> {
  return {
    "List-Unsubscribe": `<${oneClickUnsubscribeUrl(userId)}>`,
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  };
}

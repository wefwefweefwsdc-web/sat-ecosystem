/**
 * Port of backend/app/core/security.py. Claims and lifetimes are identical, so a token
 * minted by FastAPI validates here and vice-versa while both servers run.
 */
import { sign, verify } from "hono/jwt";
import { settings } from "../config";

export type TokenType = "access" | "refresh";

export interface JwtClaims {
  sub: string;
  exp: number;
  iat: number;
  type: TokenType;
  [claim: string]: unknown;
}

const nowSeconds = () => Math.floor(Date.now() / 1000);

export async function createAccessToken(
  subject: string | number,
  additionalClaims: Record<string, unknown> = {},
  expiresInSeconds = settings.access_token_expire_minutes * 60,
): Promise<string> {
  const iat = nowSeconds();
  const payload: JwtClaims = {
    sub: String(subject),
    exp: iat + expiresInSeconds,
    iat,
    type: "access",
    ...additionalClaims,
  };
  return sign(payload, settings.jwt_secret_key, "HS256");
}

export async function createRefreshToken(
  subject: string | number,
  expiresInSeconds = settings.refresh_token_expire_days * 24 * 60 * 60,
): Promise<string> {
  const iat = nowSeconds();
  // `jti` is the one deliberate addition to the Python claim set: without it two refresh
  // tokens minted for the same user in the same second are byte-identical, and the second
  // insert trips the unique index on refresh_tokens.token_hash (a latent 500 in FastAPI too).
  // Clients never decode refresh tokens and FastAPI's decoder ignores unknown claims.
  const payload: JwtClaims = {
    sub: String(subject),
    exp: iat + expiresInSeconds,
    iat,
    type: "refresh",
    jti: crypto.randomUUID(),
  };
  return sign(payload, settings.jwt_secret_key, "HS256");
}

/** Returns the claims or null — never throws (matches decode_token's JWTError → None). */
export async function decodeToken(token: string): Promise<JwtClaims | null> {
  try {
    const payload = (await verify(token, settings.jwt_secret_key, "HS256")) as JwtClaims;
    if (typeof payload.sub !== "string" || !payload.type) return null;
    return payload;
  } catch {
    return null;
  }
}

/**
 * The subject of a valid *access* token, or null. Used by the rate limiter, which needs to
 * tell two pupils on one school NAT apart without touching the database — so it verifies the
 * signature and reads `sub`, and nothing else. A refresh token is deliberately not accepted:
 * it is never sent on an ordinary request, and honouring it here would let a caller pick
 * which bucket to land in.
 */
export async function subjectOf(token: string): Promise<string | null> {
  const claims = await decodeToken(token);
  if (!claims || claims.type !== "access") return null;
  return claims.sub;
}

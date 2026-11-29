/** hashlib.sha256(token.encode()).hexdigest() */
export function sha256Hex(input: string): string {
  return new Bun.CryptoHasher("sha256").update(input).digest("hex");
}

/** secrets.token_urlsafe(32): 32 random bytes as base64url without padding (43 chars). */
export function tokenUrlsafe(bytes = 32): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return Buffer.from(buf).toString("base64url");
}

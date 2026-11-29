import { passwordSchema } from "@sat/contracts";

/**
 * passlib CryptContext(schemes=["bcrypt"]) replacement.
 * Existing hashes are `$2b$12$…`; Bun.password verifies them as-is and produces the same format.
 */
export async function hashPassword(plain: string): Promise<string> {
  return Bun.password.hash(plain, { algorithm: "bcrypt", cost: 12 });
}

export async function verifyPassword(plain: string, hash: string | null | undefined): Promise<boolean> {
  if (!hash) return false;
  try {
    return await Bun.password.verify(plain, hash);
  } catch {
    return false;
  }
}

/**
 * No I, l, 1, O or 0: the operator reads this password aloud or copies it off a screen, and a
 * pupil types it on a phone. 54 symbols, twelve of them, is about 69 bits.
 */
const TEMPORARY_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";
const TEMPORARY_LENGTH = 12;

/**
 * A password an admin hands a pupil when they create the account for them. It passes the same
 * rule registration holds a password to (`passwordSchema`: an upper, a lower and a digit), so
 * the pupil can type it anywhere a password is asked for, and it is drawn without modulo bias:
 * a byte at or above the largest multiple of the alphabet's length is thrown away, not folded.
 */
export function generateTemporaryPassword(): string {
  const n = TEMPORARY_ALPHABET.length;
  const limit = 256 - (256 % n);
  for (;;) {
    let out = "";
    while (out.length < TEMPORARY_LENGTH) {
      for (const byte of crypto.getRandomValues(new Uint8Array(TEMPORARY_LENGTH * 2))) {
        if (byte >= limit) continue;
        out += TEMPORARY_ALPHABET[byte % n];
        if (out.length === TEMPORARY_LENGTH) break;
      }
    }
    if (passwordSchema.safeParse(out).success) return out;
  }
}

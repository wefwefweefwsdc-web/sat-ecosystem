import { storage } from './secureStore';

/**
 * Answers (and a unit test's deadline) kept on the phone while a paper is open, so closing the
 * app half-way does not lose them. SecureStore keys may only hold letters, digits, `.`, `-` and
 * `_`, and a value should stay under 2 KB: a few dozen short answers is well inside that.
 */
const safe = (key: string) => key.replace(/[^A-Za-z0-9._-]/g, '_');

export const examDraft = {
  async load<T>(key: string): Promise<T | null> {
    try {
      const raw = await storage.getItem(safe(key));
      return raw ? (JSON.parse(raw) as T) : null;
    } catch {
      return null;
    }
  },
  save(key: string, value: unknown): void {
    storage.setItem(safe(key), JSON.stringify(value)).catch(() => {});
  },
  clear(key: string): void {
    storage.removeItem(safe(key)).catch(() => {});
  },
};

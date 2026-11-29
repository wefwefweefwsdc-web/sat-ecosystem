/**
 * "Is this the same error I already sent?"
 *
 * The valve that keeps this feature from becoming a reason to mute the chat is a per-error
 * cooldown, and a cooldown is only as good as its notion of sameness. `Test 4812 not found` and
 * `Test 5501 not found` are one bug seen twice, not two bugs; a stack frame in
 * `modules/courses/service.ts:220` and one in `modules/tests/service.ts:88` are two, even when
 * the message is identical.
 *
 * So the fingerprint is built from the parts that are stable across repetitions — the error
 * class, the route, the first frame inside our own source, and the message with its variable
 * parts stamped out — and deliberately not from the parts that change every time.
 */

/** A digit run, a uuid, an email, a quoted id: the parts of a message that vary per occurrence. */
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const EMAIL = /\b[^\s@]+@[^\s@]+\.[^\s@]+\b/g;
const NUMBER = /\b\d+\b/g;
const SPACE = /\s+/g;

export function normalizeMessage(message: string): string {
  return message
    .replace(UUID, "<uuid>")
    .replace(EMAIL, "<email>")
    .replace(NUMBER, "#")
    .replace(SPACE, " ")
    .trim()
    .slice(0, 200);
}

/**
 * The same stamping-out, applied to `METHOD /path`. `GET /tests/4812/attempts` and
 * `GET /tests/5501/attempts` are one route seen twice; without this, a handler that fails on
 * every row would be a brand new fingerprint per row and the cooldown would never close on
 * exactly the failure that needs it most.
 */
export function normalizeRoute(route: string): string {
  return route.replace(UUID, "<uuid>").replace(NUMBER, "#").replace(SPACE, " ").trim().slice(0, 200);
}

/**
 * The first stack line that points at our own source. Bun's stacks start with framework and
 * runtime frames on the way down and end with them on the way out; the line in `api/src` between
 * them is the one that identifies the bug. Falls back to the first frame of any kind, because a
 * stack with none of ours in it (a driver throwing from its own timer) still deserves a key.
 */
export function firstAppFrame(stack: string | undefined): string | null {
  if (!stack) return null;
  const lines = stack.split("\n").slice(1);
  const own = lines.find((l) => /[\\/]src[\\/]/.test(l) && !l.includes("node_modules"));
  const frame = own ?? lines[0];
  return frame ? frame.trim().slice(0, 200) : null;
}

/** Up to `max` stack lines, trimmed — what actually gets printed in the message. */
export function stackPreview(stack: string | undefined, max = 4): string[] {
  if (!stack) return [];
  return stack
    .split("\n")
    .slice(1)
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, max)
    .map((l) => l.slice(0, 200));
}

export function fingerprint(parts: {
  name: string;
  message: string;
  frame: string | null;
  route: string;
}): string {
  return [
    parts.name,
    normalizeRoute(parts.route),
    parts.frame ?? "-",
    normalizeMessage(parts.message),
  ].join("|");
}

/**
 * Word lists usually arrive A-Z, and cutting one into units of 25 in that order gives
 * Units 1-3 of nothing but A words. These two helpers deal such a list across the units
 * instead, the same rule the `vocabulary_words_az_backup` migration applied to the books
 * already imported (api/src/db/migrations.ts): unit k takes every K-th word, so each unit
 * runs A to Z, in a scrambled but repeatable order.
 */

interface Worded {
  word: string;
}

function firstLetter(word: string): string | null {
  return /[a-z]/i.exec(word)?.[0]?.toLowerCase() ?? null;
}

/**
 * True when the first letters go up or stay level on at least 90% of steps, over 20+ steps
 * and more than one unit. A list in any other order (by topic, by difficulty) is left alone.
 */
export function readsAtoZ(words: readonly Worded[], unitSize: number): boolean {
  if (words.length <= unitSize) return false;
  let steps = 0;
  let up = 0;
  for (let i = 1; i < words.length; i++) {
    const prev = firstLetter(words[i - 1]!.word);
    const cur = firstLetter(words[i]!.word);
    if (prev === null || cur === null) continue;
    steps++;
    if (cur >= prev) up++;
  }
  return steps >= 20 && up / steps >= 0.9;
}

/** FNV-1a: a fixed scramble, so the same list always deals out the same way. */
function scramble(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Re-orders the list so that cutting it every `unitSize` words gives units that span it. */
export function dealAcrossUnits<T extends Worded>(words: readonly T[], unitSize: number): T[] {
  const units = Math.ceil(words.length / unitSize);
  return words
    .map((w, i) => ({ w, slot: i % units, key: scramble(`${i}:${w.word.toLowerCase()}`), i }))
    .sort((a, b) => a.slot - b.slot || a.key - b.key || a.i - b.i)
    .map((x) => x.w);
}

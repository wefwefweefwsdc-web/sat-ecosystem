import type { Difficulty, SkillEntry, SkillTree } from '@core/drills';
import { SAT_MATH_GROUPS, SAT_RW_GROUPS } from '@lib/sat-topics';

/**
 * How the Question Bank sorts /drills/skills onto its topic rows.
 *
 * The bank's tags are whatever an import or an editor wrote, not always the official spelling
 * ("Cross-text connections", "Command of Evidence: Textual"), and a domain nobody tagged comes
 * back as one `__domain__<name>` entry. Matching the canonical names exactly showed such a
 * domain as 0 questions and started drills that found nothing. So each tag goes on the row it
 * stands for, whatever is left lands on its domain's "Not sorted by topic" row, and every row
 * keeps the bank's own tags, because those are what a drill has to be asked for.
 */

/** The selection key of a domain's "Not sorted by topic" row; a topic row's key is the topic. */
export const OTHER_KEY = '__other__:';
const DOMAIN_SENTINEL = '__domain__';

const ALL_GROUPS = [...SAT_RW_GROUPS, ...SAT_MATH_GROUPS];
const GROUP_BY_DOMAIN = new Map(ALL_GROUPS.map((g) => [g.domain, g]));

/** "Cross-text connections", "cross_text_connections" and "Cross-Text Connections" are one topic. */
export function normTopic(s: string): string {
  return s
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const TOPIC_BY_NORM = new Map(
  ALL_GROUPS.flatMap((g) => g.topics.map((t) => [normTopic(t), t] as const)),
);

/**
 * The topic row a bank tag belongs on: the same words in any domain, or else the longest topic
 * of the tag's own domain that the tag only extends ("Command of Evidence: Textual").
 */
export function canonicalTopic(tag: string, domain: string): string | null {
  const n = normTopic(tag);
  const exact = TOPIC_BY_NORM.get(n);
  if (exact) return exact;
  let best: string | null = null;
  let bestLength = 0;
  for (const topic of GROUP_BY_DOMAIN.get(domain)?.topics ?? []) {
    const t = normTopic(topic);
    if (n.startsWith(`${t} `) && t.length > bestLength) {
      best = topic;
      bestLength = t.length;
    }
  }
  return best;
}

/** A row's questions: how many, and the tags exactly as the bank spells them. */
export interface Bucket {
  count: number;
  tags: string[];
}

export interface Bank {
  /** canonical topic -> its questions */
  topics: Map<string, Bucket>;
  /** domain -> its questions no topic row claims: untagged, or tagged with something else */
  other: Map<string, Bucket>;
}

function addTo(map: Map<string, Bucket>, key: string, tag: string, count: number): void {
  const bucket = map.get(key) ?? { count: 0, tags: [] };
  bucket.count += count;
  if (!bucket.tags.includes(tag)) bucket.tags.push(tag);
  map.set(key, bucket);
}

export const DIFFICULTIES: readonly Difficulty[] = ['easy', 'medium', 'hard'];

/**
 * How many of a tag's questions are at the chosen levels; no level chosen is every level. An
 * entry without the split (an API from before it) counts whole, which overcounts a filtered
 * row rather than hiding questions a drill would still find.
 */
export function countAt(s: SkillEntry, levels: ReadonlySet<Difficulty>): number {
  if (levels.size === 0 || !s.by_difficulty) return s.count;
  let n = 0;
  for (const level of levels) n += s.by_difficulty[level] ?? 0;
  return n;
}

/** The bank's rows, counting only questions at `levels` (empty: all of them). */
export function buildBank(tree: SkillTree | null, levels: ReadonlySet<Difficulty> = new Set()): Bank {
  const bank: Bank = { topics: new Map(), other: new Map() };
  if (!tree) return bank;
  for (const domains of Object.values(tree)) {
    for (const [domain, skills] of Object.entries(domains)) {
      for (const s of skills) {
        const count = countAt(s, levels);
        if (count <= 0) continue;
        const topic = s.tag.startsWith(DOMAIN_SENTINEL) ? null : canonicalTopic(s.tag, domain);
        if (topic) addTo(bank.topics, topic, s.tag, count);
        else if (GROUP_BY_DOMAIN.has(domain)) addTo(bank.other, domain, s.tag, count);
      }
    }
  }
  return bank;
}

/** Every question the bank's rows show, summed the way the page sums them. */
export function bankTotal(bank: Bank): number {
  let n = 0;
  for (const b of bank.topics.values()) n += b.count;
  for (const b of bank.other.values()) n += b.count;
  return n;
}

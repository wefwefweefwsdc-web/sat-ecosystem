/**
 * Port of frontend/src/components/features/student/studyPlan/domainStyles.ts.
 *
 * Badge colours and short names for the eight SAT content domains, keyed by the exact
 * `QuestionDomain` enum values the API returns.
 *
 * The page used to key three of these on shortened names (`geometry`, `problem_solving`,
 * `standard_english`), so those badges silently rendered grey. Keep the keys identical to
 * backend/app/models/enums.py.
 */
export const DOMAIN_COLORS: Record<string, string> = {
  algebra: 'bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300',
  advanced_math: 'bg-purple-100 text-purple-700 dark:bg-purple-900/40 dark:text-purple-300',
  geometry_trigonometry:
    'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300',
  problem_solving_data_analysis:
    'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300',
  craft_and_structure: 'bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300',
  information_and_ideas: 'bg-cyan-100 text-cyan-700 dark:bg-cyan-900/40 dark:text-cyan-300',
  standard_english_conventions: 'bg-lime-100 text-lime-700 dark:bg-lime-900/40 dark:text-lime-300',
  expression_of_ideas: 'bg-orange-100 text-orange-700 dark:bg-orange-900/40 dark:text-orange-300',
};

export const DOMAIN_LABELS: Record<string, string> = {
  algebra: 'Algebra',
  advanced_math: 'Advanced Math',
  geometry_trigonometry: 'Geometry & Trig',
  problem_solving_data_analysis: 'Problem Solving & Data',
  craft_and_structure: 'Craft & Structure',
  information_and_ideas: 'Information & Ideas',
  standard_english_conventions: 'Standard English',
  expression_of_ideas: 'Expression of Ideas',
};

/** Normalise whatever the model wrote into an enum key, e.g. "Advanced Math". */
export function domainKey(domain: string): string {
  return domain
    .toLowerCase()
    .trim()
    .replace(/[\s-]+/g, '_');
}

export function domainBadgeClass(domain: string): string {
  return DOMAIN_COLORS[domainKey(domain)] ?? 'bg-muted text-muted-foreground';
}

export function domainLabel(domain: string): string {
  const key = domainKey(domain);
  return DOMAIN_LABELS[key] ?? domain.replace(/_/g, ' ');
}

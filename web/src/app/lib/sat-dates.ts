/**
 * Every announced College Board digital SAT administration, ascending, as YYYY-MM-DD.
 * Replaces the two divergent copies that used to live in study-plan-page.ts and
 * dashboard-widgets.ts, both of which had aged into the past — the study-plan dropdown
 * was offering nothing but dates that had already happened.
 *
 * Source: https://satsuite.collegeboard.org/sat/dates-deadlines
 * The 2027-28 dates are published by College Board as *anticipated*, not confirmed. They are
 * carried here so the dropdown never empties; re-check them once the real calendar lands.
 *
 * INVARIANT: every entry is a SATURDAY. The SAT is never administered on another day, and the
 * old dashboard list carried '2026-03-08', a Sunday, which is how we know nobody checked.
 * The old study-plan list carried '2025-11-01' when the real November 2025 date was the 8th.
 *
 * Past administrations are deliberately NOT kept. Both consumers filter to the future anyway,
 * and a list of dead entries is exactly what produced the bug.
 */
export const SAT_ADMINISTRATIONS: readonly string[] = [
  '2026-10-03',
  '2026-11-07',
  '2026-12-05',
  '2027-03-06',
  '2027-05-01',
  '2027-06-05',
  // Anticipated — 2027-28.
  '2027-08-28',
  '2027-09-18',
  '2027-10-02',
  '2027-11-06',
  '2027-12-04',
  '2028-03-04',
  '2028-05-06',
  '2028-06-03',
];

/** Midnight UTC, so the comparison never depends on the viewer's timezone. */
export function satDateValue(date: string): number {
  return Date.parse(date + 'T00:00:00Z');
}

export function upcomingSatDates(now: number = Date.now()): string[] {
  return SAT_ADMINISTRATIONS.filter((d) => satDateValue(d) > now);
}

export function nextSatDate(now: number = Date.now()): string | null {
  return upcomingSatDates(now)[0] ?? null;
}

/** "Oct 3, 2026" — pinned to UTC so it never renders the previous day in the Americas. */
export function satDateLabel(date: string, month: 'short' | 'long' = 'short'): string {
  return new Date(satDateValue(date)).toLocaleDateString('en-US', {
    month,
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/** The study-plan dropdown: every future administration, then "Custom date". */
export function satDateOptions(now: number = Date.now()): { label: string; value: string }[] {
  return [
    ...upcomingSatDates(now).map((value) => ({ label: satDateLabel(value), value })),
    { label: 'Custom date', value: 'custom' },
  ];
}

/** The last date we know about. Past it, the dropdown degrades to "Custom date" only. */
export const satDatesExhaustedAt = SAT_ADMINISTRATIONS[SAT_ADMINISTRATIONS.length - 1];

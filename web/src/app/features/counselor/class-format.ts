/** The three formatters ClassDetailPage.tsx declared at module scope, shared by both tabs. */

/** Uzbek short duration: `45d`, `2s`, `2s 15d`. */
export function fmtTime(minutes: number): string {
  if (minutes < 60) return `${minutes}d`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m > 0 ? `${h}s ${m}d` : `${h}s`;
}

/** Bugun / Kecha / N kun oldin, falling back to an uz-UZ date past a month. */
export function fmtDate(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  const diff = Math.floor((Date.now() - d.getTime()) / 86400000);
  if (diff === 0) return 'Bugun';
  if (diff === 1) return 'Kecha';
  if (diff < 30) return `${diff} kun oldin`;
  return d.toLocaleDateString('uz-UZ');
}

export function productivityColor(score: number): string {
  return score >= 70 ? 'bg-emerald-500' : score >= 40 ? 'bg-amber-500' : 'bg-red-500';
}

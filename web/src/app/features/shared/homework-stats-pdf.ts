import { renderRichHtml } from '@ui';
import type { HomeworkQuestionStat, HomeworkStatsPassage, HomeworkStatsResponse } from '@core/homework';
import { NAVY, esc, openPrintWindow, reportHeader } from '../admin/print-pdf';

/**
 * The homework-stats export: the questions a teacher picked out of one homework's stats —
 * by topic, by type, by how badly they went — printed one card each, as the pupils saw
 * them, with the counts beside every option. Same popup-prints-itself writer as the admin
 * reports, so a blocked popup is reported the same way.
 */

export const DOMAIN_LABELS: Record<string, string> = {
  craft_and_structure: 'Craft & Structure',
  information_and_ideas: 'Information & Ideas',
  standard_english_conventions: 'Standard English Conventions',
  expression_of_ideas: 'Expression of Ideas',
  algebra: 'Algebra',
  advanced_math: 'Advanced Math',
  problem_solving_and_data_analysis: 'Problem Solving & Data Analysis',
  geometry_and_trigonometry: 'Geometry & Trigonometry',
};

/** The domain key a question files under; '' for an untagged one. */
export function domainKey(q: HomeworkQuestionStat): string {
  return q.domain ?? '';
}

export function domainLabel(key: string): string {
  return key ? (DOMAIN_LABELS[key] ?? key) : 'No domain';
}

export function isGridIn(q: HomeworkQuestionStat): boolean {
  return q.question_type === 'student_produced_response';
}

export type ExportSort = 'most_missed' | 'pool' | 'most_answered';
export type ExportType = 'all' | 'mc' | 'spr';
export type ExportDifficulty = 'all' | 'easy' | 'medium' | 'hard';

export interface HomeworkExportFilter {
  /** Domain keys to keep; empty keeps every domain. */
  domains: ReadonlySet<string>;
  /** Skill tags to keep — a question matches on any one; empty keeps every question. */
  skills: ReadonlySet<string>;
  type: ExportType;
  difficulty: ExportDifficulty;
  /** Keep only questions at or below this % correct; implies answered. */
  maxCorrectPct: number | null;
  answeredOnly: boolean;
  sort: ExportSort;
  /** The first N after sorting; null keeps them all. */
  limit: number | null;
}

export interface HomeworkExportInclude {
  passages: boolean;
  answers: boolean;
  distribution: boolean;
  explanations: boolean;
}

const byPool = (a: HomeworkQuestionStat, b: HomeworkQuestionStat) =>
  (a.pool_position ?? Number.MAX_SAFE_INTEGER) - (b.pool_position ?? Number.MAX_SAFE_INTEGER) ||
  a.question_id - b.question_id;

/** Most missed first: lowest % correct, then most wrong, unanswered last. */
const byMissed = (a: HomeworkQuestionStat, b: HomeworkQuestionStat) => {
  if ((a.correct_pct === null) !== (b.correct_pct === null)) return a.correct_pct === null ? 1 : -1;
  return (
    (a.correct_pct ?? 0) - (b.correct_pct ?? 0) ||
    b.wrong + b.blank - (a.wrong + a.blank) ||
    byPool(a, b)
  );
};

const byAnswered = (a: HomeworkQuestionStat, b: HomeworkQuestionStat) =>
  b.answered - a.answered || byPool(a, b);

export function filterQuestions(
  questions: readonly HomeworkQuestionStat[],
  f: HomeworkExportFilter,
): HomeworkQuestionStat[] {
  const kept = questions.filter((q) => {
    if (f.domains.size > 0 && !f.domains.has(domainKey(q))) return false;
    if (f.skills.size > 0 && !q.skill_tags.some((t) => f.skills.has(t))) return false;
    if (f.type === 'mc' && isGridIn(q)) return false;
    if (f.type === 'spr' && !isGridIn(q)) return false;
    if (f.difficulty !== 'all' && q.difficulty !== f.difficulty) return false;
    if ((f.answeredOnly || f.maxCorrectPct !== null) && q.answered === 0) return false;
    if (f.maxCorrectPct !== null && (q.correct_pct ?? 0) > f.maxCorrectPct) return false;
    return true;
  });
  kept.sort(f.sort === 'pool' ? byPool : f.sort === 'most_answered' ? byAnswered : byMissed);
  return f.limit !== null && f.limit > 0 ? kept.slice(0, f.limit) : kept;
}

interface PdfOption {
  id: string;
  text: string;
  image_url: string | null;
}

function optionsOf(q: HomeworkQuestionStat): PdfOption[] {
  const out: PdfOption[] = [];
  for (const raw of q.options ?? []) {
    if (!raw || typeof raw !== 'object') continue;
    const o = raw as Record<string, unknown>;
    if (typeof o['id'] !== 'string') continue;
    out.push({
      id: o['id'],
      text: typeof o['text'] === 'string' ? o['text'] : '',
      image_url: typeof o['image_url'] === 'string' ? o['image_url'] : null,
    });
  }
  return out;
}

const share = (n: number, total: number) => (total > 0 ? Math.round((n / total) * 100) : 0);

/** Absolute, because the popup is about:blank; a figure that will not load hides itself. */
function img(src: string, alt: string, maxHeight: number): string {
  let href = src;
  try {
    href = new URL(src, window.location.href).href;
  } catch {
    /* leave it as stored */
  }
  return `<img src="${esc(href)}" alt="${esc(alt)}" style="max-height:${maxHeight}px;max-width:100%;border:1px solid #e5e7eb;border-radius:4px;" onerror="this.style.display='none'">`;
}

function pctColor(pct: number | null): string {
  if (pct === null) return '#6b7280';
  return pct >= 70 ? '#047857' : pct >= 40 ? '#b45309' : '#b91c1c';
}

function questionCard(
  q: HomeworkQuestionStat,
  rank: number,
  passage: HomeworkStatsPassage | null,
  inc: HomeworkExportInclude,
): string {
  const gridIn = isGridIn(q);
  const meta = [
    q.pool_position !== null ? 'Pool #' + q.pool_position : null,
    gridIn ? 'Grid-in' : 'Multiple choice',
    q.domain ? domainLabel(q.domain) : null,
    q.difficulty ? q.difficulty.charAt(0).toUpperCase() + q.difficulty.slice(1) : null,
  ].filter(Boolean) as string[];

  const result =
    q.answered === 0
      ? `<span style="color:#6b7280;">Not answered yet</span>`
      : `<span style="font-weight:700;color:${pctColor(q.correct_pct)};">${q.correct_pct}% correct</span>
         <span style="color:#374151;"> · ${q.correct}/${q.answered} right · ${q.wrong} wrong${q.blank > 0 ? ' · ' + q.blank + ' blank' : ''}</span>`;

  const tags = q.skill_tags.length
    ? `<div class="hw-tags">${q.skill_tags.map((t) => `<span class="hw-tag">${esc(t)}</span>`).join('')}</div>`
    : '';

  const passageHtml =
    inc.passages && passage
      ? `<div class="hw-passage">${passage.title ? `<div class="hw-passage-title">${esc(passage.title)}</div>` : ''}<div class="rich-content">${renderRichHtml(passage.content)}</div></div>`
      : '';

  const stem = `<div class="hw-stem rich-content">${renderRichHtml(q.question_text)}</div>`;
  const figure = q.question_image_url ? `<div style="margin:8px 0;">${img(q.question_image_url, 'Question figure', 260)}</div>` : '';

  let answers = '';
  if (gridIn) {
    if (inc.answers) {
      answers += `<div class="hw-accepted"><b>Accepted answers:</b> ${esc(q.correct_answer.join(', ') || '—')}</div>`;
    }
    if (inc.distribution && q.answered > 0) {
      const rows = q.distribution
        .map((d) => {
          const ok = d.is_correct && inc.answers;
          return `<div class="hw-dist-row"><span class="hw-chip${ok ? ' hw-ok' : ''}">${esc(d.answer)}</span><span class="hw-bar"><span style="width:${share(d.count, q.answered)}%;background:${d.is_correct ? '#10b981' : '#f87171'};"></span></span><span class="hw-cnt">${d.count} · ${share(d.count, q.answered)}%</span></div>`;
        })
        .join('');
      const other = q.other_count > 0 ? `<div class="hw-muted">+ ${q.other_count} other answers</div>` : '';
      answers += `<div class="hw-dist"><div class="hw-label">What pupils answered</div>${rows}${other}</div>`;
    }
  } else {
    const opts = optionsOf(q);
    const known = new Set(opts.map((o) => o.id));
    answers += `<div class="hw-options">${opts
      .map((o) => {
        const correct = q.correct_answer.includes(o.id) || (!!o.text && q.correct_answer.includes(o.text));
        const ok = correct && inc.answers;
        const n = q.distribution.find((d) => d.answer === o.id)?.count ?? 0;
        const count =
          inc.distribution && q.answered > 0
            ? `<span class="hw-cnt">${n} · ${share(n, q.answered)}%${ok ? ' ✓' : ''}</span>`
            : ok
              ? `<span class="hw-cnt" style="color:#047857;font-weight:700;">✓</span>`
              : '';
        return `<div class="hw-opt${ok ? ' hw-ok' : ''}"><span class="hw-chip${ok ? ' hw-ok' : ''}">${esc(o.id)}</span><div class="hw-opt-body">${o.text ? `<div class="rich-content">${renderRichHtml(o.text)}</div>` : ''}${o.image_url ? img(o.image_url, 'Option ' + o.id, 140) : ''}</div>${count}</div>`;
      })
      .join('')}</div>`;
    if (inc.distribution && q.answered > 0) {
      const stray = q.distribution.filter((d) => !known.has(d.answer) && d.count > 0);
      const extra = [
        ...stray.map((d) => `${esc(d.answer)}: ${d.count}`),
        ...(q.blank > 0 ? [`left blank: ${q.blank}`] : []),
      ];
      if (extra.length) answers += `<div class="hw-muted" style="margin-top:4px;">${extra.join(' · ')}</div>`;
    }
  }
  if (inc.distribution && q.wrong_by?.length) {
    const who = q.wrong_by
      .map((w) => `${esc(w.name)} (${w.answer === null ? 'blank' : esc(w.answer)}${w.count > 1 ? ` ×${w.count}` : ''})`)
      .join(', ');
    answers += `<div class="hw-muted" style="margin-top:4px;color:#b91c1c;"><b>Got it wrong:</b> ${who}</div>`;
  }

  const explanation =
    inc.explanations && q.explanation
      ? `<div class="hw-explanation"><div class="hw-label">Explanation</div><div class="rich-content">${renderRichHtml(q.explanation)}</div></div>`
      : '';

  return `
    <div class="hw-card">
      <div class="hw-card-head">
        <div><span class="hw-rank">${rank}</span><span class="hw-meta">${meta.map(esc).join(' · ')}</span></div>
        <div class="hw-result">${result}</div>
      </div>
      ${tags}
      ${passageHtml}
      ${stem}
      ${figure}
      ${answers}
      ${explanation}
    </div>`;
}

/**
 * The opener's stylesheets, so KaTeX and `.rich-content` look the same on paper as on screen.
 * Hrefs made absolute (the popup is about:blank) and any deferred `media` reset, because the
 * build loads its non-critical CSS as `media="print"` and swaps it on load.
 */
function openerStyles(): string {
  return Array.from(document.querySelectorAll<HTMLElement>('link[rel="stylesheet"], style'))
    .map((el) => {
      if (el instanceof HTMLLinkElement) {
        return el.href ? `<link rel="stylesheet" href="${esc(el.href)}">` : '';
      }
      return `<style>${el.textContent ?? ''}</style>`;
    })
    .join('\n');
}

const CSS = `
  @media print { @page { size: A4 portrait; margin: 12mm; } }
  html, body { background: #fff !important; color: #111 !important; }
  .hw-card { border: 1px solid #e5e7eb; border-radius: 8px; padding: 14px 16px; margin-bottom: 14px; break-inside: avoid; page-break-inside: avoid; font-size: 13px; line-height: 1.5; }
  .hw-card-head { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; border-bottom: 1px solid #f3f4f6; padding-bottom: 8px; margin-bottom: 8px; font-size: 12px; }
  .hw-rank { display: inline-block; min-width: 22px; height: 22px; line-height: 22px; text-align: center; border-radius: 4px; background: ${NAVY}; color: #fff; font-weight: 700; font-size: 11px; margin-right: 8px; padding: 0 4px; }
  .hw-meta { color: #4b5563; font-weight: 600; }
  .hw-result { text-align: right; white-space: nowrap; }
  .hw-tags { margin-bottom: 8px; }
  .hw-tag { display: inline-block; font-size: 10px; color: #374151; background: #f3f4f6; border-radius: 999px; padding: 1px 8px; margin: 0 4px 4px 0; }
  .hw-passage { background: #f9fafb; border: 1px solid #e5e7eb; border-radius: 6px; padding: 10px 12px; margin-bottom: 10px; font-size: 12px; }
  .hw-passage-title { font-weight: 700; margin-bottom: 4px; }
  .hw-stem { margin-bottom: 8px; }
  .hw-options { display: flex; flex-direction: column; gap: 6px; }
  .hw-opt { display: flex; align-items: flex-start; gap: 10px; border: 1px solid #e5e7eb; border-radius: 6px; padding: 6px 10px; }
  .hw-opt.hw-ok { border-color: #10b981; background: #ecfdf5; }
  .hw-opt-body { flex: 1; min-width: 0; }
  .hw-chip { display: inline-flex; align-items: center; justify-content: center; min-width: 22px; height: 22px; padding: 0 6px; border-radius: 4px; background: #f3f4f6; font-family: ui-monospace, monospace; font-size: 11px; font-weight: 700; flex-shrink: 0; }
  .hw-chip.hw-ok { background: #10b981; color: #fff; }
  .hw-cnt { flex-shrink: 0; font-size: 11px; color: #4b5563; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .hw-accepted { border: 1px solid #10b981; background: #ecfdf5; border-radius: 6px; padding: 6px 10px; margin-bottom: 8px; }
  .hw-dist { margin-top: 6px; }
  .hw-dist-row { display: flex; align-items: center; gap: 10px; margin-bottom: 4px; font-size: 11px; }
  .hw-bar { flex: 1; height: 8px; background: #f3f4f6; border-radius: 999px; overflow: hidden; max-width: 260px; }
  .hw-bar > span { display: block; height: 100%; border-radius: 999px; }
  .hw-label { font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.5px; color: #6b7280; margin-bottom: 4px; }
  .hw-muted { font-size: 11px; color: #6b7280; }
  .hw-explanation { margin-top: 10px; border-top: 1px dashed #e5e7eb; padding-top: 8px; font-size: 12px; }
  .hw-summary { display: flex; gap: 10px; margin-bottom: 16px; }
  .hw-summary > div { flex: 1; border: 1px solid #e5e7eb; border-radius: 6px; padding: 8px 10px; }
  .hw-summary b { display: block; font-size: 16px; color: ${NAVY}; }
  .hw-summary span { font-size: 10px; color: #6b7280; text-transform: uppercase; letter-spacing: 0.5px; }
  .rich-content img { max-width: 100%; }
  * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
`;

/** Prints `questions` (already filtered and ordered) from `stats`. False when the popup was blocked. */
export function exportHomeworkStatsPdf(
  stats: HomeworkStatsResponse,
  questions: readonly HomeworkQuestionStat[],
  include: HomeworkExportInclude,
  filterNotes: string[],
): boolean {
  const passages = new Map(stats.passages.map((p) => [p.id, p]));
  const pct = (v: number | null) => (v === null ? '—' : v + '%');
  const summary = `
    <div class="hw-summary">
      <div><span>Students</span><b>${stats.students}</b></div>
      <div><span>Attempts</span><b>${stats.attempts}</b></div>
      <div><span>Average</span><b>${pct(stats.avg_pct)}</b></div>
      <div><span>Passed</span><b>${pct(stats.pass_rate)}</b></div>
      <div><span>In this PDF</span><b>${questions.length} / ${stats.pool_size}</b></div>
    </div>`;
  const cards = questions
    .map((q, i) => questionCard(q, i + 1, q.passage_id !== null ? (passages.get(q.passage_id) ?? null) : null, include))
    .join('');
  const title = `${stats.topic_title} — question report`;
  const body =
    reportHeader(title, stats.course_title, filterNotes) +
    summary +
    (cards || `<p style="color:#6b7280;">No questions match these filters.</p>`);
  return openPrintWindow(title, body, CSS, openerStyles());
}

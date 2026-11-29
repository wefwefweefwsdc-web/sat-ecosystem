import { NAVY, esc, openPrintWindow, th } from '../print-pdf';
import type { MockParticipant, MockSessionReport } from '@core/tests';

/**
 * The printed results sheet a school files after its sitting.
 *
 * One popup, always — even for 200 schools. A loop of `openPrintWindow` calls would open the
 * first window and then fire 199 "please allow popups" alerts, because only the first call
 * inside a user gesture is honoured. So every sitting is one page of one document, separated
 * by `page-break-after`, and the browser's print dialog produces a single PDF the admin can
 * split or send whole.
 *
 * Every number on the page comes off the roster row (`mock_session_participants`), never a
 * live join against `test_attempts`. That is the point of denormalising the scores: a pupil
 * who deletes their attempt afterwards cannot change a sheet that has already been signed.
 */

/** A4 portrait, one sitting per sheet, headers repeated when a roster spills over a page. */
const REPORT_CSS = `
      @media print {
        @page { size: A4 portrait; margin: 14mm; }
        .sitting { page-break-after: always; }
        .sitting:last-child { page-break-after: auto; }
        thead { display: table-header-group; }
        tr { page-break-inside: avoid; }
      }
      .sitting + .sitting { margin-top: 48px; padding-top: 24px; border-top: 1px dashed #d1d5db; }
`;

/** Long form, so a sheet filed in September still reads unambiguously in June. */
function longDate(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
}

/**
 * The date the sheet is *about*, which is not the date it was printed.
 *
 * A closed sitting is dated by its close; one still open by the day it was scheduled for;
 * and a sitting that was neither closed nor scheduled falls back to the day it was created.
 */
function sittingDate(report: MockSessionReport): string {
  const s = report.session;
  return longDate(s.closed_at ?? s.scheduled_for ?? s.created_at);
}

function score(value: number | null): string {
  return value === null || value === undefined ? '—' : String(value);
}

/** What the right-hand column says when there is no score to show. */
function outcome(row: MockParticipant): string {
  if (row.total_score !== null && row.total_score !== undefined) return 'Completed';
  switch (row.status) {
    case 'submitted':
      return 'Submitted, not scored';
    case 'started':
      return 'Did not finish';
    case 'no_show':
      return 'Did not sit';
    default:
      return 'Did not start';
  }
}

function td(content: string, align: 'left' | 'center' = 'left', extra = ''): string {
  return `<td style="padding:7px 10px;border-bottom:1px solid #e5e7eb;font-size:12px;text-align:${align};${extra}">${content}</td>`;
}

function statCell(label: string, value: string): string {
  return `
        <div style="flex:1;min-width:92px;border:1px solid #e5e7eb;border-radius:8px;padding:8px 10px;">
          <div style="font-size:9px;letter-spacing:0.6px;text-transform:uppercase;color:#6b7280;font-weight:600;">${esc(label)}</div>
          <div style="font-size:16px;font-weight:700;color:${NAVY};margin-top:2px;">${esc(value)}</div>
        </div>`;
}

/** The banner at the top of one school's sheet: who sat, which test, which code, which day. */
function sittingHeader(report: MockSessionReport): string {
  const s = report.session;
  const completed = `${report.stats.submitted} of ${s.max_participants} pupils completed`;
  return `
      <div style="display:flex;justify-content:space-between;align-items:flex-start;border-bottom:2px solid ${NAVY};padding-bottom:12px;margin-bottom:16px;">
        <div>
          <div style="font-size:9px;letter-spacing:1px;text-transform:uppercase;color:#6b7280;font-weight:600;">SAT Preparation Platform — Mock Sitting Results</div>
          <div style="font-size:21px;font-weight:700;color:${NAVY};margin-top:4px;">${esc(s.title)}</div>
          <div style="font-size:12px;color:#374151;margin-top:3px;">${esc(s.test_title)}</div>
          <div style="font-size:11px;color:#6b7280;margin-top:2px;">${esc(completed)}</div>
        </div>
        <div style="text-align:right;">
          <div style="font-size:9px;letter-spacing:0.6px;text-transform:uppercase;color:#9ca3af;font-weight:600;">Sitting date</div>
          <div style="font-size:13px;font-weight:600;color:#374151;">${esc(sittingDate(report))}</div>
          <div style="font-size:9px;letter-spacing:0.6px;text-transform:uppercase;color:#9ca3af;font-weight:600;margin-top:8px;">Access code</div>
          <div style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:16px;font-weight:700;letter-spacing:2px;color:${NAVY};">${esc(s.code)}</div>
        </div>
      </div>`;
}

function rosterTable(report: MockSessionReport): string {
  if (report.participants.length === 0) {
    return `<div style="padding:24px;text-align:center;font-size:12px;color:#6b7280;border:1px dashed #d1d5db;border-radius:8px;">Nobody joined this sitting.</div>`;
  }
  const rows = report.participants
    .map((row, index) => {
      const name = row.display_name.trim() || 'Unnamed pupil';
      const total =
        row.total_score === null || row.total_score === undefined
          ? '—'
          : `<span style="font-weight:700;color:${NAVY};">${row.total_score}</span>`;
      return `<tr>
            ${td(String(index + 1), 'center', 'color:#9ca3af;width:32px;')}
            ${td(esc(name))}
            ${td(score(row.rw_score), 'center')}
            ${td(score(row.math_score), 'center')}
            ${td(total, 'center')}
            ${td(esc(outcome(row)), 'center', 'color:#6b7280;font-size:11px;')}
          </tr>`;
    })
    .join('');
  return `
      <table style="width:100%;border-collapse:collapse;">
        <thead>
          <tr>
            ${th('#', 'center', '32px')}
            ${th('Student')}
            ${th('Reading & Writing', 'center', '110px')}
            ${th('Math', 'center', '80px')}
            ${th('Total', 'center', '80px')}
            ${th('Result', 'center', '120px')}
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>`;
}

function statsStrip(report: MockSessionReport): string {
  const s = report.stats;
  const average = s.average_total === null ? '—' : String(Math.round(s.average_total));
  return `
      <div style="display:flex;gap:8px;margin-top:14px;flex-wrap:wrap;">
        ${statCell('Sat', String(s.submitted))}
        ${statCell('Did not sit', String(s.joined + s.no_show))}
        ${statCell('Average', average)}
        ${statCell('Highest', score(s.highest_total))}
        ${statCell('Lowest', score(s.lowest_total))}
      </div>`;
}

/** Schools file these, and a filed sheet is signed. */
function signatureLine(): string {
  return `
      <div style="display:flex;gap:40px;margin-top:28px;font-size:11px;color:#6b7280;">
        <div style="flex:1;">Proctor <span style="display:inline-block;border-bottom:1px solid #9ca3af;width:70%;"></span></div>
        <div style="flex:1;">Date <span style="display:inline-block;border-bottom:1px solid #9ca3af;width:70%;"></span></div>
      </div>`;
}

function sittingPage(report: MockSessionReport): string {
  return `
    <section class="sitting">
      ${sittingHeader(report)}
      ${rosterTable(report)}
      ${statsStrip(report)}
      ${signatureLine()}
    </section>`;
}

/**
 * Prints one sheet per sitting in a single popup. Returns false when the popup was blocked
 * (the helper has already said so) or when there is nothing to print.
 *
 * The reports must already be in hand when this is called: `window.open` only survives inside
 * the user's own click, so fetching first and printing in the subscription loses the gesture
 * and the browser blocks the window.
 */
export function printSittingReports(reports: MockSessionReport[]): boolean {
  if (reports.length === 0) return false;
  const first = reports[0]!;
  const title =
    reports.length === 1
      ? `${first.session.title} — results`
      : `${first.session.test_title} — ${reports.length} sittings`;
  return openPrintWindow(title, reports.map(sittingPage).join(''), REPORT_CSS);
}

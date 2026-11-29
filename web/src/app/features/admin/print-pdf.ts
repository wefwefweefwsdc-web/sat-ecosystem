/**
 * The back office's PDF writer, which is the browser's own print dialog.
 *
 * There is no server-side PDF anywhere in this product and no pdf-lib in the bundle: every
 * report is an HTML page opened in a popup that prints itself. This module is that popup,
 * lifted out of the groups report so the counselors report is the same document with a
 * different table in it — same paper size, same navy header, same behaviour when popups are
 * blocked.
 *
 * Callers build the body as an HTML string. Put user-supplied text through `esc` on the way
 * in: a course named `A < B` is not markup, and the report should not treat it as any.
 */

/** The header navy. Hard-coded rather than read from a token: print has no CSS variables. */
export const NAVY = '#1e3a5f';

/** `&` first, or the entities this produces would be escaped again. */
export function esc(value: string | null | undefined): string {
  return (value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** The banner every report opens with: what it is on the left, when it was made on the right. */
export function reportHeader(title: string, subtitle: string, notes: string[] = []): string {
  const printed = new Date().toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
  const extra = notes
    .map((n) => `<div style="margin-top:6px;font-size:10px;color:#9ca3af;">${esc(n)}</div>`)
    .join('');
  return `
      <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:20px;border-bottom:2px solid ${NAVY};padding-bottom:14px;">
        <div>
          <div style="font-size:10px;letter-spacing:1px;text-transform:uppercase;color:#6b7280;font-weight:600;">SAT Preparation Platform</div>
          <div style="font-size:20px;font-weight:700;color:${NAVY};margin-top:4px;">${esc(title)}</div>
          <div style="font-size:12px;color:#6b7280;margin-top:2px;">${esc(subtitle)}</div>
        </div>
        <div style="text-align:right;">
          <div style="font-size:10px;color:#9ca3af;">Generated</div>
          <div style="font-size:12px;font-weight:600;color:#374151;">${printed}</div>
          ${extra}
        </div>
      </div>`;
}

/** One `<th>` of the navy header row. `width` is optional, as a CSS length. */
export function th(label: string, align: 'left' | 'center' = 'left', width?: string): string {
  const w = width ? `width:${width};` : '';
  return `<th style="padding:8px 10px;background:${NAVY};color:#fff;font-size:11px;font-weight:600;text-align:${align};${w}">${esc(label)}</th>`;
}

/**
 * Opens the report in a popup and asks it to print itself.
 *
 * `document.write` rather than a Blob URL, because the popup has to be same-origin for
 * `window.print()` to reach it, and an `about:blank` window written into is. Returns false
 * when the popup was blocked, having already told the user.
 *
 * `extraCss` is appended after the block below, so a report that wants portrait paper or
 * page breaks restates `@page` and wins on source order. Omit it and nothing changes: every
 * existing caller gets the same landscape sheet it got before.
 *
 * `headHtml` goes in before that block — the app's own stylesheets, say, for a report that
 * renders math — so the block and `extraCss` still win over it on source order.
 */
export function openPrintWindow(title: string, bodyHtml: string, extraCss = '', headHtml = ''): boolean {
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8">
    <title>${esc(title)}</title>
    ${headHtml}
    <style>
      * { box-sizing: border-box; margin: 0; padding: 0; }
      body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; background: #fff; color: #111; }
      @media print { @page { size: A4 landscape; margin: 12mm; } }
      ${extraCss}
    </style>
    </head><body>
    <div style="padding:24px 32px;">${bodyHtml}</div>
    <script>window.onload = function(){ window.focus(); window.print(); };<\/script>
    </body></html>`;

  const win = window.open('', '_blank', 'width=1100,height=750');
  if (!win) {
    alert('Please allow popups to download the PDF.');
    return false;
  }
  win.document.write(html);
  win.document.close();
  return true;
}

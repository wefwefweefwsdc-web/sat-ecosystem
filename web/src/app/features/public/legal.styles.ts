/**
 * The two legal pages in React were written with inline `style` objects and no Tailwind at
 * all — deliberately, so they render identically however the app theme moves. Those exact
 * values live here once instead of twice, as real CSS.
 */
export const LEGAL_STYLES = `
  :host {
    display: block;
    max-width: 680px;
    margin: 0 auto;
    padding: 48px 24px 80px;
    font-family: system-ui, -apple-system, sans-serif;
    color: #1e293b;
    line-height: 1.7;
  }
  .masthead { margin-bottom: 40px; }
  .eyebrow {
    font-size: 12px;
    font-weight: 700;
    letter-spacing: 0.1em;
    text-transform: uppercase;
    color: #2563eb;
    margin-bottom: 10px;
  }
  h1 {
    font-size: 32px;
    font-weight: 800;
    color: #0f172a;
    margin: 0;
    line-height: 1.2;
  }
  .dateline {
    color: #64748b;
    margin-top: 10px;
    font-size: 14px;
  }
  section { margin-top: 36px; }
  section h2 {
    font-size: 16px;
    font-weight: 700;
    color: #0f172a;
    margin-bottom: 12px;
    padding-bottom: 8px;
    border-bottom: 1px solid #e2e8f0;
  }
  section > div { font-size: 15px; color: #334155; }
  a { color: #2563eb; }
  .contact-card {
    background: #f1f5f9;
    border-radius: 12px;
    padding: 16px 20px;
    margin-top: 8px;
  }
`;

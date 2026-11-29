/**
 * Port of send_score_report_html_email in backend/app/services/email_service.py.
 *
 * Email HTML is not web HTML: no external stylesheet survives the trip through Gmail or
 * Outlook, so every rule is an inline style attribute and the layout is built from tables.
 * That is why this file looks like 2005 — it is the only thing mail clients agree on.
 */
import { sendEmail } from "./email";
import { pyRound } from "./scoring";

/** Shared with the parent's results page (modules/attempts/shared.ts) so both name a
 *  domain the same way. The College Board's own wording; not translated. */
export const DOMAIN_LABELS: Record<string, string> = {
  craft_and_structure: "Craft & Structure",
  information_and_ideas: "Information & Ideas",
  standard_english_conventions: "Standard English Conventions",
  expression_of_ideas: "Expression of Ideas",
  algebra: "Algebra",
  advanced_math: "Advanced Math",
  problem_solving_data_analysis: "Problem Solving & Data Analysis",
  geometry_trigonometry: "Geometry & Trigonometry",
};

export const RW_DOMAINS = new Set([
  "craft_and_structure",
  "information_and_ideas",
  "standard_english_conventions",
  "expression_of_ideas",
]);
export const MATH_DOMAINS = new Set(["algebra", "advanced_math", "problem_solving_data_analysis", "geometry_trigonometry"]);

export interface DomainRow {
  domain?: string;
  correct?: number;
  total?: number;
}

function perfBadge(pct: number): string {
  const pill = "padding:2px 10px;border-radius:20px;font-size:12px;font-weight:600;";
  if (pct >= 80) return `<span style="background:#dcfce7;color:#166534;${pill}">Strong</span>`;
  if (pct >= 60) return `<span style="background:#fef9c3;color:#854d0e;${pill}">Good</span>`;
  return `<span style="background:#fee2e2;color:#991b1b;${pill}">Needs Work</span>`;
}

/** Title-case a bare domain key when it is missing from the label table. */
export function fallbackLabel(key: string): string {
  return key
    .split("_")
    .map((word) => (word ? word[0]!.toUpperCase() + word.slice(1).toLowerCase() : word))
    .join(" ");
}

function domainRows(domains: DomainRow[], keys: Set<string>): string {
  let rows = "";
  for (const d of domains) {
    const key = d.domain ?? "";
    if (!keys.has(key)) continue;
    const label = DOMAIN_LABELS[key] ?? fallbackLabel(key);
    const correct = d.correct ?? 0;
    const total = d.total ?? 0;
    const pct = total ? pyRound((correct / total) * 100) : 0;
    rows += `
        <tr>
          <td style="padding:10px 12px;font-size:14px;color:#1e293b;">${label}</td>
          <td style="padding:10px 12px;text-align:center;font-size:14px;font-weight:600;color:#1e293b;">${correct}/${total}</td>
          <td style="padding:10px 12px;min-width:120px;">
            <div style="background:#e2e8f0;border-radius:4px;height:8px;overflow:hidden;">
              <div style="background:#4f46e5;width:${pct}%;height:8px;border-radius:4px;"></div>
            </div>
            <span style="font-size:12px;color:#64748b;">${pct}%</span>
          </td>
          <td style="padding:10px 12px;">${perfBadge(pct)}</td>
        </tr>`;
  }
  return rows;
}

function breakdownTable(rows: string, title: string, color: string): string {
  if (!rows) return "";
  const th = "padding:10px 12px;font-size:12px;color:#64748b;font-weight:600;";
  return `
        <h3 style="color:${color};font-size:15px;margin:24px 0 8px;">${title}</h3>
        <table width="100%" cellpadding="0" cellspacing="0"
               style="border-collapse:collapse;border-radius:12px;overflow:hidden;">
          <thead>
            <tr style="background:#f1f5f9;">
              <th style="text-align:left;${th}">DOMAIN</th>
              <th style="text-align:center;${th}">SCORE</th>
              <th style="${th}">PROGRESS</th>
              <th style="${th}">LEVEL</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>`;
}

/** One of the two coloured section cards; `extra` adds the margin the standalone variant needs. */
function sectionCard(label: string, value: string, bg: string, labelColor: string, valueColor: string, subColor: string, extra = ""): string {
  return `<div style="background:${bg};border-radius:16px;padding:20px;text-align:center;${extra}">
                <div style="font-size:13px;color:${labelColor};font-weight:600;margin-bottom:4px;">${label}</div>
                <div style="font-size:42px;font-weight:800;color:${valueColor};">${value}</div>
                <div style="font-size:12px;color:${subColor};">out of 800</div>
              </div>`;
}

export interface ScoreReportInput {
  to: string;
  student_name: string;
  test_title: string;
  completed_at: string;
  total_score: number | null;
  rw_score: number | null;
  math_score: number | null;
  percentile: number | null;
  domain_breakdown: DomainRow[];
}

export async function sendScoreReportHtmlEmail(input: ScoreReportInput): Promise<void> {
  // Python's truthiness, not a null check: a 0 total renders as "N/A" and a 0 percentile is
  // simply omitted, which is what the original does.
  const scoreStr = input.total_score ? String(input.total_score) : "N/A";
  const rwStr = input.rw_score ? String(input.rw_score) : "—";
  const mathStr = input.math_score ? String(input.math_score) : "—";
  const pctStr = input.percentile ? `Top ${100 - pyRound(input.percentile)}%` : "";

  const rwRows = domainRows(input.domain_breakdown, RW_DOMAINS);
  const mathRows = domainRows(input.domain_breakdown, MATH_DOMAINS);
  const hasRw = input.domain_breakdown.some((d) => RW_DOMAINS.has(d.domain ?? ""));
  const hasMath = input.domain_breakdown.some((d) => MATH_DOMAINS.has(d.domain ?? ""));

  const rw = (extra = "") => sectionCard("READING & WRITING", rwStr, "#ede9fe", "#7c3aed", "#4f46e5", "#8b5cf6", extra);
  const math = (extra = "") => sectionCard("MATH", mathStr, "#fef3c7", "#d97706", "#f59e0b", "#d97706", extra);

  let sections = "";
  if (hasRw && hasMath) {
    sections = `
        <table width="100%" cellpadding="0" cellspacing="12" style="margin:24px 0;">
          <tr>
            <td width="50%">
              ${rw()}
            </td>
            <td width="50%">
              ${math()}
            </td>
          </tr>
        </table>`;
  } else if (hasRw) {
    sections = `\n        ${rw("margin:24px 0;")}`;
  } else if (hasMath) {
    sections = `\n        ${math("margin:24px 0;")}`;
  }

  const html = `<!DOCTYPE html>
<html>
<body style="margin:0;padding:0;background:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;">
<div style="max-width:600px;margin:32px auto;background:white;border-radius:20px;overflow:hidden;box-shadow:0 4px 24px rgba(0,0,0,0.08);">

  <!-- Header -->
  <div style="background:linear-gradient(135deg,#4f46e5,#7c3aed);padding:32px;text-align:center;">
    <div style="font-size:22px;font-weight:800;color:white;letter-spacing:-0.5px;">SAT Ecosystem</div>
    <div style="font-size:13px;color:#c4b5fd;margin-top:4px;">Score Report</div>
  </div>

  <!-- Body -->
  <div style="padding:32px;">
    <p style="margin:0 0 4px;font-size:18px;font-weight:700;color:#1e293b;">Hi, ${input.student_name}!</p>
    <p style="margin:0;font-size:14px;color:#64748b;">${input.test_title} &nbsp;·&nbsp; ${input.completed_at}</p>

    <!-- Total Score -->
    <div style="background:linear-gradient(135deg,#eef2ff,#f5f3ff);border-radius:20px;padding:28px;text-align:center;margin:24px 0;border:1px solid #e0e7ff;">
      <div style="font-size:13px;font-weight:600;color:#6366f1;letter-spacing:1px;text-transform:uppercase;margin-bottom:8px;">Total Score</div>
      <div style="font-size:72px;font-weight:900;color:#4f46e5;line-height:1;">${scoreStr}</div>
      <div style="font-size:14px;color:#8b5cf6;margin-top:4px;">out of 1600${pctStr ? `&nbsp;·&nbsp;${pctStr}` : ""}</div>
    </div>

    ${sections}
    ${breakdownTable(rwRows, "Reading & Writing Breakdown", "#4f46e5")}
    ${breakdownTable(mathRows, "Math Breakdown", "#d97706")}

    <div style="margin-top:32px;padding-top:24px;border-top:1px solid #f1f5f9;text-align:center;">
      <p style="font-size:13px;color:#94a3b8;margin:0;">Keep practicing — you're getting better every day! 💪</p>
      <p style="font-size:12px;color:#cbd5e1;margin:8px 0 0;">SAT Ecosystem</p>
    </div>
  </div>
</div>
</body>
</html>`;

  await sendEmail(input.to, `Your SAT Score Report — ${scoreStr}/1600`, html);
}

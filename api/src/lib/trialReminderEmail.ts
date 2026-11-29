/**
 * The reminder a pupil gets when the free week a mock earned them is still sitting unactivated.
 *
 * Email HTML is not web HTML (see scoreReportEmail.ts): every rule is an inline style, the layout
 * is tables, and the button is a coloured table cell around a link, because that is the only
 * button Outlook paints. The palette is the site's own - the navy of the dashboard hero and the
 * emerald of the results page's free-week banner - so the email looks like the place it sends
 * the pupil to.
 *
 * In Uzbek, like every other word the platform says to a pupil about this code. Apostrophes are
 * the plain ASCII one the rest of the codebase writes o' and g' with.
 *
 * Pure: it renders, it does not send. The preview route and the tests read exactly what a pupil
 * would receive.
 */

/** Tashkent has been UTC+5 all year round since 1991; there is no daylight saving to follow. */
const TASHKENT_OFFSET_MS = 5 * 60 * 60 * 1000;

const MONTHS_UZ = [
  "yanvar", "fevral", "mart", "aprel", "may", "iyun",
  "iyul", "avgust", "sentabr", "oktabr", "noyabr", "dekabr",
];

const NAVY = "#00356B";
const NAVY_LIGHT = "#0B4A8F";
const EMERALD = "#059669";
const INK = "#0f172a";
const MUTED = "#475569";
const FAINT = "#94a3b8";

/** What a week of Standard opens, in the landing page's own words (STANDARD_FEATURES there). */
const PERKS = [
  "Barcha mock testlar — haqiqiy imtihon formatida",
  "Barcha video kurslar",
  "AI o'qish rejasi",
  "Natijalar tahlili va grafiklar",
  "Lug'at bo'limi",
];

export interface TrialReminderInput {
  /** The pupil's name as the account holds it; may be empty. */
  full_name: string | null;
  email: string;
  code: string;
  /** Days of access the code grants once activated. */
  days: number;
  /** The claim deadline the code now carries, or null if it has none. */
  claim_until: string | null;
  /** True when the code had already lapsed and this send reopened it. */
  reopened: boolean;
  /** Where the button goes: the pupil's own result page, which carries the Activate button. */
  cta_url: string;
  /** The site's own address, for the footer. */
  site_url: string;
  /** The pupil's own unsubscribe page (lib/unsubscribe.ts), linked from the footer. */
  unsubscribe_url: string;
}

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

/** Every value interpolated into the HTML passes through here; a name is typed by the pupil. */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** The first word of the name, or null - "Assalomu alaykum, Aziz!" rather than the full passport line. */
export function firstName(fullName: string | null): string | null {
  const word = (fullName ?? "").trim().split(/\s+/)[0] ?? "";
  // A subject line is one line: a name with a control character in it must not be able to add
  // a header or break the line.
  const clean = word.replace(/[\u0000-\u001f\u007f]/g, "");
  return clean ? clean.slice(0, 40) : null;
}

function tashkentParts(at: Date): { y: number; m: number; d: number } {
  const local = new Date(at.getTime() + TASHKENT_OFFSET_MS);
  return { y: local.getUTCFullYear(), m: local.getUTCMonth(), d: local.getUTCDate() };
}

/**
 * The last second of the Tashkent day `at` falls on. A deadline printed as a bare date is read
 * as "by the end of that day", so the code's own deadline is made to mean exactly that.
 */
export function endOfTashkentDay(at: Date): Date {
  const { y, m, d } = tashkentParts(at);
  return new Date(Date.UTC(y, m, d, 23, 59, 59) - TASHKENT_OFFSET_MS);
}

/** "14-oktabr", with the year only when it is not the year the email is sent in. */
export function uzbekDate(iso: string, now: Date = new Date()): string {
  const at = new Date(iso);
  const { y, m, d } = tashkentParts(at);
  const day = `${d}-${MONTHS_UZ[m]}`;
  return y === tashkentParts(now).y ? day : `${day}, ${y}-yil`;
}

export function renderTrialReminderEmail(input: TrialReminderInput, now: Date = new Date()): RenderedEmail {
  const name = firstName(input.full_name);
  const deadline = input.claim_until ? uzbekDate(input.claim_until, now) : null;
  const days = input.days;

  const subject = name
    ? `${name}, ${days} kunlik bepul Standard sizni kutmoqda 🎁`
    : `${days} kunlik bepul Standard sizni kutmoqda 🎁`;

  const preheader = deadline
    ? `Promo kodingiz: ${input.code}. ${deadline}gacha faollashtiring — to'lov kerak emas.`
    : `Promo kodingiz: ${input.code}. Faollashtiring — to'lov kerak emas.`;

  const greeting = name ? `Assalomu alaykum, ${escapeHtml(name)}!` : "Assalomu alaykum!";
  // "13-oktabrgacha" must not break at its hyphen on a narrow screen.
  const until = deadline ? `<span style="white-space:nowrap;">${deadline}gacha</span>` : null;

  const urgency = input.reopened
    ? `Kodingizning muddati tugagan edi, shuning uchun biz uni siz uchun qayta ochdik.${
        until ? ` Endi uni <strong style="color:${INK};">${until}</strong> faollashtirishingiz mumkin.` : ""
      }`
    : until
      ? `Uni <strong style="color:${INK};">${until}</strong> faollashtirishingiz mumkin.`
      : "Uni istalgan vaqtda faollashtirishingiz mumkin.";

  const code = escapeHtml(input.code);
  const cta = escapeHtml(input.cta_url);
  const site = escapeHtml(input.site_url);
  const siteLabel = escapeHtml(input.site_url.replace(/^https?:\/\//, "").replace(/\/+$/, ""));
  const unsubscribe = escapeHtml(input.unsubscribe_url);
  const email = escapeHtml(input.email);

  const step = (n: number, body: string) => `
              <tr>
                <td width="36" valign="top" style="padding:0 0 14px;">
                  <div style="width:26px;height:26px;line-height:26px;border-radius:13px;background:${NAVY};color:#ffffff;font-size:13px;font-weight:700;text-align:center;">${n}</div>
                </td>
                <td valign="top" style="padding:3px 0 14px;font-size:15px;line-height:22px;color:${INK};">${body}</td>
              </tr>`;

  const perk = (text: string) => `
              <tr>
                <td width="26" valign="top" style="padding:0 0 8px;font-size:15px;line-height:22px;color:${EMERALD};font-weight:700;">&#10003;</td>
                <td valign="top" style="padding:0 0 8px;font-size:15px;line-height:22px;color:${INK};">${escapeHtml(text)}</td>
              </tr>`;

  const html = `<!DOCTYPE html>
<html lang="uz">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${escapeHtml(subject)}</title>
</head>
<body style="margin:0;padding:0;background:#eef2f7;-webkit-text-size-adjust:100%;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;mso-hide:all;">${escapeHtml(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#eef2f7;">
  <tr>
    <td align="center" style="padding:28px 12px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;background:#ffffff;border-radius:18px;overflow:hidden;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;">

        <!-- Header -->
        <tr>
          <td align="center" bgcolor="${NAVY}" style="background:${NAVY};background-image:linear-gradient(135deg,${NAVY_LIGHT},${NAVY});padding:30px 28px 26px;">
            <div style="font-size:22px;font-weight:800;color:#ffffff;letter-spacing:-0.3px;">SAT Ecosystem</div>
            <div style="font-size:13px;color:#bfd3ec;margin-top:6px;">Mock imtihon uchun sovg'a</div>
          </td>
        </tr>

        <!-- Gift -->
        <tr>
          <td style="padding:30px 32px 6px;">
            <div style="font-size:19px;font-weight:700;color:${INK};margin:0 0 12px;">${greeting}</div>
            <div style="font-size:15px;line-height:24px;color:${MUTED};">
              Mock imtihonni topshirganingiz uchun sizga <strong style="color:${INK};">${days} kunlik bepul Standard</strong>
              obuna sovg'a qilingan. Lekin u hali faollashtirilmagan — sovg'angiz sizni kutmoqda. ${urgency}
            </div>
          </td>
        </tr>

        <!-- Code -->
        <tr>
          <td style="padding:22px 32px 4px;">
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#ecfdf5;border:2px dashed #6ee7b7;border-radius:14px;">
              <tr>
                <td align="center" style="padding:20px 16px;">
                  <div style="font-size:11px;font-weight:700;letter-spacing:1.5px;color:${EMERALD};text-transform:uppercase;">Sizning promo kodingiz</div>
                  <div style="font-family:'SFMono-Regular',Menlo,Consolas,'Courier New',monospace;font-size:22px;font-weight:800;letter-spacing:2px;white-space:nowrap;color:#064e3b;margin-top:8px;">${code}</div>
                  ${until ? `<div style="font-size:13px;color:#047857;margin-top:8px;">${until} amal qiladi</div>` : ""}
                </td>
              </tr>
            </table>
          </td>
        </tr>

        <!-- Button -->
        <tr>
          <td align="center" style="padding:24px 32px 8px;">
            <table role="presentation" cellpadding="0" cellspacing="0" border="0">
              <tr>
                <td align="center" bgcolor="${EMERALD}" style="border-radius:12px;background:${EMERALD};">
                  <a href="${cta}" target="_blank" style="display:inline-block;padding:15px 34px;font-size:16px;font-weight:700;color:#ffffff;text-decoration:none;border-radius:12px;">Bepul haftani faollashtirish &rarr;</a>
                </td>
              </tr>
            </table>
            <div style="font-size:12px;color:${FAINT};margin-top:10px;">To'lov ham, karta ham kerak emas.</div>
          </td>
        </tr>

        <!-- How -->
        <tr>
          <td style="padding:26px 32px 4px;">
            <div style="font-size:16px;font-weight:700;color:${INK};margin:0 0 14px;">Qanday faollashtiriladi? (1 daqiqa)</div>
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${step(
              1,
              `Yuqoridagi tugmani bosing va akkauntingizga kiring (<span style="color:${NAVY_LIGHT};">${email}</span>).`,
            )}${step(2, `Mock natijangiz sahifasida <strong>«Activate»</strong> tugmasini bosing.`)}${step(
              3,
              `Tayyor! ${days} kun davomida Standard'ning barcha imkoniyatlari siz uchun ochiq.`,
            )}
            </table>
            <div style="font-size:13px;line-height:20px;color:${MUTED};background:#f8fafc;border-radius:10px;padding:12px 14px;">
              Tugma ishlamasa: <a href="${site}" style="color:${NAVY_LIGHT};">${siteLabel}</a> saytiga kiring va mock natijangiz sahifasini oching — kodingiz o'sha yerda.
            </div>
          </td>
        </tr>

        <!-- Perks -->
        <tr>
          <td style="padding:26px 32px 6px;">
            <div style="font-size:16px;font-weight:700;color:${INK};margin:0 0 12px;">${days} kun ichida sizga ochiladi:</div>
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${PERKS.map(perk).join("")}
            </table>
          </td>
        </tr>

        <!-- Small print -->
        <tr>
          <td style="padding:18px 32px 30px;">
            <div style="font-size:13px;line-height:20px;color:${MUTED};border-top:1px solid #e2e8f0;padding-top:18px;">
              ${days} kun kodni faollashtirgan paytingizdan boshlab hisoblanadi. Kod faqat sizning akkauntingizda ishlaydi.
            </div>
          </td>
        </tr>
      </table>

      <!-- Footer -->
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;">
        <tr>
          <td align="center" style="padding:18px 20px 6px;font-size:12px;line-height:18px;color:${FAINT};">
            Bu xat sizga SAT Ecosystem'da mock imtihon topshirganingiz uchun yuborildi.<br>
            Bu eslatma faqat bir marta yuboriladi. &middot; <a href="${site}" style="color:${FAINT};">${siteLabel}</a>
            <br><a href="${unsubscribe}" style="color:${FAINT};">Obunadan chiqish</a> &mdash; bunday xatlar boshqa kelmaydi.
          </td>
        </tr>
      </table>
    </td>
  </tr>
</table>
</body>
</html>`;

  const lines = [
    name ? `Assalomu alaykum, ${name}!` : "Assalomu alaykum!",
    "",
    `Mock imtihonni topshirganingiz uchun sizga ${days} kunlik bepul Standard obuna sovg'a qilingan, lekin u hali faollashtirilmagan.`,
    input.reopened ? "Kodingizning muddati tugagan edi, shuning uchun biz uni siz uchun qayta ochdik." : "",
    "",
    `Sizning promo kodingiz: ${input.code}`,
    deadline ? `${deadline}gacha amal qiladi.` : "",
    "",
    `Faollashtirish: ${input.cta_url}`,
    "",
    "Qanday faollashtiriladi:",
    `1. Havolani oching va akkauntingizga kiring (${input.email}).`,
    "2. Mock natijangiz sahifasida «Activate» tugmasini bosing.",
    `3. Tayyor! ${days} kun davomida Standard'ning barcha imkoniyatlari siz uchun ochiq.`,
    "",
    `${days} kun ichida sizga ochiladi:`,
    ...PERKS.map((p) => `- ${p}`),
    "",
    `To'lov ham, karta ham kerak emas. ${days} kun kodni faollashtirgan paytingizdan boshlab hisoblanadi.`,
    "",
    `SAT Ecosystem — ${input.site_url}`,
    "Bu eslatma faqat bir marta yuboriladi.",
    `Obunadan chiqish: ${input.unsubscribe_url}`,
  ];
  // Collapse the blank lines a missing optional sentence leaves behind.
  const text = lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();

  return { subject, html, text };
}

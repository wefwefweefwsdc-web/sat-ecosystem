/**
 * The discount email (Begzod: "95% chegirma sizga berildi"): Standard at Rule 2's percent off,
 * and - when the pupil still has it coming - the 24-hour entry trial that opens every video first.
 *
 * Built like trialReminderEmail.ts, which explains the table layout and inline styles: same
 * palette, same header, same footer. In Uzbek, with the plain ASCII apostrophe.
 *
 * It names a code only when Rule 2 has a shared one, which already exists and is the same for
 * everybody. A personal code is minted lazily, when the pupil's free access ends
 * (modules/promoCodes/offer.ts), and is shown on their dashboard and pre-filled at checkout; an
 * email that printed one would print a code that does not exist yet.
 *
 * Pure: it renders, it does not send.
 */
import { escapeHtml, firstName, type RenderedEmail } from "./trialReminderEmail";

const NAVY = "#00356B";
const NAVY_LIGHT = "#0B4A8F";
const EMERALD = "#059669";
const INK = "#0f172a";
const MUTED = "#475569";
const FAINT = "#94a3b8";

/** What Standard opens, in the landing page's own words, as the reminder lists them. */
const PERKS = [
  "Barcha video kurslar",
  "Barcha mock testlar — haqiqiy imtihon formatida",
  "AI o'qish rejasi",
  "Natijalar tahlili va grafiklar",
  "Lug'at bo'limi",
];

export interface OfferEmailInput {
  full_name: string | null;
  email: string;
  /** Rule 2's percent. */
  percent: number;
  /** Rule 2's shared code, which the email prints, or null for a personal one it cannot. */
  code: string | null;
  /** Standard's list price and the price at `percent` off, in so'm. */
  price_full_uzs: number;
  price_offer_uzs: number;
  /** Hours of free access the pupil gets on their next visit, or null when they have none coming. */
  free_hours: number | null;
  /** How long the personal code lasts once it appears. */
  offer_days: number;
  /** Where the button goes. */
  cta_url: string;
  site_url: string;
  /** The pupil's own unsubscribe page (lib/unsubscribe.ts), linked from the footer. */
  unsubscribe_url: string;
}

/** 17950 -> "17 950". A no-break space, so the number never wraps across a line. */
export function formatSom(n: number): string {
  return String(Math.trunc(n)).replace(/\B(?=(\d{3})+(?!\d))/g, " ");
}

export function renderOfferEmail(input: OfferEmailInput): RenderedEmail {
  const name = firstName(input.full_name);
  const pct = input.percent;
  const full = `${formatSom(input.price_full_uzs)} so'm`;
  const offer = `${formatSom(input.price_offer_uzs)} so'm`;
  const hours = input.free_hours;
  const code = input.code === null ? null : escapeHtml(input.code);
  const codeTag = (c: string) =>
    `<strong style="font-family:Menlo,Consolas,monospace;letter-spacing:1px;color:${NAVY};white-space:nowrap;">${c}</strong>`;

  const subject = name ? `${name}, sizga ${pct}% chegirma berildi 🎁` : `Sizga ${pct}% chegirma berildi 🎁`;
  const preheader =
    hours !== null
      ? `Standard ${full} o'rniga atigi ${offer}. Avval ${hours} soat bepul — barcha videodarslar ochiq.`
      : code !== null
        ? `Standard ${full} o'rniga atigi ${offer}. Promo kod: ${input.code}.`
        : `Standard ${full} o'rniga atigi ${offer}. Shaxsiy chegirmangiz sizni kutmoqda.`;

  const greeting = name ? `Assalomu alaykum, ${escapeHtml(name)}!` : "Assalomu alaykum!";
  const cta = escapeHtml(input.cta_url);
  const site = escapeHtml(input.site_url);
  const siteLabel = escapeHtml(input.site_url.replace(/^https?:\/\//, "").replace(/\/+$/, ""));
  const unsubscribe = escapeHtml(input.unsubscribe_url);
  const email = escapeHtml(input.email);
  const button = hours !== null ? "Videodarslarni bepul ochish" : `${pct}% chegirmadan foydalanish`;

  const free =
    hours !== null
      ? `
        <tr>
          <td style="padding:18px 32px 0;">
            <div style="font-size:15px;line-height:24px;color:${INK};background:#ecfdf5;border-radius:12px;padding:14px 16px;">
              <strong>Avval sinab ko'ring:</strong> platformaga kirgan zahotingiz barcha video kurslar
              <strong style="white-space:nowrap;">${hours} soat bepul</strong> ochiladi. Karta ham, to'lov ham kerak emas.
            </div>
          </td>
        </tr>`
      : "";

  const steps =
    code !== null
      ? [
          `Tugmani bosing va akkauntingizga kiring (<span style="color:${NAVY_LIGHT};">${email}</span>).`,
          ...(hours !== null
            ? [`${hours} soat davomida barcha videodarslar va mock testlar siz uchun bepul ochiq.`]
            : []),
          `To'lov oynasida ${codeTag(code)} promo kodini kiriting va Standard'ni <strong style="white-space:nowrap;">${offer}</strong>ga oling.`,
        ]
      : hours !== null
      ? [
          `Tugmani bosing va akkauntingizga kiring (<span style="color:${NAVY_LIGHT};">${email}</span>).`,
          `${hours} soat davomida barcha videodarslar va mock testlar siz uchun bepul ochiq.`,
          `Shundan keyin bosh sahifangizda shaxsiy ${pct}% chegirma kodingiz paydo bo'ladi — Standard'ni <strong style="white-space:nowrap;">${offer}</strong>ga oling.`,
        ]
      : [
          `Tugmani bosing va akkauntingizga kiring (<span style="color:${NAVY_LIGHT};">${email}</span>).`,
          `Bosh sahifangizda shaxsiy ${pct}% chegirma kodingiz turibdi.`,
          `Standard'ni <strong style="white-space:nowrap;">${offer}</strong>ga oling — kod to'lov oynasida o'zi qo'yiladi.`,
        ];

  const smallPrint =
    code !== null
      ? `${codeTag(code)} promo kodi Standard tarifining bir oylik obunasi uchun, har bir akkauntda bir marta ishlaydi.`
      : `Chegirma kodi faqat sizning akkauntingizda ishlaydi va u paydo bo'lgan kundan boshlab ${input.offer_days} kun amal qiladi.`;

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
            <div style="font-size:13px;color:#bfd3ec;margin-top:6px;">${code !== null ? "Siz uchun maxsus chegirma" : "Siz uchun shaxsiy chegirma"}</div>
          </td>
        </tr>

        <!-- Gift -->
        <tr>
          <td style="padding:30px 32px 6px;">
            <div style="font-size:19px;font-weight:700;color:${INK};margin:0 0 12px;">${greeting}</div>
            <div style="font-size:15px;line-height:24px;color:${MUTED};">
              Sizga <strong style="color:${INK};">${pct}% chegirma</strong> berildi: Standard tarifning bir oylik obunasi
              endi <span style="white-space:nowrap;">${full}</span> emas, atigi <strong style="color:${INK};white-space:nowrap;">${offer}</strong>.
            </div>
          </td>
        </tr>

        <!-- Price -->
        <tr>
          <td style="padding:22px 32px 0;">
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f8fafc;border:2px dashed #93c5fd;border-radius:14px;">
              <tr>
                <td align="center" style="padding:20px 16px;">
                  <div style="font-size:11px;font-weight:700;letter-spacing:1.5px;color:${NAVY_LIGHT};text-transform:uppercase;">Standard · 1 oy</div>
                  <div style="font-size:16px;color:${FAINT};text-decoration:line-through;margin-top:8px;white-space:nowrap;">${full}</div>
                  <div style="font-size:30px;font-weight:800;color:${NAVY};margin-top:2px;white-space:nowrap;">${offer}</div>
                  <div style="display:inline-block;margin-top:10px;padding:4px 12px;border-radius:999px;background:${EMERALD};color:#ffffff;font-size:13px;font-weight:700;">&minus;${pct}%</div>${
                    code !== null
                      ? `
                  <div style="font-size:12px;color:${MUTED};margin-top:16px;">Promo kod</div>
                  <div style="display:inline-block;margin-top:6px;padding:8px 18px;border-radius:10px;background:#ffffff;border:1px solid #bfdbfe;font-size:22px;">${codeTag(code)}</div>`
                      : ""
                  }
                </td>
              </tr>
            </table>
          </td>
        </tr>
${free}
        <!-- Button -->
        <tr>
          <td align="center" style="padding:24px 32px 8px;">
            <table role="presentation" cellpadding="0" cellspacing="0" border="0">
              <tr>
                <td align="center" bgcolor="${EMERALD}" style="border-radius:12px;background:${EMERALD};">
                  <a href="${cta}" target="_blank" style="display:inline-block;padding:15px 34px;font-size:16px;font-weight:700;color:#ffffff;text-decoration:none;border-radius:12px;">${button} &rarr;</a>
                </td>
              </tr>
            </table>
          </td>
        </tr>

        <!-- How -->
        <tr>
          <td style="padding:26px 32px 4px;">
            <div style="font-size:16px;font-weight:700;color:${INK};margin:0 0 14px;">Qanday foydalaniladi?</div>
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${steps
              .map((body, i) => step(i + 1, body))
              .join("")}
            </table>
            <div style="font-size:13px;line-height:20px;color:${MUTED};background:#f8fafc;border-radius:10px;padding:12px 14px;">
              Tugma ishlamasa: <a href="${site}" style="color:${NAVY_LIGHT};">${siteLabel}</a> saytiga kiring va akkauntingizga kiring.
            </div>
          </td>
        </tr>

        <!-- Perks -->
        <tr>
          <td style="padding:26px 32px 6px;">
            <div style="font-size:16px;font-weight:700;color:${INK};margin:0 0 12px;">Standard'da sizga ochiladi:</div>
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${PERKS.map(perk).join("")}
            </table>
          </td>
        </tr>

        <!-- Small print -->
        <tr>
          <td style="padding:18px 32px 30px;">
            <div style="font-size:13px;line-height:20px;color:${MUTED};border-top:1px solid #e2e8f0;padding-top:18px;">
              ${smallPrint}
            </div>
          </td>
        </tr>
      </table>

      <!-- Footer -->
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;">
        <tr>
          <td align="center" style="padding:18px 20px 6px;font-size:12px;line-height:18px;color:${FAINT};">
            Bu xat sizga SAT Ecosystem'da akkauntingiz borligi uchun yuborildi.<br>
            Bu xat faqat bir marta yuboriladi. &middot; <a href="${site}" style="color:${FAINT};">${siteLabel}</a>
            <br><a href="${unsubscribe}" style="color:${FAINT};">Obunadan chiqish</a> &mdash; bunday xatlar boshqa kelmaydi.
          </td>
        </tr>
      </table>
    </td>
  </tr>
</table>
</body>
</html>`;

  const plain = (s: string) => s.replace(/<[^>]+>/g, "").replace(/ /g, " ");
  const lines = [
    name ? `Assalomu alaykum, ${name}!` : "Assalomu alaykum!",
    "",
    `Sizga ${pct}% chegirma berildi: Standard tarifning bir oylik obunasi endi ${plain(full)} emas, atigi ${plain(offer)}.`,
    input.code !== null ? `Promo kod: ${input.code}` : "",
    "",
    hours !== null
      ? `Avval sinab ko'ring: platformaga kirgan zahotingiz barcha video kurslar ${hours} soat bepul ochiladi. Karta ham, to'lov ham kerak emas.`
      : "",
    "",
    `${button}: ${input.cta_url}`,
    "",
    "Qanday foydalaniladi:",
    ...steps.map((body, i) => `${i + 1}. ${plain(body).replace(email, input.email)}`),
    "",
    "Standard'da sizga ochiladi:",
    ...PERKS.map((p) => `- ${p}`),
    "",
    plain(smallPrint),
    "",
    `SAT Ecosystem — ${input.site_url}`,
    "Bu xat faqat bir marta yuboriladi.",
    `Obunadan chiqish: ${input.unsubscribe_url}`,
  ];
  const text = lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();

  return { subject, html, text };
}

/**
 * One phone number, read the way the "Manual selling" sheet has always been read: as digits with
 * the country code first and no `+`.
 *
 * Nearly every number is Uzbek - twelve digits, 998 + operator + number - and a bare nine-digit
 * local number is given its 998. A pupil abroad writes their own country's code, so 11 to 15
 * digits not starting with 998 are kept as an international number (E.164's range; a country
 * code never starts with 0). Spaces, dashes, brackets, a `+` and the two no-break
 * spaces a spreadsheet likes to insert are ignored; anything else makes it not a phone number.
 *
 * Shared by the sheet importer (`api/src/modules/manualSales/sheet.ts`) and the sale form's
 * contract, so a number typed into the admin panel and the same number in the sheet come out
 * as the same string. The web keeps a hand copy.
 */
const PHONE_PUNCTUATION = /[\s\-().+  ]/g;

export function normalizePhone(raw: string): string | null {
  const digits = raw.replace(PHONE_PUNCTUATION, "");
  if (!/^\d+$/.test(digits)) return null;
  if (digits.length === 9) return `998${digits}`;
  if (digits.startsWith("998")) return digits.length === 12 ? digits : null;
  if (digits.length >= 11 && digits.length <= 15 && !digits.startsWith("0")) return digits;
  return null;
}

/** `raw` with the punctuation `normalizePhone` ignores taken out, and nothing else changed. */
export function stripPhonePunctuation(raw: string): string {
  return raw.replace(PHONE_PUNCTUATION, "");
}

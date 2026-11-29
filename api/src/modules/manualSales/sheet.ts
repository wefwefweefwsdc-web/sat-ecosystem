/**
 * The "Manual selling" sheet, read from its CSV export into rows `manual_sales` can hold.
 *
 * Pure: no database, no filesystem, no clock. `load.ts` writes what this returns and `cli.ts`
 * wires the two together.
 *
 * Two rules shape everything here:
 *
 * - A blank cell is NULL. Nothing is guessed, defaulted or carried down from the row above.
 * - A cell that is not blank but cannot be read is an error, and one error stops the whole
 *   import. A sheet that half-loads is worse than one that does not load: the half that is
 *   missing is exactly what nobody notices.
 *
 * And one rule shapes every message: the sheet holds pupils' names, numbers and addresses, so
 * a report names a sheet row, a column and a reason - never what the cell said.
 */
import { Email, normalizePhone, stripPhonePunctuation } from "@sat/contracts";

/** What one sheet row becomes. Dates are `YYYY-MM-DD`; every field but the first two may be null. */
export interface SaleRow {
  sheet_row: number;
  full_name: string;
  phone: string | null;
  phone_2: string | null;
  email: string | null;
  registered_on: string | null;
  region: string | null;
  district: string | null;
  school: string | null;
  plan_name: string | null;
  amount_uzs: number | null;
  payment_method: string | null;
  payment_status: string | null;
  starts_on: string | null;
  ends_on: string | null;
  recorded_by_name: string | null;
  promo_code: string | null;
  note: string | null;
  recorded_on: string | null;
}

export type SaleField = keyof SaleRow;

/** The columns the loader compares and writes, in table order. */
export const SALE_FIELDS = [
  "sheet_row",
  "full_name",
  "phone",
  "phone_2",
  "email",
  "registered_on",
  "region",
  "district",
  "school",
  "plan_name",
  "amount_uzs",
  "payment_method",
  "payment_status",
  "starts_on",
  "ends_on",
  "recorded_by_name",
  "promo_code",
  "note",
  "recorded_on",
] as const satisfies readonly SaleField[];

/** Mirrors the VARCHAR widths in the `manual_sales` migration. */
const MAX_LENGTH: Partial<Record<SaleField, number>> = {
  full_name: 255,
  email: 255,
  region: 100,
  district: 100,
  school: 255,
  plan_name: 100,
  payment_method: 50,
  payment_status: 50,
  recorded_by_name: 100,
  promo_code: 100,
  note: 1000,
};

/** A header, lower-cased with every accent, apostrophe and space removed: "Ro'yxatdan o'tgan" -> "royxatdanotgan". */
export function normalizeHeader(header: string): string {
  return header
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

/**
 * How a header is recognised, first match wins. Keyed on the Uzbek words the sheet uses, with
 * the obvious English ones beside them. Order matters where two could both claim a header: the
 * money column is recognised before anything that says "to'lov" (payment) can take it.
 *
 * `phone_2` is absent on purpose - a second number arrives in the same cell as the first.
 *
 * The last three came later and sit last, so that none of them can take a header an older
 * rule already recognised.
 */
const HEADER_RULES: ReadonlyArray<readonly [Exclude<SaleField, "phone_2">, (h: string) => boolean]> = [
  ["sheet_row", (h) => h === "id"],
  ["full_name", (h) => h.startsWith("fio") || h.startsWith("fish") || h.startsWith("ism") || h.includes("fullname")],
  ["phone", (h) => h.includes("telefon") || h.includes("phone")],
  ["email", (h) => h.includes("mail") || h.includes("pochta")],
  ["registered_on", (h) => h.includes("royxat") || h.includes("registr")],
  ["region", (h) => h.includes("viloyat") || h.includes("region")],
  ["district", (h) => h.includes("shahar") || h.includes("tuman") || h.includes("district")],
  ["school", (h) => h.includes("maktab") || h.includes("markaz") || h.includes("tashkilot") || h.includes("school")],
  ["plan_name", (h) => h.includes("tarif") || h === "plan"],
  ["amount_uzs", (h) => h.includes("summa") || h.includes("narx") || h.includes("amount")],
  ["payment_method", (h) => h.includes("usul") || h.includes("method")],
  ["payment_status", (h) => h.includes("holat") || h === "status" || h === "paymentstatus"],
  ["starts_on", (h) => h.includes("boshlan") || h.startsWith("start")],
  ["ends_on", (h) => h.includes("tugash") || h.includes("tugaydi") || h.startsWith("end") || h.startsWith("expir")],
  ["recorded_by_name", (h) => h.includes("admin") || h.includes("qoshgan") || h.includes("kiritgan") || h.includes("manager") || h.includes("menejer")],
  ["promo_code", (h) => h.includes("promo") || h.includes("chegirma") || h.includes("discount")],
  ["note", (h) => h.startsWith("izoh") || h.includes("chek") || h.includes("tranzaksiya") || h.includes("transaction") || h.startsWith("note") || h.includes("comment")],
  ["recorded_on", (h) => h.includes("yaratilgan") || h.startsWith("created")],
];

/** One thing wrong with the sheet. `id` is the sheet's own ID cell, and only ever a number. */
export interface Issue {
  /** The spreadsheet row number: the header is row 1, the first sale row 2. */
  row: number;
  id: number | null;
  column: string;
  reason: string;
}

export interface ParseOptions {
  /** Headers of filled columns the import may skip. Compared after normalizing. */
  ignoreColumns?: readonly string[];
  /** How to read `3/4/2025`. Unset, a slashed date is an error - the order is a guess. */
  slashDates?: "dmy" | "mdy";
}

export interface ParseResult {
  rows: SaleRow[];
  errors: Issue[];
  /** Readable, never block, never carry a cell's value. */
  warnings: string[];
  /** Which header became which column. */
  mapping: Array<{ header: string; field: SaleField }>;
  /** Headers that were skipped, and why. */
  skippedColumns: Array<{ header: string; why: "empty" | "ignored" }>;
  /** Rows with nothing in them at all. */
  blankRows: number;
  /** Rows numbered in advance and not yet filled in: an ID and nothing else. */
  numberedRows: number;
  /** How many rows left each column empty. */
  blanks: Partial<Record<SaleField, number>>;
}

// ---------------------------------------------------------------------------------------------
// CSV
// ---------------------------------------------------------------------------------------------

/**
 * RFC 4180, as Google Sheets writes it: comma-separated, `"`-quoted when a cell holds a comma,
 * a quote or a line break, `""` for a quote inside quotes. One record per sheet row, so record
 * N is spreadsheet row N+1 even when a cell spans lines. A leading BOM is dropped.
 */
export function parseCsv(text: string): string[][] {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const records: string[][] = [];
  let record: string[] = [];
  let field = "";
  let quoted = false;
  let fieldStart = true;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"' && fieldStart) {
      quoted = true;
      fieldStart = false;
    } else if (ch === ",") {
      record.push(field);
      field = "";
      fieldStart = true;
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      record.push(field);
      records.push(record);
      record = [];
      field = "";
      fieldStart = true;
    } else {
      field += ch;
      fieldStart = false;
    }
  }
  if (quoted) throw new Error(`The CSV ends inside a quoted cell (record ${records.length + 1}) - the file is cut short or not a CSV export.`);
  if (field !== "" || record.length > 0) {
    record.push(field);
    records.push(record);
  }
  return records;
}

// ---------------------------------------------------------------------------------------------
// Cells
// ---------------------------------------------------------------------------------------------

type Cell<T> = { ok: true; value: T } | { ok: false; reason: string };
const ok = <T>(value: T): Cell<T> => ({ ok: true, value });
const fail = (reason: string): Cell<never> => ({ ok: false, reason });

/**
 * Phone numbers, stored as digits with the country code first and no `+`. Up to two per cell.
 *
 * Each one is read by `normalizePhone` (contracts/phone.ts), which the admin panel's sale form
 * shares: a bare nine-digit local number is given its 998, a 998 number must be twelve digits,
 * and 11 to 15 digits not starting with 998 are kept as an international number. `isUzbekPhone`
 * tells the two apart for the warning that lists them.
 */
export function parsePhones(raw: string): Cell<[string, string | null]> {
  if (/\de\+?\d/i.test(raw)) {
    return fail("the sheet has formatted this phone as a number (scientific notation) - format the column as plain text and export again");
  }
  const numbers: string[] = [];
  for (const part of raw.split(/[\n\r,;/|]+/)) {
    const digits = stripPhonePunctuation(part);
    if (digits === "") continue;
    if (!/^\d+$/.test(digits)) return fail("not a phone number");
    if (digits.length > 15 && digits.length % 12 === 0) {
      // Two full Uzbek numbers pasted together with nothing between them.
      for (let i = 0; i < digits.length; i += 12) {
        const one = digits.slice(i, i + 12);
        if (!one.startsWith("998")) return fail("digits that are not one phone number, nor two Uzbek ones run together");
        numbers.push(one);
      }
      continue;
    }
    const one = normalizePhone(digits);
    if (one !== null) numbers.push(one);
    else if (digits.startsWith("998")) return fail("a 998 number that is not 12 digits long - a digit missing or one too many");
    else return fail("not a phone number (expected 9 digits, 12 starting with 998, or a country code and number, 11 to 15 digits)");
  }
  const distinct = [...new Set(numbers)];
  if (distinct.length === 0) return fail("not a phone number");
  if (distinct.length > 2) return fail(`${distinct.length} phone numbers in one cell - the table holds two`);
  return ok([distinct[0]!, distinct[1] ?? null]);
}

/** Whether a number `parsePhones` stored is an Uzbek one. */
export function isUzbekPhone(digits: string): boolean {
  return digits.length === 12 && digits.startsWith("998");
}

/**
 * Held to the rule registration holds an account's address to, so that an address stored here
 * is one an account could have - which is what lets the account-deletion trigger find it. The
 * cheap shape test goes first because it also refuses two addresses in one cell.
 */
export function parseEmail(raw: string): Cell<string> {
  const email = raw.trim().toLowerCase();
  if (!/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(email)) return fail("not one email address");
  if (!Email.safeParse(email).success) return fail("not one email address");
  return ok(email);
}

function daysIn(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** `2025-09-01`, `1.9.2025` or `01.09.2025`, with an optional time after it that is dropped. */
export function parseDate(raw: string, slashDates?: "dmy" | "mdy"): Cell<string> {
  const m = /^(\S+)(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?$/.exec(raw.trim());
  if (!m) return fail("not a date");
  const text = m[1]!;
  let y: number, mo: number, d: number;
  let parts: RegExpExecArray | null;
  if ((parts = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text))) {
    [y, mo, d] = [Number(parts[1]), Number(parts[2]), Number(parts[3])];
  } else if ((parts = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(text))) {
    [d, mo, y] = [Number(parts[1]), Number(parts[2]), Number(parts[3])];
  } else if ((parts = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text))) {
    if (!slashDates) {
      return fail("a date with slashes could be day/month or month/day - pass --slash-dates dmy or --slash-dates mdy");
    }
    const [a, b] = [Number(parts[1]), Number(parts[2])];
    [d, mo] = slashDates === "dmy" ? [a, b] : [b, a];
    y = Number(parts[3]);
  } else {
    return fail("not a date (expected 2025-09-01 or 01.09.2025)");
  }
  if (y < 2000 || y > 2100) return fail("a year outside 2000-2100");
  if (mo < 1 || mo > 12 || d < 1 || d > daysIn(y, mo)) return fail("no such day in the calendar");
  return ok(`${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`);
}

/** Whole so'm. Spaces, thousands separators and a trailing so'm/sum/UZS are allowed; fractions are not. */
export function parseAmount(raw: string): Cell<number> {
  let text = raw.replace(/[\s\u00a0\u202f]/g, "").replace(/(so['\u02bb\u2019`]?m|sum|uzs|\u0441\u0443\u043c|\u0441\u045e\u043c)$/i, "");
  // A leading group never starts with 0: "0,359" and "05.000" are a fraction and a typo, not 359 and 5000.
  if (/^[1-9]\d{0,2}(,\d{3})+(\.0+)?$/.test(text)) text = text.replace(/,/g, "");
  else if (/^[1-9]\d{0,2}(\.\d{3})+$/.test(text)) text = text.replace(/\./g, "");
  text = text.replace(/\.0+$/, "");
  if (!/^\d+$/.test(text)) return fail("not a whole amount of so'm");
  if (/^0\d/.test(text)) return fail("an amount with a leading zero - a typo, or a fraction written with a comma");
  const value = Number(text);
  if (!Number.isSafeInteger(value) || value > 2_147_483_647) return fail("an amount too large to be one sale");
  return ok(value);
}

// ---------------------------------------------------------------------------------------------
// The sheet
// ---------------------------------------------------------------------------------------------

export function parseSheet(text: string, options: ParseOptions = {}): ParseResult {
  const result: ParseResult = { rows: [], errors: [], warnings: [], mapping: [], skippedColumns: [], blankRows: 0, numberedRows: 0, blanks: {} };
  let records: string[][];
  try {
    records = parseCsv(text);
  } catch (err) {
    result.errors.push({ row: 0, id: null, column: "-", reason: (err as Error).message });
    return result;
  }
  const header = records[0];
  if (!header || header.every((h) => h.trim() === "")) {
    result.errors.push({ row: 1, id: null, column: "-", reason: "the file has no header row" });
    return result;
  }
  const data = records.slice(1);
  const hasData = (col: number) => data.some((r) => (r[col] ?? "").trim() !== "");
  const ignored = new Set((options.ignoreColumns ?? []).map(normalizeHeader));
  // A title in Cyrillic, or none at all, normalizes to "" - so those are matched as written
  // (or as the "(untitled column N)" label this prints), case aside.
  const ignoredRaw = new Set((options.ignoreColumns ?? []).map((s) => s.trim().toLowerCase()));

  // Header -> column.
  const columnOf = new Map<SaleField, number>();
  header.forEach((raw, col) => {
    const title = raw.trim();
    const norm = normalizeHeader(title);
    const rule = norm === "" ? undefined : HEADER_RULES.find(([, match]) => match(norm));
    if (rule) {
      const [field] = rule;
      const earlier = columnOf.get(field);
      if (earlier !== undefined) {
        result.errors.push({
          row: 1,
          id: null,
          column: title,
          reason: `both "${header[earlier]!.trim()}" and this column look like ${field} - rename one`,
        });
        return;
      }
      columnOf.set(field, col);
      result.mapping.push({ header: title, field });
      return;
    }
    const label = title === "" ? `(untitled column ${col + 1})` : title;
    if (!hasData(col)) {
      result.skippedColumns.push({ header: label, why: "empty" });
    } else if (norm !== "" ? ignored.has(norm) : ignoredRaw.has(label.toLowerCase())) {
      result.skippedColumns.push({ header: label, why: "ignored" });
    } else {
      const filled = data.filter((r) => (r[col] ?? "").trim() !== "").length;
      result.errors.push({
        row: 1,
        id: null,
        column: label,
        reason: `a column the import does not know, with ${filled} filled cell(s) - map it, or pass --ignore-column "${label}" to leave it out on purpose`,
      });
    }
  });
  // No ID column means row 1 is not the header this sheet has - most often a sorted sheet or a
  // header deleted, which puts a sale in row 1. Everything reported above would then be that
  // sale's name, number and school, read as column titles; so it is dropped, and one line says
  // what is wrong without quoting any of it.
  if (!columnOf.has("sheet_row")) {
    result.mapping = [];
    result.skippedColumns = [];
    result.errors = [{
      row: 1,
      id: null,
      column: "-",
      reason: "row 1 is not a header the import recognises (no column titled ID) - is the sheet sorted, or the header row missing?",
    }];
    return result;
  }
  for (const required of ["sheet_row", "full_name"] as const) {
    if (!columnOf.has(required)) {
      result.errors.push({ row: 1, id: null, column: required, reason: `no column was recognised as ${required === "sheet_row" ? "ID" : "the pupil's name (F.I.O)"}` });
    }
  }
  if (result.errors.length > 0) return result;

  // Rows.
  const seenIds = new Map<number, number>();
  const emailRows = new Map<string, number[]>();
  const endsBeforeStart: number[] = [];
  const abroad: number[] = [];
  const idColumn = columnOf.get("sheet_row")!;

  data.forEach((cells, index) => {
    const row = index + 2;
    const trimmed = cells.map((c) => c.trim());
    if (trimmed.every((c) => c === "")) {
      result.blankRows++;
      return;
    }
    // The ID first: every other message about this row is addressed by it.
    const idText = trimmed[idColumn] ?? "";
    let id: number | null = null;
    if (/^\d+$/.test(idText) && Number(idText) > 0 && Number(idText) <= 2_147_483_647) id = Number(idText);
    const firstSeen = id === null ? undefined : seenIds.get(id);
    if (id !== null && firstSeen === undefined) seenIds.set(id, row);

    // The sales team numbers rows ahead of the sales that will fill them. An ID and nothing else
    // is one of those: not a sale, and not a sale missing its name. It has to be an ID, though -
    // text alone in that cell (a total's label, a whole sale typed into one cell) was never handed
    // out in advance, and is refused below like any ID that is not a number. And the number is
    // taken: a row numbered ahead that repeats another row's ID is refused as the same ID twice.
    if (id !== null && firstSeen === undefined && trimmed.every((c, col) => col === idColumn || c === "")) {
      result.numberedRows++;
      return;
    }
    if (trimmed.length > header.length && trimmed.slice(header.length).some((c) => c !== "")) {
      result.errors.push({ row, id: null, column: "-", reason: "cells to the right of the last header - a column without a title" });
      return;
    }
    const cell = (field: SaleField): string => {
      const col = columnOf.get(field);
      return col === undefined ? "" : (trimmed[col] ?? "");
    };
    const title = (field: SaleField): string => header[columnOf.get(field)!]!.trim();
    const issue = (field: SaleField, reason: string) => result.errors.push({ row, id, column: title(field), reason });

    if (id === null) {
      issue("sheet_row", idText === "" ? "a sale with no ID" : "an ID that is not a positive whole number");
      return;
    }
    if (firstSeen !== undefined) {
      issue("sheet_row", `the same ID as row ${firstSeen}`);
      return;
    }

    const name = cell("full_name");
    if (name === "") {
      issue("full_name", "a sale with no name");
      return;
    }

    const sale: SaleRow = {
      sheet_row: id,
      full_name: name,
      phone: null,
      phone_2: null,
      email: null,
      registered_on: null,
      region: null,
      district: null,
      school: null,
      plan_name: null,
      amount_uzs: null,
      payment_method: null,
      payment_status: null,
      starts_on: null,
      ends_on: null,
      recorded_by_name: null,
      promo_code: null,
      note: null,
      recorded_on: null,
    };
    let rowOk = true;
    const take = <T>(field: SaleField, parsed: Cell<T>): T | null => {
      if (parsed.ok) return parsed.value;
      issue(field, parsed.reason);
      rowOk = false;
      return null;
    };

    for (const field of ["region", "district", "school", "plan_name", "payment_method", "payment_status", "recorded_by_name", "promo_code", "note"] as const) {
      const text = cell(field);
      if (text !== "") sale[field] = text;
    }
    const phones = cell("phone");
    if (phones !== "") {
      const both = take("phone", parsePhones(phones));
      if (both) [sale.phone, sale.phone_2] = both;
    }
    const email = cell("email");
    if (email !== "") sale.email = take("email", parseEmail(email));
    for (const field of ["registered_on", "starts_on", "ends_on", "recorded_on"] as const) {
      const text = cell(field);
      if (text !== "") sale[field] = take(field, parseDate(text, options.slashDates));
    }
    const amount = cell("amount_uzs");
    if (amount !== "") sale.amount_uzs = take("amount_uzs", parseAmount(amount));

    for (const [field, max] of Object.entries(MAX_LENGTH) as Array<[SaleField, number]>) {
      const value = sale[field];
      if (typeof value === "string" && [...value].length > max) {
        issue(field, `longer than the ${max} characters the table holds`);
        rowOk = false;
      }
    }
    if (!rowOk) return;

    if (sale.starts_on && sale.ends_on && sale.ends_on < sale.starts_on) endsBeforeStart.push(row);
    if (sale.email) emailRows.set(sale.email, [...(emailRows.get(sale.email) ?? []), row]);
    if ([sale.phone, sale.phone_2].some((p) => p !== null && !isUzbekPhone(p))) abroad.push(row);
    result.rows.push(sale);
  });

  // What the import will not stop for, but somebody should look at.
  for (const field of SALE_FIELDS) {
    if (field === "sheet_row" || field === "full_name") continue;
    const empty = result.rows.filter((r) => r[field] === null).length;
    if (empty > 0) result.blanks[field] = empty;
  }
  if (endsBeforeStart.length > 0) {
    result.warnings.push(`${endsBeforeStart.length} row(s) end before they start: rows ${endsBeforeStart.join(", ")}`);
  }
  const shared = [...emailRows.values()].filter((rows) => rows.length > 1);
  if (shared.length > 0) {
    result.warnings.push(
      `${shared.length} email address(es) appear on more than one row: rows ${shared.map((rows) => rows.join("+")).join(", ")}`,
    );
  }
  // Kept as written, since a pupil abroad is real - but a country code is also what a typo in
  // an Uzbek number looks like, so each one is worth a glance.
  if (abroad.length > 0) {
    result.warnings.push(`${abroad.length} row(s) have a phone number that is not Uzbek (no 998) - check the country code: rows ${abroad.join(", ")}`);
  }
  return result;
}

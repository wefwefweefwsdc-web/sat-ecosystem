/**
 * The "Manual selling" sheet import: the CSV reader, the cell parsers, the diff loader and the
 * trigger that forgets a person when their account closes.
 *
 * Every name, number and address in here is invented. The real sheet never comes near a test.
 */
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db, schema, sql } from "../src/db/client";
import { loadSales } from "../src/modules/manualSales/load";
import {
  isUzbekPhone,
  normalizeHeader,
  parseAmount,
  parseCsv,
  parseDate,
  parseEmail,
  parsePhones,
  parseSheet,
  type SaleRow,
} from "../src/modules/manualSales/sheet";
import { cleanup, createUser } from "./helpers";

const NBSP = String.fromCharCode(0xa0);
const NNBSP = String.fromCharCode(0x202f);
const MODIFIER_APOSTROPHE = String.fromCharCode(0x2bb); // o' as Uzbek Latin writes it
const RIGHT_QUOTE = String.fromCharCode(0x2019);
const ZERO_WIDTH_SPACE = String.fromCharCode(0x200b);
const CYRILLIC_IZOH = String.fromCharCode(0x418, 0x437, 0x43e, 0x4b3); // "Izoh" (a note), in Cyrillic

const HEADER = [
  "ID",
  "F.I.O",
  "Telefon raqami",
  "Email",
  "Ro'yxatdan o'tgan sana",
  "Viloyat",
  "Shahar/Tuman",
  "Maktab/O'quv markaz",
  "Tarif",
  "Summa",
  "To'lov usuli",
  "To'lov holati",
  "Boshlanish sanasi",
  "Tugash sanasi",
  "Admin",
];

/** A CSV the way Google Sheets writes one: quoted where needed, CRLF between records. */
function csv(rows: string[][], header: string[] = HEADER): string {
  const quote = (cell: string) => (/[",\r\n]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell);
  return [header, ...rows].map((r) => r.map(quote).join(",")).join("\r\n") + "\r\n";
}

function sale(id: number, overrides: Partial<Record<number, string>> = {}): string[] {
  const row = [
    String(id),
    `Test Pupil ${id}`,
    `+998 90 000 00 ${String(id).padStart(2, "0")}`,
    `pupil${id}@test.com`,
    "01.09.2025",
    "Toshkent",
    "Chilonzor",
    "Test School",
    "Standard",
    "150 000",
    "Naqd",
    "To'langan",
    "01.09.2025",
    "01.10.2025",
    "Test Admin",
  ];
  for (const [col, value] of Object.entries(overrides)) row[Number(col)] = value!;
  return row;
}

// ---------------------------------------------------------------------------------------------
// The CSV reader
// ---------------------------------------------------------------------------------------------

describe("parseCsv", () => {
  test("reads quotes, doubled quotes, commas and line breaks inside a cell", () => {
    const text = 'a,b,c\r\n"one, two","say ""hi""","line\nbreak"\r\n';
    expect(parseCsv(text)).toEqual([
      ["a", "b", "c"],
      ["one, two", 'say "hi"', "line\nbreak"],
    ]);
  });

  test("drops a byte-order mark and reads a last record with no newline after it", () => {
    expect(parseCsv(String.fromCharCode(0xfeff) + "ID,x\n1,2")).toEqual([
      ["ID", "x"],
      ["1", "2"],
    ]);
  });

  test("keeps empty cells and short rows as they are", () => {
    expect(parseCsv("a,b,c\n1,,\n2\n")).toEqual([["a", "b", "c"], ["1", "", ""], ["2"]]);
  });

  test("refuses a file that ends inside a quoted cell", () => {
    expect(() => parseCsv('a,b\n1,"never closed\n')).toThrow(/ends inside a quoted cell/);
  });
});

describe("normalizeHeader", () => {
  test("every way of writing the Uzbek o' reads the same", () => {
    const ascii = normalizeHeader("Ro'yxatdan o'tgan sana");
    expect(ascii).toBe("royxatdanotgansana");
    expect(normalizeHeader(`Ro${MODIFIER_APOSTROPHE}yxatdan o${MODIFIER_APOSTROPHE}tgan sana`)).toBe(ascii);
    expect(normalizeHeader(`Ro${RIGHT_QUOTE}yxatdan o${RIGHT_QUOTE}tgan sana`)).toBe(ascii);
    expect(normalizeHeader("  F.I.O  ")).toBe("fio");
  });
});

// ---------------------------------------------------------------------------------------------
// Cells
// ---------------------------------------------------------------------------------------------

describe("parsePhones", () => {
  test("stores 998 and twelve digits, whatever the punctuation", () => {
    expect(parsePhones("+998 (90) 000-00-01")).toEqual({ ok: true, value: ["998900000001", null] });
    expect(parsePhones("90 000 00 01")).toEqual({ ok: true, value: ["998900000001", null] });
    expect(parsePhones(`+998${NBSP}90${NNBSP}000 00 01`)).toEqual({ ok: true, value: ["998900000001", null] });
  });

  test("splits two numbers in one cell, however they were separated", () => {
    const both = { ok: true as const, value: ["998900000001", "998900000002"] as [string, string] };
    expect(parsePhones("+998900000001\n+998900000002")).toEqual(both);
    expect(parsePhones("900000001, 900000002")).toEqual(both);
    expect(parsePhones("998900000001 / 998900000002")).toEqual(both);
    expect(parsePhones("998900000001998900000002")).toEqual(both);
  });

  test("the same number twice is one number", () => {
    expect(parsePhones("998900000001; +998 90 000 00 01")).toEqual({ ok: true, value: ["998900000001", null] });
  });

  test("keeps a number from abroad as its digits, country code first", () => {
    expect(parsePhones("+90 (555) 000-00-01")).toEqual({ ok: true, value: ["905550000001", null] });
    expect(parsePhones("+380 50 000 0001")).toEqual({ ok: true, value: ["380500000001", null] });
    expect(parsePhones("+7 900 000 00 01")).toEqual({ ok: true, value: ["79000000001", null] });
    expect(parsePhones("+998 90 000 00 01 / +1 202 555 0100")).toEqual({ ok: true, value: ["998900000001", "12025550100"] });
    expect(isUzbekPhone("998900000001")).toBe(true);
    expect(isUzbekPhone("905550000001")).toBe(false);
    expect(isUzbekPhone("79000000001")).toBe(false);
  });

  test("refuses what is not a phone number, and says why without repeating it", () => {
    const inputs = [
      "12345",
      "call mum",
      "998900000001, 998900000002, 998900000003",
      "+998 90 000 00 0", // 998 and a digit short
      "+998 90 000 00 012", // 998 and a digit over
      "090 000 00 01", // ten digits: a local number with its trunk zero
      "00 44 20 0000 0000", // a country code never starts with 0
      "+44 20 0000 0000 0000 0", // longer than any number
    ];
    for (const bad of inputs) {
      const parsed = parsePhones(bad);
      expect(parsed.ok).toBe(false);
      if (!parsed.ok) expect(parsed.reason).not.toContain(bad);
    }
  });

  test("names the spreadsheet as the culprit for a number in scientific notation", () => {
    const parsed = parsePhones("9.989E+11");
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.reason).toMatch(/scientific notation/);
  });
});

describe("parseEmail", () => {
  test("trims and lower-cases one address", () => {
    expect(parseEmail("  Pupil1@Test.COM ")).toEqual({ ok: true, value: "pupil1@test.com" });
  });

  test("refuses two addresses or none", () => {
    expect(parseEmail("a@test.com, b@test.com").ok).toBe(false);
    expect(parseEmail("not an address").ok).toBe(false);
  });

  test("refuses what registration would refuse, so a stored address is one an account could have", () => {
    for (const text of [`pupil1@test.com${ZERO_WIDTH_SPACE}`, "pupil1@test.com.", "<pupil1@test.com>", "pupil1@test"]) {
      expect(parseEmail(text).ok).toBe(false);
    }
  });
});

describe("parseDate", () => {
  test("reads ISO and the dotted day-first form, and drops a time", () => {
    expect(parseDate("2025-09-01")).toEqual({ ok: true, value: "2025-09-01" });
    expect(parseDate("1.9.2025")).toEqual({ ok: true, value: "2025-09-01" });
    expect(parseDate("01.09.2025")).toEqual({ ok: true, value: "2025-09-01" });
    expect(parseDate("2025-09-01 14:33:00")).toEqual({ ok: true, value: "2025-09-01" });
    expect(parseDate("29.02.2028")).toEqual({ ok: true, value: "2028-02-29" });
  });

  test("refuses a day the calendar does not have", () => {
    expect(parseDate("31.02.2025").ok).toBe(false);
    expect(parseDate("29.02.2025").ok).toBe(false);
    expect(parseDate("2025-13-01").ok).toBe(false);
    expect(parseDate("01.01.1999").ok).toBe(false);
  });

  test("refuses a slashed date unless told which way round it goes", () => {
    const parsed = parseDate("3/4/2025");
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.reason).toMatch(/--slash-dates/);
    expect(parseDate("3/4/2025", "dmy")).toEqual({ ok: true, value: "2025-04-03" });
    expect(parseDate("3/4/2025", "mdy")).toEqual({ ok: true, value: "2025-03-04" });
    expect(parseDate("13/4/2025", "mdy").ok).toBe(false);
  });

  test("refuses words", () => {
    expect(parseDate("1 sentabr 2025").ok).toBe(false);
  });
});

describe("parseAmount", () => {
  test("reads whole so'm however it was grouped", () => {
    for (const text of ["1500000", "1 500 000", `1${NBSP}500${NNBSP}000`, "1,500,000", "1.500.000", "1500000.00", "1 500 000 so'm", "1500000 UZS"]) {
      expect(parseAmount(text)).toEqual({ ok: true, value: 1_500_000 });
    }
    expect(parseAmount("0")).toEqual({ ok: true, value: 0 });
  });

  test("refuses fractions, signs, words and sums no single sale reaches", () => {
    for (const text of ["1.5", "-150000", "free", "150 000 / 2", "99999999999"]) {
      expect(parseAmount(text).ok).toBe(false);
    }
  });

  test("refuses a leading zero rather than reading it as a thousands group", () => {
    for (const text of ["0,359", "0.359", "05.000", "0150000"]) {
      expect(parseAmount(text).ok).toBe(false);
    }
    expect(parseAmount("0.00")).toEqual({ ok: true, value: 0 });
  });
});

// ---------------------------------------------------------------------------------------------
// The sheet
// ---------------------------------------------------------------------------------------------

describe("parseSheet", () => {
  test("maps every column of the sheet and reads a full row", () => {
    const parsed = parseSheet(csv([sale(1)]));
    expect(parsed.errors).toEqual([]);
    expect(parsed.mapping.map((m) => m.field)).toEqual([
      "sheet_row",
      "full_name",
      "phone",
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
    ]);
    expect(parsed.rows).toEqual([
      {
        sheet_row: 1,
        full_name: "Test Pupil 1",
        phone: "998900000001",
        phone_2: null,
        email: "pupil1@test.com",
        registered_on: "2025-09-01",
        region: "Toshkent",
        district: "Chilonzor",
        school: "Test School",
        plan_name: "Standard",
        amount_uzs: 150_000,
        payment_method: "Naqd",
        payment_status: "To'langan",
        starts_on: "2025-09-01",
        ends_on: "2025-10-01",
        recorded_by_name: "Test Admin",
        promo_code: null,
        note: null,
        recorded_on: null,
      },
    ]);
  });

  test("a blank cell is NULL, and the blanks are counted", () => {
    const blank = Object.fromEntries([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14].map((c) => [c, ""]));
    const parsed = parseSheet(csv([sale(1, blank), sale(2, { 9: "  " })]));
    expect(parsed.errors).toEqual([]);
    const [first, second] = parsed.rows;
    expect(first).toEqual({
      sheet_row: 1,
      full_name: "Test Pupil 1",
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
    });
    expect(second!.amount_uzs).toBeNull();
    expect(parsed.blanks.amount_uzs).toBe(2);
    expect(parsed.blanks.phone).toBe(1);
    expect(parsed.blanks.phone_2).toBe(2);
  });

  test("skips an empty row, and refuses a sale with no ID or no name", () => {
    const empty = HEADER.map(() => "");
    const parsed = parseSheet(csv([sale(1), empty, sale(2, { 0: "" }), sale(3, { 1: "" }), sale(4, { 0: "four" })]));
    expect(parsed.blankRows).toBe(1);
    expect(parsed.errors.map((e) => [e.row, e.id, e.reason])).toEqual([
      [4, null, "a sale with no ID"],
      [5, 3, "a sale with no name"],
      [6, null, "an ID that is not a positive whole number"],
    ]);
  });

  test("a row with an ID and nothing else is numbered ahead, not a sale, and is skipped", () => {
    const numbered = (id: number) => HEADER.map((_, col) => (col === 0 ? String(id) : ""));
    const parsed = parseSheet(csv([sale(1), sale(2), numbered(3), numbered(4), [...numbered(5), ""]]));
    expect(parsed.errors).toEqual([]);
    expect(parsed.rows.map((r) => r.sheet_row)).toEqual([1, 2]);
    expect(parsed.numberedRows).toBe(3);
    expect(parsed.blankRows).toBe(0);

    // One cell more than the ID and it is a sale again - a sale with no name.
    const started = parseSheet(csv([sale(1), [...numbered(2).slice(0, 9), "150 000", ...numbered(2).slice(10)]]));
    expect(started.errors.map((e) => [e.row, e.id, e.reason])).toEqual([[3, 2, "a sale with no name"]]);
    expect(started.numberedRows).toBe(0);
  });

  test("only a number alone in the ID cell is numbered ahead - anything else there is refused", () => {
    const lone = (text: string) => HEADER.map((_, col) => (col === 0 ? text : ""));
    const parsed = parseSheet(
      csv([sale(1), lone("Jami"), lone("0"), lone("-3"), lone("Test Pupil 9 +998900000009"), lone("1"), lone("7"), lone("7")]),
    );
    expect(parsed.errors.map((e) => [e.row, e.id, e.reason])).toEqual([
      [3, null, "an ID that is not a positive whole number"],
      [4, null, "an ID that is not a positive whole number"],
      [5, null, "an ID that is not a positive whole number"],
      [6, null, "an ID that is not a positive whole number"],
      [7, 1, "the same ID as row 2"],
      [9, 7, "the same ID as row 8"],
    ]);
    expect(parsed.numberedRows).toBe(1);

    // And the other way round: a sale that takes a number already handed out ahead.
    const late = parseSheet(csv([lone("2"), sale(2)]));
    expect(late.errors.map((e) => [e.row, e.id, e.reason])).toEqual([[3, 2, "the same ID as row 2"]]);
  });

  test("reads the promo code, the note and the date the row was written", () => {
    const header = [...HEADER, "Ishlatilgan promokod / Chegirma", "Izoh / Chek raqami (Tranzaksiya ID)", "Yaratilgan sana"];
    const parsed = parseSheet(
      csv([[...sale(1), "TEST-PROMO-10", "Test receipt 0001", "30.08.2025"], [...sale(2), "", "", ""]], header),
    );
    expect(parsed.errors).toEqual([]);
    expect(parsed.mapping.slice(-3)).toEqual([
      { header: "Ishlatilgan promokod / Chegirma", field: "promo_code" },
      { header: "Izoh / Chek raqami (Tranzaksiya ID)", field: "note" },
      { header: "Yaratilgan sana", field: "recorded_on" },
    ]);
    expect(parsed.rows[0]).toMatchObject({ promo_code: "TEST-PROMO-10", note: "Test receipt 0001", recorded_on: "2025-08-30" });
    expect(parsed.rows[1]).toMatchObject({ promo_code: null, note: null, recorded_on: null });
    expect(parsed.blanks).toMatchObject({ promo_code: 1, note: 1, recorded_on: 1 });

    const unreadable = parseSheet(csv([[...sale(1), "", "x".repeat(1001), "30 avgust"]], header));
    expect(unreadable.errors.map((e) => [e.column, e.reason])).toEqual([
      ["Yaratilgan sana", "not a date"],
      ["Izoh / Chek raqami (Tranzaksiya ID)", "longer than the 1000 characters the table holds"],
    ]);
  });

  test("refuses the same ID twice", () => {
    const parsed = parseSheet(csv([sale(7), sale(7, { 1: "Test Pupil Other" })]));
    expect(parsed.errors).toEqual([{ row: 3, id: 7, column: "ID", reason: "the same ID as row 2" }]);
  });

  test("one unreadable cell refuses the row, addressed by row, ID and column", () => {
    const parsed = parseSheet(csv([sale(1), sale(2, { 13: "31.02.2025" })]));
    expect(parsed.errors).toEqual([{ row: 3, id: 2, column: "Tugash sanasi", reason: "no such day in the calendar" }]);
  });

  test("a filled column nobody mapped refuses the import until it is named", () => {
    const header = [...HEADER, "Manba"];
    const rows = [[...sale(1), "Test source"]];
    const refused = parseSheet(csv(rows, header));
    expect(refused.errors).toHaveLength(1);
    expect(refused.errors[0]!.column).toBe("Manba");
    expect(refused.errors[0]!.reason).toMatch(/--ignore-column "Manba"/);

    const accepted = parseSheet(csv(rows, header), { ignoreColumns: ["manba"] });
    expect(accepted.errors).toEqual([]);
    expect(accepted.skippedColumns).toEqual([{ header: "Manba", why: "ignored" }]);
  });

  test("a filled column whose title is not in Latin letters, or is missing, can still be left out", () => {
    const header = [...HEADER, CYRILLIC_IZOH, ""];
    const rows = [[...sale(1), "Test note", "Test note"]];
    const refused = parseSheet(csv(rows, header));
    expect(refused.errors.map((e) => e.column)).toEqual([CYRILLIC_IZOH, "(untitled column 17)"]);
    expect(refused.errors[0]!.reason).toContain(`--ignore-column "${CYRILLIC_IZOH}"`);
    expect(refused.errors[1]!.reason).toContain('--ignore-column "(untitled column 17)"');

    const accepted = parseSheet(csv(rows, header), { ignoreColumns: [CYRILLIC_IZOH.toUpperCase(), "(Untitled column 17)"] });
    expect(accepted.errors).toEqual([]);
    expect(accepted.skippedColumns).toEqual([
      { header: CYRILLIC_IZOH, why: "ignored" },
      { header: "(untitled column 17)", why: "ignored" },
    ]);
    // Asking to ignore one such column does not ignore every other one that normalizes to "".
    expect(parseSheet(csv(rows, header), { ignoreColumns: [CYRILLIC_IZOH] }).errors.map((e) => e.column)).toEqual([
      "(untitled column 17)",
    ]);
  });

  test("an empty column nobody mapped is skipped without being asked", () => {
    const parsed = parseSheet(csv([[...sale(1), ""]], [...HEADER, ""]));
    expect(parsed.errors).toEqual([]);
    expect(parsed.skippedColumns).toEqual([{ header: "(untitled column 16)", why: "empty" }]);
  });

  test("cells beyond the last header are a column without a title", () => {
    const parsed = parseSheet(csv([[...sale(1), "stray"]]));
    expect(parsed.errors.map((e) => e.row)).toEqual([2]);
  });

  test("two columns that both look like the same field are refused", () => {
    const header = [...HEADER.slice(0, 3), "Telefon 2", ...HEADER.slice(3)];
    const row = [...sale(1).slice(0, 3), "", ...sale(1).slice(3)];
    const parsed = parseSheet(csv([row], header));
    expect(parsed.errors[0]!.reason).toMatch(/look like phone/);
  });

  test("a sheet without an ID column is refused before any row is read", () => {
    const parsed = parseSheet(csv([["x"]], ["Something"]));
    expect(parsed.errors).toHaveLength(1);
    expect(parsed.errors[0]!.reason).toMatch(/no column titled ID/);
  });

  test("a sheet with an ID but no name column is refused before any row is read", () => {
    const parsed = parseSheet(csv([["1", "x"]], ["ID", "Something"]));
    expect(parsed.errors.map((e) => e.column)).toEqual(["Something", "full_name"]);
  });

  test("a sale in row 1, where the header should be, is not read back as column titles", () => {
    const secrets = { 1: "Test Secretname Pupil", 2: "+998 90 123 45 67", 3: "secret.pupil@test.com", 7: "Secret School", 14: "Secret Admin" };
    const [first, ...rest] = [sale(1, secrets), sale(2), sale(3)];
    const parsed = parseSheet(csv(rest, first));
    expect(parsed.rows).toEqual([]);
    expect(parsed.mapping).toEqual([]);
    expect(parsed.skippedColumns).toEqual([]);
    expect(parsed.errors).toHaveLength(1);
    expect(parsed.errors[0]!.reason).toMatch(/row 1 is not a header/);
    const said = JSON.stringify(parsed);
    for (const secret of [...Object.values(secrets), "Secretname", "901234567", "School", "Admin"]) {
      expect(said).not.toContain(secret);
    }
  });

  test("notes, without refusing, a sale that ends before it starts and an address used twice", () => {
    const parsed = parseSheet(csv([sale(1, { 12: "01.10.2025", 13: "01.09.2025" }), sale(2, { 3: "pupil1@test.com" })]));
    expect(parsed.errors).toEqual([]);
    expect(parsed.warnings).toEqual([
      "1 row(s) end before they start: rows 2",
      "1 email address(es) appear on more than one row: rows 2+3",
    ]);
  });

  test("names, by row only, the sales whose number is not Uzbek", () => {
    const parsed = parseSheet(
      csv([sale(1), sale(2, { 2: "+90 555 000 00 02" }), sale(3), sale(4, { 2: "+998 90 000 00 04, +380 50 000 0004" })]),
    );
    expect(parsed.errors).toEqual([]);
    expect(parsed.warnings).toEqual(["2 row(s) have a phone number that is not Uzbek (no 998) - check the country code: rows 3, 5"]);
  });

  test("never repeats what a cell said", () => {
    const secretName = "Test Secretname Pupil";
    const secretPhone = "123 45";
    const secretMail = "secret-address.test.com";
    const parsed = parseSheet(
      csv([
        sale(1, { 1: secretName, 2: secretPhone }),
        sale(2, { 3: secretMail }),
        sale(3, { 9: "Secret sum" }),
        sale(3, { 1: secretName }),
      ]),
    );
    expect(parsed.errors.length).toBeGreaterThanOrEqual(4);
    const said = JSON.stringify([parsed.errors, parsed.warnings]);
    for (const secret of [secretName, "Secretname", secretPhone, "12345", secretMail, "Secret sum"]) {
      expect(said).not.toContain(secret);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// The loader and the trigger - against the local database
// ---------------------------------------------------------------------------------------------

const SOURCE_PREFIX = "bun-test-";
let sourceSeq = 0;
const nextSource = () => `${SOURCE_PREFIX}${process.pid}-${++sourceSeq}`;

function row(id: number, overrides: Partial<SaleRow> = {}): SaleRow {
  return {
    sheet_row: id,
    full_name: `Test Pupil ${id}`,
    phone: `99890000000${id % 10}`,
    phone_2: null,
    email: `pupil${id}@test.com`,
    registered_on: "2025-09-01",
    region: "Toshkent",
    district: "Chilonzor",
    school: "Test School",
    plan_name: "Standard",
    amount_uzs: 150_000,
    payment_method: "Naqd",
    payment_status: "To'langan",
    starts_on: "2025-09-01",
    ends_on: "2025-10-01",
    recorded_by_name: "Test Admin",
    promo_code: null,
    note: null,
    recorded_on: null,
    ...overrides,
  };
}

async function rowsOf(source: string) {
  return sql.unsafe(
    `SELECT sheet_row, full_name, phone, phone_2, email, district, school, region, amount_uzs,
            plan_name, user_id, personal_data_removed_at, registered_on::text AS registered_on,
            promo_code, note, recorded_on::text AS recorded_on
       FROM manual_sales WHERE source = $1 ORDER BY sheet_row`,
    [source],
  );
}

describe("loadSales", () => {
  afterEach(async () => {
    await sql.unsafe("DELETE FROM manual_sales WHERE source LIKE $1", [`${SOURCE_PREFIX}%`]);
    await cleanup();
  });
  afterAll(async () => {
    await sql.unsafe("DELETE FROM manual_sales WHERE source LIKE $1", [`${SOURCE_PREFIX}%`]);
  });

  test("a dry run does everything and keeps nothing", async () => {
    const source = nextSource();
    const report = await loadSales(sql, [row(1), row(2)], { source, commit: false, updateChanged: false });
    expect(report).toMatchObject({ committed: false, refused: null, inserted: 2, totalRows: 2, totalAmount: 300_000 });
    expect(await rowsOf(source)).toHaveLength(0);
  });

  test("inserts, stores blanks as NULL, and a second run of the same sheet changes nothing", async () => {
    const source = nextSource();
    const sparse = row(2, { phone: null, email: null, amount_uzs: null, registered_on: null, school: null });
    const first = await loadSales(sql, [row(1), sparse], { source, commit: true, updateChanged: false });
    expect(first).toMatchObject({ committed: true, inserted: 2, same: 0, totalRows: 2, totalAmount: 150_000 });

    const stored = await rowsOf(source);
    expect(stored[1]).toMatchObject({ phone: null, email: null, amount_uzs: null, registered_on: null, school: null });
    expect(stored[0]).toMatchObject({ registered_on: "2025-09-01", amount_uzs: 150_000 });

    const again = await loadSales(sql, [row(1), sparse], { source, commit: true, updateChanged: false });
    expect(again).toMatchObject({ inserted: 0, same: 2, changed: [], totalRows: 2 });
  });

  test("a row that now reads differently refuses the whole run, new rows included", async () => {
    const source = nextSource();
    await loadSales(sql, [row(1)], { source, commit: true, updateChanged: false });

    const edited = row(1, { amount_uzs: 200_000, ends_on: "2025-11-01" });
    const refused = await loadSales(sql, [edited, row(2)], { source, commit: true, updateChanged: false });
    expect(refused.committed).toBe(false);
    expect(refused.refused).toMatch(/--update-changed/);
    expect(refused.changed).toEqual([{ sheet_row: 1, fields: ["amount_uzs", "ends_on"] }]);
    expect(await rowsOf(source)).toHaveLength(1);
    expect((await rowsOf(source))[0]!.amount_uzs).toBe(150_000);

    const updated = await loadSales(sql, [edited, row(2)], { source, commit: true, updateChanged: true });
    expect(updated).toMatchObject({ committed: true, inserted: 1, updated: 1, totalRows: 2, totalAmount: 350_000 });
  });

  test("stores the promo code, the note and the date the row was written, and compares on them", async () => {
    const source = nextSource();
    const noted = row(1, { promo_code: "TEST-PROMO-10", note: "Test receipt 0001", recorded_on: "2025-08-30" });
    await loadSales(sql, [noted, row(2)], { source, commit: true, updateChanged: false });
    expect((await rowsOf(source))[0]).toMatchObject({ promo_code: "TEST-PROMO-10", note: "Test receipt 0001", recorded_on: "2025-08-30" });

    const again = await loadSales(sql, [noted, row(2)], { source, commit: true, updateChanged: false });
    expect(again).toMatchObject({ inserted: 0, same: 2, changed: [] });
    const renoted = await loadSales(sql, [{ ...noted, note: "Test receipt 0002" }, row(2)], { source, commit: true, updateChanged: false });
    expect(renoted.changed).toEqual([{ sheet_row: 1, fields: ["note"] }]);
  });

  test("a row the sheet no longer has is reported and kept", async () => {
    const source = nextSource();
    await loadSales(sql, [row(1), row(2), row(3)], { source, commit: true, updateChanged: false });
    const report = await loadSales(sql, [row(1)], { source, commit: true, updateChanged: false });
    expect(report.missing).toEqual([2, 3]);
    expect(await rowsOf(source)).toHaveLength(3);
  });

  test("two sources never share a row", async () => {
    const [a, b] = [nextSource(), nextSource()];
    await loadSales(sql, [row(1)], { source: a, commit: true, updateChanged: false });
    const report = await loadSales(sql, [row(1)], { source: b, commit: true, updateChanged: false });
    expect(report).toMatchObject({ inserted: 1, same: 0 });
  });

  test("the admin panel's source is refused, and nothing is written under it", async () => {
    const countPanel = async () =>
      Number((await sql.unsafe("SELECT count(*)::int AS n FROM manual_sales WHERE source = 'admin_panel'"))[0]!.n);
    const before = await countPanel();
    const report = await loadSales(sql, [row(1), row(2)], { source: "admin_panel", commit: true, updateChanged: true });
    expect(report.committed).toBe(false);
    expect(report.refused).toMatch(/reserved/);
    expect(report.inserted).toBe(0);
    expect(await countPanel()).toBe(before);
  });
});

describe("closing an account forgets the person in the sales ledger", () => {
  afterEach(async () => {
    await sql.unsafe("DELETE FROM manual_sales WHERE source LIKE $1", [`${SOURCE_PREFIX}%`]);
    await cleanup();
  });

  test("a linked sale loses the name, numbers, address, school, note and receipt, and keeps the sale", async () => {
    const source = nextSource();
    const pupil = await createUser({ email: "ledger-linked@test.com", full_name: "Test Pupil" });
    const operator = await createUser({ email: "ledger-operator@test.com", full_name: "Test Admin", role: "ADMIN" });
    // The note is free text - in practice a receipt number, but nothing stops a name being typed there.
    const receipt = { promo_code: "TEST-PROMO-10", note: "Test receipt 0001", recorded_on: "2025-08-30" };
    await loadSales(sql, [row(1, { phone_2: "998900000009", email: null, ...receipt }), row(2, receipt)], {
      source,
      commit: true,
      updateChanged: false,
    });
    // What a panel sale carries on top of a sheet row. The loader never writes these, so set by hand.
    await sql.unsafe(
      `UPDATE manual_sales
          SET user_id = $1, operator_id = $3, receipt_or_transaction_id = 'Test cheque 0001', created_account = TRUE
        WHERE source = $2 AND sheet_row IN (1, 2)`,
      [pupil.id, source, operator.id],
    );
    await sql.unsafe("UPDATE manual_sales SET user_id = NULL WHERE source = $1 AND sheet_row = 2", [source]);

    await db.delete(schema.users).where(eq(schema.users.id, pupil.id));

    const panel = await sql.unsafe(
      `SELECT receipt_or_transaction_id, operator_id, created_account
         FROM manual_sales WHERE source = $1 ORDER BY sheet_row`,
      [source],
    );
    expect(panel[0]).toMatchObject({ receipt_or_transaction_id: null, operator_id: operator.id, created_account: true });
    expect(panel[1]).toMatchObject({ receipt_or_transaction_id: "Test cheque 0001", operator_id: operator.id });

    const [forgotten, untouched] = await rowsOf(source);
    expect(forgotten).toMatchObject({
      full_name: null,
      phone: null,
      phone_2: null,
      email: null,
      district: null,
      school: null,
      note: null,
      user_id: null,
      region: "Toshkent",
      plan_name: "Standard",
      amount_uzs: 150_000,
      registered_on: "2025-09-01",
      promo_code: "TEST-PROMO-10",
      recorded_on: "2025-08-30",
    });
    expect(forgotten!.personal_data_removed_at).not.toBeNull();
    expect(untouched).toMatchObject({ full_name: "Test Pupil 2", note: "Test receipt 0001", personal_data_removed_at: null });
  });

  test("a sale carrying the account's address is forgotten even though nothing linked it", async () => {
    const source = nextSource();
    const pupil = await createUser({ email: "ledger-unlinked@test.com", full_name: "Test Pupil" });
    await loadSales(sql, [row(1, { email: "ledger-unlinked@test.com" }), row(2)], { source, commit: true, updateChanged: false });

    await db.delete(schema.users).where(eq(schema.users.id, pupil.id));

    const [forgotten, untouched] = await rowsOf(source);
    expect(forgotten).toMatchObject({ full_name: null, email: null, amount_uzs: 150_000 });
    expect(untouched!.full_name).toBe("Test Pupil 2");
  });

  test("the next import of the sheet does not bring the person back", async () => {
    const source = nextSource();
    const pupil = await createUser({ email: "ledger-return@test.com", full_name: "Test Pupil" });
    const sheet = [row(1, { email: "ledger-return@test.com" }), row(2)];
    await loadSales(sql, sheet, { source, commit: true, updateChanged: false });
    await db.delete(schema.users).where(eq(schema.users.id, pupil.id));

    const report = await loadSales(sql, sheet, { source, commit: true, updateChanged: true });
    expect(report).toMatchObject({ inserted: 0, updated: 0, same: 1, forgotten: [1] });
    expect((await rowsOf(source))[0]!.full_name).toBeNull();
  });

  test("a sale carrying the account's phone number is forgotten, however the number was typed", async () => {
    const source = nextSource();
    const pupil = await createUser({ email: "ledger-phone@test.com", full_name: "Test Pupil" });
    await db.update(schema.users).set({ phone: "+998 (90) 000-00-07" }).where(eq(schema.users.id, pupil.id));
    await loadSales(
      sql,
      [row(1, { phone: "998900000007", email: null }), row(2, { phone: null, phone_2: "998900000007", email: null }), row(3)],
      { source, commit: true, updateChanged: false },
    );

    await db.delete(schema.users).where(eq(schema.users.id, pupil.id));

    const [first, second, untouched] = await rowsOf(source);
    expect(first).toMatchObject({ full_name: null, phone: null, amount_uzs: 150_000 });
    expect(second).toMatchObject({ full_name: null, phone_2: null, amount_uzs: 150_000 });
    expect(untouched).toMatchObject({ full_name: "Test Pupil 3", personal_data_removed_at: null });
  });

  test("a nine-digit local number is the same number with 998 in front", async () => {
    const source = nextSource();
    const pupil = await createUser({ email: "ledger-local@test.com", full_name: "Test Pupil" });
    await db.update(schema.users).set({ phone: "90 000 00 08" }).where(eq(schema.users.id, pupil.id));
    await loadSales(sql, [row(8, { email: null }), row(2)], { source, commit: true, updateChanged: false });

    await db.delete(schema.users).where(eq(schema.users.id, pupil.id));

    const [untouched, forgotten] = await rowsOf(source);
    expect(forgotten).toMatchObject({ sheet_row: 8, full_name: null, phone: null });
    expect(untouched!.full_name).toBe("Test Pupil 2");
  });

  test("a number from abroad is matched as its digits, country code first", async () => {
    const source = nextSource();
    const pupil = await createUser({ email: "ledger-abroad@test.com", full_name: "Test Pupil" });
    await db.update(schema.users).set({ phone: "+90 (555) 000-00-01" }).where(eq(schema.users.id, pupil.id));
    await loadSales(sql, [row(1, { phone: "905550000001", email: null }), row(2)], { source, commit: true, updateChanged: false });

    await db.delete(schema.users).where(eq(schema.users.id, pupil.id));

    const [forgotten, untouched] = await rowsOf(source);
    expect(forgotten).toMatchObject({ full_name: null, phone: null, amount_uzs: 150_000 });
    expect(untouched).toMatchObject({ full_name: "Test Pupil 2", personal_data_removed_at: null });
  });

  test("a sale written under the parent's number is forgotten with the pupil's account", async () => {
    const source = nextSource();
    const pupil = await createUser({ email: "ledger-parent@test.com", full_name: "Test Pupil" });
    await db
      .update(schema.users)
      .set({ phone: "+998 90 000 00 09", parent_phone: "+998 (93) 000-00-21" })
      .where(eq(schema.users.id, pupil.id));
    await loadSales(sql, [row(1, { phone: "998930000021", email: null }), row(2)], { source, commit: true, updateChanged: false });

    await db.delete(schema.users).where(eq(schema.users.id, pupil.id));

    const [forgotten, untouched] = await rowsOf(source);
    expect(forgotten).toMatchObject({ full_name: null, phone: null, school: null, note: null, amount_uzs: 150_000 });
    expect(untouched).toMatchObject({ full_name: "Test Pupil 2", personal_data_removed_at: null });
  });

  test("an account's number is found however it was typed, and so is a second number beside it", async () => {
    const source = nextSource();
    const typed = [
      "8 90 000 00 03", // the trunk 8 in front of a local number
      "0 90 000 00 04", // a trunk 0
      "00998 90 000 00 05", // 00 for the +
      "+44 (0) 7911 000006", // a (0) trunk inside an international number
      "+998 90 000 00 09, +998 91 000 00 07", // two numbers, split where the loader splits them
    ];
    const pupils: number[] = [];
    for (const [i, phone] of typed.entries()) {
      const pupil = await createUser({ email: `ledger-typed${i}@test.com`, full_name: "Test Pupil" });
      await db.update(schema.users).set({ phone }).where(eq(schema.users.id, pupil.id));
      pupils.push(pupil.id);
    }
    await loadSales(
      sql,
      [
        row(1),
        row(3, { email: null }),
        row(4, { email: null }),
        row(5, { email: null }),
        row(6, { phone: "447911000006", email: null }),
        row(7, { phone: null, phone_2: "998910000007", email: null }),
      ],
      { source, commit: true, updateChanged: false },
    );

    for (const id of pupils) await db.delete(schema.users).where(eq(schema.users.id, id));

    const [untouched, ...forgotten] = await rowsOf(source);
    expect(untouched).toMatchObject({ sheet_row: 1, full_name: "Test Pupil 1", personal_data_removed_at: null });
    expect(forgotten.map((r) => [r.sheet_row, r.full_name, r.phone, r.phone_2])).toEqual([
      [3, null, null, null],
      [4, null, null, null],
      [5, null, null, null],
      [6, null, null, null],
      [7, null, null, null],
    ]);
  });

  test("a number that is not a whole one matches nothing, even a sale holding the same digits", async () => {
    const source = nextSource();
    const pupil = await createUser({ email: "ledger-short@test.com", full_name: "Test Pupil" });
    // Too short, one digit short of the shortest, one past the longest. The loader never stores
    // numbers like these, so they are handed to it directly: what is under test is the trigger's
    // own guard, which only a sale holding exactly those digits can show.
    await db.update(schema.users).set({ phone: "123-4567, 12345 67890, 9989000000012345" }).where(eq(schema.users.id, pupil.id));
    await loadSales(
      sql,
      [
        row(1, { phone: "1234567", email: null }),
        row(2, { phone: "1234567890", email: null }),
        row(3, { phone: "9989000000012345", email: null }),
      ],
      { source, commit: true, updateChanged: false },
    );

    await db.delete(schema.users).where(eq(schema.users.id, pupil.id));

    expect((await rowsOf(source)).map((r) => [r.sheet_row, r.full_name, r.personal_data_removed_at])).toEqual([
      [1, "Test Pupil 1", null],
      [2, "Test Pupil 2", null],
      [3, "Test Pupil 3", null],
    ]);
  });

  // The DELETE that deleteUserAccount() runs for DELETE /users/me, in a transaction marked as
  // the pupil's own.
  const closeOwnAccount = (id: number) =>
    sql.begin(async (tx) => {
      await tx`SELECT set_config('sat.delete_origin', 'self', true)`;
      await tx`DELETE FROM users WHERE id = ${id}`;
    });

  test("a pupil closing their own account forgets the sales linked to it, and not a stranger's", async () => {
    const source = nextSource();
    // Registration checks neither the address nor the numbers, and the pupil may type any numbers
    // into their profile - here, the ones on two sales that are not theirs.
    const pupil = await createUser({ email: "ledger-self@test.com", full_name: "Test Pupil", is_verified: false });
    await db
      .update(schema.users)
      .set({ phone: "+998 90 000 00 01", parent_phone: "+998 90 000 00 02" })
      .where(eq(schema.users.id, pupil.id));
    await loadSales(
      sql,
      [row(1, { email: null }), row(2, { email: null }), row(3, { phone: null, email: "ledger-self@test.com" }), row(4, { phone: null, email: null })],
      { source, commit: true, updateChanged: false },
    );
    await sql.unsafe("UPDATE manual_sales SET user_id = $1 WHERE source = $2 AND sheet_row = 4", [pupil.id, source]);

    await closeOwnAccount(pupil.id);

    const [byPhone, byParentPhone, byAddress, linked] = await rowsOf(source);
    expect(byPhone).toMatchObject({ full_name: "Test Pupil 1", phone: "998900000001", personal_data_removed_at: null });
    expect(byParentPhone).toMatchObject({ full_name: "Test Pupil 2", phone: "998900000002", personal_data_removed_at: null });
    expect(byAddress).toMatchObject({ full_name: "Test Pupil 3", email: "ledger-self@test.com", personal_data_removed_at: null });
    expect(linked).toMatchObject({ full_name: null, user_id: null, amount_uzs: 150_000 });
    expect(linked!.personal_data_removed_at).not.toBeNull();
  });

  test("closing their own account still forgets a sale under an address an admin has verified", async () => {
    const source = nextSource();
    const pupil = await createUser({ email: "ledger-verified@test.com", full_name: "Test Pupil", is_verified: true });
    await loadSales(sql, [row(1, { email: "ledger-verified@test.com" }), row(2)], { source, commit: true, updateChanged: false });

    await closeOwnAccount(pupil.id);

    const [forgotten, untouched] = await rowsOf(source);
    expect(forgotten).toMatchObject({ full_name: null, email: null, amount_uzs: 150_000 });
    expect(untouched).toMatchObject({ full_name: "Test Pupil 2", personal_data_removed_at: null });
  });

  test("the mark lasts only as long as its transaction, so the next delete matches in full", async () => {
    const source = nextSource();
    const first = await createUser({ email: "ledger-first@test.com", is_verified: false });
    const second = await createUser({ email: "ledger-second@test.com", full_name: "Test Pupil" });
    await db.update(schema.users).set({ phone: "+998 90 000 00 01" }).where(eq(schema.users.id, second.id));
    await loadSales(sql, [row(1, { email: null }), row(2)], { source, commit: true, updateChanged: false });

    await closeOwnAccount(first.id);
    await db.delete(schema.users).where(eq(schema.users.id, second.id));

    const [forgotten, untouched] = await rowsOf(source);
    expect(forgotten).toMatchObject({ full_name: null, phone: null, amount_uzs: 150_000 });
    expect(untouched).toMatchObject({ full_name: "Test Pupil 2", personal_data_removed_at: null });
  });

  test("an account with no sales is deleted as before", async () => {
    const pupil = await createUser({ email: "ledger-none@test.com" });
    await db.delete(schema.users).where(eq(schema.users.id, pupil.id));
    expect(await db.select().from(schema.users).where(eq(schema.users.id, pupil.id))).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------------------------
// The command line
// ---------------------------------------------------------------------------------------------

describe("import:manual-sales", () => {
  test("a switch given a value is refused, so --commit=false never commits", async () => {
    for (const flag of ["--commit=false", "--update-changed=no"]) {
      const run = Bun.spawn([process.execPath, "run", "src/modules/manualSales/cli.ts", "--csv", "no-such-file.csv", flag], {
        cwd: `${import.meta.dir}/..`,
        stdout: "pipe",
        stderr: "pipe",
      });
      const [code, stderr] = await Promise.all([run.exited, new Response(run.stderr).text()]);
      expect(code).toBe(1);
      expect(stderr).toContain(`${flag.split("=")[0]} takes no value`);
    }
  });
});

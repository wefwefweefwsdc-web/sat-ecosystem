/**
 * The Kassa: the cashier's ledger of payments by channel (packages/contracts/src/kassa.ts).
 * Raw SQL over `kassa_payments`, which schema.ts does not describe - the manual_sales idiom.
 *
 * A payment here grants nothing. Every read skips soft-deleted rows; a delete is an admin's and
 * only stamps `deleted_at`, so a month the accountant already exported cannot quietly change
 * without the row still saying who removed what, and when.
 *
 * Errors: Drizzle's message embeds the bound params - pupils' names and phones - and onError
 * forwards an unhandled one to the alert chat. So every DB failure is either mapped to an
 * ApiError or rethrown as a fresh Error naming only the SQLSTATE.
 */
import { sql, type SQL } from "drizzle-orm";
import {
  KASSA_CHANNELS,
  type KassaChannelSums,
  type KassaCreateResult,
  type KassaExportQuery,
  type KassaListQuery,
  type KassaManagerSums,
  type KassaPayment,
  type KassaPaymentCreate,
  type KassaPaymentList,
  type KassaPeriod,
  type KassaSummary,
  type KassaSummaryQuery,
  type KassaSums,
} from "@sat/contracts";
import { db } from "../../db/client";
import { ApiError, badRequest, conflict, notFound } from "../../lib/errors";
import { pgErrorOf } from "../../lib/pgError";
import { iso } from "../../lib/serialize";
import type { DbUser } from "../users/serialize";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Ex = typeof db | Tx;

const INT4_MAX = 2_147_483_647;
const BAD_CHARACTER = "Matnda yaroqsiz belgi bor: uni o'chirib, qayta kiriting";
const NOT_FOUND = "To'lov topilmadi";

/** The cashiers' calendar: a payment taken at 00:30 in Tashkent belongs to that day, not UTC's. */
const TODAY = sql`(now() AT TIME ZONE 'Asia/Tashkent')::date`;

async function rows<T>(ex: Ex, query: SQL): Promise<T[]> {
  return (await ex.execute(query)) as unknown as T[];
}

/** `%term%` for LIKE, with the term's own `\`, `%` and `_` matched literally (default ESCAPE). */
function likeContains(term: string): string {
  return `%${term.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
}

async function advisoryLock(tx: Tx, key: string): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${key}))`);
}

// ---------------------------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------------------------

const SELECT_PAYMENT = sql.raw(`SELECT kp.id, kp.channel, kp.product, kp.student_name, kp.phone,
  kp.manager_name, kp.amount::text AS amount, kp.currency, kp.method, kp.paid_on::text AS paid_on,
  kp.note, kp.created_by_id, COALESCE(u.full_name, u.email) AS created_by_name,
  kp.created_at::text AS created_at
  FROM kassa_payments kp LEFT JOIN users u ON u.id = kp.created_by_id`);

interface RawPayment {
  id: number;
  channel: KassaPayment["channel"];
  product: string | null;
  student_name: string;
  phone: string | null;
  manager_name: string;
  /** NUMERIC comes back from postgres-js as text. */
  amount: string;
  currency: KassaPayment["currency"];
  method: KassaPayment["method"];
  paid_on: string;
  note: string | null;
  created_by_id: number | null;
  created_by_name: string | null;
  created_at: string;
}

function toPayment(r: RawPayment): KassaPayment {
  return {
    id: r.id,
    channel: r.channel,
    product: r.product,
    student_name: r.student_name,
    phone: r.phone,
    manager_name: r.manager_name,
    amount: Number(r.amount),
    currency: r.currency,
    method: r.method,
    paid_on: r.paid_on,
    note: r.note,
    created_by_id: r.created_by_id,
    created_by_name: r.created_by_name,
    created_at: iso(r.created_at) ?? r.created_at,
  };
}

async function paymentWhere(ex: Ex, where: SQL): Promise<KassaPayment | null> {
  const [row] = await rows<RawPayment>(ex, sql`${SELECT_PAYMENT} WHERE ${where}`);
  return row ? toPayment(row) : null;
}

/** A read's failure, with nothing of the query's params in it. */
function readFailure(what: string, err: unknown): Error {
  if (err instanceof ApiError) return err;
  const pg = pgErrorOf(err);
  if (pg?.code === "22021") return badRequest(BAD_CHARACTER);
  const name = err instanceof Error ? err.constructor.name : typeof err;
  return new Error(`kassa ${what} failed: ${name} SQLSTATE ${pg?.code ?? "none"}`);
}

// ---------------------------------------------------------------------------------------------
// The window
// ---------------------------------------------------------------------------------------------

/**
 * The period's first day and today, resolved once in the database, so the `since` reported is
 * exactly the one filtered on - even across midnight in Tashkent.
 */
async function windowOf(period: KassaPeriod): Promise<{ today: string; since: string | null }> {
  const since =
    period === "today"
      ? TODAY
      : period === "week"
        ? sql`(${TODAY} - 6)`
        : period === "month"
          ? sql`date_trunc('month', now() AT TIME ZONE 'Asia/Tashkent')::date`
          : sql`NULL::date`;
  const [w] = await rows<{ today: string; since: string | null }>(
    db,
    sql`SELECT ${TODAY}::text AS today, (${since})::text AS since`,
  );
  return w!;
}

function periodFilter(since: string | null): SQL {
  return since ? sql`kp.deleted_at IS NULL AND kp.paid_on >= ${since}::date` : sql`kp.deleted_at IS NULL`;
}

// ---------------------------------------------------------------------------------------------
// The tiles and the managers
// ---------------------------------------------------------------------------------------------

/** So'm and dollars are summed apart and never converted. */
const SUMS = sql.raw(`count(*)::int AS count,
  COALESCE(sum(kp.amount) FILTER (WHERE kp.currency = 'UZS'), 0)::text AS uzs,
  COALESCE(sum(kp.amount) FILTER (WHERE kp.currency = 'USD'), 0)::text AS usd`);

interface RawSums {
  count: number;
  uzs: string;
  usd: string;
}

function sums(r: RawSums | undefined): KassaSums {
  return r ? { count: Number(r.count), uzs: Number(r.uzs), usd: Number(r.usd) } : { count: 0, uzs: 0, usd: 0 };
}

export async function kassaSummary(q: KassaSummaryQuery): Promise<KassaSummary> {
  try {
    const w = await windowOf(q.period);
    const filter = periodFilter(w.since);
    const [byChannel, byManager, known] = await Promise.all([
      rows<RawSums & { channel: KassaChannelSums["channel"] | null; grp: number }>(
        db,
        sql`SELECT kp.channel, GROUPING(kp.channel)::int AS grp, ${SUMS}
              FROM kassa_payments kp WHERE ${filter} GROUP BY ROLLUP (kp.channel)`,
      ),
      rows<RawSums & { manager_name: string }>(
        db,
        sql`SELECT kp.manager_name, ${SUMS}
              FROM kassa_payments kp WHERE ${filter}
             GROUP BY kp.manager_name ORDER BY count(*) DESC, kp.manager_name`,
      ),
      rows<{ manager_name: string }>(
        db,
        sql`SELECT DISTINCT kp.manager_name FROM kassa_payments kp
             WHERE kp.deleted_at IS NULL ORDER BY 1 LIMIT 200`,
      ),
    ]);
    const channels: KassaChannelSums[] = KASSA_CHANNELS.map((channel) => ({
      channel,
      ...sums(byChannel.find((r) => Number(r.grp) === 0 && r.channel === channel)),
    }));
    const managers: KassaManagerSums[] = byManager.map((r) => ({ manager_name: r.manager_name, ...sums(r) }));
    return {
      period: q.period,
      since: w.since,
      today: w.today,
      channels,
      total: sums(byChannel.find((r) => Number(r.grp) === 1)),
      managers,
      known_managers: known.map((r) => r.manager_name),
    };
  } catch (err) {
    throw readFailure("summary", err);
  }
}

// ---------------------------------------------------------------------------------------------
// The journal
// ---------------------------------------------------------------------------------------------

/** Student, product, note or manager by text; the phone by its digits, four or more. */
function searchCondition(term: string): SQL {
  const like = likeContains(term);
  const any: SQL[] = [
    sql`kp.student_name ILIKE ${like}`,
    sql`coalesce(kp.product, '') ILIKE ${like}`,
    sql`coalesce(kp.note, '') ILIKE ${like}`,
    sql`kp.manager_name ILIKE ${like}`,
  ];
  const digits = term.replace(/[\s\-().+]/g, "");
  if (/^\d{4,}$/.test(digits)) any.push(sql`coalesce(kp.phone, '') LIKE ${`%${digits}%`}`);
  return sql`(${sql.join(any, sql` OR `)})`;
}

export async function listKassaPayments(q: KassaListQuery): Promise<KassaPaymentList> {
  try {
    const w = await windowOf(q.period);
    const where: SQL[] = [periodFilter(w.since)];
    if (q.channel) where.push(sql`kp.channel = ${q.channel}`);
    if (q.manager) where.push(sql`kp.manager_name = ${q.manager}`);
    if (q.search) where.push(searchCondition(q.search));
    const filter = sql.join(where, sql` AND `);
    const offset = (q.page - 1) * q.page_size;
    const [items, [totals]] = await Promise.all([
      rows<RawPayment>(
        db,
        sql`${SELECT_PAYMENT} WHERE ${filter} ORDER BY kp.paid_on DESC, kp.id DESC LIMIT ${q.page_size} OFFSET ${offset}`,
      ),
      rows<{ total: number }>(db, sql`SELECT count(*)::int AS total FROM kassa_payments kp WHERE ${filter}`),
    ]);
    const total = Number(totals?.total ?? 0);
    return {
      items: items.map(toPayment),
      total,
      page: q.page,
      page_size: q.page_size,
      total_pages: Math.floor((total + q.page_size - 1) / q.page_size),
    };
  } catch (err) {
    throw readFailure("list", err);
  }
}

// ---------------------------------------------------------------------------------------------
// The accountant's CSV
// ---------------------------------------------------------------------------------------------

const CSV_HEADER = "date;channel;student;phone;product;manager;method;amount;currency;note";

/**
 * One quoted cell. A cell a spreadsheet would run as a formula (`=`, `+`, `-`, `@`, or a tab or
 * CR in front of one) gets a leading `'`, unless it is a plain number; the names and notes here
 * are typed by people, and the file is opened by someone else.
 */
function csvCell(value: string | null): string {
  if (value === null) return '""';
  let s = value;
  if (/^[=+\-@\t\r]/.test(s) && !/^[+-]?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

export async function exportKassaCsv(q: KassaExportQuery): Promise<{ filename: string; body: string }> {
  try {
    const w = await windowOf(q.period);
    const list = await rows<RawPayment>(
      db,
      sql`${SELECT_PAYMENT} WHERE ${periodFilter(w.since)} ORDER BY kp.paid_on ASC, kp.id ASC`,
    );
    const lines = list
      .map(toPayment)
      .map((p) =>
        [p.paid_on, p.channel, p.student_name, p.phone, p.product, p.manager_name, p.method, String(p.amount), p.currency, p.note]
          .map(csvCell)
          .join(";"),
      );
    // The BOM makes Excel read the file as UTF-8, so Cyrillic and o'zbek names survive.
    return {
      filename: `sat-kassa-${q.period}-${w.today}.csv`,
      body: "﻿" + [CSV_HEADER, ...lines].join("\r\n") + "\r\n",
    };
  } catch (err) {
    throw readFailure("export", err);
  }
}

// ---------------------------------------------------------------------------------------------
// Recording and removing
// ---------------------------------------------------------------------------------------------

type PaymentOutcome = { status: 200 | 201; result: KassaCreateResult };

function paymentFailure(err: unknown): Error {
  if (err instanceof ApiError) return err;
  const pg = pgErrorOf(err);
  switch (pg?.code) {
    case "23514":
    case "22001":
    case "22003":
    case "22007":
    case "22008":
    case "22P02":
      return badRequest("To'lov saqlanmadi: maydonlardan biri ruxsat etilgan qiymatdan tashqarida");
    case "22021":
      return badRequest(BAD_CHARACTER);
    case "23503":
      return conflict("Akkauntingiz shu orada o'chirilgan: qayta kiring");
    case "40P01":
    case "55P03":
    case "40001":
      return conflict("Bir vaqtda boshqa amal bajarildi. Qayta urinib ko'ring");
  }
  const name = err instanceof Error ? err.constructor.name : typeof err;
  return new Error(`kassa payment failed: ${name} SQLSTATE ${pg?.code ?? "none"} ${pg?.constraint ?? ""}`.trim());
}

/** A request id already saved - deleted since or not - is that payment, answered again. */
async function replayOf(ex: Ex, requestId: string): Promise<PaymentOutcome | null> {
  const payment = await paymentWhere(ex, sql`kp.request_id = ${requestId}::uuid`);
  return payment ? { status: 200, result: { payment, replayed: true } } : null;
}

async function recordPayment(tx: Tx, user: DbUser, body: KassaPaymentCreate): Promise<PaymentOutcome> {
  await advisoryLock(tx, `kassa:req:${body.request_id}`);
  const prior = await replayOf(tx, body.request_id);
  if (prior) return prior;

  // The contract refuses a missing date; its output type cannot say so.
  const paidOn = body.paid_on!;
  const [when] = await rows<{ future: boolean }>(tx, sql`SELECT ${paidOn}::date > ${TODAY} AS future`);
  if (when?.future) throw badRequest("To'lov sanasi kelajakda bo'lishi mumkin emas");

  const [inserted] = await rows<{ id: number }>(
    tx,
    sql`INSERT INTO kassa_payments
          (channel, product, student_name, phone, manager_name, amount, currency, method, paid_on, note,
           created_by_id, request_id)
        VALUES (${body.channel}, ${body.product}, ${body.student_name}, ${body.phone}, ${body.manager_name},
                ${String(body.amount)}::numeric, ${body.currency}, ${body.method}, ${paidOn}::date, ${body.note},
                ${user.id}, ${body.request_id}::uuid)
        RETURNING id`,
  );
  const payment = await paymentWhere(tx, sql`kp.id = ${inserted!.id}`);
  return { status: 201, result: { payment: payment!, replayed: false } };
}

export async function createKassaPayment(user: DbUser, body: KassaPaymentCreate): Promise<PaymentOutcome> {
  try {
    return await db.transaction((tx) => recordPayment(tx, user, body), { isolationLevel: "read committed" });
  } catch (err) {
    const pg = pgErrorOf(err);
    // The advisory lock makes this unreachable in practice; the unique index is the backstop.
    if (pg?.code === "23505" && pg.constraint === "uq_kassa_payments_request_id") {
      let replay: PaymentOutcome | null;
      try {
        replay = await replayOf(db, body.request_id);
      } catch (again) {
        throw paymentFailure(again);
      }
      if (replay) return replay;
    }
    throw paymentFailure(err);
  }
}

export async function deleteKassaPayment(admin: DbUser, id: number): Promise<void> {
  if (!Number.isSafeInteger(id) || id < 1 || id > INT4_MAX) throw notFound(NOT_FOUND);
  let removed: { id: number }[];
  try {
    removed = await rows<{ id: number }>(
      db,
      sql`UPDATE kassa_payments SET deleted_at = now(), deleted_by_id = ${admin.id}
           WHERE id = ${id} AND deleted_at IS NULL RETURNING id`,
    );
  } catch (err) {
    throw paymentFailure(err);
  }
  if (!removed.length) throw notFound(NOT_FOUND);
}

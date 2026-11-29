/**
 * Sales made by hand, recorded in the admin panel: `POST /orders/manual` and the ledger behind
 * `GET /orders/manual`.
 *
 * A panel sale is three writes that stand or fall together - the pupil (created, or brought up to
 * date), the ledger row in `manual_sales` (source 'admin_panel'), and the pupil's one
 * `subscriptions` row. Access always comes from `subscriptions`; the ledger records the sale and
 * grants nothing, which is why the 136 rows imported from the sheet can sit in the same table
 * without anybody's access changing.
 *
 * `manual_sales` is not in schema.ts, so everything that touches it here is raw SQL.
 *
 * Errors: a Drizzle error's message is `Failed query: <sql>\nparams: <values>`, and the values
 * here are a pupil's name, phone and email. Nothing leaves this module unmapped - `saleFailure`
 * turns every database error into either an answer the operator can act on or an Error that
 * names only the SQLSTATE and the constraint, and the ledger list does the same for its search.
 */
import { eq, sql, type SQL } from "drizzle-orm";
import type {
  ManualSaleConflict,
  ManualSaleCreate,
  ManualSaleCreateResult,
  ManualSaleCredentials,
  ManualSaleList,
  ManualSaleListQuery,
  ManualSaleRow,
  ManualSaleSubscription,
} from "@sat/contracts";
import { normalizePhone } from "@sat/contracts";
import { db, schema } from "../../db/client";
import { apiPlanToDb, dbPlanToApi, dbSubStatusToApi, type DbPlan } from "../../lib/enums";
import { ApiError, badRequest, conflict, notFound } from "../../lib/errors";
import { generateTemporaryPassword, hashPassword } from "../../lib/password";
import { pgErrorOf } from "../../lib/pgError";
import { generatePersonalCode, iso } from "../../lib/serialize";
import type { DbUser } from "../users/serialize";
// The ledger's reserved source for sales entered here; the sheet importer refuses it.
import { ADMIN_PANEL_SOURCE } from "./load";

const { users, subscriptions } = schema;

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Ex = typeof db | Tx;

const TZ = "Asia/Tashkent";

const PLAN_NAME: Record<ManualSaleCreate["plan"], string> = { basic: "Standard", premium: "Pro" };
const METHOD_NAME: Record<ManualSaleCreate["payment_method"], string> = {
  cash: "Naqd",
  card: "Karta",
  bank: "Bank o'tkazmasi",
  payme: "Payme",
};
const PAID = "To'langan";

/** The largest id an `integer` column holds; `manual_sales.id` is one. */
const INT4_MAX = 2_147_483_647;

const nowIso = () => new Date().toISOString();

async function rows<T>(ex: Ex, query: SQL): Promise<T[]> {
  return (await ex.execute(query)) as unknown as T[];
}

// ---------------------------------------------------------------------------------------------
// Reading the ledger
// ---------------------------------------------------------------------------------------------

/*
 * Both sources write the plan and the payment method as free text - the sheet in whatever words
 * the sales team used, the panel in the words below - so a filter matches a code worked out from
 * the text rather than the text itself. Anything not recognised is 'other', and stays visible
 * under that filter rather than disappearing.
 *
 * Order matters in the method map: "Kartaga o'tkazma" is a card transfer, so card is tried
 * before bank. Cash is "нал" only at the start of a word - "Наличные", "Нал" - because the
 * same three letters sit inside "Терминал" (card) and "Безналичный" (a bank transfer).
 *
 * `\m` and `lower()` on Cyrillic both follow the database's ctype: en_US.utf8 locally and on
 * Railway. Under the C locale neither would see a Cyrillic letter as one.
 *
 * Exported because the subscription stats sort the ledger's plans the same way.
 */
export const PLAN_CODE = String.raw`(CASE
  WHEN lower(coalesce(ms.plan_name, '')) ~ '(premium|премиум|\mpro\M|\mпро\M)' THEN 'premium'
  WHEN lower(coalesce(ms.plan_name, '')) ~ '(standard|standart|basic|стандарт)' THEN 'basic'
  ELSE 'other' END)`;

/**
 * Cashless, though each one holds a cash word: "без нал", "б/н", "naqd pulsiz", "нақдсиз". Cash
 * steps aside for these, and they file under bank - unless a card word claims them first.
 */
const CASHLESS = String.raw`(без\s*нал|\mб\s*/\s*н|(naqd|naqt|naxt|нақд|накд)\s*(pul\s*|пул\s*)?(siz|сиз))`;
const METHOD = `lower(coalesce(ms.payment_method, ''))`;

/** payme | cash | card | bank | other. Needs the alias `ms`; the investor dashboard splits revenue by it too. */
export const METHOD_CODE = String.raw`(CASE
  WHEN ${METHOD} ~ 'payme' THEN 'payme'
  WHEN ${METHOD} ~ '(naqd|naxt|naqt|cash|нақд|накд|\mнал)' AND ${METHOD} !~ '${CASHLESS}' THEN 'cash'
  WHEN ${METHOD} ~ '(karta|card|uzcard|humo|terminal|терминал|карт|plastik|пластик)' THEN 'card'
  WHEN ${METHOD} ~ '(bank|o.?tkazma|transfer|банк|безнал|перевод|перечисл|ўтказма|утказма|${CASHLESS})' THEN 'bank'
  ELSE 'other' END)`;

/** The day a row was entered: the sheet's own column, or the day it reached this table. */
const RECORDED_ON = `COALESCE(ms.recorded_on, (ms.created_at AT TIME ZONE '${TZ}')::date)`;

const SELECT_ROW = sql.raw(`
  SELECT ms.id, ms.source, ms.sheet_row, ms.user_id, ms.operator_id,
         ms.full_name, ms.phone, ms.phone_2, ms.email, ms.registered_on::text AS registered_on,
         ms.region, ms.district, ms.school,
         ms.plan_name, ${PLAN_CODE} AS plan_code, ms.amount_uzs,
         ms.payment_method, ${METHOD_CODE} AS payment_method_code, ms.payment_status,
         ms.starts_on::text AS starts_on, ms.ends_on::text AS ends_on,
         ms.recorded_by_name, ms.promo_code,
         COALESCE(ms.receipt_or_transaction_id, ms.note) AS receipt,
         ms.recorded_on::text AS recorded_on, ms.created_at, ms.created_account,
         ms.personal_data_removed_at IS NOT NULL AS personal_data_removed
    FROM manual_sales ms`);

type RawRow = Omit<ManualSaleRow, "label" | "is_panel" | "created_at"> & { created_at: string };

function toRow(r: RawRow): ManualSaleRow {
  const isPanel = r.source === ADMIN_PANEL_SOURCE;
  return {
    id: r.id,
    label: isPanel ? `W-${r.sheet_row}` : String(r.sheet_row),
    source: r.source,
    is_panel: isPanel,
    sheet_row: r.sheet_row,
    user_id: r.user_id,
    operator_id: r.operator_id,
    full_name: r.full_name,
    phone: r.phone,
    phone_2: r.phone_2,
    email: r.email,
    registered_on: r.registered_on,
    region: r.region,
    district: r.district,
    school: r.school,
    plan_name: r.plan_name,
    plan_code: r.plan_code,
    amount_uzs: r.amount_uzs,
    payment_method: r.payment_method,
    payment_method_code: r.payment_method_code,
    payment_status: r.payment_status,
    starts_on: r.starts_on,
    ends_on: r.ends_on,
    recorded_by_name: r.recorded_by_name,
    promo_code: r.promo_code,
    receipt: r.receipt,
    recorded_on: r.recorded_on,
    created_at: iso(r.created_at)!,
    created_account: r.created_account,
    personal_data_removed: r.personal_data_removed,
  };
}

async function saleWhere(ex: Ex, where: SQL): Promise<ManualSaleRow | null> {
  const [row] = await rows<RawRow>(ex, sql`${SELECT_ROW} WHERE ${where}`);
  return row ? toRow(row) : null;
}

/** `%`, `_` and the escape character itself, taken literally inside a LIKE pattern. */
function likeContains(term: string): string {
  return `%${term.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
}

const SORT_EXPR: Record<ManualSaleListQuery["sort"], string> = {
  recorded_on: RECORDED_ON,
  starts_on: "ms.starts_on",
  ends_on: "ms.ends_on",
  amount_uzs: "ms.amount_uzs",
  full_name: "lower(ms.full_name)",
  created_at: "ms.created_at",
};

const DATE_EXPR: Record<ManualSaleListQuery["date_field"], string> = {
  recorded_on: RECORDED_ON,
  starts_on: "ms.starts_on",
  ends_on: "ms.ends_on",
  registered_on: "ms.registered_on",
};

function searchCondition(term: string): SQL {
  const like = likeContains(term);
  const any: SQL[] = [
    sql`ms.full_name ILIKE ${like}`,
    sql`ms.email ILIKE ${like}`,
    sql`ms.receipt_or_transaction_id ILIKE ${like}`,
    sql`ms.note ILIKE ${like}`,
    sql`ms.promo_code ILIKE ${like}`,
  ];

  // A phone number is searched by its digits, whatever punctuation either side was written with.
  // Four digits at least: fewer would match most of the table.
  const digits = term.replace(/[\s\-().+]/g, "");
  if (/^\d{4,}$/.test(digits)) {
    const pattern = `%${digits}%`;
    any.push(sql`regexp_replace(coalesce(ms.phone, ''), '[^0-9]', '', 'g') LIKE ${pattern}`);
    any.push(sql`regexp_replace(coalesce(ms.phone_2, ''), '[^0-9]', '', 'g') LIKE ${pattern}`);
  }

  // The row's label: "W-12" is the twelfth panel sale, a bare number is a sheet row.
  const panel = /^w-?(\d{1,9})$/i.exec(term);
  if (panel) any.push(sql`(ms.source = ${ADMIN_PANEL_SOURCE} AND ms.sheet_row = ${Number(panel[1])})`);
  if (/^\d{1,9}$/.test(term)) any.push(sql`(ms.source <> ${ADMIN_PANEL_SOURCE} AND ms.sheet_row = ${Number(term)})`);

  return sql`(${sql.join(any, sql` OR `)})`;
}

export async function listManualSales(q: ManualSaleListQuery): Promise<ManualSaleList> {
  const where: SQL[] = [sql`TRUE`];

  if (q.source === "admin_panel") where.push(sql`ms.source = ${ADMIN_PANEL_SOURCE}`);
  else if (q.source === "sheet") where.push(sql`ms.source <> ${ADMIN_PANEL_SOURCE}`);

  if (q.payment_method) where.push(sql`${sql.raw(METHOD_CODE)} = ${q.payment_method}`);
  if (q.plan) where.push(sql`${sql.raw(PLAN_CODE)} = ${q.plan}`);
  if (q.payment_status) where.push(sql`ms.payment_status ILIKE ${likeContains(q.payment_status)}`);
  if (q.region) where.push(sql`ms.region ILIKE ${likeContains(q.region)}`);
  if (q.district) where.push(sql`ms.district ILIKE ${likeContains(q.district)}`);
  if (q.school) where.push(sql`ms.school ILIKE ${likeContains(q.school)}`);
  if (q.operator_id != null) where.push(sql`ms.operator_id = ${q.operator_id}`);
  if (q.user_id != null) where.push(sql`ms.user_id = ${q.user_id}`);
  if (q.amount_min != null) where.push(sql`ms.amount_uzs >= ${q.amount_min}`);
  if (q.amount_max != null) where.push(sql`ms.amount_uzs <= ${q.amount_max}`);

  const dateExpr = sql.raw(DATE_EXPR[q.date_field]);
  if (q.date_from) where.push(sql`${dateExpr} >= ${q.date_from}::date`);
  if (q.date_to) where.push(sql`${dateExpr} <= ${q.date_to}::date`);

  if (q.search) where.push(searchCondition(q.search));

  const filter = sql.join(where, sql` AND `);
  const direction = q.order === "asc" ? "ASC" : "DESC";
  const orderBy = sql.raw(`${SORT_EXPR[q.sort]} ${direction} NULLS LAST, ms.id ${direction}`);
  const offset = (q.page - 1) * q.page_size;

  // The search term is a bound parameter, and it is often a pupil's phone or email: an error
  // carrying it must not reach the log or the crash alert. The same rule as saleFailure.
  let items: RawRow[];
  let totals: { total: number; amount: string; panel: string; sheet: string } | undefined;
  try {
    [items, [totals]] = await Promise.all([
      rows<RawRow>(db, sql`${SELECT_ROW} WHERE ${filter} ORDER BY ${orderBy} LIMIT ${q.page_size} OFFSET ${offset}`),
      rows<{ total: number; amount: string; panel: string; sheet: string }>(
        db,
        sql`SELECT count(*)::int AS total,
                   coalesce(sum(ms.amount_uzs), 0)::text AS amount,
                   coalesce(sum(ms.amount_uzs) FILTER (WHERE ms.source = ${ADMIN_PANEL_SOURCE}), 0)::text AS panel,
                   coalesce(sum(ms.amount_uzs) FILTER (WHERE ms.source <> ${ADMIN_PANEL_SOURCE}), 0)::text AS sheet
              FROM manual_sales ms
             WHERE ${filter}`,
      ),
    ]);
  } catch (err) {
    if (err instanceof ApiError) throw err;
    const pg = pgErrorOf(err);
    if (pg?.code === "22021") throw badRequest(BAD_CHARACTER);
    const name = err instanceof Error ? err.constructor.name : typeof err;
    throw new Error(`manual_sale list failed: ${name} SQLSTATE ${pg?.code ?? "none"}`);
  }

  const total = totals?.total ?? 0;
  return {
    items: items.map(toRow),
    total,
    page: q.page,
    page_size: q.page_size,
    total_pages: Math.floor((total + q.page_size - 1) / q.page_size),
    totals: {
      amount_uzs: Number(totals?.amount ?? 0),
      admin_panel_uzs: Number(totals?.panel ?? 0),
      sheet_uzs: Number(totals?.sheet ?? 0),
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Recording a sale
// ---------------------------------------------------------------------------------------------

function saleConflict(detail: ManualSaleConflict): ApiError {
  return new ApiError(409, detail);
}

/**
 * What identifies a phone number when two are compared: the last nine digits of an Uzbek one
 * (so "+998 90 123-45-67", "901234567" and "0901234567" are the same number), every digit of a
 * foreign one. `digits` is already `normalizePhone` output.
 */
function phoneKey(digits: string): string {
  return digits.length === 12 && digits.startsWith("998") ? digits.slice(3) : digits;
}

/**
 * Another account whose `users.phone` is this number. `users.phone` is whatever the pupil typed at
 * sign-up, so it is compared by its digits: nine of them, or twelve starting 998, or ten with a
 * leading 0 or 8 (the old trunk prefixes) for an Uzbek number; exactly the same digits for a
 * foreign one. A sequential scan over `users` - fine at this size, and only a sale pays for it.
 */
async function accountWithPhone(tx: Tx, digits: string, except: number | null): Promise<number | null> {
  const key = phoneKey(digits);
  const d = sql`regexp_replace(coalesce(u.phone, ''), '[^0-9]', '', 'g')`;
  const match =
    key.length === 9 && digits.length === 12
      ? sql`right(${d}, 9) = ${key} AND (length(${d}) = 9
            OR (length(${d}) = 12 AND left(${d}, 3) = '998')
            OR (length(${d}) = 10 AND left(${d}, 1) IN ('0', '8')))`
      : sql`${d} = ${digits}`;
  const [hit] = await rows<{ id: number }>(
    tx,
    sql`SELECT u.id FROM users u WHERE ${match} ${except === null ? sql`` : sql`AND u.id <> ${except}`} ORDER BY u.id LIMIT 1`,
  );
  return hit?.id ?? null;
}

async function accountWithEmail(ex: Ex, email: string): Promise<number | null> {
  const [hit] = await rows<{ id: number }>(
    ex,
    sql`SELECT id FROM users WHERE lower(email) = ${email.toLowerCase()} ORDER BY id LIMIT 1`,
  );
  return hit?.id ?? null;
}

async function advisoryLock(tx: Tx, key: string): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${key}))`);
}

interface CurrentSubscription {
  plan: DbPlan;
  status: string;
  payment_provider: string | null;
  expires_at: string | null;
  in_window: boolean;
  /** The Tashkent day the current access runs out, and the day after it. */
  expires_on: string | null;
  day_after: string | null;
}

/** Midnight at the start of `date`, and one second before the next, both in Tashkent. */
const dayStart = (date: string) => `${date}T00:00:00+05:00`;
const dayEnd = (date: string) => `${date}T23:59:59+05:00`;

/**
 * What the sale does to the pupil's access - or why it may not.
 *
 * Live means ACTIVE and not yet expired; paid means a plan other than FREE that did not come from
 * a free-week trial. A trial is replaced outright. Paid time is never quietly relabelled or
 * stacked: a Standard sale on live Pro time, or a sale whose window starts before the current
 * one ends, is refused with enough in the answer for the operator to fix it.
 */
function nextAccess(
  current: CurrentSubscription | null,
  body: ManualSaleCreate,
): { plan: DbPlan; expires_at: string } {
  const plan = apiPlanToDb[body.plan];
  const saleEnd = dayEnd(body.end_date!);
  const take = { plan, expires_at: saleEnd };

  if (!current || current.plan === "FREE" || current.status !== "ACTIVE" || !current.in_window) return take;
  if (current.payment_provider === "trial") return take;

  if (current.expires_at === null) {
    throw saleConflict({
      code: "ALREADY_UNLIMITED",
      message: "O'quvchining obunasi muddatsiz: bu sotuv hech narsa qo'shmaydi",
    });
  }
  const currentExpires = iso(current.expires_at)!;

  if (current.plan === "PREMIUM" && plan === "BASIC") {
    throw saleConflict({
      code: "TIER_CONFLICT",
      message: "O'quvchida amaldagi Pro obuna bor: Standard sotuvi uni qisqartirib yuboradi",
      current_expires_at: currentExpires,
    });
  }
  if (current.plan === plan) {
    if (body.start_date! <= current.expires_on!) {
      throw saleConflict({
        code: "OVERLAP",
        message: `Joriy obuna ${current.expires_on} gacha amal qiladi: yangi muddat undan keyin boshlanishi kerak`,
        current_expires_at: currentExpires,
        suggested_start: current.day_after!,
      });
    }
    return take;
  }
  // Live Standard, and the sale is Pro: the upgrade starts now, and never shortens what is paid.
  return { plan, expires_at: Date.parse(currentExpires) > Date.parse(saleEnd) ? currentExpires : saleEnd };
}

async function subscriptionView(ex: Ex, userId: number | null): Promise<ManualSaleSubscription | null> {
  if (userId === null) return null;
  const [sub] = await ex.select().from(subscriptions).where(eq(subscriptions.user_id, userId));
  if (!sub) return null;
  return {
    plan: dbPlanToApi[sub.plan],
    status: dbSubStatusToApi[sub.status],
    starts_at: iso(sub.starts_at),
    expires_at: iso(sub.expires_at),
  };
}

/** A new pupil's temporary password, and its hash - made before the transaction, not inside it. */
interface NewLogin {
  password: string;
  hash: string;
}

type SaleOutcome = { status: 200 | 201; result: ManualSaleCreateResult };

async function replayOf(ex: Ex, requestId: string): Promise<SaleOutcome | null> {
  const sale = await saleWhere(ex, sql`ms.request_id = ${requestId}::uuid`);
  if (!sale) return null;
  return {
    status: 200,
    result: { sale, replayed: true, credentials: null, subscription: await subscriptionView(ex, sale.user_id) },
  };
}

async function recordSale(tx: Tx, admin: DbUser, body: ManualSaleCreate, login: NewLogin | null): Promise<SaleOutcome> {
  // 1. The same dialog sent twice - a retry after a lost response - finds the sale it made.
  await advisoryLock(tx, `manual_sales:req:${body.request_id}`);
  const prior = await replayOf(tx, body.request_id);
  if (prior) return prior;

  const now = nowIso();
  let user: DbUser;

  if (login) {
    // 2a. A new pupil. The email and the phone are each locked by key, in a fixed order, so two
    // operators selling to the same person at the same moment queue instead of both creating.
    const email = body.email!;
    const phone = body.phone!;
    for (const key of [`users:email:${email.toLowerCase()}`, `users:phone:${phoneKey(phone)}`].sort()) {
      await advisoryLock(tx, key);
    }
    // ix_users_email is case-sensitive, so the database alone would let "Ali@x.uz" in beside "ali@x.uz".
    const byEmail = await accountWithEmail(tx, email);
    if (byEmail !== null) {
      throw saleConflict({
        code: "EMAIL_TAKEN",
        message: "Bu email bilan akkaunt allaqachon bor: sotuvni mavjud o'quvchiga yozing",
        existing_user_id: byEmail,
      });
    }
    const byPhone = await accountWithPhone(tx, phone, null);
    if (byPhone !== null) {
      throw saleConflict({
        code: "PHONE_TAKEN",
        message: "Bu telefon raqami boshqa akkauntga yozilgan: sotuvni mavjud o'quvchiga yozing",
        existing_user_id: byPhone,
      });
    }

    // The same row registerUser writes, plus where the pupil lives and studies.
    const [created] = await tx
      .insert(users)
      .values({
        email,
        password_hash: login.hash,
        full_name: body.full_name,
        phone: `+${phone}`,
        role: "STUDENT",
        is_active: true,
        is_verified: false,
        total_points: 0,
        level: 1,
        personal_code: generatePersonalCode(),
        region: body.region,
        district: body.district,
        school_or_center: body.school_or_center,
        created_at: now,
        updated_at: now,
      })
      .returning();
    user = created!;
  } else {
    // 2b. A pupil who already has an account.
    const [found] = await tx.select().from(users).where(eq(users.id, body.user_id!)).for("no key update");
    if (!found) throw notFound("O'quvchi topilmadi");
    if (found.role !== "STUDENT") throw badRequest("Faqat o'quvchiga sotish mumkin");
    if (!found.is_active) throw badRequest("O'quvchining akkaunti faol emas");

    const changes: Partial<typeof users.$inferInsert> = {};
    if (body.phone !== null && body.phone !== normalizePhone(found.phone ?? "")) {
      await advisoryLock(tx, `users:phone:${phoneKey(body.phone)}`);
      const other = await accountWithPhone(tx, body.phone, found.id);
      if (other !== null) {
        throw saleConflict({
          code: "PHONE_TAKEN",
          message: "Bu telefon raqami boshqa akkauntga yozilgan",
          existing_user_id: other,
        });
      }
      changes.phone = `+${body.phone}`;
    }
    // A sale fills in what it was told and never blanks what it was not. The name is the pupil's
    // own, so it is written only where there was none; the email is their login and is never
    // touched here.
    if (found.full_name === null || found.full_name.trim() === "") changes.full_name = body.full_name;
    if (body.region !== null) changes.region = body.region;
    if (body.district !== null) changes.district = body.district;
    if (body.school_or_center !== null) changes.school_or_center = body.school_or_center;

    if (Object.keys(changes).length > 0) {
      const [updated] = await tx
        .update(users)
        .set({ ...changes, updated_at: now })
        .where(eq(users.id, found.id))
        .returning();
      user = updated!;
    } else {
      user = found;
    }
  }

  // 3. The pupil's access, locked for the rest of the transaction.
  const [current] = await rows<CurrentSubscription>(
    tx,
    sql`SELECT plan::text AS plan, status::text AS status, payment_provider, expires_at,
               (expires_at IS NULL OR expires_at > now()) AS in_window,
               ((expires_at AT TIME ZONE ${TZ})::date)::text AS expires_on,
               ((expires_at AT TIME ZONE ${TZ})::date + 1)::text AS day_after
          FROM subscriptions
         WHERE user_id = ${user.id}
           FOR UPDATE`,
  );
  const access = nextAccess(current ?? null, body);

  // 4. The ledger row.
  const phone = body.phone ?? normalizePhone(user.phone ?? "");
  const recordedBy = (admin.full_name?.trim() || admin.email).slice(0, 100);
  const [written] = await rows<{ id: number }>(
    tx,
    sql`INSERT INTO manual_sales
          (source, sheet_row, full_name, phone, phone_2, email, registered_on,
           region, district, school, plan_name, amount_uzs, payment_method, payment_status,
           starts_on, ends_on, recorded_by_name, user_id, promo_code, recorded_on,
           receipt_or_transaction_id, operator_id, request_id, created_account)
        VALUES
          (${ADMIN_PANEL_SOURCE}, nextval('manual_sales_admin_row_seq'), ${body.full_name}, ${phone},
           ${body.phone_2}, lower(${user.email}), (${user.created_at}::timestamptz AT TIME ZONE ${TZ})::date,
           ${body.region}, ${body.district}, ${body.school_or_center}, ${PLAN_NAME[body.plan]},
           ${body.amount_uzs}, ${METHOD_NAME[body.payment_method]}, ${PAID},
           ${body.start_date}::date, ${body.end_date}::date, ${recordedBy}, ${user.id}, ${body.promo_code},
           (now() AT TIME ZONE ${TZ})::date, ${body.receipt_or_transaction_id}, ${admin.id},
           ${body.request_id}::uuid, ${login !== null})
        RETURNING id`,
  );
  const saleId = written!.id;

  // 5. The access itself. Nothing reads starts_at to decide access, so it opens now whatever
  // the sale's start date says; the form tells the operator so.
  const values = {
    plan: access.plan,
    status: "ACTIVE" as const,
    starts_at: dayStart(body.start_date!),
    expires_at: access.expires_at,
    payment_provider: "manual",
    payment_reference: `manual_sale:${saleId}`,
    updated_at: now,
  };
  await tx
    .insert(subscriptions)
    .values({ user_id: user.id, created_at: now, ...values })
    .onConflictDoUpdate({ target: subscriptions.user_id, set: values });

  const sale = await saleWhere(tx, sql`ms.id = ${saleId}`);
  return {
    status: 201,
    result: {
      sale: sale!,
      replayed: false,
      credentials: login ? { email: user.email, temporary_password: login.password } : null,
      subscription: await subscriptionView(tx, user.id),
    },
  };
}

const PERSONAL_CODE_INDEXES = new Set(["ix_users_personal_code", "uq_users_personal_code"]);

/** 22021: text Postgres cannot store - a NUL byte, pasted or typed into a search or a field. */
const BAD_CHARACTER = "Matnda yaroqsiz belgi bor: uni o'chirib, qayta kiriting";

/**
 * A database error from a sale, as an answer the operator can act on - or, failing that, as an
 * Error that carries the SQLSTATE and the constraint and nothing the request said.
 */
async function saleFailure(err: unknown, body: ManualSaleCreate): Promise<Error> {
  if (err instanceof ApiError) return err;
  const pg = pgErrorOf(err);
  if (pg?.code === "23505" && pg.constraint === "ix_users_email" && body.email) {
    // Only a pointer for the operator. If this lookup fails too, its error binds the email:
    // answer the conflict without the id rather than let that error travel.
    let existing: number | null = null;
    try {
      existing = await accountWithEmail(db, body.email);
    } catch {
      existing = null;
    }
    return saleConflict({
      code: "EMAIL_TAKEN",
      message: "Bu email bilan akkaunt allaqachon bor: sotuvni mavjud o'quvchiga yozing",
      ...(existing !== null ? { existing_user_id: existing } : {}),
    });
  }
  if (pg?.code === "23503") return conflict("O'quvchi topilmadi: akkaunt shu orada o'chirilgan bo'lishi mumkin");
  if (pg?.code === "23514" || pg?.code === "22001") {
    return badRequest("Sotuv saqlanmadi: maydonlardan biri ruxsat etilgan qiymatdan tashqarida");
  }
  if (pg?.code === "22021") return badRequest(BAD_CHARACTER);
  if (pg?.code === "40P01" || pg?.code === "55P03" || pg?.code === "40001") {
    return conflict("Shu o'quvchi bilan bir vaqtda boshqa amal bajarildi. Qayta urinib ko'ring");
  }
  const name = err instanceof Error ? err.constructor.name : typeof err;
  return new Error(`manual_sale failed: ${name} SQLSTATE ${pg?.code ?? "none"} ${pg?.constraint ?? ""}`.trim());
}

/**
 * `POST /orders/manual`. 201 with the sale, and a new pupil's login shown this once; 200 with
 * `replayed: true` when this request_id already made its sale.
 */
export async function createManualSale(admin: DbUser, body: ManualSaleCreate): Promise<SaleOutcome> {
  // bcrypt at cost 12 is a quarter of a second: done here, not while the transaction holds locks.
  let login: NewLogin | null = null;
  if (body.is_new_user) {
    const password = generateTemporaryPassword();
    login = { password, hash: await hashPassword(password) };
  }

  for (let attempt = 0; ; attempt++) {
    try {
      return await db.transaction((tx) => recordSale(tx, admin, body, login), { isolationLevel: "read committed" });
    } catch (err) {
      const pg = pgErrorOf(err);
      // personal_code is unique and random; a collision is retried, as registerUser does.
      if (pg?.code === "23505" && pg.constraint && PERSONAL_CODE_INDEXES.has(pg.constraint) && attempt < 4) continue;
      // The advisory lock makes this unreachable in one process; the unique index is the backstop.
      if (pg?.code === "23505" && pg.constraint === "uq_manual_sales_request_id") {
        const replay = await replayOf(db, body.request_id);
        if (replay) return replay;
      }
      throw await saleFailure(err, body);
    }
  }
}

/**
 * `POST /orders/manual/:id/reset-password` - for the operator who closed the dialog, or lost the
 * response, before the password was written down.
 *
 * Only for an account this sale created and nobody has signed in to yet. Once the pupil has
 * logged in the password is theirs, and a lost one goes through the ordinary reset.
 */
export async function resetManualSalePassword(saleId: number): Promise<ManualSaleCredentials> {
  // `pathInt` takes any run of digits. Past int4 the WHERE refuses it (22003), and from 1e21 on
  // postgres-js writes the number as `1e+21`, which is 22P02: no such sale either way, so say so
  // here - before a quarter-second of bcrypt, and without asking the database.
  if (!Number.isSafeInteger(saleId) || saleId < 1 || saleId > INT4_MAX) throw notFound("Sotuv topilmadi");
  const password = generateTemporaryPassword();
  const hash = await hashPassword(password);

  try {
    return await resetInTransaction(saleId, password, hash);
  } catch (err) {
    if (err instanceof ApiError) throw err;
    const pg = pgErrorOf(err);
    // Unreachable past the guard above; kept so a missed case is a 404, not a 500.
    if (pg?.code === "22003" || pg?.code === "22P02") throw notFound("Sotuv topilmadi");
    if (pg?.code === "40P01" || pg?.code === "55P03" || pg?.code === "40001") {
      throw conflict("Shu o'quvchi bilan bir vaqtda boshqa amal bajarildi. Qayta urinib ko'ring");
    }
    // The UPDATE binds the new password's hash: nothing of the query goes into the message.
    const name = err instanceof Error ? err.constructor.name : typeof err;
    throw new Error(`manual_sale reset failed: ${name} SQLSTATE ${pg?.code ?? "none"}`);
  }
}

function resetInTransaction(saleId: number, password: string, hash: string): Promise<ManualSaleCredentials> {
  return db.transaction(async (tx) => {
    const [sale] = await rows<{ user_id: number | null; created_account: boolean }>(
      tx,
      sql`SELECT user_id, created_account FROM manual_sales WHERE id = ${saleId} AND source = ${ADMIN_PANEL_SOURCE}`,
    );
    if (!sale) throw notFound("Sotuv topilmadi");
    if (!sale.created_account) throw conflict("Bu sotuv yangi akkaunt ochmagan: parolni o'quvchi o'zi tiklaydi");
    if (sale.user_id === null) throw conflict("O'quvchining akkaunti o'chirilgan");

    const [user] = await tx.select().from(users).where(eq(users.id, sale.user_id)).for("no key update");
    if (!user) throw conflict("O'quvchining akkaunti o'chirilgan");
    if (user.last_login_at !== null) throw conflict("O'quvchi allaqachon tizimga kirgan");

    await tx.update(users).set({ password_hash: hash, updated_at: nowIso() }).where(eq(users.id, user.id));
    return { email: user.email, temporary_password: password };
  });
}

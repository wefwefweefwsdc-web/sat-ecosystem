/**
 * The CRM behind /kassa (packages/contracts/src/crm.ts): pupils with a balance in so'm, the
 * ledger that makes the balance, the products that are sold, trial lessons, managers.
 *
 * Raw SQL throughout: none of the crm_* tables is in schema.ts (the kassa/manual_sales idiom).
 *
 * Money is two kinds of row. A top-up puts so'm on a balance and is income (unless a bonus); a
 * purchase spends the balance and is the sale. "Pay and buy" writes both in one transaction. A
 * purchase of a product with `grants_plan` writes the pupil's one `subscriptions` row, which is
 * the only thing anywhere that decides access - the ledger itself grants nothing.
 *
 * Who sees what (the route guards let in manager, head_manager, cashier, admin):
 * - a manager sees every pupil (so nobody is entered twice) but money only on their own pupils
 *   and unassigned ones, and only their own rows in the ledger and the reports; they act only on
 *   their own pupils, and an unassigned pupil becomes theirs the moment they take money for it;
 * - the head manager, a cashier and an admin see and act on everything;
 * - prices and bonuses are the head manager's and the admin's; deleting is the admin's alone.
 *
 * Errors: a Drizzle error's message embeds the bound params - names, phones - and onError sends
 * an unhandled one to the alert chat. Every database failure here is mapped to an ApiError or
 * rethrown as a fresh Error that names only the SQLSTATE and the constraint.
 */
import { sql, type SQL } from "drizzle-orm";
import {
  CRM_PAY_METHODS,
  type CrmAccess,
  type CrmAccount,
  type CrmAccountHit,
  type CrmAccountLink,
  type CrmAccountLinkResult,
  type CrmAssign,
  type CrmConflict,
  type CrmDashboard,
  type CrmLedgerList,
  type CrmLedgerQuery,
  type CrmLedgerRow,
  type CrmLegacyPreview,
  type CrmLegacyResult,
  type CrmManager,
  type CrmManagerCreate,
  type CrmManagerCreateResult,
  type CrmManagerUpdate,
  type CrmMoneyResult,
  type CrmMyAccount,
  type CrmMyEntry,
  type CrmPlan,
  type CrmProduct,
  type CrmProductCreate,
  type CrmProductUpdate,
  type CrmPurchaseCreate,
  type CrmReport,
  type CrmReportBlock,
  type CrmReportQuery,
  type CrmStudent,
  type CrmStudentCreate,
  type CrmStudentCreateResult,
  type CrmStudentList,
  type CrmStudentListQuery,
  type CrmStudentProfile,
  type CrmStudentUpdate,
  type CrmTopupCreate,
  type CrmTrial,
  type CrmTrialCreate,
  type CrmTrialListQuery,
  type CrmTrialUpdate,
} from "@sat/contracts";
import { db } from "../../db/client";
import { dbPlanToApi, dbSubStatusToApi, type DbPlan, type DbRole } from "../../lib/enums";
import { ApiError, badRequest, conflict, forbidden, notFound } from "../../lib/errors";
import { generateTemporaryPassword, hashPassword } from "../../lib/password";
import { pgErrorOf } from "../../lib/pgError";
import { generatePersonalCode, iso } from "../../lib/serialize";
import { invalidateTierPrices } from "../../lib/tierPrices";
import type { DbUser } from "../users/serialize";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Ex = typeof db | Tx;

const INT4_MAX = 2_147_483_647;
const TZ = "Asia/Tashkent";
const DAY_MS = 86_400_000;
/** A month of access is thirty days, as Payme's orders give it. */
const MONTH_DAYS = 30;
/** The longest window a report or an export covers. */
const MAX_WINDOW_DAYS = 731;

const BAD_CHARACTER = "Matnda yaroqsiz belgi bor: uni o'chirib, qayta kiriting";
const NO_STUDENT = "O'quvchi topilmadi";
const NOT_YOURS = "Bu o'quvchi boshqa menejerga biriktirilgan";

/** The Tashkent calendar day: money taken at 00:30 belongs to that day, not UTC's. */
const TODAY = sql`(now() AT TIME ZONE 'Asia/Tashkent')::date`;
const MONTH_START = sql`date_trunc('month', now() AT TIME ZONE 'Asia/Tashkent')::date`;

const SEES_ALL: ReadonlySet<DbRole> = new Set(["HEAD_MANAGER", "CASHIER", "ADMIN"]);
const BOSS: ReadonlySet<DbRole> = new Set(["HEAD_MANAGER", "ADMIN"]);
/** Sellers: an unassigned pupil they take money for becomes theirs. */
const SELLERS: ReadonlySet<DbRole> = new Set(["MANAGER", "HEAD_MANAGER"]);

const seesAll = (u: DbUser) => SEES_ALL.has(u.role);
const isBoss = (u: DbUser) => BOSS.has(u.role);

async function rows<T>(ex: Ex, query: SQL): Promise<T[]> {
  return (await ex.execute(query)) as unknown as T[];
}

async function advisoryLock(tx: Tx, key: string): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${key}))`);
}

/** `%term%` for LIKE, with the term's own `\`, `%` and `_` matched literally. */
function likeContains(term: string): string {
  return `%${term.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
}

/** Four or more digits of a phone, as typed into a search; the last nine of an Uzbek number. */
function phoneDigits(term: string): string | null {
  const digits = term.replace(/[\s\-().+]/g, "");
  if (!/^\d{4,}$/.test(digits)) return null;
  return digits.length === 12 && digits.startsWith("998") ? digits.slice(3) : digits;
}

const nameOf = (u: { full_name: string | null; email: string }) => (u.full_name?.trim() || u.email).slice(0, 255);
const num = (v: string | number | null | undefined) => (v == null ? 0 : Number(v));
const pages = (total: number, size: number) => Math.floor((total + size - 1) / size);

function validId(id: number): boolean {
  return Number.isSafeInteger(id) && id >= 1 && id <= INT4_MAX;
}

function crmConflict(detail: CrmConflict): ApiError {
  return new ApiError(409, detail);
}

/** A database failure, as something the manager can act on or an Error with no params in it. */
function failure(what: string, err: unknown): Error {
  if (err instanceof ApiError) return err;
  const pg = pgErrorOf(err);
  switch (pg?.code) {
    case "23514":
    case "22001":
    case "22003":
    case "22007":
    case "22008":
    case "22P02":
      return badRequest("Saqlanmadi: maydonlardan biri ruxsat etilgan qiymatdan tashqarida");
    case "22021":
      return badRequest(BAD_CHARACTER);
    case "23503":
      return conflict("Bog'langan yozuv shu orada o'chirilgan: sahifani yangilab, qayta urinib ko'ring");
    case "40P01":
    case "55P03":
    case "40001":
      return conflict("Bir vaqtda boshqa amal bajarildi. Qayta urinib ko'ring");
    case "23505":
      if (pg.constraint === "uq_crm_students_phone") {
        return crmConflict({ code: "PHONE_TAKEN", message: "Bu telefon raqami bilan o'quvchi allaqachon bor" });
      }
      if (pg.constraint === "uq_crm_students_user") {
        return crmConflict({ code: "ACCOUNT_LINKED", message: "Bu akkaunt boshqa o'quvchiga bog'langan" });
      }
  }
  const name = err instanceof Error ? err.constructor.name : typeof err;
  return new Error(`crm ${what} failed: ${name} SQLSTATE ${pg?.code ?? "none"} ${pg?.constraint ?? ""}`.trim());
}

async function guarded<T>(what: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    throw failure(what, err);
  }
}

function tx<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction(fn, { isolationLevel: "read committed" });
}

const PERSONAL_CODE_INDEXES = new Set(["ix_users_personal_code", "uq_users_personal_code"]);

/** A transaction that inserts a user, retried on the random personal_code colliding. */
async function withCodeRetry<T>(fn: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      const pg = pgErrorOf(err);
      if (pg?.code === "23505" && pg.constraint && PERSONAL_CODE_INDEXES.has(pg.constraint) && attempt < 4) continue;
      throw err;
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Pupils
// ---------------------------------------------------------------------------------------------

interface RawStudent {
  id: number;
  full_name: string;
  phone: string | null;
  parent_phone: string | null;
  email: string | null;
  user_id: number | null;
  manager_id: number | null;
  manager_name: string | null;
  source: string | null;
  note: string | null;
  created_at: string;
  balance: string;
  spent: string;
  last_paid_on: string | null;
  money_visible: boolean;
  sub_plan: DbPlan | null;
  sub_expires: string | null;
}

/** Whether `viewer` sees this pupil's money: everything for the bosses, own and unassigned for a manager. */
function moneyVisible(viewer: DbUser): SQL {
  return seesAll(viewer) ? sql`true` : sql`(s.manager_id IS NULL OR s.manager_id = ${viewer.id})`;
}

function selectStudents(viewer: DbUser): SQL {
  return sql`SELECT s.id, s.full_name, s.phone, s.parent_phone, s.email, s.user_id, s.manager_id,
       COALESCE(NULLIF(trim(m.full_name), ''), m.email) AS manager_name,
       s.source, s.note, s.created_at::text AS created_at,
       COALESCE(b.balance, 0)::text AS balance, COALESCE(b.spent, 0)::text AS spent, b.last_paid_on,
       ${moneyVisible(viewer)} AS money_visible,
       sub.plan::text AS sub_plan, sub.expires_at::text AS sub_expires
  FROM crm_students s
  LEFT JOIN users m ON m.id = s.manager_id
  LEFT JOIN LATERAL (
    SELECT sum(CASE WHEN l.kind = 'topup' THEN l.amount_uzs ELSE -l.amount_uzs END) AS balance,
           sum(l.amount_uzs) FILTER (WHERE l.kind = 'purchase') AS spent,
           (max(l.paid_on) FILTER (WHERE l.kind = 'topup'))::text AS last_paid_on
      FROM crm_ledger l
     WHERE l.student_id = s.id AND l.deleted_at IS NULL
  ) b ON true
  LEFT JOIN subscriptions sub ON sub.user_id = s.user_id AND sub.status = 'ACTIVE' AND sub.plan <> 'FREE'
       AND (sub.expires_at IS NULL OR sub.expires_at > now())`;
}

function toStudent(r: RawStudent): CrmStudent {
  const visible = Boolean(r.money_visible);
  const access: CrmAccess | null =
    r.sub_plan && r.sub_plan !== "FREE"
      ? { plan: dbPlanToApi[r.sub_plan] as CrmPlan, expires_at: iso(r.sub_expires) }
      : null;
  return {
    id: r.id,
    full_name: r.full_name,
    phone: r.phone,
    parent_phone: r.parent_phone,
    email: r.email,
    user_id: r.user_id,
    manager_id: r.manager_id,
    manager_name: r.manager_name,
    source: r.source,
    note: r.note,
    money_visible: visible,
    balance_uzs: visible ? num(r.balance) : 0,
    spent_uzs: visible ? num(r.spent) : 0,
    last_paid_on: visible ? r.last_paid_on : null,
    access,
    created_at: iso(r.created_at) ?? r.created_at,
  };
}

async function studentWhere(ex: Ex, viewer: DbUser, where: SQL): Promise<CrmStudent | null> {
  const [row] = await rows<RawStudent>(ex, sql`${selectStudents(viewer)} WHERE s.deleted_at IS NULL AND ${where}`);
  return row ? toStudent(row) : null;
}

function studentSearch(term: string): SQL {
  const like = likeContains(term);
  const any: SQL[] = [
    sql`s.full_name ILIKE ${like}`,
    sql`coalesce(s.email, '') ILIKE ${like}`,
    sql`coalesce(s.note, '') ILIKE ${like}`,
  ];
  const digits = phoneDigits(term);
  if (digits) {
    any.push(sql`coalesce(s.phone, '') LIKE ${`%${digits}%`}`);
    any.push(sql`coalesce(s.parent_phone, '') LIKE ${`%${digits}%`}`);
  }
  return sql`(${sql.join(any, sql` OR `)})`;
}

export async function listStudents(viewer: DbUser, q: CrmStudentListQuery): Promise<CrmStudentList> {
  return guarded("students", async () => {
    const where: SQL[] = [sql`s.deleted_at IS NULL`];
    if (q.search) where.push(studentSearch(q.search));
    if (q.mine) where.push(sql`s.manager_id = ${viewer.id}`);
    if (q.manager_id !== undefined) where.push(sql`s.manager_id = ${q.manager_id}`);
    if (q.unassigned) where.push(sql`s.manager_id IS NULL`);
    const filter = sql.join(where, sql` AND `);
    const offset = (q.page - 1) * q.page_size;
    const [items, [count]] = await Promise.all([
      rows<RawStudent>(db, sql`${selectStudents(viewer)} WHERE ${filter} ORDER BY s.id DESC LIMIT ${q.page_size} OFFSET ${offset}`),
      rows<{ total: number }>(db, sql`SELECT count(*)::int AS total FROM crm_students s WHERE ${filter}`),
    ]);
    const total = Number(count?.total ?? 0);
    return { items: items.map(toStudent), total, page: q.page, page_size: q.page_size, total_pages: pages(total, q.page_size) };
  });
}

interface LockedStudent {
  id: number;
  full_name: string;
  phone: string | null;
  user_id: number | null;
  manager_id: number | null;
}

async function lockStudent(t: Tx, id: number): Promise<LockedStudent> {
  if (!validId(id)) throw notFound(NO_STUDENT);
  const [st] = await rows<LockedStudent>(
    t,
    sql`SELECT id, full_name, phone, user_id, manager_id FROM crm_students
         WHERE id = ${id} AND deleted_at IS NULL FOR UPDATE`,
  );
  if (!st) throw notFound(NO_STUDENT);
  return st;
}

/** A manager acts on their own pupils and on unassigned ones; the bosses on all. */
function assertCanTouch(user: DbUser, st: { manager_id: number | null }): void {
  if (seesAll(user) || st.manager_id === null || st.manager_id === user.id) return;
  throw forbidden(NOT_YOURS);
}

/** A seller taking money for an unassigned pupil takes the pupil. */
async function claimIfUnassigned(t: Tx, user: DbUser, st: LockedStudent): Promise<void> {
  if (st.manager_id !== null || !SELLERS.has(user.role)) return;
  await t.execute(sql`UPDATE crm_students SET manager_id = ${user.id}, updated_at = now() WHERE id = ${st.id}`);
  st.manager_id = user.id;
}

/** A user who may be given pupils: an active manager or head manager. */
async function assertManager(ex: Ex, id: number): Promise<{ id: number; name: string }> {
  const [m] = validId(id)
    ? await rows<{ id: number; full_name: string | null; email: string }>(
        ex,
        sql`SELECT id, full_name, email FROM users
             WHERE id = ${id} AND role IN ('MANAGER', 'HEAD_MANAGER') AND is_active`,
      )
    : [];
  if (!m) throw badRequest("Menejer topilmadi yoki faol emas");
  return { id: m.id, name: nameOf(m) };
}

async function phoneHolder(t: Tx, phone: string, except: number | null): Promise<{ id: number; full_name: string } | null> {
  const [hit] = await rows<{ id: number; full_name: string }>(
    t,
    sql`SELECT id, full_name FROM crm_students
         WHERE phone = ${phone} AND deleted_at IS NULL ${except === null ? sql`` : sql`AND id <> ${except}`}
         LIMIT 1`,
  );
  return hit ?? null;
}

function phoneTaken(holder: { id: number; full_name: string }): ApiError {
  return crmConflict({
    code: "PHONE_TAKEN",
    message: `Bu telefon raqami bilan o'quvchi allaqachon bor: ${holder.full_name}`,
    existing_student_id: holder.id,
  });
}

type StudentOutcome = { status: 200 | 201; result: CrmStudentCreateResult };

export async function createStudent(user: DbUser, body: CrmStudentCreate): Promise<StudentOutcome> {
  return guarded("student create", () =>
    tx(async (t) => {
      await advisoryLock(t, `crm:student:req:${body.request_id}`);
      const prior = await studentWhere(t, user, sql`s.request_id = ${body.request_id}::uuid`);
      if (prior) return { status: 200, result: { student: prior, replayed: true } };

      let managerId: number | null;
      if (body.manager_id != null) {
        if (!seesAll(user) && body.manager_id !== user.id) throw forbidden("O'quvchini faqat o'zingizga biriktira olasiz");
        managerId = (await assertManager(t, body.manager_id)).id;
      } else {
        managerId = SELLERS.has(user.role) ? user.id : null;
      }

      if (body.phone) {
        await advisoryLock(t, `crm:phone:${body.phone}`);
        const holder = await phoneHolder(t, body.phone, null);
        if (holder) throw phoneTaken(holder);
      }

      const [created] = await rows<{ id: number }>(
        t,
        sql`INSERT INTO crm_students (full_name, phone, parent_phone, email, manager_id, source, note, request_id, created_by_id)
            VALUES (${body.full_name}, ${body.phone}, ${body.parent_phone}, ${body.email}, ${managerId},
                    ${body.source}, ${body.note}, ${body.request_id}::uuid, ${user.id})
            RETURNING id`,
      );
      if (body.email) await autoLink(t, created!.id);
      const student = await studentWhere(t, user, sql`s.id = ${created!.id}`);
      return { status: 201 as const, result: { student: student!, replayed: false } };
    }),
  );
}

export async function updateStudent(user: DbUser, id: number, body: CrmStudentUpdate): Promise<CrmStudent> {
  return guarded("student update", () =>
    tx(async (t) => {
      const st = await lockStudent(t, id);
      assertCanTouch(user, st);

      const set: SQL[] = [];
      if (body.full_name !== undefined) set.push(sql`full_name = ${body.full_name}`);
      if (body.parent_phone !== undefined) set.push(sql`parent_phone = ${body.parent_phone}`);
      if (body.email !== undefined) {
        // A changed email is a fresh match, even on a pupil a boss once unlinked. (The form sends
        // every field, so an unchanged one must leave the unlink standing; SET reads the old row.)
        set.push(sql`email = ${body.email}`, sql`auto_link_off = auto_link_off AND email IS NOT DISTINCT FROM ${body.email}`);
      }
      if (body.source !== undefined) set.push(sql`source = ${body.source}`);
      if (body.note !== undefined) set.push(sql`note = ${body.note}`);
      if (body.phone !== undefined && body.phone !== st.phone) {
        if (body.phone) {
          await advisoryLock(t, `crm:phone:${body.phone}`);
          const holder = await phoneHolder(t, body.phone, st.id);
          if (holder) throw phoneTaken(holder);
        }
        set.push(sql`phone = ${body.phone}`);
      }
      if (body.manager_id !== undefined && body.manager_id !== st.manager_id) {
        if (!seesAll(user)) {
          // A manager may take an unassigned pupil, and nothing else.
          if (body.manager_id !== user.id || st.manager_id !== null) {
            throw forbidden("O'quvchini boshqa menejerga faqat bosh menejer o'tkaza oladi");
          }
        }
        const managerId = body.manager_id === null ? null : (await assertManager(t, body.manager_id)).id;
        set.push(sql`manager_id = ${managerId}`);
      }
      if (set.length) {
        set.push(sql`updated_at = now()`);
        await t.execute(sql`UPDATE crm_students SET ${sql.join(set, sql`, `)} WHERE id = ${st.id}`);
      }
      if (st.user_id === null) await autoLink(t, st.id);
      return (await studentWhere(t, user, sql`s.id = ${st.id}`))!;
    }),
  );
}

export async function deleteStudent(admin: DbUser, id: number): Promise<void> {
  await guarded("student delete", () =>
    tx(async (t) => {
      const st = await lockStudent(t, id);
      const [live] = await rows<{ n: number }>(
        t,
        sql`SELECT count(*)::int AS n FROM crm_ledger WHERE student_id = ${st.id} AND deleted_at IS NULL`,
      );
      if (Number(live?.n ?? 0) > 0) throw conflict("Bu o'quvchida to'lovlar bor: avval ularni o'chiring");
      await t.execute(
        sql`UPDATE crm_students SET deleted_at = now(), deleted_by_id = ${admin.id}, updated_at = now() WHERE id = ${st.id}`,
      );
    }),
  );
}

// ---------------------------------------------------------------------------------------------
// The platform account and what the pupil does on it
// ---------------------------------------------------------------------------------------------

interface RawAccount {
  id: number;
  email: string;
  full_name: string | null;
  phone: string | null;
  personal_code: string | null;
  is_active: boolean;
  last_login_at: string | null;
  created_at: string;
  plan: DbPlan | null;
  status: keyof typeof dbSubStatusToApi | null;
  expires_at: string | null;
  payment_provider: string | null;
  tests_completed: number;
  best_total_score: number | null;
  last_total_score: number | null;
  last_test_at: string | null;
  homework_done: number;
  lessons_done: number;
}

async function accountView(ex: Ex, userId: number): Promise<CrmAccount | null> {
  const done = sql`a.user_id = u.id AND a.status = 'COMPLETED'`;
  const [r] = await rows<RawAccount>(
    ex,
    sql`SELECT u.id, u.email, u.full_name, u.phone, u.personal_code, u.is_active,
               u.last_login_at::text AS last_login_at, u.created_at::text AS created_at,
               sub.plan::text AS plan, sub.status::text AS status, sub.expires_at::text AS expires_at,
               sub.payment_provider,
               (SELECT count(DISTINCT a.test_id) FROM test_attempts a WHERE ${done})::int AS tests_completed,
               (SELECT max(a.total_score) FROM test_attempts a WHERE ${done}) AS best_total_score,
               (SELECT a.total_score FROM test_attempts a WHERE ${done}
                 ORDER BY a.completed_at DESC NULLS LAST, a.id DESC LIMIT 1) AS last_total_score,
               (SELECT max(a.completed_at)::text FROM test_attempts a WHERE ${done}) AS last_test_at,
               (SELECT count(*) FROM homework_attempts h WHERE h.user_id = u.id AND h.completed_at IS NOT NULL)::int AS homework_done,
               (SELECT count(*) FROM lesson_completions lc WHERE lc.user_id = u.id)::int AS lessons_done
          FROM users u LEFT JOIN subscriptions sub ON sub.user_id = u.id
         WHERE u.id = ${userId}`,
  );
  if (!r) return null;
  return {
    user_id: r.id,
    email: r.email,
    full_name: r.full_name,
    phone: r.phone,
    personal_code: r.personal_code ?? "",
    is_active: r.is_active,
    last_login_at: iso(r.last_login_at),
    created_at: iso(r.created_at) ?? r.created_at,
    subscription: r.plan
      ? {
          plan: dbPlanToApi[r.plan],
          status: r.status ? dbSubStatusToApi[r.status] : "active",
          expires_at: iso(r.expires_at),
          payment_provider: r.payment_provider,
        }
      : null,
    progress: {
      tests_completed: Number(r.tests_completed),
      best_total_score: r.best_total_score === null ? null : Number(r.best_total_score),
      last_total_score: r.last_total_score === null ? null : Number(r.last_total_score),
      last_test_at: iso(r.last_test_at),
      homework_done: Number(r.homework_done),
      lessons_done: Number(r.lessons_done),
    },
  };
}

export async function searchAccounts(term: string): Promise<CrmAccountHit[]> {
  return guarded("account search", async () => {
    const like = likeContains(term);
    const any: SQL[] = [sql`u.email ILIKE ${like}`, sql`coalesce(u.full_name, '') ILIKE ${like}`];
    const digits = phoneDigits(term);
    if (digits) any.push(sql`regexp_replace(coalesce(u.phone, ''), '[^0-9]', '', 'g') LIKE ${`%${digits}%`}`);
    const found = await rows<{ id: number; email: string; full_name: string | null; phone: string | null; linked: number | null }>(
      db,
      sql`SELECT u.id, u.email, u.full_name, u.phone, s.id AS linked
            FROM users u
            LEFT JOIN crm_students s ON s.user_id = u.id AND s.deleted_at IS NULL
           WHERE u.role = 'STUDENT' AND (${sql.join(any, sql` OR `)})
           ORDER BY u.id DESC LIMIT 20`,
    );
    return found.map((r) => ({ user_id: r.id, email: r.email, full_name: r.full_name, phone: r.phone, linked_student_id: r.linked }));
  });
}

/** The account linked to another live pupil, if any. */
async function linkedElsewhere(t: Tx, userId: number, studentId: number): Promise<number | null> {
  const [hit] = await rows<{ id: number }>(
    t,
    sql`SELECT id FROM crm_students WHERE user_id = ${userId} AND deleted_at IS NULL AND id <> ${studentId} LIMIT 1`,
  );
  return hit?.id ?? null;
}

/** Another account whose phone is this number (by its last nine digits for an Uzbek one). */
async function accountWithPhone(t: Tx, digits: string): Promise<number | null> {
  const d = sql`regexp_replace(coalesce(u.phone, ''), '[^0-9]', '', 'g')`;
  const match =
    digits.length === 12 && digits.startsWith("998")
      ? sql`right(${d}, 9) = ${digits.slice(3)} AND (length(${d}) = 9
            OR (length(${d}) = 12 AND left(${d}, 3) = '998')
            OR (length(${d}) = 10 AND left(${d}, 1) IN ('0', '8')))`
      : sql`${d} = ${digits}`;
  const [hit] = await rows<{ id: number }>(t, sql`SELECT u.id FROM users u WHERE ${match} ORDER BY u.id LIMIT 1`);
  return hit?.id ?? null;
}

async function accountWithEmail(ex: Ex, email: string): Promise<number | null> {
  const [hit] = await rows<{ id: number }>(ex, sql`SELECT id FROM users WHERE lower(email) = ${email.toLowerCase()} LIMIT 1`);
  return hit?.id ?? null;
}

/**
 * Links a pupil to the student account that has their email, so nobody has to search for it.
 * Only when the match is unambiguous: one STUDENT account (users.email is unique), not linked to
 * another pupil, and no other unlinked pupil carrying the same email (siblings sharing a parent's
 * address are linked by hand). A pupil a boss unlinked (`auto_link_off`) is left alone.
 * The pupil's email is stored lowercased; the account's may not be.
 */
async function autoLink(t: Tx, studentId: number): Promise<number | null> {
  const match = () =>
    rows<{ user_id: number }>(
      t,
      sql`SELECT u.id AS user_id
            FROM crm_students s
            JOIN users u ON lower(u.email) = s.email AND u.role = 'STUDENT'
           WHERE s.id = ${studentId} AND s.deleted_at IS NULL AND s.user_id IS NULL
             AND s.email IS NOT NULL AND NOT s.auto_link_off
             AND NOT EXISTS (SELECT 1 FROM crm_students o WHERE o.user_id = u.id AND o.deleted_at IS NULL)
             AND NOT EXISTS (SELECT 1 FROM crm_students o
                              WHERE o.id <> s.id AND o.email = s.email AND o.user_id IS NULL AND o.deleted_at IS NULL)`,
    );
  const [first] = await match();
  if (!first) return null;
  // The locks a hand link takes, in its order (pupil, then account), then the match again: a link
  // that committed meanwhile wins.
  await t.execute(sql`SELECT 1 FROM crm_students WHERE id = ${studentId} FOR UPDATE`);
  await t.execute(sql`SELECT 1 FROM users WHERE id = ${first.user_id} FOR NO KEY UPDATE`);
  const [hit] = await match();
  if (hit?.user_id !== first.user_id) return null;
  await t.execute(sql`UPDATE crm_students SET user_id = ${hit.user_id}, updated_at = now() WHERE id = ${studentId}`);
  return hit.user_id;
}

/** autoLink in its own transaction, for a read: it never fails the read it rides on. */
async function tryAutoLink(studentId: number): Promise<number | null> {
  try {
    return await tx((t) => autoLink(t, studentId));
  } catch (err) {
    console.warn(`[crm] auto-link of pupil ${studentId} skipped:`, err instanceof Error ? err.message : err);
    return null;
  }
}

export async function linkAccount(user: DbUser, studentId: number, body: CrmAccountLink): Promise<CrmAccountLinkResult> {
  // bcrypt is a quarter of a second: done before the transaction takes its locks.
  const login =
    body.mode === "create"
      ? await (async () => {
          const password = generateTemporaryPassword();
          return { password, hash: await hashPassword(password) };
        })()
      : null;

  return guarded("account link", () =>
    withCodeRetry(() =>
      tx(async (t) => {
        const st = await lockStudent(t, studentId);
        assertCanTouch(user, st);
        if (st.user_id !== null) throw conflict("O'quvchiga akkaunt allaqachon bog'langan");

        let userId: number;
        if (body.mode === "link") {
          const [target] = await rows<{ id: number; role: DbRole }>(
            t,
            sql`SELECT id, role::text AS role FROM users WHERE id = ${body.user_id} FOR NO KEY UPDATE`,
          );
          if (!target) throw notFound("Akkaunt topilmadi");
          if (target.role !== "STUDENT") throw badRequest("Faqat o'quvchi akkauntini bog'lash mumkin");
          const other = await linkedElsewhere(t, target.id, st.id);
          if (other !== null) {
            throw crmConflict({ code: "ACCOUNT_LINKED", message: "Bu akkaunt boshqa o'quvchiga bog'langan", existing_student_id: other });
          }
          userId = target.id;
        } else {
          await advisoryLock(t, `users:email:${body.email}`);
          const byEmail = await accountWithEmail(t, body.email);
          if (byEmail !== null) {
            throw crmConflict({
              code: "EMAIL_TAKEN",
              message: "Bu email bilan akkaunt allaqachon bor: uni qidirib, bog'lang",
              existing_user_id: byEmail,
            });
          }
          let phone: string | null = null;
          if (st.phone) {
            const byPhone = await accountWithPhone(t, st.phone);
            if (byPhone !== null) {
              throw crmConflict({
                code: "ACCOUNT_PHONE_TAKEN",
                message: "Bu telefon raqami bilan akkaunt allaqachon bor: uni qidirib, bog'lang",
                existing_user_id: byPhone,
              });
            }
            phone = `+${st.phone}`;
          }
          const now = new Date().toISOString();
          const [created] = await rows<{ id: number }>(
            t,
            sql`INSERT INTO users (email, password_hash, full_name, phone, role, is_active, is_verified,
                                   total_points, level, personal_code, created_at, updated_at)
                VALUES (${body.email}, ${login!.hash}, ${st.full_name}, ${phone}, 'STUDENT', true, false,
                        0, 1, ${generatePersonalCode()}, ${now}, ${now})
                RETURNING id`,
          );
          userId = created!.id;
        }

        await t.execute(
          sql`UPDATE crm_students SET user_id = ${userId}, auto_link_off = false, updated_at = now() WHERE id = ${st.id}`,
        );
        return {
          account: (await accountView(t, userId))!,
          credentials: login && body.mode === "create" ? { email: body.email, temporary_password: login.password } : null,
        };
      }),
    ),
  );
}

export async function unlinkAccount(studentId: number): Promise<void> {
  await guarded("account unlink", () =>
    tx(async (t) => {
      const st = await lockStudent(t, studentId);
      if (st.user_id === null) throw notFound("O'quvchiga akkaunt bog'lanmagan");
      // Final for this pupil: the email match does not link it again (see autoLink).
      await t.execute(sql`UPDATE crm_students SET user_id = NULL, auto_link_off = true, updated_at = now() WHERE id = ${st.id}`);
    }),
  );
}

// ---------------------------------------------------------------------------------------------
// The ledger
// ---------------------------------------------------------------------------------------------

const SELECT_LEDGER = sql.raw(`SELECT l.id, l.student_id, s.full_name AS student_name, s.phone AS student_phone,
  l.kind, l.amount_uzs::text AS amount, l.method, l.is_income, l.product_id, l.product_name,
  l.list_price_uzs::text AS list_price, l.manager_id,
  COALESCE(NULLIF(trim(m.full_name), ''), m.email, l.manager_name) AS manager_name,
  l.access_plan, l.access_until::text AS access_until, l.note, l.paid_on::text AS paid_on,
  COALESCE(NULLIF(trim(cb.full_name), ''), cb.email) AS created_by_name, l.created_at::text AS created_at,
  (l.legacy_kassa_id IS NOT NULL) AS legacy
  FROM crm_ledger l
  JOIN crm_students s ON s.id = l.student_id
  LEFT JOIN users m ON m.id = l.manager_id
  LEFT JOIN users cb ON cb.id = l.created_by_id`);

interface RawLedger {
  id: number;
  student_id: number;
  student_name: string;
  student_phone: string | null;
  kind: CrmLedgerRow["kind"];
  amount: string;
  method: CrmLedgerRow["method"];
  is_income: boolean;
  product_id: number | null;
  product_name: string | null;
  list_price: string | null;
  manager_id: number | null;
  manager_name: string | null;
  access_plan: CrmPlan | null;
  access_until: string | null;
  note: string | null;
  paid_on: string;
  created_by_name: string | null;
  created_at: string;
  legacy: boolean;
}

function toLedger(r: RawLedger): CrmLedgerRow {
  return {
    id: r.id,
    student_id: r.student_id,
    student_name: r.student_name,
    student_phone: r.student_phone,
    kind: r.kind,
    amount_uzs: num(r.amount),
    method: r.method,
    is_income: r.is_income,
    product_id: r.product_id,
    product_name: r.product_name,
    list_price_uzs: r.list_price === null ? null : num(r.list_price),
    manager_id: r.manager_id,
    manager_name: r.manager_name,
    access_plan: r.access_plan,
    access_until: iso(r.access_until),
    note: r.note,
    paid_on: r.paid_on,
    created_by_name: r.created_by_name,
    created_at: iso(r.created_at) ?? r.created_at,
    legacy: Boolean(r.legacy),
  };
}

async function ledgerWhere(ex: Ex, where: SQL, order = sql`l.paid_on DESC, l.id DESC`): Promise<CrmLedgerRow[]> {
  return (await rows<RawLedger>(ex, sql`${SELECT_LEDGER} WHERE ${where} ORDER BY ${order}`)).map(toLedger);
}

async function balanceOf(ex: Ex, studentId: number): Promise<number> {
  const [b] = await rows<{ balance: string }>(
    ex,
    sql`SELECT COALESCE(sum(CASE WHEN kind = 'topup' THEN amount_uzs ELSE -amount_uzs END), 0)::text AS balance
          FROM crm_ledger WHERE student_id = ${studentId} AND deleted_at IS NULL`,
  );
  return num(b?.balance);
}

// ---------------------------------------------------------------------------------------------
// The pupil's own page
// ---------------------------------------------------------------------------------------------

/** The newest rows a pupil sees of their own history. */
const MY_ENTRIES = 50;

/**
 * What a pupil sees of their own centre account on the website: the balance and what paid into
 * it and out of it. Only through the account a manager linked; no note, no manager, no phone.
 */
export async function myAccount(user: DbUser): Promise<CrmMyAccount> {
  let [st] = await rows<{ id: number }>(
    db,
    sql`SELECT id FROM crm_students WHERE user_id = ${user.id} AND deleted_at IS NULL`,
  );
  if (!st && user.role === "STUDENT") {
    // The pupil a manager entered with this account's email, linked on the pupil's first look.
    const found = await rows<{ id: number }>(
      db,
      sql`SELECT id FROM crm_students
           WHERE email = ${user.email.toLowerCase()} AND user_id IS NULL AND deleted_at IS NULL AND NOT auto_link_off
           LIMIT 2`,
    );
    if (found.length === 1 && (await tryAutoLink(found[0]!.id)) === user.id) st = found[0];
  }
  if (!st) return { linked: false };
  const live = sql`student_id = ${st.id} AND deleted_at IS NULL`;
  const [entries, [count], balance] = await Promise.all([
    rows<{
      id: number;
      kind: CrmMyEntry["kind"];
      amount: string;
      method: CrmMyEntry["method"];
      is_income: boolean;
      product_name: string | null;
      access_plan: CrmPlan | null;
      access_until: string | null;
      paid_on: string;
    }>(
      db,
      sql`SELECT id, kind, amount_uzs::text AS amount, method, is_income, product_name, access_plan,
                 access_until::text AS access_until, paid_on::text AS paid_on
            FROM crm_ledger WHERE ${live}
           ORDER BY paid_on DESC, id DESC LIMIT ${MY_ENTRIES}`,
    ),
    rows<{ n: number }>(db, sql`SELECT count(*)::int AS n FROM crm_ledger WHERE ${live}`),
    balanceOf(db, st.id),
  ]);
  return {
    linked: true,
    balance_uzs: balance,
    entries: entries.map((r) => ({
      id: r.id,
      kind: r.kind,
      amount_uzs: num(r.amount),
      method: r.method,
      bonus: r.kind === "topup" && !r.is_income,
      product_name: r.product_name,
      access_plan: r.access_plan,
      access_until: iso(r.access_until),
      paid_on: r.paid_on,
    })),
    entries_total: count?.n ?? 0,
  };
}

/** The manager a money row is written for, by name too, so renaming them later changes nothing. */
async function managerSnapshot(ex: Ex, managerId: number | null): Promise<{ id: number | null; name: string | null }> {
  if (managerId === null) return { id: null, name: null };
  const [m] = await rows<{ full_name: string | null; email: string }>(ex, sql`SELECT full_name, email FROM users WHERE id = ${managerId}`);
  return { id: managerId, name: m ? nameOf(m) : null };
}

/** The scope filter on ledger rows: a manager's own, or (for the bosses) the asked-for manager's. */
function ledgerScope(viewer: DbUser, managerId: number | undefined): number | null {
  if (!seesAll(viewer)) return viewer.id;
  return managerId ?? null;
}

function ledgerFilter(viewer: DbUser, q: Omit<CrmLedgerQuery, "page" | "page_size">): SQL {
  const where: SQL[] = [sql`l.deleted_at IS NULL`];
  const scope = ledgerScope(viewer, q.manager_id);
  if (scope !== null) where.push(sql`l.manager_id = ${scope}`);
  if (q.from) where.push(sql`l.paid_on >= ${q.from}::date`);
  if (q.to) where.push(sql`l.paid_on <= ${q.to}::date`);
  if (q.kind) where.push(sql`l.kind = ${q.kind}`);
  if (q.method) where.push(sql`l.method = ${q.method}`);
  if (q.search) {
    const like = likeContains(q.search);
    const any: SQL[] = [
      sql`s.full_name ILIKE ${like}`,
      sql`coalesce(l.product_name, '') ILIKE ${like}`,
      sql`coalesce(l.note, '') ILIKE ${like}`,
    ];
    const digits = phoneDigits(q.search);
    if (digits) any.push(sql`coalesce(s.phone, '') LIKE ${`%${digits}%`}`);
    where.push(sql`(${sql.join(any, sql` OR `)})`);
  }
  return sql.join(where, sql` AND `);
}

export async function listLedger(viewer: DbUser, q: CrmLedgerQuery): Promise<CrmLedgerList> {
  return guarded("ledger", async () => {
    const filter = ledgerFilter(viewer, q);
    const offset = (q.page - 1) * q.page_size;
    const [items, [count]] = await Promise.all([
      rows<RawLedger>(db, sql`${SELECT_LEDGER} WHERE ${filter} ORDER BY l.paid_on DESC, l.id DESC LIMIT ${q.page_size} OFFSET ${offset}`),
      rows<{ total: number }>(
        db,
        sql`SELECT count(*)::int AS total FROM crm_ledger l JOIN crm_students s ON s.id = l.student_id WHERE ${filter}`,
      ),
    ]);
    const total = Number(count?.total ?? 0);
    return { items: items.map(toLedger), total, page: q.page, page_size: q.page_size, total_pages: pages(total, q.page_size) };
  });
}

const CSV_HEADER = "date;student;phone;kind;product;method;amount_uzs;income;manager;note";
const CSV_LIMIT = 50_000;

/** One quoted cell; a cell a spreadsheet would run as a formula gets a leading `'`. */
function csvCell(value: string | null): string {
  if (value === null) return '""';
  let s = value;
  if (/^[=+\-@\t\r]/.test(s) && !/^[+-]?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

export async function exportLedgerCsv(viewer: DbUser, q: CrmLedgerQuery): Promise<{ filename: string; body: string }> {
  return guarded("export", async () => {
    const filter = ledgerFilter(viewer, q);
    const [list, [today]] = await Promise.all([
      rows<RawLedger>(db, sql`${SELECT_LEDGER} WHERE ${filter} ORDER BY l.paid_on ASC, l.id ASC LIMIT ${CSV_LIMIT}`),
      rows<{ d: string }>(db, sql`SELECT ${TODAY}::text AS d`),
    ]);
    const lines = list.map(toLedger).map((r) =>
      [
        r.paid_on,
        r.student_name,
        r.student_phone,
        r.kind,
        r.product_name,
        r.method,
        String(r.amount_uzs),
        r.is_income ? "1" : "0",
        r.manager_name,
        r.note,
      ]
        .map(csvCell)
        .join(";"),
    );
    // The BOM makes Excel read UTF-8, so o'zbek and Cyrillic names survive.
    return {
      filename: `sat-crm-${q.from ?? "all"}-${q.to ?? today!.d}.csv`,
      body: "﻿" + [CSV_HEADER, ...lines].join("\r\n") + "\r\n",
    };
  });
}

// ---------------------------------------------------------------------------------------------
// Taking money and selling
// ---------------------------------------------------------------------------------------------

type MoneyOutcome = { status: 200 | 201; result: CrmMoneyResult };

/** The paired top-up of a pay-and-buy is keyed off the purchase's request id. */
const pairedId = (requestId: string) => sql`md5(${requestId} || ':topup')::uuid`;

/** A request id already saved - deleted since or not - is that operation, answered again. */
async function replayMoney(ex: Ex, requestId: string): Promise<MoneyOutcome | null> {
  const entries = await ledgerWhere(
    ex,
    sql`l.request_id IN (${requestId}::uuid, ${pairedId(requestId)})`,
    sql`l.id ASC`,
  );
  if (!entries.length) return null;
  const purchase = entries.find((e) => e.kind === "purchase") ?? null;
  let telegram: string | null = null;
  if (purchase?.product_id) {
    const [p] = await rows<{ telegram_link: string | null }>(ex, sql`SELECT telegram_link FROM crm_products WHERE id = ${purchase.product_id}`);
    telegram = p?.telegram_link ?? null;
  }
  return {
    status: 200,
    result: {
      entries,
      balance_uzs: await balanceOf(ex, entries[0]!.student_id),
      replayed: true,
      access: purchase?.access_plan ? { plan: purchase.access_plan, expires_at: purchase.access_until } : null,
      telegram_link: telegram,
    },
  };
}

async function money(what: string, requestId: string, fn: (t: Tx) => Promise<MoneyOutcome>): Promise<MoneyOutcome> {
  try {
    return await tx(async (t) => {
      await advisoryLock(t, `crm:money:req:${requestId}`);
      const prior = await replayMoney(t, requestId);
      if (prior) return prior;
      return fn(t);
    });
  } catch (err) {
    const pg = pgErrorOf(err);
    // The advisory lock makes this unreachable in one process; the unique index is the backstop.
    if (pg?.code === "23505" && pg.constraint === "uq_crm_ledger_request_id") {
      try {
        const replay = await replayMoney(db, requestId);
        if (replay) return replay;
      } catch (again) {
        throw failure(what, again);
      }
    }
    throw failure(what, err);
  }
}

interface InsertRow {
  studentId: number;
  kind: "topup" | "purchase";
  amount: number;
  method: string;
  isIncome: boolean;
  manager: { id: number | null; name: string | null };
  requestId: SQL | null;
  createdBy: number;
  note: string | null;
  productId?: number | null;
  productName?: string | null;
  listPrice?: number | null;
  accessPlan?: CrmPlan | null;
  accessUntil?: string | null;
}

async function insertLedger(t: Tx, r: InsertRow): Promise<number> {
  const [row] = await rows<{ id: number }>(
    t,
    sql`INSERT INTO crm_ledger (student_id, kind, amount_uzs, method, is_income, product_id, product_name,
                                list_price_uzs, manager_id, manager_name, access_plan, access_until, note,
                                request_id, created_by_id)
        VALUES (${r.studentId}, ${r.kind}, ${r.amount}, ${r.method}, ${r.isIncome}, ${r.productId ?? null},
                ${r.productName ?? null}, ${r.listPrice ?? null}, ${r.manager.id}, ${r.manager.name},
                ${r.accessPlan ?? null}, ${r.accessUntil ?? null}, ${r.note}, ${r.requestId ?? null}, ${r.createdBy})
        RETURNING id`,
  );
  return row!.id;
}

export async function createTopup(user: DbUser, studentId: number, body: CrmTopupCreate): Promise<MoneyOutcome> {
  if (body.bonus && !isBoss(user)) throw forbidden("Bonusni faqat bosh menejer qo'sha oladi");
  return money("topup", body.request_id, async (t) => {
    const st = await lockStudent(t, studentId);
    assertCanTouch(user, st);
    await claimIfUnassigned(t, user, st);
    const id = await insertLedger(t, {
      studentId: st.id,
      kind: "topup",
      amount: body.amount_uzs,
      method: body.method,
      isIncome: !body.bonus,
      manager: await managerSnapshot(t, st.manager_id),
      requestId: sql`${body.request_id}::uuid`,
      createdBy: user.id,
      note: body.note,
    });
    return {
      status: 201,
      result: {
        entries: await ledgerWhere(t, sql`l.id = ${id}`),
        balance_uzs: await balanceOf(t, st.id),
        replayed: false,
        access: null,
        telegram_link: null,
      },
    };
  });
}

interface RawProduct {
  id: number;
  name: string;
  channel: CrmProduct["channel"];
  tier: CrmPlan | null;
  grants_plan: CrmPlan | null;
  months: number;
  price: string;
  teacher_name: string | null;
  telegram_link: string | null;
  description: string | null;
  is_active: boolean;
  sort_order: number;
  updated_at: string;
  updated_by_name: string | null;
}

const SELECT_PRODUCT = sql.raw(`SELECT p.id, p.name, p.channel, p.tier, p.grants_plan, p.months,
  p.price_uzs::text AS price, p.teacher_name, p.telegram_link, p.description, p.is_active, p.sort_order,
  p.updated_at::text AS updated_at, COALESCE(NULLIF(trim(u.full_name), ''), u.email) AS updated_by_name
  FROM crm_products p LEFT JOIN users u ON u.id = p.updated_by_id`);

function toProduct(r: RawProduct): CrmProduct {
  return {
    id: r.id,
    name: r.name,
    channel: r.channel,
    tier: r.tier,
    grants_plan: r.grants_plan,
    months: Number(r.months),
    price_uzs: num(r.price),
    teacher_name: r.teacher_name,
    telegram_link: r.telegram_link,
    description: r.description,
    is_active: r.is_active,
    sort_order: Number(r.sort_order),
    updated_at: iso(r.updated_at) ?? r.updated_at,
    updated_by_name: r.updated_by_name,
  };
}

async function productWhere(ex: Ex, where: SQL): Promise<CrmProduct | null> {
  const [r] = await rows<RawProduct>(ex, sql`${SELECT_PRODUCT} WHERE ${where}`);
  return r ? toProduct(r) : null;
}

interface CurrentSub {
  plan: DbPlan;
  status: string;
  payment_provider: string | null;
  starts_at: string | null;
  expires_at: string | null;
  live: boolean;
}

/**
 * What a purchase does to the pupil's access - or why it may not.
 *
 * Nothing live (or only a free-week trial): the plan opens now for `months` x 30 days. The same
 * plan live: the months are added after the current end, as a Payme renewal adds them. Live
 * Standard and Pro is bought: Pro now, never ending before what was paid for. Live Pro and
 * Standard is bought: refused, it would cut Pro short. An unlimited row (a staff grant) is
 * refused: the purchase would add nothing.
 */
function nextAccess(cur: CurrentSub | null, plan: DbPlan, months: number): { plan: DbPlan; starts_at: string; expires_at: string } {
  const now = Date.now();
  const span = months * MONTH_DAYS * DAY_MS;
  const nowIso = new Date(now).toISOString();
  const fresh = { plan, starts_at: nowIso, expires_at: new Date(now + span).toISOString() };
  if (!cur || cur.plan === "FREE" || cur.status !== "ACTIVE" || !cur.live || cur.payment_provider === "trial") return fresh;
  if (cur.expires_at === null) throw conflict("O'quvchining obunasi muddatsiz: bu xarid saytga hech narsa qo'shmaydi");
  const end = Date.parse(iso(cur.expires_at)!);
  if (cur.plan === "PREMIUM" && plan === "BASIC") {
    const until = new Date(end + 5 * 3600e3).toISOString().slice(0, 10);
    throw conflict(`O'quvchida ${until} gacha Pro obuna bor: Standard uni qisqartiradi. Pro sotib oling yoki Pro tugagach Standard`);
  }
  if (cur.plan === plan) {
    return { plan, starts_at: iso(cur.starts_at) ?? nowIso, expires_at: new Date(Math.max(end, now) + span).toISOString() };
  }
  return { plan, starts_at: nowIso, expires_at: new Date(Math.max(end, now + span)).toISOString() };
}

const DB_PLAN: Record<CrmPlan, DbPlan> = { basic: "BASIC", premium: "PREMIUM" };

/**
 * `copies`: a website book order asked for this many books. For a `books` product the list price
 * becomes price × copies and the ledger names the count, so any manager can record a three-book
 * cart at its real price without it reading as a discount. Ignored for every other product.
 */
export async function createPurchase(
  user: DbUser,
  studentId: number,
  body: CrmPurchaseCreate,
  opts: { copies?: number } = {},
): Promise<MoneyOutcome> {
  return money("purchase", body.request_id, async (t) => {
    const st = await lockStudent(t, studentId);
    assertCanTouch(user, st);

    const product = validId(body.product_id) ? await productWhere(t, sql`p.id = ${body.product_id}`) : null;
    if (!product) throw notFound("Mahsulot topilmadi");
    if (!product.is_active) throw badRequest("Bu mahsulot hozir sotuvda emas");

    const copies = product.channel === "books" && Number.isInteger(opts.copies) && opts.copies! > 1 ? opts.copies! : 1;
    const listPrice = product.price_uzs * copies;
    const price = body.price_uzs ?? listPrice;
    if (price !== listPrice && !seesAll(user)) throw forbidden("Narxni faqat bosh menejer o'zgartira oladi");

    // The access, worked out (and refused, if it must be) before any money row is written.
    let access: { plan: DbPlan; starts_at: string; expires_at: string } | null = null;
    if (product.grants_plan) {
      if (st.user_id === null) st.user_id = await autoLink(t, st.id);
      if (st.user_id === null) throw badRequest("Avval platforma akkauntini bog'lang: bu xarid saytdagi obunani ochadi");
      const [acct] = await rows<{ is_active: boolean }>(t, sql`SELECT is_active FROM users WHERE id = ${st.user_id} FOR NO KEY UPDATE`);
      if (!acct) throw conflict("Bog'langan akkaunt topilmadi");
      if (!acct.is_active) throw badRequest("O'quvchining akkaunti faol emas");
      const [cur] = await rows<CurrentSub>(
        t,
        sql`SELECT plan::text AS plan, status::text AS status, payment_provider, starts_at::text AS starts_at,
                   expires_at::text AS expires_at, (expires_at IS NULL OR expires_at > now()) AS live
              FROM subscriptions WHERE user_id = ${st.user_id} FOR UPDATE`,
      );
      access = nextAccess(cur ?? null, DB_PLAN[product.grants_plan], product.months);
    }

    await claimIfUnassigned(t, user, st);
    const manager = await managerSnapshot(t, st.manager_id);
    const balance = await balanceOf(t, st.id);
    const ids: number[] = [];

    if (balance < price) {
      const shortfall = price - balance;
      if (!body.pay_method) {
        throw badRequest(`Balansda mablag' yetarli emas: ${shortfall.toLocaleString("en-US").replace(/,/g, " ")} so'm yetmaydi`);
      }
      ids.push(
        await insertLedger(t, {
          studentId: st.id,
          kind: "topup",
          amount: shortfall,
          method: body.pay_method,
          isIncome: true,
          manager,
          requestId: pairedId(body.request_id),
          createdBy: user.id,
          note: body.note,
        }),
      );
    }

    const purchaseId = await insertLedger(t, {
      studentId: st.id,
      kind: "purchase",
      amount: price,
      method: "balance",
      isIncome: false,
      manager,
      requestId: sql`${body.request_id}::uuid`,
      createdBy: user.id,
      note: body.note,
      productId: product.id,
      productName: copies > 1 ? `${product.name} × ${copies}`.slice(0, 120) : product.name,
      listPrice,
      accessPlan: product.grants_plan,
      accessUntil: access?.expires_at ?? null,
    });
    ids.push(purchaseId);

    if (access && st.user_id !== null) {
      const now = new Date().toISOString();
      await t.execute(
        sql`INSERT INTO subscriptions (user_id, plan, status, starts_at, expires_at, payment_provider, payment_reference, created_at, updated_at)
            VALUES (${st.user_id}, ${access.plan}, 'ACTIVE', ${access.starts_at}, ${access.expires_at}, 'crm',
                    ${`crm_ledger:${purchaseId}`}, ${now}, ${now})
            ON CONFLICT (user_id) DO UPDATE SET plan = EXCLUDED.plan, status = EXCLUDED.status,
              starts_at = EXCLUDED.starts_at, expires_at = EXCLUDED.expires_at,
              payment_provider = EXCLUDED.payment_provider, payment_reference = EXCLUDED.payment_reference,
              updated_at = EXCLUDED.updated_at`,
      );
    }

    return {
      status: 201,
      result: {
        entries: await ledgerWhere(t, sql`l.id IN (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})`, sql`l.id ASC`),
        balance_uzs: await balanceOf(t, st.id),
        replayed: false,
        access: access && product.grants_plan ? { plan: product.grants_plan, expires_at: iso(access.expires_at) } : null,
        telegram_link: product.telegram_link,
      },
    };
  });
}

/**
 * An admin removes a row. A purchase's balance comes back; the access it opened stays (the UI
 * says so - taking access away is a subscription edit, not a ledger one). A top-up whose removal
 * would leave the balance below zero is refused: remove what it paid for first.
 */
export async function deleteLedgerRow(admin: DbUser, id: number): Promise<void> {
  if (!validId(id)) throw notFound("Yozuv topilmadi");
  await guarded("ledger delete", () =>
    tx(async (t) => {
      const [row] = await rows<{ id: number; student_id: number; kind: string; amount: string }>(
        t,
        sql`SELECT id, student_id, kind, amount_uzs::text AS amount FROM crm_ledger WHERE id = ${id} AND deleted_at IS NULL`,
      );
      if (!row) throw notFound("Yozuv topilmadi");
      await rows(t, sql`SELECT id FROM crm_students WHERE id = ${row.student_id} FOR UPDATE`);
      if (row.kind === "topup") {
        const after = (await balanceOf(t, row.student_id)) - num(row.amount);
        if (after < 0) throw conflict("Bu to'ldirishni o'chirib bo'lmaydi: balans manfiy bo'lib qoladi. Avval xaridni o'chiring");
      }
      await t.execute(sql`UPDATE crm_ledger SET deleted_at = now(), deleted_by_id = ${admin.id} WHERE id = ${row.id}`);
    }),
  );
}

// ---------------------------------------------------------------------------------------------
// The pupil's profile
// ---------------------------------------------------------------------------------------------

export async function studentProfile(viewer: DbUser, id: number): Promise<CrmStudentProfile> {
  if (!validId(id)) throw notFound(NO_STUDENT);
  return guarded("profile", async () => {
    let student = await studentWhere(db, viewer, sql`s.id = ${id}`);
    if (!student) throw notFound(NO_STUDENT);
    // A pupil whose student signed up after the pupil was entered is linked the first time anyone looks.
    if (student.user_id === null && student.email && (await tryAutoLink(id)) !== null) {
      student = (await studentWhere(db, viewer, sql`s.id = ${id}`)) ?? student;
    }
    const [ledger, trials, account] = await Promise.all([
      student.money_visible ? ledgerWhere(db, sql`l.student_id = ${id} AND l.deleted_at IS NULL`) : Promise.resolve([]),
      trialsWhere(db, sql`t.student_id = ${id}`, sql`t.scheduled_at DESC`),
      student.user_id !== null ? accountView(db, student.user_id) : Promise.resolve(null),
    ]);
    return { student, ledger, trials, account };
  });
}

// ---------------------------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------------------------

interface Window {
  from: string;
  to: string;
}

async function reportBlock(ex: Ex, w: Window, managerId: number | null): Promise<CrmReportBlock> {
  const scope = managerId === null ? sql`` : sql`AND l.manager_id = ${managerId}`;
  const base = sql`l.deleted_at IS NULL AND l.paid_on BETWEEN ${w.from}::date AND ${w.to}::date ${scope}`;
  const income = sql`l.kind = 'topup' AND l.is_income`;
  const [[totals], methods, managers, products, days, hours] = await Promise.all([
    rows<{ income: string; income_count: number; sales: string; sales_count: number; bonus: string }>(
      ex,
      sql`SELECT COALESCE(sum(l.amount_uzs) FILTER (WHERE ${income}), 0)::text AS income,
                 count(*) FILTER (WHERE ${income})::int AS income_count,
                 COALESCE(sum(l.amount_uzs) FILTER (WHERE l.kind = 'purchase'), 0)::text AS sales,
                 count(*) FILTER (WHERE l.kind = 'purchase')::int AS sales_count,
                 COALESCE(sum(l.amount_uzs) FILTER (WHERE l.kind = 'topup' AND NOT l.is_income), 0)::text AS bonus
            FROM crm_ledger l WHERE ${base}`,
    ),
    rows<{ method: string; total: string; n: number }>(
      ex,
      sql`SELECT l.method, sum(l.amount_uzs)::text AS total, count(*)::int AS n
            FROM crm_ledger l WHERE ${base} AND ${income} GROUP BY l.method`,
    ),
    rows<{ manager_id: number | null; name: string | null; income: string; income_count: number; sales: string; sales_count: number }>(
      ex,
      sql`SELECT l.manager_id,
                 COALESCE(NULLIF(trim(max(u.full_name)), ''), max(u.email), max(l.manager_name)) AS name,
                 COALESCE(sum(l.amount_uzs) FILTER (WHERE ${income}), 0)::text AS income,
                 count(*) FILTER (WHERE ${income})::int AS income_count,
                 COALESCE(sum(l.amount_uzs) FILTER (WHERE l.kind = 'purchase'), 0)::text AS sales,
                 count(*) FILTER (WHERE l.kind = 'purchase')::int AS sales_count
            FROM crm_ledger l LEFT JOIN users u ON u.id = l.manager_id
           WHERE ${base}
           GROUP BY l.manager_id, CASE WHEN l.manager_id IS NULL THEN l.manager_name END
           ORDER BY COALESCE(sum(l.amount_uzs) FILTER (WHERE ${income}), 0) DESC, 2`,
    ),
    rows<{ product_id: number | null; name: string; total: string; n: number }>(
      ex,
      sql`SELECT l.product_id, COALESCE(max(p.name), max(l.product_name), '-') AS name,
                 sum(l.amount_uzs)::text AS total, count(*)::int AS n
            FROM crm_ledger l LEFT JOIN crm_products p ON p.id = l.product_id
           WHERE ${base} AND l.kind = 'purchase'
           GROUP BY l.product_id, CASE WHEN l.product_id IS NULL THEN l.product_name END
           ORDER BY sum(l.amount_uzs) DESC, 2`,
    ),
    rows<{ day: string; income: string; sales: string }>(
      ex,
      sql`SELECT d::date::text AS day,
                 COALESCE(sum(l.amount_uzs) FILTER (WHERE ${income}), 0)::text AS income,
                 COALESCE(sum(l.amount_uzs) FILTER (WHERE l.kind = 'purchase'), 0)::text AS sales
            FROM generate_series(${w.from}::date, ${w.to}::date, interval '1 day') d
            LEFT JOIN crm_ledger l ON l.paid_on = d::date AND l.deleted_at IS NULL ${scope}
           GROUP BY d ORDER BY d`,
    ),
    w.from === w.to
      ? rows<{ h: number; total: string }>(
          ex,
          // Imported rows carry the import's time, not the payment's: they would all land in one hour.
          sql`SELECT extract(hour FROM l.created_at AT TIME ZONE ${TZ})::int AS h, sum(l.amount_uzs)::text AS total
                FROM crm_ledger l WHERE ${base} AND ${income} AND l.legacy_kassa_id IS NULL GROUP BY 1`,
        )
      : Promise.resolve([] as { h: number; total: string }[]),
  ]);
  const byHour = w.from === w.to ? Array.from({ length: 24 }, (_, h) => num(hours.find((r) => Number(r.h) === h)?.total)) : [];
  return {
    from: w.from,
    to: w.to,
    income_uzs: num(totals?.income),
    income_count: Number(totals?.income_count ?? 0),
    sales_uzs: num(totals?.sales),
    sales_count: Number(totals?.sales_count ?? 0),
    bonus_uzs: num(totals?.bonus),
    by_method: CRM_PAY_METHODS.map((method) => {
      const r = methods.find((m) => m.method === method);
      return { method, income_uzs: num(r?.total), count: Number(r?.n ?? 0) };
    }),
    by_manager: managers.map((r) => ({
      manager_id: r.manager_id,
      manager_name: r.name,
      income_uzs: num(r.income),
      income_count: Number(r.income_count),
      sales_uzs: num(r.sales),
      sales_count: Number(r.sales_count),
    })),
    by_product: products.map((r) => ({ product_id: r.product_id, product_name: r.name, sales_uzs: num(r.total), count: Number(r.n) })),
    by_day: days.map((r) => ({ day: r.day, income_uzs: num(r.income), sales_uzs: num(r.sales) })),
    by_hour: byHour,
  };
}

export async function report(viewer: DbUser, q: CrmReportQuery): Promise<CrmReport> {
  return guarded("report", async () => {
    const [w] = await rows<{ today: string; from: string; to: string; days: number; prev_from: string; prev_to: string }>(
      db,
      sql`WITH x AS (SELECT COALESCE(${q.from ?? null}::date, ${TODAY}) AS f, COALESCE(${q.to ?? null}::date, ${TODAY}) AS t)
          SELECT ${TODAY}::text AS today, f::text AS "from", t::text AS "to", (t - f)::int AS days,
                 (f - (t - f) - 1)::text AS prev_from, (f - 1)::text AS prev_to
            FROM x`,
    );
    if (w!.days < 0) throw badRequest("Boshlanish sanasi tugash sanasidan keyin bo'lmaydi");
    if (w!.days >= MAX_WINDOW_DAYS) throw badRequest("Davr 2 yildan oshmasin");
    const scope = ledgerScope(viewer, q.manager_id);
    const [current, previous] = await Promise.all([
      reportBlock(db, { from: w!.from, to: w!.to }, scope),
      q.compare ? reportBlock(db, { from: w!.prev_from, to: w!.prev_to }, scope) : Promise.resolve(null),
    ]);
    return { scope: seesAll(viewer) ? "all" : "mine", today: w!.today, current, previous };
  });
}

export async function dashboard(viewer: DbUser): Promise<CrmDashboard> {
  return guarded("dashboard", async () => {
    const [w] = await rows<{ today: string; month_start: string; prev_from: string; prev_to: string }>(
      db,
      sql`WITH x AS (SELECT ${TODAY} AS t, ${MONTH_START} AS m)
          SELECT t::text AS today, m::text AS month_start,
                 (m - interval '1 month')::date::text AS prev_from,
                 LEAST((m - interval '1 month')::date + (t - m), m - 1)::text AS prev_to
            FROM x`,
    );
    const mine = !seesAll(viewer);
    const scope = mine ? viewer.id : null;
    const studentScope = mine ? sql`AND s.manager_id = ${viewer.id}` : sql``;
    const [todayBlock, month, previousMonth, [counts], recent] = await Promise.all([
      reportBlock(db, { from: w!.today, to: w!.today }, scope),
      reportBlock(db, { from: w!.month_start, to: w!.today }, scope),
      reportBlock(db, { from: w!.prev_from, to: w!.prev_to }, scope),
      rows<{ total: number; mine: number; new_month: number; trials: number; balances: string }>(
        db,
        sql`SELECT (SELECT count(*) FROM crm_students s WHERE s.deleted_at IS NULL)::int AS total,
                   (SELECT count(*) FROM crm_students s WHERE s.deleted_at IS NULL AND s.manager_id = ${viewer.id})::int AS mine,
                   (SELECT count(*) FROM crm_students s WHERE s.deleted_at IS NULL ${studentScope}
                       AND (s.created_at AT TIME ZONE ${TZ})::date >= ${w!.month_start}::date)::int AS new_month,
                   (SELECT count(*) FROM crm_trials t JOIN crm_students s ON s.id = t.student_id
                     WHERE s.deleted_at IS NULL AND t.status = 'planned'
                       AND (t.scheduled_at AT TIME ZONE ${TZ})::date >= ${TODAY}
                       ${mine ? sql`AND t.manager_id = ${viewer.id}` : sql``})::int AS trials,
                   (SELECT COALESCE(sum(CASE WHEN l.kind = 'topup' THEN l.amount_uzs ELSE -l.amount_uzs END), 0)
                      FROM crm_ledger l JOIN crm_students s ON s.id = l.student_id
                     WHERE l.deleted_at IS NULL AND s.deleted_at IS NULL ${studentScope})::text AS balances`,
      ),
      rows<RawLedger>(
        db,
        sql`${SELECT_LEDGER} WHERE l.deleted_at IS NULL ${scope === null ? sql`` : sql`AND l.manager_id = ${scope}`}
             ORDER BY l.id DESC LIMIT 10`,
      ),
    ]);
    return {
      scope: mine ? "mine" : "all",
      today: w!.today,
      month_start: w!.month_start,
      today_block: todayBlock,
      month,
      previous_month: previousMonth,
      students_total: Number(counts?.total ?? 0),
      students_new_month: Number(counts?.new_month ?? 0),
      students_mine: Number(counts?.mine ?? 0),
      trials_planned: Number(counts?.trials ?? 0),
      balances_uzs: num(counts?.balances),
      recent: recent.map(toLedger),
    };
  });
}

// ---------------------------------------------------------------------------------------------
// Trial lessons
// ---------------------------------------------------------------------------------------------

interface RawTrial {
  id: number;
  student_id: number;
  student_name: string;
  student_phone: string | null;
  subject: string;
  scheduled_at: string;
  teacher_name: string | null;
  note: string | null;
  status: CrmTrial["status"];
  manager_id: number | null;
  manager_name: string | null;
  created_at: string;
}

const SELECT_TRIAL = sql.raw(`SELECT t.id, t.student_id, s.full_name AS student_name, s.phone AS student_phone,
  t.subject, t.scheduled_at::text AS scheduled_at, t.teacher_name, t.note, t.status, t.manager_id,
  COALESCE(NULLIF(trim(m.full_name), ''), m.email) AS manager_name, t.created_at::text AS created_at
  FROM crm_trials t
  JOIN crm_students s ON s.id = t.student_id
  LEFT JOIN users m ON m.id = t.manager_id`);

function toTrial(r: RawTrial): CrmTrial {
  return {
    id: r.id,
    student_id: r.student_id,
    student_name: r.student_name,
    student_phone: r.student_phone,
    subject: r.subject,
    scheduled_at: iso(r.scheduled_at) ?? r.scheduled_at,
    teacher_name: r.teacher_name,
    note: r.note,
    status: r.status,
    manager_id: r.manager_id,
    manager_name: r.manager_name,
    created_at: iso(r.created_at) ?? r.created_at,
  };
}

async function trialsWhere(ex: Ex, where: SQL, order = sql`t.scheduled_at ASC, t.id ASC`): Promise<CrmTrial[]> {
  return (await rows<RawTrial>(ex, sql`${SELECT_TRIAL} WHERE s.deleted_at IS NULL AND ${where} ORDER BY ${order} LIMIT 500`)).map(toTrial);
}

/** An ISO date-time; one without an offset is Tashkent's wall clock. */
function tashkentInstant(value: string): string {
  const withZone = /(Z|[+-]\d{2}:?\d{2})$/i.test(value) ? value : `${value}+05:00`;
  const ms = Date.parse(withZone);
  if (Number.isNaN(ms)) throw badRequest("Vaqt noto'g'ri");
  return new Date(ms).toISOString();
}

export async function listTrials(viewer: DbUser, q: CrmTrialListQuery): Promise<CrmTrial[]> {
  return guarded("trials", async () => {
    const where: SQL[] = [sql`true`];
    if (q.status) where.push(sql`t.status = ${q.status}`);
    if (q.mine) where.push(sql`t.manager_id = ${viewer.id}`);
    if (q.from) where.push(sql`(t.scheduled_at AT TIME ZONE ${TZ})::date >= ${q.from}::date`);
    if (q.to) where.push(sql`(t.scheduled_at AT TIME ZONE ${TZ})::date <= ${q.to}::date`);
    return trialsWhere(db, sql.join(where, sql` AND `));
  });
}

export async function createTrial(user: DbUser, studentId: number, body: CrmTrialCreate): Promise<CrmTrial> {
  const at = tashkentInstant(body.scheduled_at);
  return guarded("trial create", () =>
    tx(async (t) => {
      const st = await lockStudent(t, studentId);
      assertCanTouch(user, st);
      await claimIfUnassigned(t, user, st);
      const [row] = await rows<{ id: number }>(
        t,
        sql`INSERT INTO crm_trials (student_id, subject, scheduled_at, teacher_name, note, manager_id, created_by_id)
            VALUES (${st.id}, ${body.subject}, ${at}, ${body.teacher_name}, ${body.note}, ${st.manager_id}, ${user.id})
            RETURNING id`,
      );
      return (await trialsWhere(t, sql`t.id = ${row!.id}`))[0]!;
    }),
  );
}

export async function updateTrial(user: DbUser, id: number, body: CrmTrialUpdate): Promise<CrmTrial> {
  if (!validId(id)) throw notFound("Probniy dars topilmadi");
  const at = body.scheduled_at !== undefined ? tashkentInstant(body.scheduled_at) : undefined;
  return guarded("trial update", () =>
    tx(async (t) => {
      const [trial] = await rows<{ id: number; manager_id: number | null; student_manager: number | null }>(
        t,
        sql`SELECT t.id, t.manager_id, s.manager_id AS student_manager
              FROM crm_trials t JOIN crm_students s ON s.id = t.student_id
             WHERE t.id = ${id} AND s.deleted_at IS NULL FOR UPDATE OF t`,
      );
      if (!trial) throw notFound("Probniy dars topilmadi");
      if (!seesAll(user) && trial.manager_id !== user.id && trial.student_manager !== user.id && trial.student_manager !== null) {
        throw forbidden(NOT_YOURS);
      }
      const set: SQL[] = [];
      if (body.subject !== undefined) set.push(sql`subject = ${body.subject}`);
      if (at !== undefined) set.push(sql`scheduled_at = ${at}`);
      if (body.teacher_name !== undefined) set.push(sql`teacher_name = ${body.teacher_name}`);
      if (body.note !== undefined) set.push(sql`note = ${body.note}`);
      if (body.status !== undefined) set.push(sql`status = ${body.status}`);
      if (set.length) {
        set.push(sql`updated_at = now()`);
        await t.execute(sql`UPDATE crm_trials SET ${sql.join(set, sql`, `)} WHERE id = ${trial.id}`);
      }
      return (await trialsWhere(t, sql`t.id = ${trial.id}`))[0]!;
    }),
  );
}

// ---------------------------------------------------------------------------------------------
// Products and prices
// ---------------------------------------------------------------------------------------------

export async function listProducts(): Promise<CrmProduct[]> {
  return guarded("products", async () =>
    (await rows<RawProduct>(db, sql`${SELECT_PRODUCT} ORDER BY p.is_active DESC, p.sort_order, p.id`)).map(toProduct),
  );
}

export async function createProduct(user: DbUser, body: CrmProductCreate): Promise<CrmProduct> {
  return guarded("product create", async () => {
    const [row] = await rows<{ id: number }>(
      db,
      sql`INSERT INTO crm_products (name, channel, grants_plan, months, price_uzs, teacher_name, telegram_link,
                                    description, is_active, sort_order, updated_by_id)
          VALUES (${body.name}, ${body.channel}, ${body.grants_plan}, ${body.months}, ${body.price_uzs}, ${body.teacher_name},
                  ${body.telegram_link}, ${body.description}, ${body.is_active}, ${body.sort_order}, ${user.id})
          RETURNING id`,
    );
    return (await productWhere(db, sql`p.id = ${row!.id}`))!;
  });
}

export async function updateProduct(user: DbUser, id: number, body: CrmProductUpdate): Promise<CrmProduct> {
  if (!validId(id)) throw notFound("Mahsulot topilmadi");
  const updated = await guarded("product update", () =>
    tx(async (t) => {
      const [p] = await rows<{ id: number; tier: CrmPlan | null }>(t, sql`SELECT id, tier FROM crm_products WHERE id = ${id} FOR UPDATE`);
      if (!p) throw notFound("Mahsulot topilmadi");
      if (p.tier !== null) {
        if (body.grants_plan !== undefined && body.grants_plan !== p.tier) throw badRequest("Sayt tarifining rejasi o'zgarmaydi");
        if (body.months !== undefined && body.months !== 1) throw badRequest("Sayt tarifi bir oylik: muddati o'zgarmaydi");
      }
      const set: SQL[] = [];
      if (body.name !== undefined) set.push(sql`name = ${body.name}`);
      if (body.channel !== undefined) set.push(sql`channel = ${body.channel}`);
      if (body.grants_plan !== undefined) set.push(sql`grants_plan = ${body.grants_plan}`);
      if (body.months !== undefined) set.push(sql`months = ${body.months}`);
      if (body.price_uzs !== undefined) set.push(sql`price_uzs = ${body.price_uzs}`);
      if (body.teacher_name !== undefined) set.push(sql`teacher_name = ${body.teacher_name}`);
      if (body.telegram_link !== undefined) set.push(sql`telegram_link = ${body.telegram_link}`);
      if (body.description !== undefined) set.push(sql`description = ${body.description}`);
      if (body.is_active !== undefined) set.push(sql`is_active = ${body.is_active}`);
      if (body.sort_order !== undefined) set.push(sql`sort_order = ${body.sort_order}`);
      if (set.length) {
        set.push(sql`updated_at = now()`, sql`updated_by_id = ${user.id}`);
        await t.execute(sql`UPDATE crm_products SET ${sql.join(set, sql`, `)} WHERE id = ${p.id}`);
      }
      return { product: (await productWhere(t, sql`p.id = ${p.id}`))!, tier: p.tier };
    }),
  );
  // A website plan's price is what Payme charges: this process stops serving the old one now.
  if (updated.tier !== null) invalidateTierPrices();
  return updated.product;
}

// ---------------------------------------------------------------------------------------------
// Managers
// ---------------------------------------------------------------------------------------------

interface RawManager {
  id: number;
  full_name: string | null;
  email: string;
  role: "MANAGER" | "HEAD_MANAGER";
  is_active: boolean;
  students_count: number;
  today_income: string;
  month_income: string;
  month_sales: string;
}

async function managersWhere(ex: Ex, viewer: DbUser, where: SQL): Promise<CrmManager[]> {
  const live = sql`l.manager_id = u.id AND l.deleted_at IS NULL`;
  const list = await rows<RawManager>(
    ex,
    sql`SELECT u.id, u.full_name, u.email, u.role::text AS role, u.is_active,
               (SELECT count(*) FROM crm_students s WHERE s.manager_id = u.id AND s.deleted_at IS NULL)::int AS students_count,
               (SELECT COALESCE(sum(l.amount_uzs), 0) FROM crm_ledger l
                 WHERE ${live} AND l.kind = 'topup' AND l.is_income AND l.paid_on = ${TODAY})::text AS today_income,
               (SELECT COALESCE(sum(l.amount_uzs), 0) FROM crm_ledger l
                 WHERE ${live} AND l.kind = 'topup' AND l.is_income AND l.paid_on >= ${MONTH_START})::text AS month_income,
               (SELECT COALESCE(sum(l.amount_uzs), 0) FROM crm_ledger l
                 WHERE ${live} AND l.kind = 'purchase' AND l.paid_on >= ${MONTH_START})::text AS month_sales
          FROM users u
         WHERE u.role IN ('MANAGER', 'HEAD_MANAGER') AND ${where}
         ORDER BY u.is_active DESC, u.role DESC, coalesce(nullif(trim(u.full_name), ''), u.email)`,
  );
  return list.map((r) => {
    const visible = seesAll(viewer) || r.id === viewer.id;
    return {
      id: r.id,
      full_name: r.full_name,
      email: r.email,
      role: r.role === "HEAD_MANAGER" ? "head_manager" : "manager",
      is_active: r.is_active,
      students_count: Number(r.students_count),
      today_income_uzs: visible ? num(r.today_income) : null,
      month_income_uzs: visible ? num(r.month_income) : null,
      month_sales_uzs: visible ? num(r.month_sales) : null,
    };
  });
}

export async function listManagers(viewer: DbUser): Promise<CrmManager[]> {
  return guarded("managers", () => managersWhere(db, viewer, sql`true`));
}

export async function createManager(boss: DbUser, body: CrmManagerCreate): Promise<CrmManagerCreateResult> {
  const password = generateTemporaryPassword();
  const hash = await hashPassword(password);
  return guarded("manager create", () =>
    withCodeRetry(() =>
      tx(async (t) => {
        await advisoryLock(t, `users:email:${body.email}`);
        const existing = await accountWithEmail(t, body.email);
        if (existing !== null) {
          throw crmConflict({ code: "EMAIL_TAKEN", message: "Bu email bilan akkaunt allaqachon bor", existing_user_id: existing });
        }
        const now = new Date().toISOString();
        const [created] = await rows<{ id: number }>(
          t,
          sql`INSERT INTO users (email, password_hash, full_name, phone, role, is_active, is_verified,
                                 total_points, level, personal_code, created_at, updated_at)
              VALUES (${body.email}, ${hash}, ${body.full_name}, ${body.phone ? `+${body.phone}` : null}, 'MANAGER', true, false,
                      0, 1, ${generatePersonalCode()}, ${now}, ${now})
              RETURNING id`,
        );
        const [manager] = await managersWhere(t, boss, sql`u.id = ${created!.id}`);
        return { manager: manager!, credentials: { email: body.email, temporary_password: password } };
      }),
    ),
  );
}

/** Switch a manager off or on. The head manager handles managers; only an admin a head manager. */
export async function updateManager(boss: DbUser, id: number, body: CrmManagerUpdate): Promise<CrmManager> {
  if (!validId(id)) throw notFound("Menejer topilmadi");
  if (id === boss.id) throw badRequest("O'z akkauntingizni o'chira olmaysiz");
  return guarded("manager update", () =>
    tx(async (t) => {
      const [m] = await rows<{ id: number; role: DbRole }>(
        t,
        sql`SELECT id, role::text AS role FROM users WHERE id = ${id} AND role IN ('MANAGER', 'HEAD_MANAGER') FOR UPDATE`,
      );
      if (!m) throw notFound("Menejer topilmadi");
      if (m.role === "HEAD_MANAGER" && boss.role !== "ADMIN") throw forbidden("Bosh menejerni faqat admin o'zgartira oladi");
      await t.execute(sql`UPDATE users SET is_active = ${body.is_active}, updated_at = now() WHERE id = ${m.id}`);
      if (!body.is_active) {
        await t.execute(sql`UPDATE refresh_tokens SET revoked = true, revoked_at = now() WHERE user_id = ${m.id} AND NOT revoked`);
      }
      return (await managersWhere(t, boss, sql`u.id = ${m.id}`))[0]!;
    }),
  );
}

export async function assignStudents(body: CrmAssign): Promise<{ updated: number }> {
  return guarded("assign", () =>
    tx(async (t) => {
      const managerId = body.manager_id === null ? null : (await assertManager(t, body.manager_id)).id;
      const ids = [...new Set(body.student_ids)];
      const done = await rows<{ id: number }>(
        t,
        sql`UPDATE crm_students SET manager_id = ${managerId}, updated_at = now()
             WHERE id IN (${sql.join(ids.map((i) => sql`${i}`), sql`, `)}) AND deleted_at IS NULL
             RETURNING id`,
      );
      return { updated: done.length };
    }),
  );
}

// ---------------------------------------------------------------------------------------------
// The old kassa journal
// ---------------------------------------------------------------------------------------------

const IMPORTED = sql`EXISTS (SELECT 1 FROM crm_ledger l WHERE l.legacy_kassa_id = kp.id)`;

export async function legacyPreview(): Promise<CrmLegacyPreview> {
  return guarded("legacy preview", async () => {
    const [r] = await rows<{ pending_rows: number; pending_uzs: string; usd_rows: number; already: number }>(
      db,
      sql`SELECT count(*) FILTER (WHERE kp.currency = 'UZS' AND NOT ${IMPORTED})::int AS pending_rows,
                 COALESCE(sum(kp.amount) FILTER (WHERE kp.currency = 'UZS' AND NOT ${IMPORTED}), 0)::text AS pending_uzs,
                 count(*) FILTER (WHERE kp.currency = 'USD')::int AS usd_rows,
                 count(*) FILTER (WHERE ${IMPORTED})::int AS already
            FROM kassa_payments kp WHERE kp.deleted_at IS NULL`,
    );
    return {
      pending_rows: Number(r?.pending_rows ?? 0),
      pending_uzs: Math.round(num(r?.pending_uzs)),
      usd_rows: Number(r?.usd_rows ?? 0),
      already_imported: Number(r?.already ?? 0),
    };
  });
}

const CHANNEL_PRODUCT: Record<string, string> = { online: "Online", offline: "Offline kurs", books: "Kitoblar" };

interface RawKassa {
  id: number;
  channel: string;
  product: string | null;
  student_name: string;
  phone: string | null;
  manager_name: string;
  amount: string;
  method: string;
  paid_on: string;
  note: string | null;
  created_by_id: number | null;
  created_at: string;
}

/**
 * Every so'm row of the old journal not brought over yet becomes a pupil (found by phone, or by
 * name for a row without one) with a top-up of the amount and a purchase of what was paid for -
 * the journal recorded money that was taken and spent at once. Nothing is granted: the access
 * those payments bought was given at the time, by hand. Dollar rows stay in the old CSV.
 * Safe to run again: a row already imported is skipped.
 */
export async function legacyImport(admin: DbUser): Promise<CrmLegacyResult> {
  return guarded("legacy import", () =>
    tx(async (t) => {
      await advisoryLock(t, "crm:legacy-import");
      const pending = await rows<RawKassa>(
        t,
        sql`SELECT kp.id, kp.channel, kp.product, kp.student_name, kp.phone, kp.manager_name, kp.amount::text AS amount,
                   kp.method, kp.paid_on::text AS paid_on, kp.note, kp.created_by_id, kp.created_at::text AS created_at
              FROM kassa_payments kp
             WHERE kp.deleted_at IS NULL AND kp.currency = 'UZS' AND NOT ${IMPORTED}
             ORDER BY kp.paid_on, kp.id`,
      );
      const [usd] = await rows<{ n: number }>(
        t,
        sql`SELECT count(*)::int AS n FROM kassa_payments kp WHERE kp.deleted_at IS NULL AND kp.currency = 'USD'`,
      );
      const managers = await rows<{ id: number; key: string }>(
        t,
        sql`SELECT id, lower(trim(full_name)) AS key FROM users
             WHERE role IN ('MANAGER', 'HEAD_MANAGER') AND full_name IS NOT NULL AND trim(full_name) <> ''`,
      );
      const managerByName = new Map(managers.map((m) => [m.key, m.id]));

      let imported = 0;
      let created = 0;
      let matched = 0;
      for (const kp of pending) {
        const amount = Math.round(num(kp.amount));
        if (amount < 1) continue;
        const name = kp.student_name.trim().slice(0, 255) || "-";
        const managerId = managerByName.get(kp.manager_name.trim().toLowerCase()) ?? null;
        const nameKey = `kassa:name:${name.toLowerCase()}`.slice(0, 300);

        // The name key is unique over deleted pupils too: a deleted one keeps it, the new one goes without.
        const [found] = kp.phone
          ? await rows<{ id: number; gone: boolean }>(
              t,
              sql`SELECT id, false AS gone FROM crm_students WHERE phone = ${kp.phone} AND deleted_at IS NULL LIMIT 1`,
            )
          : await rows<{ id: number; gone: boolean }>(
              t,
              sql`SELECT id, deleted_at IS NOT NULL AS gone FROM crm_students WHERE legacy_key = ${nameKey} LIMIT 1`,
            );
        let studentId: number;
        if (found && !found.gone) {
          studentId = found.id;
          matched++;
        } else {
          const [made] = await rows<{ id: number }>(
            t,
            sql`INSERT INTO crm_students (full_name, phone, manager_id, source, legacy_key, created_by_id, created_at, updated_at)
                VALUES (${name}, ${kp.phone}, ${managerId}, 'kassa', ${kp.phone || found ? null : nameKey}, ${kp.created_by_id},
                        ${kp.created_at}, ${kp.created_at})
                RETURNING id`,
          );
          studentId = made!.id;
          created++;
        }

        const common = sql`${studentId}, ${amount}, ${managerId}, ${kp.manager_name.slice(0, 255)}, ${kp.note},
                           ${kp.paid_on}::date, ${kp.id}, ${kp.created_by_id ?? admin.id}, ${kp.created_at}`;
        await t.execute(
          sql`INSERT INTO crm_ledger (kind, method, is_income, product_name, list_price_uzs,
                                      student_id, amount_uzs, manager_id, manager_name, note, paid_on, legacy_kassa_id,
                                      created_by_id, created_at)
              VALUES ('topup', ${kp.method}, true, NULL, NULL, ${common}),
                     ('purchase', 'balance', false, ${(kp.product?.trim() || CHANNEL_PRODUCT[kp.channel] || kp.channel).slice(0, 120)},
                      ${amount}, ${common})`,
        );
        imported++;
      }
      return { imported_rows: imported, students_created: created, students_matched: matched, skipped_usd: Number(usd?.n ?? 0) };
    }),
  );
}

/** A one-time Standard trial, never recorded as income and never replacing live paid access. */
export async function grantPlatformTrial(viewer: DbUser, studentId: number) {
  return guarded("platform trial", () => tx(async t => {
    const st = await lockStudent(t, studentId); assertCanTouch(viewer, st);
    if (!st.user_id) throw badRequest("Link the student's platform account first");

    const [u] = await rows<{ id: number }>(t, sql`SELECT id FROM users WHERE id = ${st.user_id} AND is_active AND role = 'STUDENT' FOR UPDATE`);
    if (!u) throw badRequest("An active student account is required");
    const [live] = await rows<{ id: number }>(t, sql`SELECT id FROM subscriptions WHERE user_id = ${st.user_id} AND plan <> 'FREE' AND status = 'ACTIVE' AND (expires_at IS NULL OR expires_at > now()) FOR UPDATE`);
    if (live) throw conflict("This student already has active access");
    const [trial] = await rows<{ expires_at: string }>(t, sql`INSERT INTO crm_platform_trials (user_id, granted_by, expires_at)
      VALUES (${st.user_id}, ${viewer.id}, now() + interval '3 days') ON CONFLICT DO NOTHING RETURNING expires_at::text`);
    if (!trial) throw conflict("This account has already received a manager trial");
    // A payment can insert a subscription after the earlier read. The conflict predicate is
    // authoritative: never replace live access, and roll back the trial stamp if payment won.
    const [granted] = await t.execute(sql`INSERT INTO subscriptions (user_id, plan, status, starts_at, expires_at, payment_provider, created_at, updated_at)
      VALUES (${st.user_id}, 'BASIC', 'ACTIVE', now(), ${trial.expires_at}, 'trial', now(), now())
      ON CONFLICT (user_id) DO UPDATE SET plan = 'BASIC', status = 'ACTIVE', starts_at = now(), expires_at = EXCLUDED.expires_at,
        payment_provider = 'trial', payment_reference = NULL, updated_at = now()
      WHERE subscriptions.plan = 'FREE' OR subscriptions.status <> 'ACTIVE' OR subscriptions.expires_at <= now()
      RETURNING id`);
    if (!granted) throw conflict("Paid access arrived before the trial; no trial was granted");
    await claimIfUnassigned(t, viewer, st);
    return { expires_at: trial.expires_at };
  }));
}

export async function studentSubjects(viewer: DbUser, studentId: number) {
  return guarded("subjects", async () => {
    const st = await studentWhere(db, viewer, sql`s.id = ${studentId}`);
    if (!st) throw notFound(NO_STUDENT);
    if (!st.user_id) return [];
    return rows(db, sql`SELECT DISTINCT c.id, c.title, c.title AS subject, g.name AS group_name
      FROM group_enrollments e JOIN teacher_groups g ON g.id = e.group_id
      JOIN courses c ON c.id = g.course_id OR EXISTS (SELECT 1 FROM group_course_links gc WHERE gc.group_id = g.id AND gc.course_id = c.id)
      WHERE e.student_id = ${st.user_id} AND e.is_active AND g.is_active
      UNION SELECT c.id, c.title, c.title, NULL FROM course_enrollments e JOIN courses c ON c.id = e.course_id
      WHERE e.user_id = ${st.user_id} ORDER BY title`);
  });
}

/** Only actual cash receipts count: paid plans and bonus balances alone are not evidence. */
export async function paidAccounts(viewer: DbUser) {
  return guarded("paid accounts", async () => {
    const crmScope = seesAll(viewer) ? sql`` : sql`AND l.manager_id = ${viewer.id}`;
    const onlineScope = seesAll(viewer) ? sql`` : sql`AND s.manager_id = ${viewer.id} AND s.deleted_at IS NULL`;
    return rows(db, sql`SELECT * FROM (
      SELECT s.id, s.full_name, s.user_id, max(l.paid_on)::text AS last_paid_on,
        sum(l.amount_uzs)::text AS income_uzs, count(*)::int AS payments,
        sub.plan::text AS plan, sub.expires_at::text AS expires_at, 'kassa' AS source
        FROM crm_ledger l JOIN crm_students s ON s.id = l.student_id
        LEFT JOIN subscriptions sub ON sub.user_id = s.user_id
        WHERE l.deleted_at IS NULL AND s.deleted_at IS NULL AND l.kind = 'topup' AND l.is_income ${crmScope}
        GROUP BY s.id, sub.plan, sub.expires_at
      UNION ALL
      SELECT s.id, coalesce(u.full_name, p.guest_name, 'Guest checkout') AS full_name, p.user_id,
        max((p.updated_at AT TIME ZONE 'Asia/Tashkent')::date)::text AS last_paid_on,
        (sum(p.amount_tiyin)::numeric / 100)::text AS income_uzs, count(*)::int AS payments,
        sub.plan::text AS plan, sub.expires_at::text AS expires_at, 'payme' AS source
        FROM payment_orders p LEFT JOIN users u ON u.id = p.user_id
        LEFT JOIN crm_students s ON s.user_id = p.user_id AND s.deleted_at IS NULL
        LEFT JOIN subscriptions sub ON sub.user_id = p.user_id
        WHERE p.status = 'paid' AND p.amount_tiyin > 0 ${onlineScope}
        GROUP BY s.id, u.full_name, p.guest_name, p.user_id, sub.plan, sub.expires_at
      ) receipts ORDER BY last_paid_on DESC, full_name LIMIT 500`);
  });
}

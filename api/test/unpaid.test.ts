/**
 * Checkouts that were not paid: the pupil's one-time "why?" card and the Kassa's report.
 *
 * Orders are written straight into payment_orders with a chosen created_at, so the ask's timing
 * rules (30 minutes, 14 days, a week's cooldown) and the report's window are tested without a
 * clock. The report reads a window in 2003, which nothing else in the dev database touches.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { sql } from "../src/db/client";
import { authHeaders, createUser, get, post, tokenFor, type DbUser } from "./helpers";

const RUN = `u${process.pid}${Date.now()}`;
let seq = 0;
const mail = (tag: string) => `unpaid-${tag}-${process.pid}-${++seq}@test.com`;
const users: DbUser[] = [];
const make = async (tag: string, role: DbUser["role"] = "STUDENT") => {
  const u = await createUser({ email: mail(tag), full_name: `${tag} ${RUN}`, role, subscription: role === "STUDENT" });
  users.push(u);
  return { user: u, h: authHeaders(await tokenFor(u)) };
};

type OrderOver = {
  status?: string; plan?: string; at?: string; state?: number | null; reason?: number | null; amount?: number;
};
async function order(userId: number, o: OrderOver = {}): Promise<number> {
  const [row] = await sql<{ id: number }[]>`
    INSERT INTO payment_orders (user_id, days, amount_tiyin, status, plan, payme_state, payme_cancel_reason,
                                payme_transaction_id, created_at, updated_at)
    VALUES (${userId}, 30, ${o.amount ?? 9_900_000}, ${o.status ?? "pending"}, ${o.plan ?? "BASIC"},
            ${o.state ?? null}, ${o.reason ?? null}, ${o.state == null ? null : `tx-${RUN}-${++seq}`},
            ${o.at ?? sql`now() - interval '1 hour'`}, now())
    RETURNING id`;
  return row!.id;
}
const ask = async (h: Record<string, string>) => (await (await get("/payments/unpaid/ask", { headers: h })).json()).order;
const answer = (h: Record<string, string>, id: number, json: unknown) =>
  post(`/payments/unpaid/${id}/feedback`, { headers: h, json });

afterAll(async () => {
  const ids = users.map((u) => u.id);
  if (ids.length) {
    await sql`DELETE FROM crm_students WHERE user_id IN ${sql(ids)}`;
    await sql`DELETE FROM users WHERE id IN ${sql(ids)}`;
  }
});

describe("the pupil's ask", () => {
  test("asks about the latest unpaid checkout once it is half an hour old", async () => {
    const { user, h } = await make("ask");
    const id = await order(user.id, { plan: "PREMIUM", amount: 19_900_000 });
    expect(await ask(h)).toMatchObject({ order_id: id, plan: "premium", amount_som: 199_000, stage: "opened" });

    const recent = await make("recent");
    await order(recent.user.id, { at: sql`now() - interval '5 minutes'` as any });
    expect(await ask(recent.h)).toBeNull();

    const stale = await make("stale");
    await order(stale.user.id, { at: sql`now() - interval '20 days'` as any });
    expect(await ask(stale.h)).toBeNull();
  });

  test("not when the latest checkout was paid, refunded, or the plan is held another way", async () => {
    const paid = await make("paid");
    await order(paid.user.id, { at: sql`now() - interval '2 hours'` as any });
    await order(paid.user.id, { status: "paid", state: 2 });
    expect(await ask(paid.h)).toBeNull();

    const refunded = await make("refunded");
    await order(refunded.user.id, { status: "cancelled", state: -2, reason: 5 });
    expect(await ask(refunded.h)).toBeNull();

    const cash = await make("cash");
    await sql`UPDATE subscriptions SET plan = 'PREMIUM', status = 'ACTIVE', payment_provider = 'crm',
              expires_at = now() + interval '30 days' WHERE user_id = ${cash.user.id}`;
    await order(cash.user.id, { plan: "BASIC" });
    expect(await ask(cash.h)).toBeNull();

    // A trial is not a purchase: the pupil on the free day who backed out of Payme is still asked.
    const trial = await make("trial");
    await sql`UPDATE subscriptions SET plan = 'BASIC', status = 'ACTIVE', payment_provider = 'trial',
              expires_at = now() + interval '20 hours' WHERE user_id = ${trial.user.id}`;
    const tid = await order(trial.user.id, { plan: "BASIC" });
    expect((await ask(trial.h))?.order_id).toBe(tid);
  });

  test("the stage comes from the order's Payme fields", async () => {
    const cases: [OrderOver, string][] = [
      [{ state: 1 }, "card_step"],
      [{ status: "cancelled", state: -1, reason: 4 }, "timed_out"],
      [{ status: "cancelled", state: -1, reason: 2 }, "failed"],
      [{ status: "cancelled" }, "abandoned"],
    ];
    for (const [over, stage] of cases) {
      const { user, h } = await make(`stage-${stage}`);
      await order(user.id, over);
      expect((await ask(h))?.stage).toBe(stage);
    }
  });
});

describe("the pupil's answer", () => {
  test("only for their own unpaid order; the first answer wins and stops the asking", async () => {
    const a = await make("ans-a");
    const b = await make("ans-b");
    const id = await order(a.user.id);

    expect((await answer(b.h, id, { reason: "too_expensive" })).status).toBe(404);
    expect((await answer(a.h, 99_999_999_999, { reason: "too_expensive" })).status).toBe(404);
    expect((await answer(a.h, id, { reason: "cheap" })).status).toBe(422);

    expect((await answer(a.h, id, { reason: "other", note: "  ota-onam bilan gaplashaman  " })).status).toBe(204);
    expect((await answer(a.h, id, { reason: "just_looking" })).status).toBe(204);
    const [saved] = await sql<{ reason: string; note: string | null }[]>`
      SELECT reason, note FROM payment_order_feedback WHERE order_id = ${id}`;
    expect(saved).toEqual({ reason: "other", note: "ota-onam bilan gaplashaman" });

    expect(await ask(a.h)).toBeNull();
    // A new checkout inside the week is not asked about either.
    await order(a.user.id);
    expect(await ask(a.h)).toBeNull();
  });

  test("a paid order is not answered about", async () => {
    const { user, h } = await make("ans-paid");
    const id = await order(user.id, { status: "paid", state: 2 });
    expect((await answer(h, id, { reason: "too_expensive" })).status).toBe(409);
  });

  test("closing the card counts as asked", async () => {
    const { user, h } = await make("ans-skip");
    const id = await order(user.id);
    expect((await answer(h, id, { reason: "skipped" })).status).toBe(204);
    expect(await ask(h)).toBeNull();
  });
});

describe("GET /crm/unpaid", () => {
  const FROM = "2003-03-01";
  const TO = "2003-03-07";
  const at = (day: number, hour = 10) => `2003-03-${String(day).padStart(2, "0")} ${hour}:00:00+05`;
  const H: Record<string, Record<string, string>> = {};
  const U: Record<string, number> = {};
  const report = async (who: string, q = `from=${FROM}&to=${TO}`) => get(`/crm/unpaid?${q}`, { headers: H[who] });

  beforeAll(async () => {
    await sql`DELETE FROM payment_orders WHERE created_at >= '2003-02-01' AND created_at < '2003-04-01'`;
    for (const [tag, role] of [
      ["mA", "MANAGER"], ["mB", "MANAGER"], ["head", "HEAD_MANAGER"], ["pupil", "STUDENT"],
      ["r1", "STUDENT"], ["r2", "STUDENT"], ["r3", "STUDENT"], ["r4", "STUDENT"], ["r5", "STUDENT"],
      ["r6", "STUDENT"], ["staff", "TEACHER"],
    ] as const) {
      const { user, h } = await make(tag, role);
      H[tag] = h;
      U[tag] = user.id;
    }
    const card = (tag: string, manager: number | null) =>
      sql`INSERT INTO crm_students (full_name, phone, user_id, manager_id)
          VALUES (${`${tag} ${RUN}`}, ${`99890${String(U[tag]! % 1e7).padStart(7, "0")}`}, ${U[tag]!}, ${manager})`;
    await card("r2", U["mA"]!);
    await card("r3", U["mB"]!);

    const r1 = await order(U["r1"]!, { at: at(2) });
    await sql`INSERT INTO payment_order_feedback (order_id, user_id, reason) VALUES (${r1}, ${U["r1"]!}, 'no_card')`;
    await order(U["r2"]!, { at: at(2), status: "cancelled" });
    await order(U["r2"]!, { at: at(3), status: "cancelled", state: -1, reason: 4, plan: "PREMIUM" });
    await order(U["r3"]!, { at: at(4), state: 1 });
    await order(U["r4"]!, { at: at(4) });
    await order(U["r4"]!, { at: at(5), status: "paid", state: 2 });
    await order(U["r5"]!, { at: at(6), status: "cancelled", state: -1, reason: 2 });
    await order(U["r6"]!, { at: at(6), status: "cancelled", state: -2, reason: 5 });
    await order(U["staff"]!, { at: at(6) });
    // Outside the window on both sides.
    await order(U["r1"]!, { at: "2003-02-28 23:30:00+05" });
    await order(U["r5"]!, { at: "2003-03-08 00:10:00+05" });
  });

  test("pupils and teachers are refused", async () => {
    expect((await report("pupil")).status).toBe(403);
    expect((await report("staff")).status).toBe(403);
  });

  test("the head manager sees everyone, counted per pupil", async () => {
    const res = await report("head");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    const body = await res.json();
    expect(body).toMatchObject({
      from: FROM, to: TO, started: 5, paid: 1, didnt_pay: 4, checkouts: 7, paid_checkouts: 1,
      by_reason: { no_card: 1, none: 3, too_expensive: 0, skipped: 0 },
      by_stage: { opened: 1, timed_out: 1, card_step: 1, failed: 1, abandoned: 0 },
    });
    const byUser = Object.fromEntries(body.rows.map((r: any) => [r.user_id, r]));
    expect(byUser[U["r1"]!]).toMatchObject({ reason: "no_card", stage: "opened", tries: 1, crm_student_id: null });
    expect(byUser[U["r2"]!]).toMatchObject({
      reason: null, stage: "timed_out", tries: 2, plan: "premium", amount_som: 99_000,
      manager_name: `mA ${RUN}`,
    });
    expect(byUser[U["r3"]!]?.stage).toBe("card_step");
    expect(byUser[U["r5"]!]?.stage).toBe("failed");
    expect(byUser[U["r4"]!]).toBeUndefined();
    expect(byUser[U["r6"]!]).toBeUndefined();
    expect(byUser[U["staff"]!]).toBeUndefined();
  });

  test("a manager sees their own pupils and the unassigned ones", async () => {
    const a = (await (await report("mA")).json()).rows.map((r: any) => r.user_id);
    expect(a).toContain(U["r1"]!);
    expect(a).toContain(U["r2"]!);
    expect(a).toContain(U["r5"]!);
    expect(a).not.toContain(U["r3"]!);
    const b = (await (await report("mB")).json()).rows.map((r: any) => r.user_id);
    expect(b).toContain(U["r3"]!);
    expect(b).not.toContain(U["r2"]!);
  });

  test("the window is checked", async () => {
    expect((await report("head", "from=2003-03-07&to=2003-03-01")).status).toBe(400);
    expect((await report("head", "from=2001-01-01&to=2003-03-01")).status).toBe(400);
    expect((await report("head", "from=2003-02-30")).status).toBe(422);
    const def = await (await report("head", "")).json();
    expect(typeof def.to).toBe("string");
  });
});

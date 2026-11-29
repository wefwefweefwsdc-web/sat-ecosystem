/**
 * /users — the FastAPI suite had no dedicated file for this router, so these are written
 * from endpoints/users.py directly.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq, inArray, like } from "drizzle-orm";
import { AccountGenerateRequest } from "@sat/contracts";
import { db, schema } from "../src/db/client";
import { hasPremium } from "../src/modules/tests/service";
import { authHeaders, cleanup, createUser, del, get, patch, post, testAdmin, testStudent, tokenFor } from "./helpers";

beforeEach(cleanup);
afterEach(cleanup);

describe("current user", () => {
  test("GET /users/me includes the subscription", async () => {
    const user = await testStudent();
    const res = await get("/users/me", { headers: authHeaders(await tokenFor(user)) });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.email).toBe("student@test.com");
    expect(data.role).toBe("student");
    expect(data.personal_code).toHaveLength(8);
    expect(data.subscription).toMatchObject({ plan: "free", status: "active", starts_at: null, expires_at: null });
    expect(typeof data.subscription.id).toBe("number");
    expect(data).not.toHaveProperty("password_hash");
  });

  test("GET /users/me without a subscription row → null", async () => {
    const user = await createUser({ email: "nosub@test.com", subscription: false });
    const data = await (await get("/users/me", { headers: authHeaders(await tokenFor(user)) })).json();
    expect(data.subscription).toBeNull();
  });

  test("PATCH /users/me only touches the fields sent", async () => {
    const user = await testStudent();
    const headers = authHeaders(await tokenFor(user));
    let res = await patch("/users/me", { headers, json: { phone: "+998900000000" } });
    expect(res.status).toBe(200);
    let data = await res.json();
    expect(data.phone).toBe("+998900000000");
    expect(data.full_name).toBe("Test Student");

    res = await patch("/users/me", { headers, json: { full_name: null } });
    data = await res.json();
    expect(data.full_name).toBeNull();
    expect(data.phone).toBe("+998900000000");

    res = await patch("/users/me", { headers, json: {} });
    expect(res.status).toBe(200);
  });

  test("PATCH /users/me rejects over-long values with 422", async () => {
    const user = await testStudent();
    const res = await patch("/users/me", { headers: authHeaders(await tokenFor(user)), json: { full_name: "x".repeat(256) } });
    expect(res.status).toBe(422);
    expect((await res.json()).detail[0].type).toBe("string_too_long");
  });
});

describe("admin guard", () => {
  test("students are refused with 403 Insufficient permissions", async () => {
    const user = await testStudent();
    const res = await get("/users", { headers: authHeaders(await tokenFor(user)) });
    expect(res.status).toBe(403);
    expect((await res.json()).detail).toBe("Insufficient permissions");
  });

  test("anonymous is 401", async () => {
    expect((await get("/users")).status).toBe(401);
  });
});

describe("admin: list", () => {
  test("pagination, ordering and filters", async () => {
    const admin = await testAdmin();
    await testStudent();
    await createUser({ email: "second@test.com", full_name: "Second Person", role: "TEACHER", is_active: false });
    const headers = authHeaders(await tokenFor(admin));

    let res = await get("/users?page=1&page_size=2", { headers });
    expect(res.status).toBe(200);
    let data = await res.json();
    expect(data.total).toBeGreaterThanOrEqual(3);
    expect(data.items).toHaveLength(2);
    expect(data.page).toBe(1);
    expect(data.page_size).toBe(2);
    expect(data.total_pages).toBe(Math.ceil(data.total / 2));
    // newest first
    expect(new Date(data.items[0].created_at).getTime()).toBeGreaterThanOrEqual(new Date(data.items[1].created_at).getTime());

    data = await (await get("/users?search=second", { headers })).json();
    expect(data.items.map((u: { email: string }) => u.email)).toEqual(["second@test.com"]);

    data = await (await get("/users?role=teacher&search=@test.com", { headers })).json();
    expect(data.items.map((u: { email: string }) => u.email)).toEqual(["second@test.com"]);

    data = await (await get("/users?is_active=false&search=@test.com", { headers })).json();
    expect(data.items.map((u: { email: string }) => u.email)).toEqual(["second@test.com"]);
  });

  test("query validation: page_size > 100 → 422", async () => {
    const admin = await testAdmin();
    const res = await get("/users?page_size=101", { headers: authHeaders(await tokenFor(admin)) });
    expect(res.status).toBe(422);
    expect((await res.json()).detail[0].loc).toEqual(["query", "page_size"]);
  });

  test("GET /users/all is the compact shape, newest first", async () => {
    const admin = await testAdmin();
    await testStudent();
    const res = await get("/users/all", { headers: authHeaders(await tokenFor(admin)) });
    expect(res.status).toBe(200);
    const rows = await res.json();
    const me = rows.find((r: { email: string }) => r.email === "student@test.com");
    expect(Object.keys(me).sort()).toEqual(["created_at", "email", "full_name", "id", "is_active", "phone", "role"]);
    expect(me.phone).toBe(""); // null → ""
  });
});

describe("admin: get / create / update / delete", () => {
  test("GET /users/:id and 404", async () => {
    const admin = await testAdmin();
    const student = await testStudent();
    const headers = authHeaders(await tokenFor(admin));
    const data = await (await get(`/users/${student.id}`, { headers })).json();
    expect(data.email).toBe("student@test.com");
    expect(data.subscription.plan).toBe("free");

    const missing = await get("/users/999999999", { headers });
    expect(missing.status).toBe(404);
    expect((await missing.json()).detail).toBe("User not found");

    const bad = await get("/users/abc", { headers });
    expect(bad.status).toBe(422);
    expect((await bad.json()).detail[0]).toMatchObject({ type: "int_parsing", loc: ["path", "user_id"] });
  });

  test("POST /users creates with defaults, rejects duplicates", async () => {
    const admin = await testAdmin();
    const headers = authHeaders(await tokenFor(admin));
    const res = await post("/users", { headers, json: { email: "made@test.com", password: "Made1234!", full_name: "Made" } });
    expect(res.status).toBe(201);
    const data = await res.json();
    expect(data).toMatchObject({ email: "made@test.com", role: "student", is_active: true, is_verified: false });

    const teacher = await post("/users", {
      headers,
      json: { email: "made2@test.com", password: "Made1234!", role: "teacher", is_verified: true },
    });
    expect((await teacher.json()).role).toBe("teacher");

    const dup = await post("/users", { headers, json: { email: "made@test.com", password: "Made1234!" } });
    expect(dup.status).toBe(400);
    expect((await dup.json()).detail).toBe("Email already registered");
  });

  test("PATCH /users/:id changes role and flags", async () => {
    const admin = await testAdmin();
    const student = await testStudent();
    const res = await patch(`/users/${student.id}`, {
      headers: authHeaders(await tokenFor(admin)),
      json: { role: "head_counselor", is_active: false, is_verified: false },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ role: "head_counselor", is_active: false, is_verified: false });
  });

  test("DELETE /users/:id → 204, self → 400", async () => {
    const admin = await testAdmin();
    const student = await testStudent();
    const headers = authHeaders(await tokenFor(admin));

    const self = await del(`/users/${admin.id}`, { headers });
    expect(self.status).toBe(400);
    expect((await self.json()).detail).toBe("Cannot delete your own account");

    const res = await del(`/users/${student.id}`, { headers });
    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");
    expect((await get(`/users/${student.id}`, { headers })).status).toBe(404);
  });

  test("POST /users/grant-subscription hands out premium with an expiry", async () => {
    const admin = await testAdmin();
    const student = await testStudent();
    const headers = authHeaders(await tokenFor(admin));

    expect(await hasPremium(student.id)).toBe(false);

    const res = await post("/users/grant-subscription", {
      headers,
      json: { email: "student@test.com", plan: "premium", expires_at: "2030-01-31T23:59:59.000Z" },
    });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.id).toBe(student.id);
    expect(data.subscription).toMatchObject({ plan: "premium", status: "active" });
    expect(data.subscription.expires_at).toContain("2030-01-31");
    expect(await hasPremium(student.id)).toBe(true);

    // The manual grant has to stay distinguishable from a Payme one after the fact.
    const row = await db.query.subscriptions.findFirst({ where: eq(schema.subscriptions.user_id, student.id) });
    expect(row!.payment_provider).toBe("manual");
    expect(row!.payment_reference).toBe(`admin:${admin.id}`);
  });

  test("POST /users/grant-subscription upserts rather than colliding on the unique index", async () => {
    const admin = await testAdmin();
    const student = await testStudent(); // already has a FREE row
    const headers = authHeaders(await tokenFor(admin));

    await post("/users/grant-subscription", { headers, json: { email: "student@test.com" } });
    const res = await post("/users/grant-subscription", {
      headers,
      json: { email: "student@test.com", plan: "basic", expires_at: null },
    });
    expect(res.status).toBe(200);
    expect((await res.json()).subscription).toMatchObject({ plan: "basic", expires_at: null });

    const rows = await db.select().from(schema.subscriptions).where(eq(schema.subscriptions.user_id, student.id));
    expect(rows).toHaveLength(1);
  });

  test("POST /users/grant-subscription defaults to premium and takes a bare date", async () => {
    const admin = await testAdmin();
    await testStudent();
    const res = await post("/users/grant-subscription", {
      headers: authHeaders(await tokenFor(admin)),
      json: { email: "student@test.com", expires_at: "2030-06-15" },
    });
    expect(res.status).toBe(200);
    const sub = (await res.json()).subscription;
    expect(sub.plan).toBe("premium");
    expect(sub.expires_at).toContain("2030-06-15"); // a bare day is read as its midnight
  });

  test("POST /users/grant-subscription with plan free takes the access back", async () => {
    const admin = await testAdmin();
    const student = await testStudent();
    const headers = authHeaders(await tokenFor(admin));

    await post("/users/grant-subscription", { headers, json: { email: "student@test.com" } });
    expect(await hasPremium(student.id)).toBe(true);

    const res = await post("/users/grant-subscription", { headers, json: { email: "student@test.com", plan: "free" } });
    expect(res.status).toBe(200);
    expect((await res.json()).subscription).toMatchObject({ plan: "free" });
    expect(await hasPremium(student.id)).toBe(false);
  });

  test("POST /users/grant-subscription matches the email case-insensitively", async () => {
    const admin = await testAdmin();
    const student = await testStudent();
    // `Email` lowercases the domain only, so the local part arrives exactly as typed.
    const res = await post("/users/grant-subscription", {
      headers: authHeaders(await tokenFor(admin)),
      json: { email: "Student@TEST.com" },
    });
    expect(res.status).toBe(200);
    expect((await res.json()).id).toBe(student.id);
    expect(await hasPremium(student.id)).toBe(true);
  });

  test("POST /users/grant-subscription on an unknown email → 404", async () => {
    const admin = await testAdmin();
    const res = await post("/users/grant-subscription", {
      headers: authHeaders(await tokenFor(admin)),
      json: { email: "nobody@test.com" },
    });
    expect(res.status).toBe(404);
    expect((await res.json()).detail).toBe("User not found");
  });

  test("POST /users/grant-subscription is admin-only", async () => {
    const student = await testStudent();
    const res = await post("/users/grant-subscription", {
      headers: authHeaders(await tokenFor(student)),
      json: { email: "student@test.com" },
    });
    expect(res.status).toBe(403);
  });

  test("POST /users/broadcast counts active users", async () => {
    const admin = await testAdmin();
    await testStudent();
    await createUser({ email: "inactive@test.com", is_active: false });
    const res = await post("/users/broadcast", {
      headers: authHeaders(await tokenFor(admin)),
      json: { subject: "Hello", body: "line1\nline2" },
    });
    expect(res.status).toBe(200);
    expect((await res.json()).message).toMatch(/^Broadcast sent to \d+ user\(s\)$/);
  });
});

/**
 * Bulk account generation.
 *
 * Every case here works on GEN_DOMAIN rather than `test.com`, because `cleanup()` only drops
 * `%@test.com` and a leaked generated account would silently move the watermark for the next
 * test. `wipeGenerated` takes the accounts *and* the batch rows, which outlive their creator
 * (`created_by` is ON DELETE SET NULL) and are exactly what the watermark reads.
 */
describe("account generation", () => {
  const GEN_DOMAIN = "gen-fixture.test";
  const GEN_PASSWORD = "Generated1";

  async function wipeGenerated(): Promise<void> {
    await db.delete(schema.users).where(like(schema.users.email, `%@${GEN_DOMAIN}`));
    await db.delete(schema.generated_account_batches).where(eq(schema.generated_account_batches.domain, GEN_DOMAIN));
  }

  beforeEach(wipeGenerated);
  afterEach(wipeGenerated);

  const generate = async (admin: Awaited<ReturnType<typeof testAdmin>>, body: Record<string, unknown>) =>
    post("/users/generate-accounts", {
      headers: authHeaders(await tokenFor(admin)),
      json: { domain: GEN_DOMAIN, password: GEN_PASSWORD, ...body },
    });

  test("POST /users/generate-accounts numbers from 1 and returns the list", async () => {
    const admin = await testAdmin();
    const res = await generate(admin, { count: 3, label: "Group A" });
    expect(res.status).toBe(201);

    const batch = await res.json();
    expect(batch.emails).toEqual([`1@${GEN_DOMAIN}`, `2@${GEN_DOMAIN}`, `3@${GEN_DOMAIN}`]);
    expect(batch.count).toBe(3);
    expect(batch.first_number).toBe(1);
    expect(batch.last_number).toBe(3);
    expect(batch.label).toBe("Group A");
    expect(batch.password).toBe(GEN_PASSWORD);
    expect(batch.created_by_name).toBe("Test Admin");

    const rows = await db.select().from(schema.users).where(like(schema.users.email, `%@${GEN_DOMAIN}`));
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(row.role).toBe("STUDENT");
      expect(row.is_active).toBe(true);
      // Nobody opens 1@…'s inbox, so an unverified account would be a login that cannot be used.
      expect(row.is_verified).toBe(true);
      expect(row.personal_code).toHaveLength(8);
    }
    expect(new Set(rows.map((r) => r.personal_code)).size).toBe(3);
  });

  test("every generated account shares one password that actually logs in", async () => {
    const admin = await testAdmin();
    await generate(admin, { count: 2 });

    const rows = await db.select().from(schema.users).where(like(schema.users.email, `%@${GEN_DOMAIN}`));
    expect(new Set(rows.map((r) => r.password_hash)).size).toBe(1);

    const res = await post("/auth/login", { json: { email: `2@${GEN_DOMAIN}`, password: GEN_PASSWORD } });
    expect(res.status).toBe(200);
  });

  test("a second batch continues the numbering instead of colliding", async () => {
    const admin = await testAdmin();
    await generate(admin, { count: 2 });
    const second = await (await generate(admin, { count: 2 })).json();

    expect(second.emails).toEqual([`3@${GEN_DOMAIN}`, `4@${GEN_DOMAIN}`]);
    expect(second.first_number).toBe(3);
    expect(second.last_number).toBe(4);

    const rows = await db.select().from(schema.users).where(like(schema.users.email, `%@${GEN_DOMAIN}`));
    expect(rows).toHaveLength(4);
  });

  test("deleting a generated account does not free its number for reuse", async () => {
    const admin = await testAdmin();
    await generate(admin, { count: 3 });
    await db.delete(schema.users).where(eq(schema.users.email, `3@${GEN_DOMAIN}`));

    const next = await (await generate(admin, { count: 1 })).json();
    expect(next.emails).toEqual([`4@${GEN_DOMAIN}`]);
  });

  test("an address created by hand is skipped rather than collided with", async () => {
    const admin = await testAdmin();
    await createUser({ email: `1@${GEN_DOMAIN}` });

    const batch = await (await generate(admin, { count: 2 })).json();
    expect(batch.emails).toEqual([`2@${GEN_DOMAIN}`, `3@${GEN_DOMAIN}`]);
  });

  test("GET /users/generated-accounts lists past generations newest first", async () => {
    const admin = await testAdmin();
    await generate(admin, { count: 1, label: "first" });
    await generate(admin, { count: 1, label: "second" });

    const res = await get("/users/generated-accounts", { headers: authHeaders(await tokenFor(admin)) });
    expect(res.status).toBe(200);
    const mine = (await res.json()).filter((b: { domain: string }) => b.domain === GEN_DOMAIN);
    expect(mine.map((b: { label: string }) => b.label)).toEqual(["second", "first"]);
    expect(mine[0].emails).toEqual([`2@${GEN_DOMAIN}`]);
  });

  test("a password that fails the rules is rejected before anything is created", async () => {
    const admin = await testAdmin();
    const res = await post("/users/generate-accounts", {
      headers: authHeaders(await tokenFor(admin)),
      json: { count: 2, domain: GEN_DOMAIN, password: "short" },
    });
    expect(res.status).toBe(422);

    const rows = await db.select().from(schema.users).where(like(schema.users.email, `%@${GEN_DOMAIN}`));
    expect(rows).toHaveLength(0);
  });

  test("a domain whose addresses login would refuse is refused before anything is created", async () => {
    const admin = await testAdmin();
    // 58-letter labels keep every label legal, so the 241st character is the only thing wrong.
    const long = (tld: string) => `${Array(4).fill("a".repeat(58)).join(".")}.${tld}`;
    expect(long("abcde")).toHaveLength(241);

    const refused = ["school.x", "-a.com", "a..com", "localhost", long("abcde")];
    for (const domain of refused) {
      const res = await generate(admin, { count: 1, domain });
      expect(res.status).toBe(422);
    }
    expect(await db.select().from(schema.generated_account_batches).where(inArray(schema.generated_account_batches.domain, refused))).toHaveLength(0);

    expect(AccountGenerateRequest.safeParse({ count: 1, domain: "sat.uz" }).success).toBe(true);
    expect(AccountGenerateRequest.safeParse({ count: 1, domain: long("abcd") }).success).toBe(true);
    expect(AccountGenerateRequest.parse({ count: 1, domain: " SAT.UZ " }).domain).toBe("sat.uz");
  });

  test("left out, the password is picked by the server, and it logs in", async () => {
    const admin = await testAdmin();
    for (const body of [{ count: 2, domain: GEN_DOMAIN }, { count: 1, domain: GEN_DOMAIN, password: null }]) {
      const res = await post("/users/generate-accounts", { headers: authHeaders(await tokenFor(admin)), json: body });
      expect(res.status).toBe(201);
      const batch = await res.json();
      expect(batch.password).toMatch(/^[A-Za-z0-9]{12}$/);
      const login = await post("/auth/login", { json: { email: batch.emails.at(-1), password: batch.password } });
      expect(login.status).toBe(200);
    }
  });

  test("a password with a space in it is refused", async () => {
    const admin = await testAdmin();
    const res = await generate(admin, { count: 1, password: "Generated 1" });
    expect(res.status).toBe(422);
    const rows = await db.select().from(schema.users).where(like(schema.users.email, `%@${GEN_DOMAIN}`));
    expect(rows).toHaveLength(0);
  });

  test("two generations on one domain at the same moment get two separate ranges", async () => {
    const admin = await testAdmin();
    const [a, b] = await Promise.all([generate(admin, { count: 5 }), generate(admin, { count: 5 })]);
    expect([a.status, b.status]).toEqual([201, 201]);

    const batches = [await a.json(), await b.json()];
    for (const batch of batches) expect(batch.last_number - batch.first_number).toBe(4);
    const numbers = batches.flatMap((batch) => batch.emails.map((e: string) => Number(e.split("@")[0])));
    expect(numbers.sort((x: number, y: number) => x - y)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

    const rows = await db.select().from(schema.users).where(like(schema.users.email, `%@${GEN_DOMAIN}`));
    expect(rows).toHaveLength(10);
  });

  test("a generated login copied with spaces around it still signs in", async () => {
    const admin = await testAdmin();
    await generate(admin, { count: 1 });
    const res = await post("/auth/login", { json: { email: ` 1@${GEN_DOMAIN} `, password: GEN_PASSWORD } });
    expect(res.status).toBe(200);
  });

  test("each batch reports what became of its accounts", async () => {
    const admin = await testAdmin();
    const fresh = await (await generate(admin, { count: 4 })).json();
    expect(fresh.health).toEqual({ found: 4, missing: 0, inactive: 0, never_logged_in: 4, password_changed: 0 });

    const account = (n: number) => eq(schema.users.email, `${n}@${GEN_DOMAIN}`);
    await db.delete(schema.users).where(account(4));
    await db.update(schema.users).set({ is_active: false }).where(account(3));
    // Only "differs from what the rest of the batch shares" is measured, so any other string will do.
    await db.update(schema.users).set({ password_hash: "changed-by-the-pupil" }).where(account(2));
    expect((await post("/auth/login", { json: { email: `1@${GEN_DOMAIN}`, password: GEN_PASSWORD } })).status).toBe(200);

    const res = await get("/users/generated-accounts", { headers: authHeaders(await tokenFor(admin)) });
    const batch = (await res.json()).find((b: { id: number }) => b.id === fresh.id);
    expect(batch.health).toEqual({ found: 3, missing: 1, inactive: 1, never_logged_in: 2, password_changed: 1 });
  });

  test("students cannot generate accounts", async () => {
    const student = await testStudent();
    const res = await post("/users/generate-accounts", {
      headers: authHeaders(await tokenFor(student)),
      json: { count: 1, domain: GEN_DOMAIN, password: GEN_PASSWORD },
    });
    expect(res.status).toBe(403);
  });
});

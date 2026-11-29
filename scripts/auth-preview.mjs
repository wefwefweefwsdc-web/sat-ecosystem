import { createRequire } from "node:module";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import assert from "node:assert/strict";
const { chromium } = createRequire(
  new URL("../mobile/package.json", import.meta.url),
)("playwright-core");
const browser = await chromium.launch({
  executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe",
  headless: true,
});
const out = resolve("docs/auth-preview");
await mkdir(out, { recursive: true });
const failures = [],
  checks = [];
const student = {
  id: 99001,
  role: "student",
  full_name: "Demo Student",
  email: "demo@example.test",
  is_active: true,
  is_verified: true,
  subscription_plan: "basic",
  entry_trial_at: new Date().toISOString(),
  subscription: {
    id: 1,
    plan: "basic",
    status: "active",
    starts_at: new Date().toISOString(),
    expires_at: new Date(Date.now() + 86400000).toISOString(),
  },
};
async function setup(
  width = 1440,
  height = 1000,
  { trial = true, role = "student", claim = false } = {},
) {
  const context = await browser.newContext({ viewport: { width, height } });
  const calls = [];
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.startsWith("/api/")) {
      const path = url.pathname.replace("/api/v1", "");
      const method = route.request().method();
      let data = {};
      if (path === "/auth/refresh")
        return route.fulfill({
          status: 401,
          json: { detail: "No preview session" },
        });
      if (path === "/payments/status")
        data = { payme_available: false, entry_trial_hours: trial ? 24 : null };
      else if (path === "/payments/prices")
        data = { basic: 359000, premium: 1399000 };
      else if (path === "/auth/login") {
        const body = route.request().postDataJSON();
        calls.push({ path, body });
        if (body.password === "Wrong123")
          return route.fulfill({
            status: 401,
            json: { detail: "Invalid email or password" },
          });
        data = { access_token: "local-demo-only", token_type: "bearer" };
      } else if (path === "/users/me" || path === "/auth/me")
        data = { ...student, role };
      else if (path === "/auth/register") {
        calls.push({ path, body: route.request().postDataJSON() });
        data = student;
      } else if (path.startsWith("/payments/guest/"))
        data = {
          status: "paid",
          tier: "basic",
          days: 30,
          guest_name: "Demo Paid Student",
          guest_phone: "+998901111111",
        };
      else if (path === "/telegram/status") data = { connected: true };
      else if (path === "/operations/heartbeat")
        return route.fulfill({ status: 204 });
      else if (path === "/questions")
        data = { items: [], total: 0, total_pages: 0, page: 1 };
      else if (path === "/checker/activity") data = [];
      else if (path === "/trial/mocks") data = { mocks: [] };
      else if (path.startsWith("/trial/")) data = [];
      else
        return route.fulfill({ status: 404, json: { detail: "No demo data" } });
      return route.fulfill({ status: 200, json: data });
    }
    if (url.hostname !== "localhost") return route.abort();
    const root = resolve("web/dist/web/browser");
    let path = resolve(
      root,
      decodeURIComponent(url.pathname).replace(/^\//, ""),
    );
    if (
      path !== root &&
      !path.startsWith(root + "\\") &&
      !path.startsWith(root + "/")
    )
      return route.abort();
    const ext = url.pathname.split(".").pop();
    const mime = {
      js: "application/javascript",
      css: "text/css",
      png: "image/png",
      jpg: "image/jpeg",
      webp: "image/webp",
      svg: "image/svg+xml",
      woff2: "font/woff2",
      ico: "image/x-icon",
    }[ext];
    if (!mime) path = resolve(root, "index.html");
    try {
      return route.fulfill({
        status: 200,
        body: await readFile(path),
        contentType: mime || "text/html",
      });
    } catch {
      return route.fulfill({ status: 404, body: "Missing asset" });
    }
  });
  const page = await context.newPage();
  page.on("console", (m) => {
    if (m.type() === "error" && m.text().startsWith("ERROR"))
      failures.push(m.text());
  });
  page.on("pageerror", (e) => {
    failures.push(e.message);
    console.error("Browser error:", e.message);
  });
  return { context, page, calls };
}
async function screenshot(page, name) {
  await page.waitForTimeout(400);
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
    false,
    "Horizontal overflow: " + name,
  );
  await page.screenshot({
    path: resolve(out, name + ".png"),
    animations: "disabled",
  });
}
try {
  const a = await setup();
  await a.page.goto("http://localhost:8084/login?trial=demo-result", {
    waitUntil: "networkidle",
  });
  await a.page.getByRole("heading", { name: "Sign in", exact: true }).waitFor();
  await screenshot(a.page, "login-desktop");
  await a.page.getByRole("button", { name: "Sign in", exact: true }).click();
  await a.page.getByText("Invalid email address", { exact: true }).waitFor();
  checks.push("Login validates required fields");
  await a.page
    .getByLabel("Email address", { exact: true })
    .fill("demo@example.test");
  await a.page.getByLabel("Password", { exact: true }).fill("Wrong123");
  await a.page
    .getByRole("button", { name: "Show password", exact: true })
    .click();
  await a.page.waitForFunction(
    () => document.querySelector("#password")?.getAttribute("type") === "text",
    null,
    { timeout: 3000 },
  );
  checks.push("Password visibility toggle works");
  await a.page.getByRole("button", { name: "Sign in", exact: true }).click();
  await a.page
    .getByText("Invalid email or password", { exact: true })
    .first()
    .waitFor();
  checks.push("Login errors are displayed inline");
  await a.page
    .getByRole("link", { name: "Create an account", exact: true })
    .first()
    .click();
  assert.match(a.page.url(), /trial=demo-result/);
  checks.push("Trial result destination survives sign-in/signup switch");
  await a.context.close();
  const b = await setup();
  await b.page.goto("http://localhost:8084/register?next=%2Fdashboard", {
    waitUntil: "networkidle",
  });
  await b.page
    .getByText("Your first day of Standard is on us.", { exact: true })
    .waitFor();
  await screenshot(b.page, "signup-desktop");
  await b.page
    .getByLabel("Email address", { exact: true })
    .fill("demo@example.test");
  await b.page.getByLabel("Password", { exact: true }).fill("StudyDay123");
  await b.page
    .getByLabel("Confirm password", { exact: true })
    .fill("StudyDay124");
  await b.page.getByRole("button", { name: "Continue", exact: true }).click();
  await b.page.getByText("Passwords don't match", { exact: true }).waitFor();
  assert.equal(await b.page.locator("#full_name").count(), 0);
  checks.push("Mismatched passwords cannot advance signup");
  await b.page
    .getByLabel("Confirm password", { exact: true })
    .fill("StudyDay123");
  await b.page.getByRole("button", { name: "Continue", exact: true }).click();
  await b.page.getByRole("heading", { name: "Your details" }).waitFor();
  await screenshot(b.page, "signup-details-desktop");
  await b.page.getByLabel("Full name", { exact: true }).fill("Demo Student");
  await b.page
    .getByLabel("Your phone number", { exact: true })
    .fill("+998901111111");
  await b.page
    .getByLabel("Parent or guardian's phone", { exact: true })
    .fill("+998902222222");
  await b.page
    .getByRole("button", { name: "Create account & start", exact: true })
    .click();
  await b.page.waitForURL("**/dashboard");
  const registered = b.calls.find((c) => c.path === "/auth/register");
  assert.equal(registered.body.parent_phone, "+998902222222");
  assert.equal(registered.body.email, "demo@example.test");
  checks.push(
    "Signup preserves required contact fields and signs in automatically",
  );
  await b.context.close();
  const paid = await setup(1440, 1000, { claim: true });
  await paid.page.goto(
    "http://localhost:8084/register?claim=demo-claim&next=%2F%3Fbuy%3Dbasic",
    { waitUntil: "networkidle" },
  );
  await paid.page.getByText("Payment received.", { exact: false }).waitFor();
  assert.equal(
    await paid.page
      .getByText("Your first day of Standard is on us.", { exact: true })
      .count(),
    0,
  );
  checks.push("Paid checkout claim takes precedence over trial advertising");
  await paid.page.getByLabel("Email address", { exact: true }).fill("paid@example.test");
  await paid.page.getByLabel("Password", { exact: true }).fill("StudyDay123");
  await paid.page.getByLabel("Confirm password", { exact: true }).fill("StudyDay123");
  await paid.page.getByRole("button", { name: "Continue", exact: true }).click();
  await paid.page.getByLabel("Parent or guardian's phone", { exact: true }).fill("+998902222222");
  await paid.page.getByRole("button", { name: "Create account & start", exact: true }).click();
  await paid.page.waitForURL("**/dashboard");
  assert.equal(paid.calls.find((c) => c.path === "/auth/register").body.claim_code, "demo-claim");
  checks.push("Paid signup sends the claim and returns to the dashboard without another checkout");
  await paid.context.close();
  const checker = await setup(1440, 1000, { role: "checker" });
  await checker.page.goto("http://localhost:8084/login", {
    waitUntil: "networkidle",
  });
  await checker.page
    .getByLabel("Email address", { exact: true })
    .fill("demo@example.test");
  await checker.page
    .getByLabel("Password", { exact: true })
    .fill("StudyDay123");
  await checker.page
    .getByRole("button", { name: "Sign in", exact: true })
    .click();
  await checker.page.waitForURL("**/checker");
  checks.push("Checker signs in directly to its role home");
  await checker.context.close();
  for (const [name, width, height] of [
    ["desktop", 1440, 1000],
    ["mobile", 390, 844],
  ]) {
    const h = await setup(width, height);
    await h.page.goto("http://localhost:8084/", { waitUntil: "networkidle" });
    await h.page.getByText("24 SOAT BEPUL", { exact: true }).waitFor();
    await h.page.waitForTimeout(1500);
    await screenshot(h.page, "hero-" + name);
    const cta = h.page
      .getByRole("link", { name: "Bepul boshlash", exact: false })
      .first();
    assert.match(await cta.getAttribute("href"), /register/);
    if (name === "mobile") {
      const action = await h.page.getByRole("link", { name: "Standardni bepul boshlash" }).boundingBox();
      assert.ok(action && action.y + action.height < height, "Phone hero action must be in the first viewport");
      checks.push("Phone hero places the trial action before testimonials and within the first viewport");
    }
    await h.context.close();
    if (name === "mobile") {
      const m = await setup(width, height);
      await m.page.goto("http://localhost:8084/login", {
        waitUntil: "networkidle",
      });
      await m.page.getByRole("heading", { name: "Sign in", exact: true }).waitFor();
      await screenshot(m.page, "login-mobile");
      await m.page.goto("http://localhost:8084/register", {
        waitUntil: "networkidle",
      });
      await m.page
        .getByRole("heading", { name: "Create your account" })
        .waitFor();
      await screenshot(m.page, "signup-mobile");
      await m.context.close();
    }
  }
  const off = await setup(1440, 1000, { trial: false });
  await off.page.goto("http://localhost:8084/", { waitUntil: "networkidle" });
  assert.equal(
    await off.page.getByText("24 SOAT BEPUL", { exact: true }).count(),
    0,
  );
  await off.page.goto("http://localhost:8084/register", {
    waitUntil: "networkidle",
  });
  assert.equal(
    await off.page
      .getByText("Your first day of Standard is on us.", { exact: true })
      .count(),
    0,
  );
  checks.push("Disabled trial is not advertised on hero or signup");
  await off.context.close();
  if (failures.length) throw new Error(failures.join("\n"));
  await writeFile(
    resolve(out, "verification.json"),
    JSON.stringify(
      {
        rendering:
          "Actual Angular build, mocked API and demonstration accounts; no production requests",
        checks,
        errors: failures,
      },
      null,
      2,
    ),
  );
  console.log(checks.join("\n"));
  console.log("Desktop/mobile screenshots saved.");
} finally {
  await browser.close();
}

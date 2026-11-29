import { chromium } from "playwright-core";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { resolve } from "node:path";
const base = "http://localhost:8082";
const output = resolve("../docs/mobile/screenshots");
await mkdir(output, { recursive: true });
const executablePath =
  process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ||
  "C:/Program Files/Google/Chrome/Application/chrome.exe";
const browser = await chromium.launch({ executablePath, headless: true });
const errors = [];
try {
  for (const [name, width, height] of [
    ["iphone", 390, 844],
    ["android", 412, 915],
  ]) {
    const context = await browser.newContext({
      viewport: { width, height },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
    });
    await context.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      if (["data:", "blob:"].includes(url.protocol)) return route.continue();
      if (!["localhost", "127.0.0.1"].includes(url.hostname))
        return route.abort();
      const root = resolve("dist/preview");
      const pathname = decodeURIComponent(url.pathname);
      let path = resolve(root, pathname.replace(/^\//, ""));
      if (
        path !== root &&
        !path.startsWith(root + "/") &&
        !path.startsWith(root + "\\")
      )
        return route.abort();
      const extension = pathname.split(".").pop();
      const mime = {
        js: "application/javascript",
        css: "text/css",
        png: "image/png",
        ttf: "font/ttf",
        woff: "font/woff",
        json: "application/json",
        map: "application/json",
      }[extension];
      try {
        if (!mime) path = resolve(root, "index.html");
        await route.fulfill({
          status: 200,
          body: await readFile(path),
          contentType: mime || "text/html",
        });
      } catch {
        await route.fulfill({ status: 404, body: "Not found" });
      }
    });
    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    for (const [screen, path, text] of [
      ["today", "/home", "Small session."],
      ["words", "/vocab", "Essential SAT Words"],
      ["flashcards", "/vocab/study/101", "lucid"],
      ["course", "/courses/1", "SAT English"],
    ]) {
      await page.goto(base + path, { waitUntil: "networkidle" });
      await page
        .getByText(text, { exact: false })
        .first()
        .waitFor({ timeout: 90000 });
      await page.waitForTimeout(700);
      await page.screenshot({
        path: resolve(output, `${name}-${screen}.png`),
        animations: "disabled",
      });
      console.log(`${name}-${screen}.png`);
      if (screen === "today") {
        await page
          .getByText("More room to learn", { exact: true })
          .scrollIntoViewIfNeeded();
        await page.screenshot({
          path: resolve(output, `${name}-website-companion.png`),
          animations: "disabled",
        });
      }
      if (screen === "flashcards") {
        await page.getByText("Tap to reveal", { exact: true }).click();
        await page.waitForTimeout(500);
        await page.screenshot({
          path: resolve(output, `${name}-flashcard-answer.png`),
          animations: "disabled",
        });
      }
    }
    // An account refresh must preserve the current course route.
    if (!page.url().endsWith("/courses/1"))
      throw new Error("Account refresh replaced the course route");
    await context.close();
  }
  await writeFile(
    resolve(output, "verification.json"),
    JSON.stringify(
      {
        rendering:
          "React Native Web, mobile viewports; demonstration data; not native device screenshots",
        errors,
      },
      null,
      2,
    ),
  );
  if (errors.length) throw new Error(errors.join("\n"));
} finally {
  await browser.close();
}

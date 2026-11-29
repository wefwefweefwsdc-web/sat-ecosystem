import { createApp } from "./app";
import { settings } from "./config";
import { sql } from "./db/client";
import { flushAlerts, reportError, startAlertSweeper } from "./lib/alerts";
import { startRateLimitSweeper } from "./middleware/rateLimit";
import { flushTraffic, startTrafficFlusher } from "./middleware/traffic";
import { spaDir } from "./static";
import { runStartupTasks } from "./startup";
import { websocket } from "./ws";

const app = createApp();
startRateLimitSweeper();
startTrafficFlusher();
startAlertSweeper();

const server = Bun.serve({
  port: settings.port,
  hostname: "0.0.0.0",
  fetch: app.fetch,
  /**
   * The layer under Hono. `app.fetch` routes everything through `onError`, so the only things
   * that land here are the ones outside it: a throw from `onError` itself, or from the WebSocket
   * upgrade path. Bun's own default for those is an HTML error page in development and an empty
   * 500 otherwise; this keeps the answer byte-identical to the one lib/errors.ts gives, down to
   * the lower-case charset, and reports the fault on the way past.
   */
  error(err) {
    console.error("[api] error outside the app:", err);
    reportError({ error: err, status: 500, method: "-", path: "-" });
    return new Response("Internal Server Error", {
      status: 500,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  },
  // The OCR progress socket (modules/ocr/progressSocket.ts) upgrades through this table.
  websocket,
  // Bun's default is 10 MB; uploads (avatars, question images) in later phases need more.
  maxRequestBodySize: 50 * 1024 * 1024,
});

console.log(
  `[api] ${settings.app_name} v${settings.app_version} (${settings.environment}) on http://localhost:${server.port}${settings.api_v1_prefix}` +
    (spaDir ? `\n[api] SPA: ${spaDir}` : "\n[api] SPA: none (API only)"),
);

/**
 * Graceful shutdown.
 *
 * Railway stops a container the way `docker stop` does: SIGTERM, then SIGKILL once the grace
 * period runs out. This process is PID 1 in that container, and the kernel does not apply a
 * signal's *default* action to PID 1 — with no handler installed the server simply ignores
 * SIGTERM, waits out the timeout and is killed mid-request. uvicorn installed these handlers
 * on the old image's behalf; Bun installs none, so the port has to.
 *
 * Draining means: stop accepting new connections, let the requests already in flight finish
 * (a student submitting a module is exactly the request worth waiting for), then close the
 * Postgres pool. The deadline is the backstop — a long-lived WebSocket would otherwise hold
 * the process open past the grace period and earn the SIGKILL this handler exists to avoid.
 */
const SHUTDOWN_DEADLINE_MS = 8000;
let draining = false;

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, () => {
    if (draining) return;
    draining = true;
    console.log(`[api] ${signal} received — draining`);

    const deadline = setTimeout(() => {
      console.log("[api] drain deadline reached — closing anyway");
      process.exit(0);
    }, SHUTDOWN_DEADLINE_MS);
    deadline.unref();

    void (async () => {
      try {
        // First, and before the port closes: if this container is going down because something
        // broke, the alert describing it is sitting in memory and is the single most useful
        // thing here. Its own deadline is well inside SHUTDOWN_DEADLINE_MS.
        await flushAlerts(1500);
        await server.stop();
        // Between the two on purpose: the buffered visits of the last minute are still only in
        // memory, and this is the last moment the pool is open to write them.
        await flushTraffic();
        await sql.end({ timeout: 5 });
      } catch (error) {
        console.error("[api] shutdown error", error);
      }
      clearTimeout(deadline);
      process.exit(0);
    })();
  });
}

// The rest of what FastAPI's lifespan did. After `Bun.serve`, so /health answers immediately.
await runStartupTasks();

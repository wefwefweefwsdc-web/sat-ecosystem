import { operationsRoutes } from "./modules/operations/routes";
import { checkerRoutes } from "./modules/checker/routes";
import { orderGroupRoutes } from "./modules/courses/orderGroups";
import { orderInboxRoutes } from "./modules/orders/inbox";
/**
 * The Hono application, separate from the Bun.serve call so tests can drive it with
 * app.request() and the parity harness can import it.
 *
 * Middleware order reproduces what Starlette actually does in main.py: CORS is the
 * outermost layer (added last → runs first), then the rate limiter, then the routers.
 */
import { Hono } from "hono";
import type { Context } from "hono";
import { cors } from "hono/cors";
import { logger } from "hono/logger";
import { settings } from "./config";
import { faultWatch } from "./lib/alerts";
import { onError } from "./lib/errors";
import { rateLimit } from "./middleware/rateLimit";
import { requestId } from "./middleware/requestId";
import { trafficStats } from "./middleware/traffic";
import { aiChatRoutes } from "./modules/aiChat/routes";
import { analyticsRoutes } from "./modules/analytics/routes";
import { investorRoutes } from "./modules/analytics/investor";
import { attemptsRoutes } from "./modules/attempts/routes";
import { authRoutes } from "./modules/auth/routes";
import { booksRoutes } from "./modules/books/routes";
import { contentRoutes } from "./modules/content/routes";
import { counselorAdminRoutes } from "./modules/counselor/admin";
import { counselorRoutes } from "./modules/counselor/routes";
import { organizationsRoutes } from "./modules/organizations/routes";
import { officialQuestionsRoutes } from "./modules/officialQuestions/routes";
import { retagRoutes } from "./modules/retag/routes";
import { paymentsRoutes } from "./modules/payments/routes";
import { unpaidRoutes } from "./modules/payments/unpaid";
import { revenueCatRoutes } from "./modules/payments/revenuecat";
import { ordersRoutes } from "./modules/orders/routes";
import { manualSalesRoutes } from "./modules/manualSales/routes";
import { kassaRoutes } from "./modules/kassa/routes";
import { crmRoutes } from "./modules/crm/routes";
import { crmUnpaidRoutes } from "./modules/crm/unpaid";
import { previewRoutes } from "./modules/preview/routes";
import { promoCodesRoutes } from "./modules/promoCodes/routes";
import { qrCodesRoutes } from "./modules/qrCodes/routes";
import { reportsRoutes } from "./modules/reports/routes";
import { telegramRoutes } from "./modules/telegram/routes";
import { telemetryRoutes } from "./modules/telemetry/routes";
import { emailRoutes } from "./modules/email/routes";
import { trialRoutes } from "./modules/trial/routes";
import { uploadsRoutes } from "./modules/uploads/routes";
import { coursesRoutes } from "./modules/courses/routes";
import { unitTestRoutes } from "./modules/courses/unitTests";
import { courseImportPdfRoutes, ocrRoutes } from "./modules/ocr/routes";
import { passagesRoutes } from "./modules/passages/routes";
import { questionsRoutes } from "./modules/questions/routes";
import { drillsRoutes } from "./modules/drills/routes";
import { importJsonRoutes } from "./modules/importJson/routes";
import { testsRoutes } from "./modules/tests/routes";
import { mockSessionsRoutes } from "./modules/mockSessions/routes";
import { teacherRoutes } from "./modules/teacher/routes";
import { usersRoutes } from "./modules/users/routes";
import { mathVocabRoutes } from "./modules/mathVocab/routes";
import { vocabularyRoutes } from "./modules/vocabulary/routes";
import { spaDir, staticRoutes } from "./static";

export function createApp() {
  const app = new Hono();

  if (settings.debug) app.use(logger());

  const corsMiddleware = cors({
    origin: settings.cors_origins,
    credentials: true,
    // Starlette expands allow_methods=["*"] to this sorted list.
    allowMethods: ["DELETE", "GET", "HEAD", "OPTIONS", "PATCH", "POST", "PUT"],
    maxAge: 600,
  });
  app.use(async (c, next) => {
    // Starlette's CORSMiddleware only acts when an Origin header is present, and only treats
    // OPTIONS as a preflight when Access-Control-Request-Method is there too; everything else
    // falls through to routing (so a bare OPTIONS is a 405, not a 204). Hono's cors() answers
    // every OPTIONS itself, hence this gate.
    const origin = c.req.header("origin");
    const preflight = c.req.method === "OPTIONS" && !!c.req.header("access-control-request-method");
    if (!origin || (c.req.method === "OPTIONS" && !preflight)) return next();
    return corsMiddleware(c, next);
  });
  // Before the rate limiter: rateLimit() answers a 429 without calling next(), so a limiter
  // mounted first would leave exactly the requests somebody asks about with no correlation id.
  app.use(requestId());
  app.use(rateLimit());
  // After the rate limiter, so a burst that is being refused cannot also be an alert storm.
  // This catches the 500s a handler *returned* instead of throwing; the thrown ones are reported
  // from onError, and the two agree through a flag so neither double-reports.
  app.use(faultWatch());
  // After the rate limiter, so a request that was refused with a 429 is not counted as a
  // visit, and before routing, so the `finally` inside it sees whatever user the route's own
  // auth middleware attached. Hono registers a path-less `use` as method ALL on `/*`, which
  // the 404/405 machinery below skips by design.
  app.use(trafficStats());

  const api = new Hono()
    .route("/auth", authRoutes)
    .route("/operations", operationsRoutes)
    .route("/checker", checkerRoutes)
    .route("/users", usersRoutes)
    .route("/attempts", attemptsRoutes)
    .route("/content", contentRoutes)
    .route("/tests", testsRoutes)
    .route("/mock-sessions", mockSessionsRoutes)
    .route("/passages", passagesRoutes)
    .route("/questions", questionsRoutes)
    .route("/drills", drillsRoutes)
    // Ahead of /analytics, so these paths are matched here first: the investor routes accept a
    // share link's token as well as an admin's session, which nothing in /analytics does.
    .route("/analytics/investor", investorRoutes)
    .route("/analytics", analyticsRoutes)
    .route("/vocabulary", vocabularyRoutes)
    .route("/math-vocab", mathVocabRoutes)
    .route("/import", importJsonRoutes)
    .route("/books", booksRoutes)
    .route("/courses", orderGroupRoutes)
    .route("/courses", unitTestRoutes)
    .route("/courses", coursesRoutes)
    // The two PyMuPDF-bound routes are forwarded to the Python sidecar rather than
    // ported; `/ocr/*` is the whole of ocr.py, and import-pdf is the one route in
    // courses.py that renders PDF pages. See modules/ocr/routes.ts.
    .route("/courses", courseImportPdfRoutes)
    .route("/ocr", ocrRoutes)
    .route("/counselor", counselorRoutes)
    // Mounted at the root, not under /counselor: these are /admin/counselors/* paths, sitting
    // beside the other admin sections rather than inside the counselors' own portal.
    .route("/", counselorAdminRoutes)
    .route("/organizations", organizationsRoutes)
    .route("/payments", unpaidRoutes)
    .route("/payments", paymentsRoutes)
    .route("/payments", revenueCatRoutes)
    .route("/promo-codes", promoCodesRoutes)
    .route("/preview", previewRoutes)
    .route("/orders", ordersRoutes)
    .route("/orders", orderInboxRoutes)
    // A second router on the same prefix: /orders/manual is admin-only route by route, so the
    // public POST /orders/book above stays open.
    .route("/orders", manualSalesRoutes)
    // The cashier's ledger, under its own prefix: a cashier is not an admin and reaches nothing
    // of /orders/manual, while an admin can do everything here a cashier can.
    .route("/kassa", kassaRoutes)
    .route("/crm", crmUnpaidRoutes)
    .route("/crm", crmRoutes)
    .route("/qr-codes", qrCodesRoutes)
    .route("/telegram", telegramRoutes)
    .route("/telemetry", telemetryRoutes)
    .route("/email", emailRoutes)
    .route("/trial", trialRoutes)
    .route("/uploads", uploadsRoutes)
    .route("/ai", aiChatRoutes)
    // reports.py carries no prefix either: its paths are spelled out in full, and the
    // admin half lives under /admin/reports rather than behind a /reports prefix.
    .route("/", reportsRoutes)
    // teacher.py's router carries no prefix; its one student-facing route is `/groups/my`.
    .route("/", teacherRoutes)
    // official_questions.py carries no prefix either: its three paths are spelled out in full
    // under /admin/official-questions.
    .route("/", officialQuestionsRoutes)
    // retag.py is the third of the prefix-less admin routers: /admin/retag-questions.
    .route("/", retagRoutes);
  app.route(settings.api_v1_prefix, api);

  app.route("/", staticRoutes);

  app.notFound((c) => methodNotAllowedOr404(app, c));
  app.onError(onError);
  return app;
}

export type App = ReturnType<typeof createApp>;

// ---------------------------------------------------------------------------------------------
// 405 Method Not Allowed
// ---------------------------------------------------------------------------------------------

const patternCache = new Map<string, RegExp>();

/** Hono route pattern → RegExp ("/users/:user_id" → ^/users/[^/]+$, "/static/*" → ^/static/.*$). */
function patternToRegExp(pattern: string): RegExp {
  let re = patternCache.get(pattern);
  if (!re) {
    const source = pattern
      .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
      .replace(/\*/g, ".*")
      .replace(/:[A-Za-z0-9_]+/g, "[^/]+");
    re = new RegExp(`^${source}$`);
    patternCache.set(pattern, re);
  }
  return re;
}

/**
 * Starlette answers a request whose path matches a route but whose method does not with
 * 405 + an Allow header naming the *first* such route's methods; Hono only knows "no
 * handler". Rebuild the distinction from the route table. The SPA catch-all (GET /*) only
 * counts when a build is actually being served, which is also when FastAPI registers its
 * `/{full_path:path}` route.
 */
function methodNotAllowedOr404(app: Hono, c: Context): Response {
  const path = c.req.path;
  const underApi = path.startsWith(settings.api_v1_prefix + "/");
  for (const route of app.routes) {
    if (route.method === "ALL") continue;
    // The SPA catch-all never speaks for an API path: a mistyped /api/v1/... must come back
    // as JSON, not as index.html or a 405 pointing at a route that would serve HTML.
    if (route.path === "/*" && (!spaDir || underApi)) continue;
    if (!patternToRegExp(route.path).test(path)) continue;
    const allowed = route.method === "GET" ? "GET, HEAD" : route.method; // Starlette adds HEAD to GET routes
    c.header("Allow", allowed);
    return c.json({ detail: "Method Not Allowed" }, 405);
  }
  return slashRedirect(app, c) ?? c.json({ detail: "Not Found" }, 404);
}

/**
 * Starlette's `redirect_slashes`, which runs after the 405 check and before the 404: a path
 * that matched nothing is tried once more with its trailing slash removed (or, failing that,
 * added), and any route that would have matched the corrected path — by path alone, whatever
 * its method — turns the miss into a 307 carrying the absolute corrected URL. 307 rather than
 * 301 or 302, so that the method and the body survive the hop.
 */
function slashRedirect(app: Hono, c: Context): Response | null {
  const path = c.req.path;
  if (path === "/") return null;
  const alt = path.endsWith("/") ? path.replace(/\/+$/, "") : path + "/";
  if (!alt) return null;
  const underApi = path.startsWith(settings.api_v1_prefix + "/");
  for (const route of app.routes) {
    if (route.path === "/*" && (!spaDir || underApi)) continue;
    if (!patternToRegExp(route.path).test(alt)) continue;
    const url = new URL(c.req.url);
    url.pathname = alt;
    return c.redirect(url.toString(), 307);
  }
  return null;
}

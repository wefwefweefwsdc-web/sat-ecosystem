/**
 * Environment → typed settings. Same variable names as backend/app/core/config.py, because for
 * the whole side-by-side period one .env had to serve both servers.
 *
 * The real environment wins. A key it does not define is looked up in the first .env that does,
 * searching api/.env, then the repo root, then backend/.env. Bun already loads the .env next to
 * the *current directory* — api/ for `bun run dev`, the repo root for the parity harness — so
 * reading the list here is what makes a key land the same way however the process was started.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

// import.meta.dir is Bun-only; drizzle-kit loads this file under Node, so derive it portably.
const HERE = dirname(fileURLToPath(import.meta.url));

function loadDotenv(path: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!existsSync(path)) return out;
  for (const raw of readFileSync(path, "utf8").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    const quoted =
      (value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"));
    if (quoted) {
      value = value.slice(1, -1);
    } else {
      // python-dotenv semantics: an unquoted value ends at " #" (inline comment)
      const hash = value.search(/\s#/);
      if (hash >= 0) value = value.slice(0, hash).trim();
    }
    out[key] = value;
  }
  return out;
}


/**
 * The first of these paths that exists, or the first one outright when none do — a directory
 * that is missing is still the right place to create.
 */
function firstExisting(first: string, ...rest: string[]): string {
  return [first, ...rest].find((path) => existsSync(path)) ?? first;
}

/**
 * Searched in order; the first file that defines a key wins, so api/.env can override something
 * left behind in backend/.env. The last entry goes away with the old backend — its secrets have
 * to be copied to api/.env before that directory is deleted, or the server loses the database
 * password and the JWT key in the same moment.
 */
const DOTENV_FILES = [
  resolve(HERE, "../.env"),
  resolve(HERE, "../../.env"),
  resolve(HERE, "../../backend/.env"),
];

const fallback: Record<string, string> = {};
for (const file of DOTENV_FILES) {
  for (const [key, value] of Object.entries(loadDotenv(file))) {
    if (!(key in fallback)) fallback[key] = value;
  }
}
const env = (key: string): string | undefined => process.env[key] ?? fallback[key];

const bool = z
  .union([z.boolean(), z.string()])
  .transform((v) => (typeof v === "boolean" ? v : ["1", "true", "yes", "on"].includes(v.toLowerCase())));

/**
 * The CORS_ORIGINS idiom, reused: "a, b ,,c" -> ["a","b","c"], absent -> []. The `.default("")`
 * sits before the `.transform`, which is the order Zod 4 requires — a default applied after a
 * transform has to be the *output* type, so `.transform(...).default("")` will not compile.
 */
const csv = z.string().default("").transform((s) => s.split(",").map((v) => v.trim()).filter(Boolean));

const Settings = z.object({
  app_name: z.string().default("SAT Prep Platform"),
  app_version: z.string().default("0.1.0"),
  // Free-form like the Python settings; only "development" and "production" change behaviour.
  environment: z.string().trim().toLowerCase().default("development"),
  debug: bool.default(false),
  port: z.coerce.number().int().default(3000),
  api_v1_prefix: z.string().default("/api/v1"),

  postgres_host: z.string().default("localhost"),
  postgres_port: z.coerce.number().int().default(5432),
  postgres_user: z.string().default("postgres"),
  postgres_password: z.string().default(""),
  postgres_db: z.string().default("sat_platform"),
  database_url_env: z.string().optional(),
  db_pool_size: z.coerce.number().int().default(5),

  jwt_secret_key: z.string().min(16, "JWT_SECRET_KEY must be at least 16 characters"),
  jwt_algorithm: z.literal("HS256").default("HS256"),
  access_token_expire_minutes: z.coerce.number().int().default(60),
  refresh_token_expire_days: z.coerce.number().int().default(14),

  cors_origins: z
    .string()
    .default("http://localhost:3000,http://localhost:4200,http://localhost:5173")
    .transform((s) => s.split(",").map((o) => o.trim()).filter(Boolean)),
  frontend_url: z.string().default("http://localhost:4200"),

  rate_limit_per_minute: z.coerce.number().int().default(60),

  /**
   * The daily visitor counter (middleware/traffic.ts). On by default; `TRAFFIC_STATS=off` is
   * the kill switch, because this is the only middleware that sits in front of an exam
   * submission for a reason unrelated to serving it.
   */
  traffic_stats: bool.default(true),

  /**
   * Preview mode — "test mode": who may see work that is deployed but not yet released.
   *
   * A feature gets a name ("trial-promo"), the code asks `previewing(c, "trial-promo")`, and the
   * answer is yes for an account whose `users.is_preview` is true. Everyone else gets the site
   * exactly as it was.
   *
   * PREVIEW_OPEN is the release switch: a comma-separated list of feature names that are live
   * for *everyone*. Releasing is adding a name here — no code change, no rebuild of the
   * Angular bundle — and the rollback is deleting the name again. Empty (the default)
   * means everything gated is team-only.
   *
   * PREVIEW_EMAILS is the bootstrap, and only that: these addresses count as preview accounts
   * even while the column still says false, so the team can test on the very first deploy
   * without anyone opening psql. Once the flags are set from the admin screen, empty it.
   *
   * Both default to "" because a missing variable in Railway must never be a container that
   * refuses to boot — see the process.exit(1) below.
   */
  preview_open: csv,
  preview_emails: csv.transform((list) => list.map((e) => e.toLowerCase())),

  /**
   * Crash alerts (lib/alerts). Both empty is the shipped default and means off: nothing is
   * composed, queued or sent. Arming it is two variables in Railway and no redeploy of code.
   *
   * The chat must be one only the people who maintain this platform can read. The alert body
   * carries error messages written by third parties — a Resend failure quotes the address it
   * could not deliver to (attempts/routes.ts:632 throws it verbatim), a driver failure quotes
   * the statement — so this is emphatically not TELEGRAM_ORDER_CHAT_ID, which is staffed by
   * book-sales operators.
   */
  telegram_alert_chat_id: z.string().default(""),
  telegram_alert_bot_token: z.string().default(""),

  resend_api_key: z.string().default(""),
  smtp_from: z.string().default("onboarding@resend.dev"),

  /**
   * The AI provider, named only here and only by the deployment: any OpenAI-compatible
   * chat-completions API. `ai_base_url` is the API root (".../v1"); `lib/ai.ts` adds
   * `/chat/completions`. `ai_model` answers the chat, the assistant and the study-plan
   * generator; `ai_tagger_model` classifies questions for the AI tagger, which sends one short
   * request per question and wants a small, fast model. `ai_fallback_model` (optional, on the
   * same provider) answers the chat and the assistant when `ai_model` failed twice: a second
   * model is the cheap way to survive one model being overloaded or rate-limited.
   *
   * All optional, and deliberately without defaults, so no provider or model name lives in the
   * code. A feature whose key, URL or model is missing answers its 503 — the same 503 it has
   * always answered without a key. Trimmed, because a value pasted into Railway with a stray
   * space or newline would otherwise be a URL that never resolves or a key that never matches.
   */
  ai_api_key: z.string().trim().default(""),
  ai_base_url: z.string().trim().default(""),
  ai_model: z.string().trim().default(""),
  ai_tagger_model: z.string().trim().default(""),
  ai_fallback_model: z.string().trim().default(""),

  /**
   * Payme.uz. The Python declares these `str | None = None`; an empty string is falsy in
   * exactly the same places, so the default matches without dragging nulls through.
   * `payme_test_mode` defaults to **true**, so a deploy that forgets the variable points at
   * the sandbox rather than taking real money by accident.
   */
  payme_merchant_id: z.string().default(""),
  payme_key: z.string().default(""),
  payme_test_mode: bool.default(true),

  /**
   * Rahmat / Multicard online acquiring (modules/payments/multicard.ts): one hosted checkout
   * that takes Uzcard, Humo, Visa/Mastercard, Click, Uzum, Payme and other wallets. No defaults
   * for the merchant's identity, so a deploy without them hides the button and the routes answer
   * 503. `mxik` and `package_code` are the tax-catalogue codes for the receipt, which Multicard
   * refuses an invoice without. `multicard_test_mode` defaults to **true** for the reason
   * Payme's does: a forgotten variable means the sandbox, never real money.
   */
  multicard_application_id: z.string().trim().default(""),
  multicard_secret: z.string().trim().default(""),
  multicard_store_id: z.string().trim().default(""),
  multicard_mxik: z.string().trim().default(""),
  multicard_package_code: z.string().trim().default(""),
  /** VAT percent printed on the receipt; empty leaves it off (an exempt service). */
  multicard_vat: z.string().trim().default(""),
  multicard_tin: z.string().trim().default(""),
  multicard_test_mode: bool.default(true),

  // The repo root first, the old backend second. A deploy sets STATIC_DIR and OCR_UPLOAD_DIR
  // explicitly; on a developer machine the files are still where FastAPI wrote them, and there is
  // no reason to make the new server blind to them while both are installed.
  static_dir: z
    .string()
    .default(firstExisting(resolve(HERE, "../../static"), resolve(HERE, "../../backend/static"))),
  spa_dir: z.string().optional(),
  ocr_upload_dir: z
    .string()
    .default(
      firstExisting(resolve(HERE, "../../ocr_uploads"), resolve(HERE, "../../backend/ocr_uploads")),
    ),
  ocr_service_url: z.string().default("http://localhost:8000"),
});

const parsed = Settings.safeParse({
  app_name: env("APP_NAME"),
  environment: env("ENVIRONMENT"),
  debug: env("DEBUG"),
  port: env("PORT"),
  postgres_host: env("POSTGRES_HOST"),
  postgres_port: env("POSTGRES_PORT"),
  postgres_user: env("POSTGRES_USER"),
  postgres_password: env("POSTGRES_PASSWORD"),
  postgres_db: env("POSTGRES_DB"),
  database_url_env: env("DATABASE_URL"),
  db_pool_size: env("DB_POOL_SIZE"),
  jwt_secret_key: env("JWT_SECRET_KEY"),
  jwt_algorithm: env("JWT_ALGORITHM"),
  access_token_expire_minutes: env("ACCESS_TOKEN_EXPIRE_MINUTES"),
  refresh_token_expire_days: env("REFRESH_TOKEN_EXPIRE_DAYS"),
  cors_origins: env("CORS_ORIGINS"),
  frontend_url: env("FRONTEND_URL"),
  rate_limit_per_minute: env("RATE_LIMIT_PER_MINUTE"),
  traffic_stats: env("TRAFFIC_STATS"),
  preview_open: env("PREVIEW_OPEN"),
  preview_emails: env("PREVIEW_EMAILS"),
  telegram_alert_chat_id: env("TELEGRAM_ALERT_CHAT_ID"),
  // Falls back to the order bot's token, which already talks to Telegram from this container,
  // so arming alerts can be a single variable. Never to TELEGRAM_SAT_BOT_TOKEN: that is the
  // student-facing bot, and a stack trace delivered by it would be delivered *as* the platform.
  telegram_alert_bot_token: env("TELEGRAM_ALERT_BOT_TOKEN") ?? env("TELEGRAM_BOT_TOKEN"),
  resend_api_key: env("RESEND_API_KEY"),
  smtp_from: env("SMTP_FROM"),
  // GROQ_API_KEY is the key's old name. Reading it second keeps a deployment that still sets
  // only that one working, without anybody having to copy a secret from one name to another.
  // `||`, not `??`: an AI_API_KEY= line copied empty from .env.example must not hide the old one.
  ai_api_key: env("AI_API_KEY") || env("GROQ_API_KEY"),
  ai_base_url: env("AI_BASE_URL"),
  ai_model: env("AI_MODEL"),
  // The tagger uses the main model unless it is given one of its own.
  ai_tagger_model: env("AI_TAGGER_MODEL") || env("AI_MODEL"),
  ai_fallback_model: env("AI_FALLBACK_MODEL"),
  payme_merchant_id: env("PAYME_MERCHANT_ID"),
  payme_key: env("PAYME_KEY"),
  payme_test_mode: env("PAYME_TEST_MODE"),
  multicard_application_id: env("MULTICARD_APPLICATION_ID"),
  multicard_secret: env("MULTICARD_SECRET"),
  multicard_store_id: env("MULTICARD_STORE_ID"),
  multicard_mxik: env("MULTICARD_MXIK"),
  multicard_package_code: env("MULTICARD_PACKAGE_CODE"),
  multicard_vat: env("MULTICARD_VAT"),
  multicard_tin: env("MULTICARD_TIN"),
  multicard_test_mode: env("MULTICARD_TEST_MODE"),
  static_dir: env("STATIC_DIR"),
  spa_dir: env("SPA_DIR"),
  ocr_upload_dir: env("OCR_UPLOAD_DIR"),
  ocr_service_url: env("OCR_SERVICE_URL"),
});

if (!parsed.success) {
  console.error("[config] invalid environment:", z.prettifyError(parsed.error));
  process.exit(1);
}

export const settings = parsed.data;

/** Same rule as backend config.py: DATABASE_URL wins, else assemble from POSTGRES_*. */
export const databaseUrl: string = (() => {
  const raw = settings.database_url_env;
  if (raw) {
    // Railway hands out postgres://; SQLAlchemy needed +asyncpg — the `postgres` driver wants neither.
    return raw.replace(/^postgres:\/\//, "postgresql://").replace("postgresql+asyncpg://", "postgresql://");
  }
  const pw = encodeURIComponent(settings.postgres_password);
  return `postgresql://${settings.postgres_user}:${pw}@${settings.postgres_host}:${settings.postgres_port}/${settings.postgres_db}`;
})();

export const isProduction = settings.environment === "production";
export const cookieSecure = settings.environment !== "development";

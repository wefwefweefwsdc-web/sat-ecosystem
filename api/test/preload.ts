/**
 * Runs before any test module is imported (bunfig.toml → [test] preload).
 * The Python suite ran against a fresh SQLite database; ours runs against the local
 * Postgres, so we only pin the settings that would otherwise leak side effects.
 */
process.env.ENVIRONMENT = "development"; // cookies without `Secure`, like the pytest settings
process.env.DEBUG = "false";
process.env.RESEND_API_KEY = ""; // never send real mail from a test run
// Without a key the study-plan generator raises 503 before it can reach the AI provider, which
// is both the behaviour we pin and the guarantee that a test run never makes an AI call. The key
// falls back to its old name (config.ts), so that one has to be empty too; the URL and models go
// as well, so a developer's own AI_* settings can never point a test run at a real provider.
process.env.AI_API_KEY = "";
process.env.GROQ_API_KEY = "";
process.env.AI_BASE_URL = "";
process.env.AI_MODEL = "";
process.env.AI_TAGGER_MODEL = "";
process.env.AI_FALLBACK_MODEL = "";
process.env.RATE_LIMIT_PER_MINUTE = "100000";
// Crash alerts off. This is not optional: eleven tests assert a real 5xx on purpose (a broken
// foreign key, a nonsense query parameter that reaches Postgres), and an armed test run would
// send every one of them to a chat. test/alerts.test.ts arms the module explicitly, in memory,
// with a fake sender.
process.env.TELEGRAM_ALERT_CHAT_ID = "";
process.env.TELEGRAM_ALERT_BOT_TOKEN = "";
// The alert token falls back to this one when it is unset, so the fallback has to be empty too.
process.env.TELEGRAM_BOT_TOKEN = "";
// Payme: fake sandbox credentials, so `_verify_payme_auth` takes the real HMAC path instead
// of the development fallback — and so a test run can never authenticate against the real
// gateway. Same values the pytest suite pins.
process.env.PAYME_MERCHANT_ID = "test_merchant_id";
process.env.PAYME_KEY = "test_payme_key_not_a_real_secret";
process.env.PAYME_TEST_MODE = "true";
// Rahmat (Multicard): off for every test run whatever a developer's .env holds, so nothing can
// reach dev-mesh or mesh.multicard.uz. test/multicard.test.ts switches it on in memory and
// answers every fetch itself.
process.env.MULTICARD_APPLICATION_ID = "";
process.env.MULTICARD_SECRET = "";
process.env.MULTICARD_STORE_ID = "";
process.env.MULTICARD_MXIK = "";
process.env.MULTICARD_PACKAGE_CODE = "";
process.env.MULTICARD_TEST_MODE = "true";

# api

The SAT platform's API: Bun + Hono + Drizzle over PostgreSQL. It also serves the built Angular
app, so in production this one process answers both `/api/v1/*` and `/`.

It is a port of the FastAPI backend, endpoint for endpoint, and the port was held to a rule:
**the old behaviour is the oracle.** Where Hono and FastAPI disagreed, FastAPI was right unless
the difference was a documented bug — the mobile app and any browser with a cached bundle still
speak this contract. That is why so many files here open with "Port of
backend/app/...": those comments are the provenance, and they are worth keeping.

## Running it

```bash
bun install                  # from the repo root
bun run dev                  # watch mode on :3000
bun run start                # no watcher
bun run migrate              # idempotent; runs on every deploy before the server starts
bun test                     # 27 suites against the development database
bun x tsc --noEmit           # the fast feedback loop — run it after every edit
```

Configuration comes from the environment, falling back to `api/.env`, then the repo root's
`.env`. `src/config.ts` is the whole list: Zod-validated, with every default in one place.
A missing `JWT_SECRET_KEY` or `POSTGRES_PASSWORD` is a boot failure, on purpose.

Postgres for development runs in Docker on port **5433** (`backend-db-1`, db `sat_platform`).
The test suite and the parity harness both refuse to run against a non-local host; leave that
check alone.

## Anatomy

```
src/
├── index.ts        Bun.serve — the only file that binds a port, plus the WebSocket table
├── app.ts          the Hono app; tests and the parity harness import this, not index.ts
├── config.ts       env → typed settings
├── startup.ts      what runs after the port is bound (Telegram webhook, Payme sanity check)
├── static.ts       /static, /static/ocr, /health, /r/:slug, SPA catch-all
├── db/             schema.ts (introspected) · migrations.ts (114 statements) · migrate.ts
├── lib/            errors, jwt, password, scoring, email, multipart, satTopics…
├── middleware/     auth.ts · rateLimit.ts
└── modules/<name>/ routes.ts · service.ts · schemas.ts     ← 29 modules
```

A module is three files and one export:

- **`routes.ts`** — a `Hono` instance named `<name>Routes`, mounted in `app.ts` under `/api/v1`.
  Handlers stay thin: validate, call the service, return JSON.
- **`service.ts`** — the Drizzle queries and the business logic.
- **`schemas.ts`** — Zod request and response schemas. Anything a client also needs to know about
  belongs in `packages/contracts` instead.

Errors are thrown, not returned — `notFound("Test not found")`, `forbidden(…)`, `badRequest(…)`
from `lib/errors.ts` — and `onError` renders them in the exact shape the old app used:
`{"error": msg}`, or `{"error": msg, "details": {…}}` when there are details.

Query-string integers use `queryInt` / `queryIntDefault` from `@sat/contracts`, never
`z.coerce.number()`: FastAPI answers `?page=abc` with a 422, and `z.coerce` would quietly hand
the handler a `NaN`.

## The database

`src/db/schema.ts` is `drizzle-kit pull` output — a description of the live schema, not a
definition of it. Changing a column means adding an idempotent statement to
`src/db/migrations.ts` and re-pulling; each statement runs in its own transaction with a
five-second lock timeout, and one that cannot take its lock is skipped and retried on the next
deploy rather than blocking it.

## OCR

`modules/ocr` is a proxy. The pipeline is Python (PyMuPDF, Pillow) and lives in
[`../ocr-service`](../ocr-service); this module streams `/ocr/*` and the course PDF import
through to `OCR_SERVICE_URL`, passing the caller's IP along so the rate limiter on the other side
still sees the real client. `/static/ocr/*` checks this container's own disk first, because on a
single development machine both processes share `ocr_uploads/`.

## Parity

`scripts/parity.ts` at the repo root fires identical requests at the FastAPI server on :8000 and
this one on :3000 and diffs the JSON. It is how every module was signed off:

```bash
ENVIRONMENT=development bun run scripts/parity.ts --module auth
ENVIRONMENT=development bun run scripts/parity.ts --all
```

It only means something while `backend/` is still installed, and it must never run at the same
time as `bun test` — they share a database.

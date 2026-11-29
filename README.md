# SAT Ecosystem

A complete digital-SAT preparation platform: a web app, a mobile app and a back office used by a
learning centre in Uzbekistan. It is live at **[satecosystem.uz](https://satecosystem.uz)**, and the
student app is on the App Store and Google Play.

Built and maintained by Azizbek.

<p>
  <img src="docs/auth-preview/hero-desktop.png" width="62%" alt="Landing page">
  <img src="docs/mobile/screenshots/iphone-today.png" width="18%" alt="Mobile app, Today tab">
  <img src="docs/mobile/screenshots/iphone-flashcards.png" width="18%" alt="Mobile app, flashcards">
</p>

---

## What it does

**For students**
- **Adaptive mock exams** that behave like the real digital SAT. Module 2 gets harder or easier
  depending on how Module 1 went, and the result is scored on the 400–1600 scale.
- **Courses**: video lessons, auto-graded homework and unit tests, and a lesson-unlock gate that
  opens the next topic at 70%.
- **Question bank drills** by domain and difficulty, plus SAT and math vocabulary with flashcards
  and quizzes.
- **Analytics and study plans**: score history, weak skills, and a predicted score.
- An AI study helper. It is switched off during exams and homework.

**For teachers and learning centres**
- Groups, assignments, per-pupil progress and weekly ratings.
- A test builder that handles passages, figures and images.
- JSON import and export of whole tests.
- A counselor layer that sits over several teachers.

**For the business**
- An admin back office and a CRM for the front desk: balances, orders, payments and leads.
- Payments through Payme and RevenueCat (store subscriptions).
- Telegram bots for staff alerts and order notifications.
- An **OCR pipeline** that turns exam PDFs into structured question banks.

## Stack

| Part | Technology |
|---|---|
| API | **Bun · Hono · Drizzle ORM · PostgreSQL**, Zod validation |
| Web | **Angular 22**: standalone components, signals, Angular CDK, Tailwind |
| Shared contracts | one Zod package for request and response types, imported by the API and the web app |
| Mobile | **Expo / React Native**, expo-router, React Query, Zustand |
| OCR service | **Python · FastAPI · PyMuPDF · Pillow** |
| Hosting | Docker on Railway (web + API in one container, OCR as a private sidecar) |

## Architecture

![System overview](docs/architecture-1-system.png)

The Angular app is served by the API on the same origin, so production needs no CORS setup. The
mobile app talks to the same `/api/v1`. The OCR service is reachable only through the API, which
streams uploads to it. More detail is in [docs/architecture.md](docs/architecture.md):

- [one request end to end](docs/architecture-2-request-lifecycle.png)
- [the deployment](docs/architecture-3-deployment.png)

## Engineering highlights

- **Live rewrite without downtime.** The platform began as React + FastAPI. I rewrote it as
  Angular + Bun/Hono while the old version kept serving users. To keep the old clients working, I
  wrote a parity harness ([scripts/parity.ts](scripts/parity.ts)). It sends identical requests to
  the old and new servers and diffs the JSON, so the new API matches the old contract down to its
  error shapes.
- **Schema migrations that cannot take the site down.** Every deploy runs a list of idempotent SQL
  statements ([api/src/db/migrations.ts](api/src/db/migrations.ts)). Each runs in its own
  transaction with a 5-second lock timeout, and a statement that cannot get its lock is retried on
  the next deploy.
- **Exams survive a refresh.** The exam state (answers, flags, timer, current module) is kept in
  signals mirrored to `localStorage`. A reload in the middle of an exam resumes it instead of
  restarting.
- **Single-flight token refresh.** When an access token expires, one refresh runs and the requests
  that arrive meanwhile are queued, not failed. A student is never logged out during an exam.
- **Crash alerting with noise control.** Every server 500, and every browser crash, becomes a
  Telegram alert. Alerts are fingerprinted and have a per-fingerprint cooldown, a global rate cap
  and a queue, and secrets are redacted before anything is sent.
- **Privacy-preserving visitor counting.** Daily visitors are counted as salted hashes with a salt
  that rotates daily. No IP address is ever stored.
- **SVG figures from JSON.** An AI or an admin describes a graph, chart or geometry figure as
  JSON, and the platform draws it as SVG (30 templates). Figures stay editable and never become
  flat images.
- **Tests.** The API has 71 test files, run against a real PostgreSQL database.

## Size

| | Lines of TypeScript / Python |
|---|---|
| `api/`: 38 modules | ~53k |
| `web/`: Angular SPA | ~122k |
| `packages/contracts/` | ~15k |
| `mobile/` | ~9k |
| `ocr-service/` | ~9.5k |

## Screenshots

<p>
  <img src="docs/mobile/screenshots/iphone-course.png" width="23%" alt="Course in the app">
  <img src="docs/mobile/screenshots/iphone-flashcard-answer.png" width="23%" alt="Flashcard answer">
  <img src="docs/mobile/screenshots/iphone-words.png" width="23%" alt="Vocabulary">
  <img src="docs/auth-preview/login-mobile.png" width="23%" alt="Login">
</p>

![Content checker workspace](docs/checker-preview/workspace.png)

## Running it locally

```bash
bun install                      # from the repo root (Bun workspace: api, web, packages/*)
cp api/.env.example api/.env     # then fill in the Postgres connection
docker compose up -d             # PostgreSQL
bun run api/src/db/migrate.ts    # idempotent
bun run api                      # API on :3000
bun run web                      # Angular dev server on :4200, proxies /api to :3000
```

Run `bun test` inside `api/` for the test suite. It needs Postgres to be running.

## About this repository

This is a portfolio snapshot of a private, production codebase. Removed from it:

- credentials and environment files;
- internal documents and the security audit;
- the legacy React/FastAPI code;
- copyrighted exam material;
- staff and student photos.

The commit history is not included.

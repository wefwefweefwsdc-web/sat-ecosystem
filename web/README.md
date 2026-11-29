# web

The SAT platform's browser app: Angular 22, standalone components, signals, Tailwind, and a UI
kit hand-built on the Angular CDK. It replaces the React app that used to live in `frontend/`.

Everything it talks to is `/api/v1` on the same origin — [`../api`](../api) in production, and the
dev server's proxy in development. There is no build-time API URL to set.

## Running it

```bash
bun install          # from the repo root — see the note below
npx ng serve         # http://localhost:4200
```

`proxy.conf.json` forwards `/api`, `/static` and `/r/` to `http://localhost:3000`, so start the
API too (`bun run api` from the root, or `./start.sh` for both plus a tunnel).

```bash
npx ng build         # dist/web/browser — what the Docker image serves
npx ng test
```

**Do not run `npm install` here.** The repository is a Bun workspace and npm rewrites
`node_modules` into a layout the Angular CLI cannot resolve. To add a package:
`bun add <pkg>` from inside this directory.

## Layout

```
src/app/
├── core/<domain>/   one service per API module, plus AuthStore, ExamStore, ApiClient,
│                    the auth interceptor and the role guard
├── ui/              37 primitives on Angular CDK — button, dialog, select, toast, table,
│                    MathRenderer, RichContent… — all exported from `@ui`
├── layout/          the four shells: student, teacher, counselor, admin
├── features/        auth · student · exam · teacher · counselor · admin · public · shared
├── data/            static content (books, testimonials) carried over unchanged
├── lib/             pure helpers: latex, sat-topics, formatting
└── app.routes.ts    82 routes, lazily loaded per feature folder
```

Styling is Tailwind with the design tokens in `src/styles.css` — the same `:root` custom
properties the React app used, so the two rendered identically during the changeover. The brand
colour is `#00356B` via the `--brand-*` tokens; do not hard-code it.

Component conventions (inline templates, signals, and the handful of Angular rules that are easy
to trip over) are in [`../CLAUDE.md`](../CLAUDE.md).

## Bundle budgets

`ng build` enforces two, and both were raised once, deliberately:

- **initial 600 kB warn / 1 MB error.** The app ships ~558 kB initial (127 kB over the wire).
  The React app it replaced shipped a single 3.59 MB chunk; the gain comes from `loadComponent`
  on every route, and the budget exists to keep it that way. If a change pushes the initial
  bundle up, the fix is almost always an import that should have been lazy, not a bigger budget.
- **anyComponentStyle 50 kB warn / 80 kB error.** Two stylesheets are large on purpose —
  `features/public/landing-page.css` (the bespoke marketing page, ported verbatim) and
  `features/admin/score-analytics-page.css`. Everything else styles through Tailwind classes in
  the template and has no `.css` file at all, which is why the default 4 kB warning flagged only
  the two files it was never going to change.

# ocr-service

The part of the old FastAPI backend that stayed Python.

Everything else — auth, exams, courses, payments, the lot — is now Bun and Hono in [`api/`](../api).
What is left here is the OCR import pipeline, because it is built on PyMuPDF (page rendering,
image extraction) and Pillow (cropping), and there is no honest TypeScript equivalent of either.
Rewriting it would have meant re-deriving a pipeline that already works on real exam PDFs, which
is the one kind of risk this rewrite set out to avoid.

## What it serves

| Route | Was | Now |
|---|---|---|
| `/api/v1/ocr/*` | `backend/app/api/v1/endpoints/ocr.py` | the same file, copied verbatim |
| `/api/v1/courses/{id}/import-pdf` | `courses.py:1084` | `app/api/v1/endpoints/course_import.py` — the one course route that renders a PDF |
| `/static/ocr/*` | the same mount in `backend/app/main.py` | the cropped images the upload route writes |
| `/health` | `main.py` | unchanged |

Nothing else. `app/api/v1/router.py` includes two routers where the old app included thirty.

## How it is reached

**It is not public.** The browser talks to the Hono API, and the Hono API forwards the OCR paths
here (`api/src/modules/ocr/routes.ts`), passing the caller's IP through in `X-Forwarded-For` so
the rate limiter in this process still sees the real client. On Railway, give it a private
domain and point `OCR_SERVICE_URL` at it from the API service; do not expose a public one.

```
browser ──► api (Hono)  ──►  ocr-service (FastAPI)
                │                    │
                └────────► Postgres ◄┘        (the same database, read and written by both)
```

Both processes open the same database. That is deliberate and it is why nothing had to be
re-plumbed: an OCR job row written here is read by the admin review screens through the API.
Migrations are **not** run here — `api/` owns the schema and runs `migrate.ts` before it serves.

## Running it locally

```bash
cd ocr-service
python -m venv .venv && .venv/Scripts/activate      # .venv/bin/activate on macOS/Linux
pip install -e .
uvicorn app.main:app --reload --port 8000
```

Then, in the API, set `OCR_SERVICE_URL=http://localhost:8000` (that is already the default) and
run it as usual. Port 8000 is the port the old backend used, so an OCR import behaves exactly as
it did before the split, including the `/static/ocr` images: Hono looks on its own disk first and
only asks this service for what it cannot find, which on one machine is nothing.

## Environment

It reads the same names as the old backend (`app/core/config.py` is a verbatim copy), so the same
`.env` works. What it actually needs:

- `POSTGRES_HOST`, `POSTGRES_PORT`, `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB` — the
  same database the API uses.
- `JWT_SECRET_KEY`, `JWT_ALGORITHM` — it verifies the same admin tokens the API issues; a
  mismatch here means every OCR call 401s.
- `OPENROUTER_API_KEY` and the `OCR_*` keys — the extraction models.
- `CORS_ORIGINS` — only matters if you ever call it directly in a browser.

`REDIS_URL` is read by `app/core/celery_config.py`. No Celery worker has ever been deployed —
the old container started uvicorn and nothing else — but `ocr.py` still dispatches
`cancel_ocr_job.delay(...)`, so the import has to resolve. See the note in `pyproject.toml`.

## Deploying

A second Railway service, root directory `ocr-service/`, `railway.toml` already in place:
Dockerfile build, `/health` check. Mount a volume at `/app/ocr_uploads` if you want manually
uploaded question images to survive a redeploy — without one they are as ephemeral as they were
in the single container, and the pipeline's own crops are unaffected either way because those are
stored as data URLs in the database.

Set `OCR_SERVICE_URL` on the API service to this service's private URL once it is up.

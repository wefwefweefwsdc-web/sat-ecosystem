"""
What is left of backend/app/main.py after the rewrite.

The old file booted one FastAPI app that was the entire platform: thirty routers, the React
build, the QR redirect, the Telegram webhook registration, the Payme sanity check. All of that
is now Bun and Hono (api/). This file boots the part that stayed Python, and it is deliberately
small: the OCR routers, the middleware that has to keep matching the front door's behaviour, the
directory the OCR review UI reads images out of, and a health check for Railway.

**Nothing here is public.** The service is reached only through the Hono API, which forwards
`/api/v1/ocr/*` and the one course import route to it (api/src/modules/ocr/routes.ts), so its
address never needs to leave the private network. The rate limiter and CORS stay anyway: the
proxy passes the caller's IP through in `X-Forwarded-For` precisely so the limiter here sees the
same client the old app saw, and a developer hitting this port directly should meet the same app
the proxy meets.

Three of the old lifespan's four blocks moved out: the Payme warning and the Telegram webhook
registration went to api/src/startup.ts, and the `telegram_connections` DDL became a migration
(api/src/db/migrations.ts). Resuming interrupted OCR jobs stayed, because this is the only
process that can run a pipeline.
"""

from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from app.api.v1.router import api_router
from app.core.config import settings


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Startup: resume any interrupted OCR jobs
    import asyncio
    import logging
    from sqlalchemy import select
    from app.core.database import async_session_maker as AsyncSessionLocal
    from app.models.ocr import OCRJob
    from app.models.enums import OCRJobStatus

    logger = logging.getLogger(__name__)

    try:
        async with AsyncSessionLocal() as db:
            # Find jobs that were interrupted mid-processing
            interrupted_statuses = [
                OCRJobStatus.ANALYZING,
                OCRJobStatus.EXTRACTING,
                OCRJobStatus.VALIDATING,
                OCRJobStatus.PROCESSING,
            ]
            result = await db.execute(
                select(OCRJob).where(OCRJob.status.in_(interrupted_statuses))
            )
            interrupted_jobs = result.scalars().all()

            if interrupted_jobs:
                from app.tasks.ocr_tasks import run_pipeline_background
                max_retries = 3
                for job in interrupted_jobs:
                    if job.retry_count >= max_retries:
                        logger.warning(
                            f"OCR job {job.id} has failed {job.retry_count} times, "
                            f"marking as FAILED instead of resuming"
                        )
                        job.status = OCRJobStatus.FAILED
                        job.error_message = (
                            job.error_message or "Max retries exceeded on startup"
                        )
                    else:
                        logger.info(
                            f"Resuming interrupted OCR job {job.id} "
                            f"(status: {job.status.value}, retries: {job.retry_count})"
                        )
                        asyncio.create_task(run_pipeline_background(job.id))
                await db.commit()
    except Exception as e:
        logger.warning(f"Failed to check for interrupted jobs: {e}")

    yield
    # Shutdown


def create_application() -> FastAPI:
    is_production = settings.environment == "production"
    app = FastAPI(
        title=f"{settings.app_name} — OCR",
        version=settings.app_version,
        openapi_url=None if is_production else f"{settings.api_v1_prefix}/openapi.json",
        docs_url=None if is_production else f"{settings.api_v1_prefix}/docs",
        redoc_url=None if is_production else f"{settings.api_v1_prefix}/redoc",
        lifespan=lifespan,
    )

    # Rate limiting middleware (must be added before CORS so it runs first)
    from app.middleware.rate_limit import RateLimitMiddleware
    app.add_middleware(RateLimitMiddleware)

    # CORS middleware
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins_list,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    # Cropped question images written by POST /ocr/questions/{id}/upload-image live here, and
    # they are served from here — this container's disk is the one they were written to. Hono
    # forwards /static/ocr/* misses to this mount for exactly that reason (api/src/static.ts).
    ocr_upload_path = Path(settings.ocr_upload_dir).resolve()
    ocr_upload_path.mkdir(parents=True, exist_ok=True)
    app.mount("/static/ocr", StaticFiles(directory=str(ocr_upload_path)), name="ocr_static")

    app.include_router(api_router, prefix=settings.api_v1_prefix)

    @app.get("/health", tags=["health"])
    async def health_check():
        return {"status": "healthy", "version": settings.app_version}

    return app


app = create_application()

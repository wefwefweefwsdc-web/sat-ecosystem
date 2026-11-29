# The OCR sidecar: one Python process, reached only through the Hono API.
#
# Build context is this directory (Railway: set the service's root directory to ocr-service/).
# Nothing from web/ or api/ is needed here, and nothing here is needed there.
FROM python:3.11-slim

WORKDIR /app

# gcc for the wheels that still build from source; libpq-dev is not needed — asyncpg is pure
# Python plus its own C extension, and nothing here opens a psycopg2 connection.
RUN apt-get update && apt-get install -y --no-install-recommends \
    gcc \
    curl \
    && rm -rf /var/lib/apt/lists/*

# Dependencies first, so a code change does not reinstall PyMuPDF.
COPY pyproject.toml ./pyproject.toml
RUN mkdir app && touch app/__init__.py
RUN pip install --no-cache-dir -e .

COPY app ./app

# Cropped images uploaded through POST /ocr/questions/{id}/upload-image land here and are
# served back from /static/ocr. Mount a Railway volume at /app/ocr_uploads to keep them across
# deploys; without one they are as ephemeral here as they were in the old single container.
RUN mkdir -p ocr_uploads

RUN adduser --disabled-password --gecos '' appuser && \
    chown -R appuser:appuser /app
USER appuser

EXPOSE ${PORT:-8000}

HEALTHCHECK --interval=30s --timeout=10s --start-period=15s --retries=3 \
    CMD curl -f http://localhost:${PORT:-8000}/health || exit 1

# No migrations: api/ runs them before it serves, against the same database.
CMD uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000} --workers 1

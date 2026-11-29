# The web service: Angular built once, served by the Hono API that also answers /api/v1.
#
# It is the same shape the Python image had — one container, one domain, the SPA and the API
# behind the same origin so there is no CORS to configure — with the halves swapped. The OCR
# pipeline is the piece that stayed Python and it has its own image (ocr-service/Dockerfile);
# this one reaches it over OCR_SERVICE_URL.

# ---------------------------------------------------------------------------
# Stage 1 — install the workspace and build the Angular app
# ---------------------------------------------------------------------------
# Node, not Bun, for this stage. Bun installs the packages (it owns bun.lock, and its isolated
# linker is what api/node_modules is laid out for), but the Angular CLI is run by node: that is
# the runtime the toolchain is tested against, and a build is not the place to find out which
# esbuild plugin disagrees.
FROM node:22-slim AS web-builder

COPY --from=oven/bun:1 /usr/local/bin/bun /usr/local/bin/bun

WORKDIR /repo

# Manifests first. This layer is invalidated only by a dependency change, so the install — by
# far the slowest step — is reused across ordinary code pushes.
COPY package.json bun.lock ./
COPY api/package.json ./api/package.json
COPY web/package.json ./web/package.json
COPY packages/contracts/package.json ./packages/contracts/package.json
RUN bun install --frozen-lockfile

# Everything the Angular build reads. `ng` is invoked through node directly rather than through
# `bun run build`, for the reason above.
COPY packages ./packages
COPY web ./web
RUN cd web && node node_modules/.bin/ng build

# After the build on purpose: editing an API route now rebuilds nothing but this layer.
COPY api ./api

# ---------------------------------------------------------------------------
# Stage 2 — the runtime
# ---------------------------------------------------------------------------
FROM oven/bun:1

WORKDIR /app

# curl is only here for HEALTHCHECK below.
RUN apt-get update && apt-get install -y --no-install-recommends curl \
    && rm -rf /var/lib/apt/lists/*

# Both node_modules trees, and that is not redundant. Bun 1.3 installs in isolated mode: the
# packages themselves live in /repo/node_modules/.bun, and api/node_modules is a farm of
# symlinks pointing at them by relative path. Copying either one alone leaves dangling links.
# web/node_modules is deliberately not copied — it is the build toolchain, ~500 MB, and nothing
# at runtime imports from it.
#
# `--chown` on each COPY rather than one `chown -R` afterwards: a recursive chown rewrites every
# file into a new layer, which for a node_modules tree this size costs minutes of build time and
# doubles its weight in the image.
COPY --from=web-builder --chown=bun:bun /repo/package.json ./package.json
COPY --from=web-builder --chown=bun:bun /repo/node_modules ./node_modules
COPY --from=web-builder --chown=bun:bun /repo/packages ./packages
COPY --from=web-builder --chown=bun:bun /repo/api ./api
COPY --from=web-builder --chown=bun:bun /repo/web/dist/web/browser ./web/dist/web/browser

# Written to at runtime: avatars and course images under static/, the cropped question images
# that POST /ocr/questions/{id}/upload-image saves under ocr_uploads/. Both are ephemeral unless
# a Railway volume is mounted over them, exactly as they were in the old container.
RUN mkdir -p static ocr_uploads && chown bun:bun static ocr_uploads

# The three paths config.ts would otherwise guess from its own location. Setting them here means
# the container never depends on where the repo happens to sit.
ENV SPA_DIR=/app/web/dist/web/browser \
    STATIC_DIR=/app/static \
    OCR_UPLOAD_DIR=/app/ocr_uploads

# The base image ships an unprivileged `bun` user; the old image made its own `appuser`.
USER bun

EXPOSE ${PORT:-3000}

HEALTHCHECK --interval=30s --timeout=10s --start-period=15s --retries=3 \
    CMD curl -f http://localhost:${PORT:-3000}/health || exit 1

# migrate.ts is the port of migrate.py and runs the same idempotent list on every deploy, before
# anything serves. It is still the only process that migrates: the OCR sidecar shares this
# database and deliberately does not touch its shape.
#
# Exec form so no shell is interposed as PID 1, and `exec` on the second command so bun replaces
# the `sh` that ran the pair: Railway stops a container with SIGTERM, and a shell parent would
# swallow it and leave the server to be killed instead of closing its connections.
CMD ["sh", "-c", "bun run api/src/db/migrate.ts && exec bun run api/src/index.ts"]

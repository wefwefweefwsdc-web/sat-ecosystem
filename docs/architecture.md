# Architecture diagrams

| File | What it is |
|---|---|
| `architecture.drawio` | the editable source — three pages, opens in [draw.io](https://app.diagrams.net), diagrams.net desktop, or the "Draw.io Integration" VS Code extension. Plain uncompressed XML, so it also diffs in git. |
| `architecture-1-system.png` / `.svg` | page 1 — clients, the one container, the router and its 30 modules, Postgres, the OCR sidecar, external services |
| `architecture-2-request-lifecycle.png` / `.svg` | page 2 — one request from `Bun.serve` to the JSON answer, plus the two branches that matter: the 401 refresh and the error/alert path |
| `architecture-3-deployment.png` / `.svg` | page 3 — the two Docker stages, the two Railway services, the database and the environment |

## Regenerating

All four outputs come from one layout definition so the editable file and the images cannot
drift apart. The generator is not checked in — it lives in the scratchpad of the session that
produced these. To change a diagram, edit `architecture.drawio` in draw.io and re-export the
PNG from there (File → Export as → PNG, zoom 150%, transparent off).

The PNGs were rasterised with headless Chrome at a 1.5× device scale factor:

```bash
chrome --headless --disable-gpu --hide-scrollbars --force-device-scale-factor=1.5 \
  --screenshot=out.png --window-size=1760,1180 file:///…/page.html
```

## What the diagrams assert

Every fact on them was read out of the source, not out of prose:

- the middleware order is `api/src/app.ts` (CORS gate → `requestId` → `rateLimit` → `faultWatch`
  → `trafficStats` → the `/api/v1` router → `static.ts`), and that order is load-bearing
- 30 modules, the count `app.ts` actually mounts
- 73 tables in the live database (`db/schema.ts` describes 71; `db/migrations.ts` adds
  `site_visits` and `site_visit_salts`)
- 119 idempotent migration statements
- external hostnames are the ones `api/src` really calls: `api.telegram.org`, the AI provider
  (whatever host `AI_BASE_URL` names — the code does not name one), `api.resend.com`,
  `checkout.paycom.uz` / `test.paycom.uz`, and the OCR sidecar.
  `generativelanguage.googleapis.com` is reached by the sidecar only.
- **there is no S3.** `POST /api/v1/uploads` returns a base64 `data:` URL that the admin UI
  writes straight into the question row.

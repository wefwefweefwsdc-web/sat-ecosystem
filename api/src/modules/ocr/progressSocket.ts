/**
 * `GET /ocr/jobs/{job_id}/ws` — live progress while a PDF is being read.
 *
 * This is the one route in ocr.py with no Python in it: it decodes a token, checks a role and
 * reads one row of `ocr_jobs` every two seconds. Both servers are pointed at the same
 * Postgres, so it is implemented here rather than forwarded to the sidecar — a proxied socket
 * would mean two connections per viewer and a second lifecycle to keep in step, in exchange
 * for nothing.
 *
 * The refusals are the part worth being careful about. Starlette's `websocket.close()` called
 * *before* `accept()` never reaches the socket layer at all: uvicorn has not completed the
 * handshake yet, so it answers the upgrade request with a plain `HTTP 403 Forbidden` and the
 * close code and reason are thrown away. A browser sees the handshake fail, not a socket that
 * opened and shut. So the checks below run before the upgrade and return a 403 response.
 *
 * Why a token in the query string: a browser's WebSocket constructor cannot set an
 * Authorization header. The check happens before the upgrade for the same reason the Python
 * says it does — job ids are sequential, and every open socket polls the database.
 */
import { Hono } from "hono";
import type { Context } from "hono";
import { eq } from "drizzle-orm";
import { db, schema } from "../../db/client";
import { decodeToken } from "../../lib/jwt";
import { pyRound1 } from "../../lib/scoring";
import { upgradeWebSocket } from "../../ws";

const POLL_MS = 2_000;

/** The statuses `_run` can no longer move away from; reaching one ends the stream. */
const TERMINAL = new Set(["review", "completed", "failed", "cancelled"]);

/** `progress_percent` on the model — a property, not a column, so it is computed here too. */
const progressPercent = (processed: number, total: number): number =>
  total === 0 ? 0 : pyRound1((processed / total) * 100);

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * The refusal, byte-for-byte as uvicorn writes it: `403 Forbidden`, an empty body, and a
 * `Content-Type` it stamps on every response it generates itself rather than receives from the
 * app. The app never gets to answer here — it closed the socket before `accept()` — so the
 * header is uvicorn's, and matching it is what makes the two handshake failures identical.
 */
const refuse = (c: Context) =>
  c.body(null, 403, { "content-type": "text/plain; charset=utf-8" });

export const ocrProgressSocket = new Hono().get("/jobs/:job_id/ws", async (c, next) => {
  // A plain GET on a websocket path is not this route's business. Starlette does not match
  // one either — its websocket routes are a separate table from its HTTP ones — so the
  // request falls through to the proxy and the sidecar answers whatever it would have.
  if (c.req.header("upgrade")?.toLowerCase() !== "websocket") return next();

  const token = c.req.query("token");
  if (!token) return refuse(c);

  const claims = await decodeToken(token);
  if (!claims || claims.type !== "access") return refuse(c);
  const userId = Number(claims.sub);
  if (!Number.isInteger(userId)) return refuse(c);

  const authUser = await db.query.users.findFirst({ where: eq(schema.users.id, userId) });
  if (!authUser || !authUser.is_active || (authUser.role !== "TEACHER" && authUser.role !== "ADMIN"))
    return refuse(c);

  // `job_id: int` in the signature, so a path segment that is not one never reaches the
  // handler — FastAPI answers the handshake with a 403 of its own after the validation error.
  const jobId = Number(c.req.param("job_id"));
  if (!Number.isInteger(jobId)) return refuse(c);

  return upgradeWebSocket(() => {
    let open = true;
    return {
      onOpen: (_event, ws) => {
        void (async () => {
          try {
            while (open) {
              const job = await db.query.ocr_jobs.findFirst({
                where: eq(schema.ocr_jobs.id, jobId),
              });
              if (!open) return;

              if (!job) {
                ws.send(JSON.stringify({ type: "error", data: { message: "Job not found" } }));
                break;
              }

              ws.send(
                JSON.stringify({
                  type: "progress",
                  data: {
                    processed_pages: job.processed_pages,
                    total_pages: job.total_pages,
                    percent: progressPercent(job.processed_pages, job.total_pages),
                    question_pages: job.question_pages,
                    skipped_pages: job.skipped_pages,
                    extracted_questions: job.extracted_questions,
                    status: job.status,
                    error_message: job.error_message,
                  },
                }),
              );

              if (TERMINAL.has(job.status)) {
                ws.send(JSON.stringify({ type: "complete", data: { status: job.status } }));
                break;
              }

              await sleep(POLL_MS);
            }
          } catch {
            // The Python logs the exception and tries one last message before giving up; the
            // detail never leaves the server in either case.
            if (open) {
              try {
                ws.send(JSON.stringify({ type: "error", data: { message: "Internal error" } }));
              } catch {
                /* the socket is already gone */
              }
            }
          }
          // Returning from the Starlette endpoint closes the socket; so does this.
          if (open) ws.close();
        })();
      },
      onClose: () => {
        open = false;
      },
    };
  })(c, next);
});

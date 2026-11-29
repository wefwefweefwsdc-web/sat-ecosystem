/**
 * Port of backend/app/api/v1/endpoints/retag.py — `APIRouter(tags=["admin"])`, no prefix, so
 * the three paths are spelled out in full and the router mounts at `/`.
 *
 * The start route answers immediately whether it started anything or not, and the shape of the
 * answer barely changes: `{message, status}` either way, with the message carrying the only
 * difference. The page polls the status route afterwards, which is why the status object is
 * handed back here as well — the first poll can land before the run has written anything.
 */
import { Hono } from "hono";
import { RetagRequest } from "@sat/contracts";
import { aiMissing } from "../../lib/ai";
import { ApiError } from "../../lib/errors";
import { optionalJsonBody } from "../../lib/validation";
import { adminUser, type AuthEnv } from "../../middleware/auth";
import { retagPreview, retagStatus, runRetag } from "./service";

export const retagRoutes = new Hono<AuthEnv>()

  /** Start a run, unless one is already going — in which case say so and change nothing. */
  .post("/admin/retag-questions", adminUser, async (c) => {
    // The body is `Body(default=RetagRequest())`: sending nothing at all is the same as
    // sending `{}`, which is the same as asking for no limit.
    const body = (await optionalJsonBody(c, RetagRequest)) ?? RetagRequest.parse({});

    // Names the first variable the deployment is missing, so the page says what to set.
    const missing = aiMissing("ai_tagger_model");
    if (missing) throw new ApiError(503, `${missing} not configured.`);

    const status = retagStatus();
    if (status.running) return c.json({ message: "Already running", status });

    // `asyncio.create_task`: deliberately not awaited, so the admin gets an answer now and the
    // run — which can take an hour over the whole bank — carries on behind the response.
    void runRetag(body.limit);
    return c.json({ message: "Retagging started in background.", status });
  })

  /** What the run is doing, as of this instant. Process state, so a restart shows it idle. */
  .get("/admin/retag-questions/status", adminUser, (c) => c.json(retagStatus()))

  /** What a run would do, without doing any of it. */
  .post("/admin/retag-questions/preview", adminUser, async (c) => c.json(await retagPreview()));

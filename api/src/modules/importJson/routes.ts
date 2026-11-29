/**
 * Port of backend/app/api/v1/endpoints/import_json.py — `APIRouter(prefix="/import")`.
 *
 * Admin routes: paste a document and get a draft test, read the instructions for producing
 * one, or get any test back out as such a document.
 */
import { Hono } from "hono";
import { ImportTestSchema } from "@sat/contracts";
import { pathInt, validate } from "../../lib/validation";
import { adminUser, type AuthEnv } from "../../middleware/auth";
import { exportTestJson } from "./export";
import { importSchemaDoc } from "./schemaDoc";
import { importTestFromJson } from "./service";

export const importJsonRoutes = new Hono<AuthEnv>()

  /** Creates a DRAFT test — the admin reviews it in the Test Builder, then publishes. */
  .post("/json", adminUser, validate("json", ImportTestSchema), async (c) =>
    c.json(await importTestFromJson(c.req.valid("json"))),
  )

  /** The JSON schema plus the AI prompt that produces a document matching it. */
  .get("/schema", adminUser, (c) => c.json(importSchemaDoc()))

  /**
   * Any test as the document `POST /json` takes, so it can be copied, changed and imported
   * again. `?photos=0` leaves photos out as `[IMAGE: …]` notes — base64 photos are what makes
   * an export too big to paste into a chat. Drawn figures always travel, as their specs.
   */
  .get("/tests/:test_id/json", adminUser, async (c) =>
    c.json(await exportTestJson(pathInt(c, "test_id"), { photos: c.req.query("photos") !== "0" })),
  );

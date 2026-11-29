/**
 * Port of backend/app/api/v1/endpoints/official_questions.py — `APIRouter(tags=["admin"])`.
 *
 * No prefix: the three paths are spelled out in full under `/admin/official-questions`, so the
 * router is mounted at `/` rather than behind a prefix of its own.
 */
import { Hono } from "hono";
import { OfficialImportRequest } from "@sat/contracts";
import { validate } from "../../lib/validation";
import { adminUser, type AuthEnv } from "../../middleware/auth";
import { officialSchemaDoc } from "./schemaDoc";
import { importOfficialQuestions, officialStats } from "./service";

export const officialQuestionsRoutes = new Hono<AuthEnv>()

  /** The AI prompt, the topic list it must tag from, and two worked examples. */
  .get("/admin/official-questions/schema", adminUser, (c) => c.json(officialSchemaDoc()))

  /** A batch of transcribed questions; every one that cannot be placed is reported, not fatal. */
  .post(
    "/admin/official-questions/import",
    adminUser,
    validate("json", OfficialImportRequest),
    async (c) => c.json(await importOfficialQuestions(c.req.valid("json"))),
  )

  /** How much of the question bank is official and how much the platform wrote. */
  .get("/admin/official-questions/stats", adminUser, async (c) => c.json(await officialStats()));

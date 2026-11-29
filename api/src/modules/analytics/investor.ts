/**
 * `/analytics/investor` - the investor dashboard's numbers, and the share links that open it.
 *
 * app.ts mounts this ahead of the main analytics router. The three GETs answer an admin or the
 * holder of a live share link, and investorAccess decides which before anything else runs, the
 * query's validation included. The link routes are an admin's alone: a token is never consulted
 * on them.
 *
 * The numbers come from investorService.ts through a fifteen-minute memo keyed by endpoint and
 * period, so an investor clicking between periods does not rescan the database on every click.
 * The memo is shared by every caller, which is safe because the answer does not depend on who
 * asked.
 */
import { Hono } from "hono";
import { InvestorLinkCreate, InvestorQuery } from "@sat/contracts";
import { pathInt, validate } from "../../lib/validation";
import { adminUser, getUser, type AuthEnv } from "../../middleware/auth";
import { investorCached } from "./investorCache";
import {
  INVESTOR_HEADERS,
  createInvestorLink,
  investorAccess,
  listInvestorLinks,
  revokeInvestorLink,
} from "./investorLinks";
import { investorCohorts, investorFunnel, investorOverview } from "./investorService";

export const investorRoutes = new Hono<AuthEnv>()
  .get("/overview", investorAccess({ countOpen: true }), validate("query", InvestorQuery), async (c) => {
    const { period } = c.req.valid("query");
    return c.json(await investorCached(`overview:${period}`, () => investorOverview(period, new Date())));
  })
  .get("/funnel", investorAccess({ countOpen: false }), validate("query", InvestorQuery), async (c) => {
    const { period } = c.req.valid("query");
    return c.json(await investorCached(`funnel:${period}`, () => investorFunnel(period, new Date())));
  })
  .get("/cohorts", investorAccess({ countOpen: false }), validate("query", InvestorQuery), async (c) => {
    const { period } = c.req.valid("query");
    return c.json(await investorCached(`cohorts:${period}`, () => investorCohorts(period, new Date())));
  })
  .get("/links", adminUser, async (c) => {
    return c.json(await listInvestorLinks(new Date()), 200, INVESTOR_HEADERS);
  })
  .post("/links", adminUser, validate("json", InvestorLinkCreate), async (c) => {
    const created = await createInvestorLink(getUser(c), c.req.valid("json"), new Date());
    return c.json(created, 201, INVESTOR_HEADERS);
  })
  .post("/links/:id/revoke", adminUser, async (c) => {
    return c.json(await revokeInvestorLink(pathInt(c, "id"), new Date()), 200, INVESTOR_HEADERS);
  });

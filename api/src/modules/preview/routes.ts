/**
 * The two read routes over preview mode: one for Admin → Testers, one for the tester.
 *
 * Managing the testers themselves is already possible: `GET /users?is_preview=true` lists them
 * and `PATCH /users/:id { is_preview }` adds and removes one. Nothing here duplicates that.
 *
 * What was missing is the other half of the picture. A tester is only meaningful relative to
 * the features being tested, and two things can make somebody see a preview feature without
 * carrying the flag: PREVIEW_OPEN has released it to everyone, or PREVIEW_EMAILS names them.
 * Both live in the environment, so an admin looking only at the users table cannot explain why
 * a pupil with no badge can see the free week — or why adding a tester changed nothing, because
 * the feature is already open. This route answers that, and it is admin-only for the same
 * reason `previewRoute` answers 404 rather than 403: the list of unreleased features is itself
 * the thing preview mode exists to keep quiet.
 *
 * `GET /mine` is the other side of that, and the reason it can name features where `/status`
 * cannot is written above the route itself: it answers only about the caller, and only to a
 * caller who could already see everything it names.
 */
import { Hono } from "hono";
import { count, eq } from "drizzle-orm";
import { settings } from "../../config";
import { db, schema } from "../../db/client";
import { activeUser, adminUser, type AuthEnv } from "../../middleware/auth";
import { isTester, PREVIEW_FEATURES, type PreviewFeature } from "../../middleware/preview";

const { users } = schema;

const FEATURE_NAMES = Object.keys(PREVIEW_FEATURES) as PreviewFeature[];

export interface PreviewFeatureRow {
  name: string;
  label: string;
  description: string;
  /** PREVIEW_OPEN names it: the gate is down and the flag no longer decides anything. */
  open_to_everyone: boolean;
}

/** One line of "here is what you are testing", for the pupil who is testing it. */
export interface PreviewMineFeature {
  name: string;
  label: string;
  description: string;
}

export interface PreviewMineResponse {
  is_tester: boolean;
  /** Empty for everybody who is not a tester, and for a tester when nothing is unreleased. */
  features: PreviewMineFeature[];
}

export interface PreviewStatusResponse {
  tester_count: number;
  /**
   * PREVIEW_EMAILS. These accounts see every preview feature whether or not they carry the
   * flag, which is exactly the confusion this screen exists to clear up. Team addresses an
   * admin set themselves, shown only to admins.
   */
  bootstrap_emails: string[];
  features: PreviewFeatureRow[];
}

export const previewRoutes = new Hono<AuthEnv>().get("/status", adminUser, async (c) => {
  const [counted] = await db
    .select({ total: count() })
    .from(users)
    .where(eq(users.is_preview, true));

  const body: PreviewStatusResponse = {
    tester_count: counted?.total ?? 0,
    bootstrap_emails: settings.preview_emails,
    features: FEATURE_NAMES.map((name) => ({
      name,
      label: PREVIEW_FEATURES[name].label,
      description: PREVIEW_FEATURES[name].description,
      open_to_everyone: settings.preview_open.includes(name),
    })),
  };
  return c.json(body);
})
  /**
   * What a pupil is owed about their own preview mode — the badge and the card on their
   * dashboard are drawn from this.
   *
   * `/status` above is admin-only because the list of unreleased features is the very thing
   * preview mode exists to keep quiet, so it is worth saying why naming features here is safe.
   * This answers only about the caller, and only names anything to a caller who is already a
   * tester — and a tester can see every one of those features by using the site, so the list
   * tells them nothing they could not observe. Everybody else is answered `is_tester: false`
   * with an empty list, which is the same answer they would get if preview mode did not exist.
   *
   * It has to be a request rather than a field the browser already holds. `is_preview` does
   * reach the SPA on the user object, but it is a localStorage copy that can be a login out of
   * date, it cannot know about PREVIEW_EMAILS, and it cannot name the features either way.
   *
   * A feature in PREVIEW_OPEN is left out. Once the gate is down it is released, not under
   * test, and telling a tester they are testing something every pupil can already see would be
   * false. That is also why this asks `isTester` and not `previewing`: those two differ by
   * exactly that case.
   */
  .get("/mine", activeUser, (c) => {
    const tester = isTester(c);
    const body: PreviewMineResponse = {
      is_tester: tester,
      features: tester
        ? FEATURE_NAMES.filter((name) => !settings.preview_open.includes(name)).map((name) => ({
            name,
            label: PREVIEW_FEATURES[name].label,
            description: PREVIEW_FEATURES[name].description,
          }))
        : [],
    };
    return c.json(body);
  });

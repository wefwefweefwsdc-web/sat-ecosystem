/**
 * Preview mode's two read routes: `GET /preview/status` behind the admin Testers screen, and
 * `GET /preview/mine`, which is what a pupil's own dashboard badge is drawn from.
 *
 * The cases worth writing down are the ones where the two disagree, because that is where the
 * bug would be. They are not the same question: `/status` is the whole picture and admin-only,
 * while `/mine` answers only about the caller and leaves out anything PREVIEW_OPEN has already
 * released — a released feature is not one anybody is testing, and a badge that claimed
 * otherwise would be a lie told to the pupil most likely to notice.
 *
 * `tester_count` is asserted loosely on purpose. It counts every `is_preview` row in the
 * database and this suite runs against the development one, where real testers exist that
 * `cleanup()` must not touch.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { settings } from "../src/config";
import { PREVIEW_FEATURES } from "../src/middleware/preview";
import { authHeaders, cleanup, createUser, get, tokenFor } from "./helpers";

const FEATURE = "trial-promo";

type FeatureRow = { name: string; label: string; description: string; open_to_everyone?: boolean };

let adminToken = "";

beforeAll(async () => {
  const admin = await createUser({
    email: "preview-admin@test.com",
    role: "ADMIN",
    subscription: false,
  });
  adminToken = await tokenFor(admin);
});

afterAll(cleanup);

const status = (token: string) => get("/preview/status", { headers: authHeaders(token) });
const mine = (token: string) => get("/preview/mine", { headers: authHeaders(token) });

const named = (rows: FeatureRow[]) => rows.find((row) => row.name === FEATURE);

/** Runs `fn` with the feature released to everybody, and puts the setting back either way. */
async function released(fn: () => Promise<void>): Promise<void> {
  settings.preview_open.push(FEATURE);
  try {
    await fn();
  } finally {
    settings.preview_open.pop();
  }
}

/** The same, for the bootstrap address list. */
async function bootstrapped(email: string, fn: () => Promise<void>): Promise<void> {
  settings.preview_emails.push(email.toLowerCase());
  try {
    await fn();
  } finally {
    settings.preview_emails.pop();
  }
}

describe("GET /preview/status", () => {
  test("anonymous is 401 and a pupil is 403", async () => {
    expect((await get("/preview/status")).status).toBe(401);

    const pupil = await createUser({ email: "status-pupil@test.com" });
    expect((await status(await tokenFor(pupil))).status).toBe(403);
  });

  test("an admin gets the features, the roster size and the bootstrap addresses", async () => {
    await createUser({ email: "status-tester@test.com", is_preview: true });

    const res = await status(adminToken);
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.tester_count).toBeGreaterThanOrEqual(1);
    expect(Array.isArray(body.bootstrap_emails)).toBe(true);

    const feature = named(body.features);
    expect(feature).toBeDefined();
    expect(feature!.label).toBe(PREVIEW_FEATURES[FEATURE].label);
    expect(feature!.open_to_everyone).toBe(false);
  });

  test("a released feature stays on the list, flagged rather than dropped", async () => {
    await released(async () => {
      const body = await (await status(adminToken)).json();
      expect(named(body.features)!.open_to_everyone).toBe(true);
    });
  });
});

describe("GET /preview/mine", () => {
  test("anonymous is 401", async () => {
    expect((await get("/preview/mine")).status).toBe(401);
  });

  test("a pupil who is not a tester is told nothing at all", async () => {
    const pupil = await createUser({ email: "mine-pupil@test.com" });
    const body = await (await mine(await tokenFor(pupil))).json();

    expect(body.is_tester).toBe(false);
    expect(body.features).toEqual([]);
  });

  test("a tester is told what they are testing, in the words the admin screen shows", async () => {
    const tester = await createUser({ email: "mine-tester@test.com", is_preview: true });
    const body = await (await mine(await tokenFor(tester))).json();

    expect(body.is_tester).toBe(true);
    const feature = named(body.features);
    expect(feature).toBeDefined();
    expect(feature!.label).toBe(PREVIEW_FEATURES[FEATURE].label);
    expect(feature!.description).toBe(PREVIEW_FEATURES[FEATURE].description);
    // The admin-only half of `/status` is not smuggled out here.
    expect(feature).not.toHaveProperty("open_to_everyone");
  });

  test("PREVIEW_EMAILS makes a tester of an account carrying no flag", async () => {
    // The case the browser cannot work out for itself, and the reason the dashboard asks the
    // server instead of reading `is_preview` off the user object it already holds.
    const email = "mine-bootstrap@test.com";
    const token = await tokenFor(await createUser({ email }));

    expect((await (await mine(token)).json()).is_tester).toBe(false);
    await bootstrapped(email, async () => {
      expect((await (await mine(token)).json()).is_tester).toBe(true);
    });
  });

  test("releasing a feature takes it off the list without taking the badge away", async () => {
    const tester = await createUser({ email: "mine-released@test.com", is_preview: true });
    const token = await tokenFor(tester);

    await released(async () => {
      const body = await (await mine(token)).json();
      // Still a tester — the flag is on the row and the next unreleased feature is theirs. But
      // nothing is under test at this moment, so there is nothing to claim they are on.
      expect(body.is_tester).toBe(true);
      expect(named(body.features)).toBeUndefined();
    });
  });

  test("a release does not make a tester of everybody who can now see it", async () => {
    // `previewing()` says yes to this pupil and `isTester()` says no, which is the whole reason
    // the two are separate predicates.
    const token = await tokenFor(await createUser({ email: "mine-crowd@test.com" }));

    await released(async () => {
      const body = await (await mine(token)).json();
      expect(body.is_tester).toBe(false);
      expect(body.features).toEqual([]);
    });
  });
});

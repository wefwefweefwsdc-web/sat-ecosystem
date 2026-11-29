/**
 * The two automatic promo rules, and the one question every caller asks of them: may *this*
 * request have it?
 *
 *   - Rule 1, `mock_trial_enabled` — a finished mock sitting earns a free-week code.
 *   - Rule 2, `post_trial_enabled` — a pupil whose free week has run out is offered
 *     `post_trial_percent` off Standard on a code minted for them, or - when the admin has set
 *     `post_trial_code_id` - one shared code they made on the Codes tab, with their own name on
 *     it and its own price (./offer `sharedOffer`).
 *   - The entry trial, `entry_trial_enabled` — every pupil is given ENTRY_TRIAL_HOURS of
 *     Standard the first time they open the platform (./entryTrial). Its day running out counts
 *     as a free week running out for Rule 2.
 *
 * Off does not mean nobody. Both rules were built behind the `trial-promo` preview feature, and
 * the testers it names keep them whatever the switch says, so the flow can still be tried in
 * production before it is released. On means every pupil, from the next request: the switches
 * live in `promo_settings` (one row, pinned to id 1), not in the environment, so flipping one is
 * an admin action rather than a deploy.
 *
 * Read on the paths that decide whether to mint — every results page and every dashboard load —
 * so the row is cached for thirty seconds per process. The admin write clears the cache here, so
 * the process that took the write sees it at once; with more than one replica the others catch
 * up within the thirty seconds.
 *
 * A read that fails is logged and answered Off, and is not cached, so the next request tries
 * again. Failing closed is the right direction: Off still serves the testers, and a database
 * that cannot answer this one-row read is not about to mint codes for anybody.
 */
import { eq } from "drizzle-orm";
import type { PromoRules, PromoRulesUpdate } from "@sat/contracts";
import { db, schema } from "../../db/client";
import { badRequest } from "../../lib/errors";
import { iso } from "../../lib/serialize";
import { previewing } from "../../middleware/preview";
import { TRIAL_DURATION_DAYS } from "../attempts/service";
import { POST_TRIAL_DISCOUNT, standardPriceWith } from "./offer";

const { promo_settings, promo_codes } = schema;

const CACHE_MS = 30_000;

/** How long the entry trial lasts. Fixed, like the mock week's seven days. */
export const ENTRY_TRIAL_HOURS = 24;

interface StoredRules {
  mock_trial_enabled: boolean;
  post_trial_enabled: boolean;
  post_trial_percent: number;
  entry_trial_enabled: boolean;
  post_trial_code_id: number | null;
  updated_by_user_id: number | null;
  updated_at: string | null;
  /** The shared code's row, read alongside; null when none is set or it has been deleted. */
  code: { code: string; discount_percent: number; discount_amount_tiyin: number | null } | null;
}

/** What a missing row means — the same as the seeded one. */
const OFF: StoredRules = {
  mock_trial_enabled: false,
  post_trial_enabled: false,
  post_trial_percent: POST_TRIAL_DISCOUNT,
  entry_trial_enabled: false,
  post_trial_code_id: null,
  updated_by_user_id: null,
  updated_at: null,
  code: null,
};

let cached: { at: number; value: StoredRules } | null = null;

function toRules(value: StoredRules): PromoRules {
  // A deleted code reads as no code: the personal percent codes take over again.
  const code = value.post_trial_code_id !== null ? value.code : null;
  return {
    mock_trial_enabled: value.mock_trial_enabled,
    post_trial_enabled: value.post_trial_enabled,
    post_trial_percent: value.post_trial_percent,
    post_trial_code: code?.code ?? null,
    post_trial_code_id: code ? value.post_trial_code_id : null,
    post_trial_price_uzs: standardPriceWith(
      code ?? { discount_percent: value.post_trial_percent, discount_amount_tiyin: null },
    ).price_uzs,
    trial_days: TRIAL_DURATION_DAYS,
    entry_trial_enabled: value.entry_trial_enabled,
    entry_trial_hours: ENTRY_TRIAL_HOURS,
    updated_by_user_id: value.updated_by_user_id,
    updated_at: iso(value.updated_at),
  };
}

const COLUMNS = {
  mock_trial_enabled: promo_settings.mock_trial_enabled,
  post_trial_enabled: promo_settings.post_trial_enabled,
  post_trial_percent: promo_settings.post_trial_percent,
  entry_trial_enabled: promo_settings.entry_trial_enabled,
  post_trial_code_id: promo_settings.post_trial_code_id,
  updated_by_user_id: promo_settings.updated_by_user_id,
  updated_at: promo_settings.updated_at,
};

/** The settings row and the shared code it points at, in one read. */
async function readStored(): Promise<StoredRules> {
  const [row] = await db
    .select({
      ...COLUMNS,
      code: promo_codes.code,
      discount_percent: promo_codes.discount_percent,
      discount_amount_tiyin: promo_codes.discount_amount_tiyin,
    })
    .from(promo_settings)
    .leftJoin(promo_codes, eq(promo_codes.id, promo_settings.post_trial_code_id))
    .where(eq(promo_settings.id, 1))
    .limit(1);
  if (!row) return OFF;
  const { code, discount_percent, discount_amount_tiyin, ...rest } = row;
  return {
    ...rest,
    code: code === null || discount_percent === null ? null : { code, discount_percent, discount_amount_tiyin },
  };
}

/** The rules as they stand. Never throws. */
export async function promoRules(): Promise<PromoRules> {
  const now = Date.now();
  if (cached && now - cached.at < CACHE_MS) return toRules(cached.value);
  try {
    const value = await readStored();
    cached = { at: now, value };
    return toRules(value);
  } catch (err) {
    console.error(`[promo-rules] read failed, treating both rules as Off: ${err instanceof Error ? err.message : String(err)}`);
    return toRules(OFF);
  }
}

/** Forget the cached row. The write below calls it; tests that edit the table directly must too. */
export function invalidatePromoRules(): void {
  cached = null;
}

/**
 * Which code Rule 2 may hand every pupil, by its text: an existing discount code that anybody
 * can use, more than once in total, on Standard. Each refusal says what to change on the Codes
 * tab. Null or empty clears it.
 */
async function resolveRuleCode(text: string | null): Promise<number | null> {
  const code = (text ?? "").trim().toUpperCase();
  if (!code) return null;
  const [row] = await db.select().from(promo_codes).where(eq(promo_codes.code, code)).limit(1);
  if (!row) throw badRequest(`There is no code called ${code}. Make it on the Codes tab first.`);
  if (row.kind !== "discount") throw badRequest(`${code} gives free days. Rule 2 needs a discount code.`);
  if (row.owner_user_id !== null) throw badRequest(`${code} belongs to one pupil. Rule 2 needs a code anybody can use.`);
  if (row.target_type !== "public") throw badRequest(`${code} is only for some pupils. Rule 2 needs a code for everybody.`);
  if (row.scope === "premium") throw badRequest(`${code} only works on Pro. Rule 2 sells Standard.`);
  if (row.max_uses === null) {
    throw badRequest(`${code} can be used only once in total. Give it a Max uses so every pupil can use it.`);
  }
  return row.id;
}

/**
 * Save the settings. An upsert, so a database that somehow lost the seeded row heals. The entry
 * switch and the shared code are written only when the body names them, so an older screen
 * saving the other three leaves them as they were.
 */
export async function writePromoRules(v: PromoRulesUpdate, userId: number, now: string): Promise<PromoRules> {
  const codeId = v.post_trial_code !== undefined ? await resolveRuleCode(v.post_trial_code) : undefined;
  const values = {
    mock_trial_enabled: v.mock_trial_enabled,
    post_trial_enabled: v.post_trial_enabled,
    post_trial_percent: v.post_trial_percent,
    ...(v.entry_trial_enabled !== undefined ? { entry_trial_enabled: v.entry_trial_enabled } : {}),
    ...(codeId !== undefined ? { post_trial_code_id: codeId } : {}),
    updated_by_user_id: userId,
    updated_at: now,
  };
  await db
    .insert(promo_settings)
    .values({ id: 1, ...values })
    .onConflictDoUpdate({ target: promo_settings.id, set: values });
  invalidatePromoRules();
  return promoRules();
}

type RequestLike = { get: (k: "user") => unknown };

/** May this request be given a free-week code for a finished mock? Testers always may. */
export async function mockTrialAllowed(c: RequestLike): Promise<boolean> {
  if (previewing(c, "trial-promo")) return true;
  return (await promoRules()).mock_trial_enabled;
}

/** May this request be offered the post-trial discount? Testers always may. */
export async function postTrialAllowed(c: RequestLike): Promise<boolean> {
  if (previewing(c, "trial-promo")) return true;
  return (await promoRules()).post_trial_enabled;
}

/** May this request be given the 24-hour entry trial? Testers always may. */
export async function entryTrialAllowed(c: RequestLike): Promise<boolean> {
  if (previewing(c, "trial-promo")) return true;
  return (await promoRules()).entry_trial_enabled;
}

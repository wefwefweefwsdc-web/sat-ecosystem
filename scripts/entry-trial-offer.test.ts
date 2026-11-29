import { describe, expect, test } from "bun:test";
import type { User } from "../web/src/app/core/auth/auth.types";
import { entryTrialEligible } from "../web/src/app/features/auth/entry-trial-eligibility";

const now = Date.parse("2026-11-15T00:00:00Z");
const student: User = {
  id: 1,
  email: "local@example.test",
  full_name: "Local Student",
  role: "student",
  is_active: true,
  entry_trial_at: null,
  subscription_plan: "free",
};
const subscription = {
  id: 1,
  plan: "basic" as const,
  status: "active",
  starts_at: null,
  expires_at: null,
};

describe("Standard entry-trial advertising eligibility", () => {
  test("advertises an enabled offer to guests and students without access", () => {
    expect(entryTrialEligible(24, null, now)).toBe(true);
    expect(entryTrialEligible(24, student, now)).toBe(true);
  });
  test("hides disabled offers and students who already used the trial", () => {
    expect(entryTrialEligible(null, null, now)).toBe(false);
    expect(entryTrialEligible(0, student, now)).toBe(false);
    expect(
      entryTrialEligible(
        24,
        { ...student, entry_trial_at: new Date(now).toISOString() },
        now,
      ),
    ).toBe(false);
  });
  test("hides staff and inactive accounts", () => {
    expect(entryTrialEligible(24, { ...student, role: "checker" }, now)).toBe(
      false,
    );
    expect(entryTrialEligible(24, { ...student, is_active: false }, now)).toBe(
      false,
    );
  });
  test("preserves paid access, including lifetime and unknown expiry", () => {
    for (const expires_at of [
      null,
      "invalid",
      new Date(now + 1000).toISOString(),
    ]) {
      expect(
        entryTrialEligible(
          24,
          { ...student, subscription: { ...subscription, expires_at } },
          now,
        ),
      ).toBe(false);
    }
    expect(
      entryTrialEligible(24, { ...student, subscription_plan: "basic" }, now),
    ).toBe(false);
  });
  test("expired and inactive subscriptions can be eligible", () => {
    expect(
      entryTrialEligible(
        24,
        {
          ...student,
          subscription: {
            ...subscription,
            expires_at: new Date(now - 1000).toISOString(),
          },
        },
        now,
      ),
    ).toBe(true);
    expect(
      entryTrialEligible(
        24,
        { ...student, subscription: { ...subscription, status: "expired" } },
        now,
      ),
    ).toBe(true);
  });
});

/** Reports sent from a page where the pupil is answering questions get flagged for staff. */
import { describe, expect, test } from "bun:test";
import { SITTING_WARNING, sentDuringSitting } from "../src/modules/reports/telegram";

describe("sentDuringSitting", () => {
  test("exam, trial exam, homework and math-vocab quiz pages are sittings", () => {
    for (const path of [
      "/exam/17017",
      "/exam/17017/",
      "/trial/exam",
      "/courses/4/topics/12/homework",
      "/math-vocab/units/3/quiz",
    ]) expect(sentDuringSitting(path)).toBe(true);
  });

  test("results, review, dashboards and the app's own paths are not", () => {
    for (const path of [
      "/exam/17017/results",
      "/exam/17017/review",
      "/dashboard",
      "/courses/4/topics/12",
      "/math-vocab/units/3",
      "/(student)/home",
      "",
      null,
      undefined,
    ]) expect(sentDuringSitting(path)).toBe(false);
  });

  test("the warning is HTML-safe for the Telegram card", () => {
    expect(SITTING_WARNING).toContain("<b>");
    expect(SITTING_WARNING).not.toContain("&");
  });
});

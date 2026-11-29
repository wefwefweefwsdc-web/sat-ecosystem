/**
 * Scoring parity with backend/app/services/scoring_service.py.
 *
 * The whole table (every module size 0–100 × every correct count) was generated from the
 * Python original and compared: 5151/5151 identical. The cases below are the ones that pin
 * the behaviour a rewrite is most likely to break.
 */
import { describe, expect, test } from "bun:test";
import { calculateScaledScore, calculateTotalScore, getPercentile } from "../src/lib/scoring";

describe("calculateScaledScore", () => {
  test("an empty module scores the floor", () => {
    expect(calculateScaledScore(0, 0)).toBe(200);
  });

  test("all correct is 800, none correct is 200", () => {
    expect(calculateScaledScore(22, 22)).toBe(800);
    expect(calculateScaledScore(0, 22)).toBe(200);
  });

  test("scores are always multiples of 10 inside 200–800", () => {
    for (let total = 1; total <= 60; total++) {
      for (let correct = 0; correct <= total; correct++) {
        const score = calculateScaledScore(correct, total);
        expect(score % 10).toBe(0);
        expect(score).toBeGreaterThanOrEqual(200);
        expect(score).toBeLessThanOrEqual(800);
      }
    }
  });

  /**
   * Python's round() breaks ties toward even, JavaScript's Math.round() breaks them upward.
   * 55 of the 5151 possible inputs land on an exact .5, and these are four of them — with
   * Math.round each would come out 10 points too high.
   */
  test.each([
    [3, 8, 420],
    [7, 8, 720],
    [6, 16, 420],
    [1, 24, 220],
  ])("banker's rounding: %d/%d scores %d", (correct, total, expected) => {
    expect(calculateScaledScore(correct, total)).toBe(expected);
  });
});

describe("calculateTotalScore", () => {
  test("a perfect test totals 1600", () => {
    const score = calculateTotalScore(54, 54, 44, 44);
    expect(score.reading_writing.scaled_score).toBe(800);
    expect(score.math.scaled_score).toBe(800);
    expect(score.total_scaled).toBe(1600);
  });

  test("sections are scored independently and summed", () => {
    const score = calculateTotalScore(27, 54, 22, 44);
    expect(score.total_scaled).toBe(score.reading_writing.scaled_score + score.math.scaled_score);
  });
});

describe("getPercentile", () => {
  test("clamps at both ends of the table", () => {
    expect(getPercentile(300)).toBe(1.0);
    expect(getPercentile(1600)).toBe(99.9);
  });

  test("interpolates between anchors", () => {
    expect(getPercentile(1000)).toBe(60);
    expect(getPercentile(1050)).toBe(65); // halfway between 60 and 70
  });
});

/**
 * Port of backend/app/services/scoring_service.py.
 *
 * Scoring is deliberately simple: 800 minus a penalty per wrong answer, spread evenly over
 * the 200–800 range, then snapped to a multiple of 10.
 */

export interface SectionScore {
  raw_score: number;
  max_raw_score: number;
  scaled_score: number;
  percentile: number | null;
}

export interface TotalScore {
  reading_writing: SectionScore;
  math: SectionScore;
  total_scaled: number;
  percentile: number | null;
}

/**
 * Python's round() is banker's rounding — it breaks ties toward the even number, so
 * round(72.5) is 72 while JavaScript's Math.round(72.5) is 73. On a 8-question module that
 * is the difference between a 720 and a 730, so the tie-breaking has to be reproduced.
 */
export function pyRound(value: number): number {
  const floor = Math.floor(value);
  const frac = value - floor;
  if (frac > 0.5) return floor + 1;
  if (frac < 0.5) return floor;
  return floor % 2 === 0 ? floor : floor + 1;
}

/**
 * Python's `round(x, 1)`, which the homework percentages go through. Like `round(x)` it
 * breaks an exact tie toward the even digit, so `round(6.25, 1)` is 6.2 while a naive
 * `Math.round(x * 10) / 10` gives 6.3 — and a 16-question homework hits exactly those ties
 * (6.25, 18.75, 31.25, ... 93.75).
 *
 * A tie can only happen when the double is exactly `odd / 4`: a value whose tenths digit is
 * followed by a bare 5 is `k / 20` with k odd, and that is only representable in binary when
 * the 5 cancels, leaving quarters. Everything else has no tie to break, and `toFixed` — which
 * the spec defines on the double's exact value — already rounds it the way Python does.
 */
export function pyRound1(value: number): number {
  if (!Number.isFinite(value)) return value;
  const quarters = value * 4; // exact: multiplying by a power of two only moves the exponent
  if (Number.isInteger(quarters) && Math.abs(quarters % 2) === 1) {
    const tenths = Math.floor(value * 10);
    return (tenths % 2 === 0 ? tenths : tenths + 1) / 10;
  }
  return Number(value.toFixed(1));
}

/** Scaled score: 800 minus the penalty for each wrong answer, clamped to 200–800. */
export function calculateScaledScore(correct: number, total: number): number {
  if (total === 0) return 200;
  const wrong = total - correct;
  const pointsPerWrong = 600 / total; // 600 = the range from 200 to 800
  const scaled = pyRound((800 - wrong * pointsPerWrong) / 10) * 10;
  return Math.max(200, Math.min(800, scaled));
}

export function calculateSectionScore(rawScore: number, maxRawScore: number): SectionScore {
  return {
    raw_score: rawScore,
    max_raw_score: maxRawScore,
    scaled_score: calculateScaledScore(rawScore, maxRawScore),
    percentile: null,
  };
}

export function calculateTotalScore(rwRaw: number, rwMax: number, mathRaw: number, mathMax: number): TotalScore {
  const reading_writing = calculateSectionScore(rwRaw, rwMax);
  const math = calculateSectionScore(mathRaw, mathMax);
  return {
    reading_writing,
    math,
    total_scaled: reading_writing.scaled_score + math.scaled_score,
    percentile: null,
  };
}

// Approximate percentiles, from College Board data. Keys are total scaled scores.
const PERCENTILE_TABLE: Record<number, number> = {
  400: 1, 500: 5, 600: 15, 700: 25, 800: 40, 900: 50, 1000: 60,
  1100: 70, 1200: 80, 1300: 90, 1400: 95, 1500: 99, 1600: 99.9,
};

const PERCENTILE_SCORES = Object.keys(PERCENTILE_TABLE)
  .map(Number)
  .sort((a, b) => a - b);

/** Linear interpolation between the table's anchors. */
export function getPercentile(totalScore: number): number {
  const first = PERCENTILE_SCORES[0]!;
  const last = PERCENTILE_SCORES[PERCENTILE_SCORES.length - 1]!;
  if (totalScore <= first) return 1.0;
  if (totalScore >= last) return 99.9;

  for (let i = 0; i < PERCENTILE_SCORES.length - 1; i++) {
    const score = PERCENTILE_SCORES[i]!;
    const nextScore = PERCENTILE_SCORES[i + 1]!;
    if (score <= totalScore && totalScore < nextScore) {
      const ratio = (totalScore - score) / (nextScore - score);
      const range = PERCENTILE_TABLE[nextScore]! - PERCENTILE_TABLE[score]!;
      return PERCENTILE_TABLE[score]! + ratio * range;
    }
  }
  return 50.0;
}

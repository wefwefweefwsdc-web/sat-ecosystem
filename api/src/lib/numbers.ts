/**
 * Number formatting that has to match Python's, because Python's output is the contract.
 */

/**
 * Python's round(x, 1). Python rounds half to *even* ("banker's rounding"), so 0.25 → 0.2
 * and 0.35 → 0.4, where JavaScript's Math.round always rounds a half upward.
 */
export function round1(value: number): number {
  const scaled = value * 10;
  const floor = Math.floor(scaled);
  const frac = scaled - floor;
  const rounded = frac > 0.5 ? floor + 1 : frac < 0.5 ? floor : floor % 2 === 0 ? floor : floor + 1;
  return rounded / 10;
}

/**
 * Python's round(x, 0) — and round(x), which differ only in the type they return (float vs
 * int) and so land on the same JSON number. Half goes to even here too: 0.5 -> 0, 1.5 -> 2.
 */
export function round0(value: number): number {
  const floor = Math.floor(value);
  const frac = value - floor;
  return frac > 0.5 ? floor + 1 : frac < 0.5 ? floor : floor % 2 === 0 ? floor : floor + 1;
}

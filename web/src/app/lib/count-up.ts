import { DestroyRef, Signal, effect, inject, signal } from '@angular/core';

/**
 * Port of frontend/src/hooks/useCountUp.ts as a signal factory.
 *
 * Counts from the value on screen to the value `source` now reports, whenever it changes.
 * Used for the study plan's "3/14 tasks done" header and each day's minute total: ticking a
 * task off should visibly move the number, otherwise the completion is silent. The first
 * run counts up from 0, so the plan arrives with its counters filling in.
 *
 * Call it from an injection context (a field initializer or the constructor) — it needs the
 * component's `DestroyRef` to cancel a tween that is still running when the view goes away.
 */
export function countUp(source: () => number, duration = 600): Signal<number> {
  const display = signal(0);
  const destroyRef = inject(DestroyRef);

  /** What is on screen right now — the start of the next tween, not the last target. */
  let from = 0;
  let frame: number | undefined;

  const cancel = () => {
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
  };

  effect(() => {
    const raw = source();
    cancel();

    const to = Number.isFinite(raw) ? raw : 0;
    // Respect the OS setting: jump straight to the number, no tween.
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

    if (reduced || duration <= 0 || from === to) {
      frame = requestAnimationFrame(() => {
        from = to;
        display.set(to);
      });
      return;
    }

    // performance.now() rather than Date.now(): monotonic, so a clock change mid-tween
    // cannot make the animation jump backwards.
    const start = performance.now();
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / duration);
      // easeOutCubic — fast out of the gate, settles on the final number.
      const eased = 1 - Math.pow(1 - t, 3);
      // Track every frame, not just the end, so a tween interrupted by a new target
      // continues from what is on screen instead of snapping.
      from = Math.round(from + (to - from) * eased);
      display.set(from);
      if (t < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
  });

  destroyRef.onDestroy(cancel);
  return display.asReadonly();
}

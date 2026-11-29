import { DestroyRef, Directive, ElementRef, effect, inject, input, untracked } from '@angular/core';

/**
 * Writes a number into its element, counting up to it rather than appearing.
 *
 *   <span [appCountUp]="bestScore()"></span>
 *
 * The directive owns the element's text, so leave it empty in the template. A later value
 * counts on from the one on screen, not from zero. Null shows the placeholder. Under
 * prefers-reduced-motion the number is simply written.
 */
@Directive({ selector: '[appCountUp]' })
export class CountUp {
  readonly appCountUp = input.required<number | null | undefined>();
  readonly countUpDuration = input(1200);
  readonly countUpPlaceholder = input('--');

  private readonly el: HTMLElement = inject(ElementRef).nativeElement;
  private shown = 0;
  private frame = 0;

  constructor() {
    effect(() => {
      const target = this.appCountUp();
      untracked(() => this.run(target));
    });
    inject(DestroyRef).onDestroy(() => cancelAnimationFrame(this.frame));
  }

  private run(target: number | null | undefined): void {
    cancelAnimationFrame(this.frame);
    if (target == null || !Number.isFinite(target)) {
      this.shown = 0;
      this.el.textContent = this.countUpPlaceholder();
      return;
    }
    const duration = this.countUpDuration();
    const from = this.shown;
    if (from === target || duration <= 0 || prefersReducedMotion()) {
      this.write(target);
      return;
    }
    const start = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      this.write(Math.round(from + (target - from) * eased));
      if (t < 1) this.frame = requestAnimationFrame(step);
    };
    this.write(from);
    this.frame = requestAnimationFrame(step);
  }

  private write(value: number): void {
    this.shown = value;
    this.el.textContent = String(value);
  }
}

export function prefersReducedMotion(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

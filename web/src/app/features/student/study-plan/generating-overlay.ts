import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { Sparkles } from 'lucide';
import { Icon } from '@ui';
import { BOOKS } from '../../../data/books';
import { cn } from '../../../lib/utils';

/**
 * The wait is the moment a student is most receptive to the shelf, so the overlay walks the
 * three real steps and then fans the covers out underneath.
 *
 * Port of the GeneratingOverlay inside frontend/src/pages/student/StudyPlanPage.tsx.
 * Deviation: framer-motion's looping sparkle and the covers' spring entrance are CSS
 * keyframes with a per-cover `animation-delay`; `useReducedMotion()` becomes Tailwind's
 * `motion-reduce:` variant.
 */

const GENERATING_STEPS = [
  'Analyzing your weak areas...',
  'Building your 7-day schedule...',
  'Matching each topic to a book chapter...',
];

const PROGRESS = [18, 55, 85];

@Component({
  selector: 'app-generating-overlay',
  imports: [Icon],
  template: `
    <div class="flex flex-col items-center justify-center gap-6 py-16">
      <div class="text-primary sparkle motion-reduce:animate-none">
        <svg [appIcon]="Sparkles" class="h-12 w-12"></svg>
      </div>

      <div class="space-y-2 text-center">
        <p class="text-lg font-semibold">Generating your plan</p>
        <ol class="space-y-1">
          @for (line of lines(); track line.text) {
            <li [class]="line.classes" [style.opacity]="line.dim ? 0.35 : 1">
              {{ line.prefix }}{{ line.text }}
            </li>
          }
        </ol>
      </div>

      <div class="h-1.5 w-64 overflow-hidden rounded-full bg-muted">
        <div
          class="h-full rounded-full bg-primary"
          style="transition: width 1100ms cubic-bezier(0.16, 1, 0.3, 1)"
          [style.width.%]="progress()"
        ></div>
      </div>

      <!-- The covers fan in behind the progress: this is what the plan points at. -->
      <div class="flex h-28 items-end justify-center">
        @for (book of books; track book.id; let i = $index) {
          <img
            [src]="book.cover"
            alt=""
            aria-hidden="true"
            class="fan-in h-24 w-16 rounded-sm object-cover shadow-md motion-reduce:animate-none"
            [style.marginLeft.px]="i === 0 ? 0 : -22"
            [style.zIndex]="i"
            [style.rotate]="(i - 3) * 4 + 'deg'"
            [style.animationDelay]="500 + i * 90 + 'ms'"
            (error)="hide($event)"
          />
        }
      </div>
      <p class="max-w-xs text-center text-xs text-muted-foreground">
        Har bir mavzu uchun kitobdagi aniq bobni ko'rsatamiz.
      </p>
    </div>
  `,
  styles: `
    @keyframes sparkle {
      0%,
      100% {
        transform: scale(1) rotate(0deg);
      }
      25% {
        transform: scale(1.12) rotate(8deg);
      }
      75% {
        transform: scale(1.12) rotate(-8deg);
      }
    }
    .sparkle {
      animation: sparkle 2200ms ease-in-out infinite;
    }

    /* The fan angle is set inline with the individual rotate property, so this
       keyframe only has to carry the rise and the fade. */
    @keyframes fan-in {
      from {
        opacity: 0;
        transform: translateY(24px);
      }
      to {
        opacity: 1;
        transform: translateY(0);
      }
    }
    .fan-in {
      opacity: 0;
      animation: fan-in 620ms cubic-bezier(0.2, 1.1, 0.4, 1) forwards;
    }
    @media (prefers-reduced-motion: reduce) {
      .fan-in {
        opacity: 1;
        transform: none;
      }
    }
  `,
  host: { class: 'contents' },
})
export class GeneratingOverlay {
  protected readonly Sparkles = Sparkles;
  protected readonly books = BOOKS;

  private readonly step = signal(0);

  protected readonly progress = computed(() => PROGRESS[this.step()]);

  protected readonly lines = computed(() => {
    const step = this.step();
    return GENERATING_STEPS.map((text, i) => ({
      text,
      prefix: i < step ? '✓ ' : '',
      dim: i > step,
      classes: cn(
        'text-sm transition-all duration-300',
        i === step ? 'font-medium text-foreground' : 'text-muted-foreground',
      ),
    }));
  });

  constructor() {
    const timers = [
      setTimeout(() => this.step.set(1), 1400),
      setTimeout(() => this.step.set(2), 2800),
    ];
    inject(DestroyRef).onDestroy(() => timers.forEach(clearTimeout));
  }

  /** A missing cover file should leave a gap, not a broken-image icon. */
  protected hide(event: Event): void {
    (event.target as HTMLImageElement).style.visibility = 'hidden';
  }
}

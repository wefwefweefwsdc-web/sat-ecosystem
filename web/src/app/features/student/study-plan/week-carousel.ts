import {
  Component,
  ElementRef,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { ChevronLeft, ChevronRight } from 'lucide';
import { Icon } from '@ui';
import type { StudyPlanTask } from '@core/study-plan';
import { cn } from '../../../lib/utils';
import { DayCard } from './day-card';

/**
 * Port of frontend/src/components/features/student/studyPlan/WeekCarousel.tsx.
 *
 * Deviation: framer-motion's motion value, drag gesture and spring become a CSS
 * `translate3d` with a transition, driven by pointer events. The geometry — how many cards
 * fit, where the pages start, how a flick snaps — is the same arithmetic as React's, so the
 * carousel behaves identically; only the easing differs (a cubic-bezier instead of a
 * spring), and `prefers-reduced-motion` drops the transition entirely.
 */

const DAY_LABELS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const DAYS = 7;
const GAP = 12; // matches gap-3

/**
 * How far the finger travels before a press counts as a drag rather than a click. Small enough
 * that a deliberate flick is never mistaken for a tap, large enough to survive the shake in a
 * click made with a trackpad or a thumb.
 */
const DRAG_THRESHOLD_PX = 6;

interface Track {
  perView: number;
  cardWidth: number;
  step: number;
  maxIndex: number;
  pageStarts: number[];
}

/** How many cards fit: 3 wide, 2 at tablet, 1 on a phone with the next peeking. */
function perViewFor(width: number): number {
  if (width >= 1024) return 3;
  if (width >= 700) return 2;
  return 1;
}

/** Monday-indexed weekday, to match DAY_LABELS. */
function todayIndex(): number {
  return (new Date().getDay() + 6) % 7;
}

/**
 * The card geometry for a given viewport width.
 *
 * `pageStarts` are clamped so the final page is a full set rather than one orphan card: at
 * 3-up the pages are days 1-3, 4-6, then 5-7.
 */
function trackFor(width: number): Track {
  const perView = perViewFor(width);
  const cardWidth =
    perView === 1 ? Math.max(0, width * 0.88) : (width - GAP * (perView - 1)) / perView;
  const maxIndex = Math.max(0, DAYS - perView);

  const pageStarts: number[] = [];
  for (let i = 0; i < DAYS; i += perView) {
    const clamped = Math.min(i, maxIndex);
    if (pageStarts[pageStarts.length - 1] !== clamped) pageStarts.push(clamped);
  }
  if (pageStarts.length === 0) pageStarts.push(0);

  return { perView, cardWidth, step: cardWidth + GAP, maxIndex, pageStarts };
}

@Component({
  selector: 'app-week-carousel',
  imports: [Icon, DayCard],
  template: `
    <div
      class="rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-2"
      tabindex="0"
      role="group"
      aria-roledescription="carousel"
      aria-label="Your 7 day plan"
      (keydown)="onKeyDown($event)"
    >
      <div class="mb-3 flex items-center justify-between gap-3">
        <p class="text-xs font-semibold uppercase tracking-widest text-muted-foreground">
          Your week
        </p>
        <div class="flex items-center gap-2">
          <div class="flex items-center gap-1.5">
            @for (dot of dots(); track dot.start) {
              <button
                type="button"
                [attr.aria-current]="dot.current ? 'true' : null"
                [attr.aria-label]="dot.label"
                [class]="dot.classes"
                (click)="goToPage(dot.page)"
              ></button>
            }
          </div>
          <button
            type="button"
            [disabled]="currentPage() === 0"
            aria-label="Previous days"
            class="flex h-8 w-8 items-center justify-center rounded-full border bg-card transition-colors hover:bg-accent disabled:pointer-events-none disabled:opacity-40"
            (click)="prev()"
          >
            <svg [appIcon]="ChevronLeft" class="h-4 w-4"></svg>
          </button>
          <button
            type="button"
            [disabled]="currentPage() === track().pageStarts.length - 1"
            aria-label="Next days"
            class="flex h-8 w-8 items-center justify-center rounded-full border bg-card transition-colors hover:bg-accent disabled:pointer-events-none disabled:opacity-40"
            (click)="next()"
          >
            <svg [appIcon]="ChevronRight" class="h-4 w-4"></svg>
          </button>
        </div>
      </div>

      <div #viewport class="overflow-hidden">
        <div
          class="flex items-stretch"
          style="touch-action: pan-y"
          [style.gap.px]="GAP"
          [style.transform]="'translate3d(' + offset() + 'px,0,0)'"
          [style.transition]="
            dragging() ? 'none' : 'transform 420ms cubic-bezier(0.22, 1, 0.36, 1)'
          "
          [style.cursor]="track().maxIndex > 0 ? 'grab' : null"
          (pointerdown)="onPointerDown($event)"
          (pointermove)="onPointerMove($event)"
          (pointerup)="onPointerUp($event)"
          (pointercancel)="onPointerUp($event)"
        >
          @for (day of days(); track day.index) {
            <div
              class="shrink-0 transition-[opacity,transform] duration-300 motion-reduce:transform-none"
              [style.width.px]="track().cardWidth || null"
              [style.opacity]="day.inView ? 1 : 0.45"
              [style.transform]="day.inView ? null : 'scale(0.95)'"
            >
              <app-day-card
                [dayIndex]="day.index"
                [label]="day.label"
                [tasks]="day.tasks"
                [isToday]="day.isToday"
                [isPast]="day.isPast"
                (taskComplete)="taskComplete.emit($event)"
              />
            </div>
          }
        </div>
      </div>
    </div>
  `,
  host: { class: 'contents' },
})
export class WeekCarousel {
  readonly tasks = input.required<StudyPlanTask[]>();
  readonly taskComplete = output<number>();

  private readonly viewport = viewChild.required<ElementRef<HTMLElement>>('viewport');

  protected readonly ChevronLeft = ChevronLeft;
  protected readonly ChevronRight = ChevronRight;
  protected readonly GAP = GAP;

  private readonly width = signal(0);
  private readonly rawIndex = signal(0);
  protected readonly dragging = signal(false);
  /** How far the finger has moved during the current drag, in px. */
  private readonly dragDelta = signal(0);

  private jumpedToToday = false;
  private pointerId: number | null = null;
  private dragStartX = 0;
  private dragStartTime = 0;

  protected readonly track = computed(() => trackFor(this.width() || 1024));

  /**
   * Derived, not stored: a resize can narrow the track under a page that no longer exists,
   * and re-clamping in an effect would cost an extra render.
   */
  protected readonly index = computed(() => Math.min(this.rawIndex(), this.track().maxIndex));

  protected readonly offset = computed(() => -this.index() * this.track().step + this.dragDelta());

  private readonly today = todayIndex();

  protected readonly days = computed(() => {
    const tasks = this.tasks();
    const { perView } = this.track();
    const index = this.index();
    return Array.from({ length: DAYS }, (_, day) => ({
      index: day,
      label: DAY_LABELS[day],
      tasks: tasks.filter((task) => task.day_of_week === day),
      isToday: day === this.today,
      isPast: day < this.today,
      // Cards outside the window sit back rather than vanishing, so the peek at one-up
      // reads as "there is more", not as a half-drawn card.
      inView: day >= index && day < index + perView,
    }));
  });

  protected readonly currentPage = computed(() => {
    const { pageStarts } = this.track();
    const index = this.index();
    let best = 0;
    pageStarts.forEach((start, i) => {
      if (Math.abs(start - index) < Math.abs(pageStarts[best] - index)) best = i;
    });
    return best;
  });

  protected readonly dots = computed(() => {
    const { pageStarts, perView } = this.track();
    const current = this.currentPage();
    return pageStarts.map((start, page) => ({
      start,
      page,
      current: page === current,
      label: `Days ${start + 1} to ${Math.min(DAYS, start + perView)}`,
      classes: cn(
        'h-1.5 rounded-full transition-all duration-300',
        page === current ? 'w-6 bg-primary' : 'w-1.5 bg-muted-foreground/30',
      ),
    }));
  });

  constructor() {
    effect((onCleanup) => {
      const element = this.viewport().nativeElement;
      const measure = () => {
        const width = element.clientWidth;
        this.width.set(width);
        // Open on the page that holds today, seeded from the first real measurement
        // because which page that is depends on how many cards fit. Only once: after that
        // the student's position is theirs to keep.
        if (!this.jumpedToToday && width > 0) {
          this.jumpedToToday = true;
          const { pageStarts, maxIndex } = trackFor(width);
          const day = todayIndex();
          const start = [...pageStarts].reverse().find((page) => day >= page) ?? 0;
          this.rawIndex.set(Math.min(start, maxIndex));
        }
      };
      measure();
      const observer = new ResizeObserver(measure);
      observer.observe(element);
      onCleanup(() => observer.disconnect());
    });
  }

  protected goToPage(page: number): void {
    const { pageStarts, maxIndex } = this.track();
    const target = pageStarts[Math.max(0, Math.min(pageStarts.length - 1, page))];
    this.rawIndex.set(Math.max(0, Math.min(maxIndex, target)));
  }

  protected prev(): void {
    this.goToPage(this.currentPage() - 1);
  }

  protected next(): void {
    this.goToPage(this.currentPage() + 1);
  }

  protected onKeyDown(event: KeyboardEvent): void {
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      this.next();
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      this.prev();
    }
  }

  /**
   * A press starts a *possible* drag; it does not commit to one.
   *
   * The obvious implementation captures the pointer here, and that is what this did. It breaks
   * every link and button inside the cards: while a pointer is captured the browser dispatches
   * the following click at the capture target, so the click lands on this track element and
   * never reaches the book nudge, the task row or its complete button. Verified in Chrome -
   * capture on pointerdown put the click on the container, capture on a movement threshold put
   * it on the link.
   *
   * So the capture waits for `onPointerMove` to decide the finger is really travelling. Under
   * the threshold the gesture belongs to whatever was pressed; past it, to the carousel.
   */
  protected onPointerDown(event: PointerEvent): void {
    if (this.track().maxIndex === 0 || event.button !== 0) return;
    this.pointerId = event.pointerId;
    this.dragStartX = event.clientX;
    this.dragStartTime = event.timeStamp;
  }

  protected onPointerMove(event: PointerEvent): void {
    if (this.pointerId !== event.pointerId) return;
    const raw = event.clientX - this.dragStartX;

    // The drag begins the moment the finger passes the threshold - and only then is the pointer
    // captured, which is what keeps the rest of a fast flick coming here after it leaves the
    // track. Below the threshold the finger has not left the element it pressed anyway.
    if (!this.dragging()) {
      if (Math.abs(raw) <= DRAG_THRESHOLD_PX) return;
      this.dragging.set(true);
      (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    }

    // dragElastic 0.08: past either end the track still moves, but barely.
    const { step, maxIndex } = this.track();
    const position = -this.index() * step + raw;
    const min = -maxIndex * step;
    if (position > 0) this.dragDelta.set(raw - position * 0.92);
    else if (position < min) this.dragDelta.set(raw - (position - min) * 0.92);
    else this.dragDelta.set(raw);
  }

  protected onPointerUp(event: PointerEvent): void {
    if (this.pointerId !== event.pointerId) return;
    const { step, maxIndex } = this.track();
    const delta = this.dragDelta();
    const elapsed = Math.max(1, event.timeStamp - this.dragStartTime);
    const wasDragging = this.dragging();

    this.pointerId = null;
    this.dragging.set(false);
    this.dragDelta.set(0);
    // A press that never passed the threshold was a click on something inside a card, not a
    // flick: leave the week where it is and let the click through.
    if (!wasDragging || step <= 0) return;

    // Flick distance plus a little momentum, snapped to whole cards.
    const velocity = (delta / elapsed) * 1000;
    const moved = -(delta + velocity * 0.15) / step;
    this.rawIndex.set(Math.max(0, Math.min(maxIndex, Math.round(this.index() + moved))));
  }
}

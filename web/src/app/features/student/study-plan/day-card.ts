import { Component, computed, input, output } from '@angular/core';
import { Clock, Coffee, ListChecks } from 'lucide';
import { Icon } from '@ui';
import type { StudyPlanTask } from '@core/study-plan';
import { countUp } from '../../../lib/count-up';
import { cn } from '../../../lib/utils';
import { matchChapters } from '../../../data/book-topics';
import { BookNudge } from '../book-recommendation';
import { TaskRow } from './task-row';
import { taskQuestionCount } from './task-utils';

/** Port of frontend/src/components/features/student/studyPlan/DayCard.tsx. */

const RING_SIZE = 40;
const RING_STROKE = 4;
const RING_RADIUS = (RING_SIZE - RING_STROKE) / 2;
const RING_CIRCUM = 2 * Math.PI * RING_RADIUS;

/** Same strokeDasharray/offset technique as the exam header's timer ring. */
@Component({
  selector: 'app-day-ring',
  template: `
    <div class="relative shrink-0" [style.width.px]="SIZE" [style.height.px]="SIZE">
      <svg [attr.width]="SIZE" [attr.height]="SIZE" class="-rotate-90">
        <circle
          [attr.cx]="SIZE / 2"
          [attr.cy]="SIZE / 2"
          [attr.r]="RADIUS"
          fill="none"
          [attr.stroke-width]="STROKE"
          class="stroke-muted"
        />
        <circle
          [attr.cx]="SIZE / 2"
          [attr.cy]="SIZE / 2"
          [attr.r]="RADIUS"
          fill="none"
          [attr.stroke-width]="STROKE"
          stroke-linecap="round"
          [class]="complete() ? 'stroke-green-500' : 'stroke-primary'"
          [attr.stroke-dasharray]="CIRCUM"
          [attr.stroke-dashoffset]="offset()"
          style="transition: stroke-dashoffset 600ms cubic-bezier(0.22, 1, 0.36, 1)"
        />
      </svg>
      <span [class]="labelClasses()">{{ done() }}/{{ total() }}</span>
    </div>
  `,
  host: { class: 'contents' },
})
export class DayRing {
  readonly done = input.required<number>();
  readonly total = input.required<number>();

  protected readonly SIZE = RING_SIZE;
  protected readonly STROKE = RING_STROKE;
  protected readonly RADIUS = RING_RADIUS;
  protected readonly CIRCUM = RING_CIRCUM;

  protected readonly complete = computed(() => this.total() > 0 && this.done() === this.total());
  protected readonly offset = computed(() => {
    const pct = this.total() > 0 ? this.done() / this.total() : 0;
    return RING_CIRCUM * (1 - pct);
  });
  protected readonly labelClasses = computed(() =>
    cn(
      'absolute inset-0 flex items-center justify-center text-[10px] font-bold tabular-nums',
      this.complete() ? 'text-green-600' : 'text-muted-foreground',
    ),
  );
}

@Component({
  selector: 'app-day-card',
  imports: [Icon, TaskRow, BookNudge, DayRing],
  template: `
    <article [class]="cardClasses()">
      <header class="flex items-start justify-between gap-2">
        <div class="min-w-0">
          <div class="flex items-center gap-1.5">
            <h3 class="text-base font-bold">{{ label() }}</h3>
            @if (isToday()) {
              <span
                class="tick-in motion-reduce:animate-none rounded-full bg-primary px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-primary-foreground"
              >
                Bugun
              </span>
            }
          </div>
          <p class="text-[11px] uppercase tracking-wider text-muted-foreground">
            Day {{ dayIndex() + 1 }}
          </p>
        </div>
        @if (tasks().length > 0) {
          <app-day-ring [done]="done()" [total]="tasks().length" />
        }
      </header>

      @if (tasks().length > 0) {
        <div class="mt-2 flex items-center gap-3 text-[11px] text-muted-foreground">
          <span class="flex items-center gap-1 tabular-nums">
            <svg [appIcon]="Clock" class="h-3 w-3"></svg>
            {{ shownMinutes() }} min
          </span>
          @if (questions() > 0) {
            <span class="flex items-center gap-1 tabular-nums">
              <svg [appIcon]="ListChecks" class="h-3 w-3"></svg>
              {{ questions() }} questions
            </span>
          }
        </div>
      }

      <div class="mt-3 flex-1 space-y-2">
        @if (tasks().length === 0) {
          <div
            class="flex h-24 flex-col items-center justify-center gap-1 rounded-lg border border-dashed text-muted-foreground"
          >
            <svg [appIcon]="Coffee" class="h-4 w-4"></svg>
            <span class="text-xs font-medium">Rest day</span>
          </div>
        } @else {
          @for (task of tasks(); track task.id) {
            <app-task-row [task]="task" (complete)="taskComplete.emit($event)" />
          }
        }
      </div>

      @if (chapter(); as ch) {
        <app-book-nudge [chapter]="ch" class="mt-3" />
      }
    </article>
  `,
  styles: `
    @keyframes tick-in {
      from {
        opacity: 0;
        transform: scale(0.6);
      }
      to {
        opacity: 1;
        transform: scale(1);
      }
    }
    .tick-in {
      animation: tick-in 260ms cubic-bezier(0.2, 1.4, 0.5, 1);
    }
  `,
  host: { class: 'contents' },
})
export class DayCard {
  readonly dayIndex = input.required<number>();
  readonly label = input.required<string>();
  readonly tasks = input.required<StudyPlanTask[]>();
  readonly isToday = input(false);
  readonly isPast = input(false);
  readonly taskComplete = output<number>();

  protected readonly Clock = Clock;
  protected readonly ListChecks = ListChecks;
  protected readonly Coffee = Coffee;

  protected readonly done = computed(() => this.tasks().filter((t) => t.is_completed).length);
  protected readonly minutes = computed(() =>
    this.tasks().reduce((sum, t) => sum + (t.estimated_minutes || 0), 0),
  );
  protected readonly questions = computed(() =>
    this.tasks().reduce((sum, t) => sum + taskQuestionCount(t), 0),
  );
  protected readonly shownMinutes = countUp(() => this.minutes());

  /**
   * One book strip per day, chosen from every task on the day at once, so a day that mixes
   * algebra and geometry still gets the chapter that fits it best rather than three
   * competing covers.
   */
  protected readonly chapter = computed(() => {
    const tasks = this.tasks();
    const text = tasks.map((t) => `${t.title} ${t.description ?? ''}`).join(' ');
    const domains = tasks.map((t) => t.domain).filter(Boolean);
    const topics = tasks.map((t) => t.topic).filter(Boolean) as string[];
    if (!text.trim() && domains.length === 0) return null;
    return (
      matchChapters({ domain: domains[0], topic: topics[0], skills: topics, text }, 1)[0] ?? null
    );
  });

  protected readonly cardClasses = computed(() =>
    cn(
      'flex h-full flex-col rounded-xl border bg-card p-4 transition-colors',
      this.isToday() && 'border-primary/60 shadow-[0_0_0_3px_hsl(var(--primary)/0.12)]',
      this.isPast() && !this.isToday() && 'opacity-70',
    ),
  );
}

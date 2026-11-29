import { Component, computed, input, output, signal } from '@angular/core';
import { CheckCircle2, Circle, Clock, ListChecks } from 'lucide';
import { DIALOG, Icon } from '@ui';
import type { StudyPlanTask } from '@core/study-plan';
import { cn } from '../../../lib/utils';
import { BookHintChip, BookNudge } from '../book-recommendation';
import { domainBadgeClass, domainLabel } from './domain-styles';
import { taskChapter, taskQuestionCount } from './task-utils';

/**
 * Port of frontend/src/components/features/student/studyPlan/TaskRow.tsx — one task in a
 * day card, and the dialog that opens when it is tapped.
 *
 * Deviation: framer-motion's `whileHover={{y:-2}}` and the tick's spring pop are CSS here —
 * a `hover:-translate-y-0.5` that a completed task does not get, and a short scale-in
 * keyframe. `useReducedMotion()` becomes Tailwind's `motion-reduce:` variant, which reads
 * the same media query.
 */
@Component({
  selector: 'app-task-row',
  imports: [Icon, ...DIALOG, BookHintChip, BookNudge],
  template: `
    <div [class]="rowClasses()" (click)="detailOpen.set(true)">
      <div class="flex items-start gap-2.5">
        <button
          type="button"
          class="mt-0.5 shrink-0 text-muted-foreground transition-colors hover:text-primary disabled:cursor-default"
          [disabled]="task().is_completed"
          [attr.aria-label]="task().is_completed ? 'Completed' : 'Mark complete'"
          (click)="markComplete($event)"
        >
          @if (task().is_completed) {
            <span class="block tick-in motion-reduce:animate-none">
              <svg [appIcon]="CheckCircle2" class="h-[18px] w-[18px] text-green-500"></svg>
            </span>
          } @else {
            <svg [appIcon]="Circle" class="h-[18px] w-[18px]"></svg>
          }
        </button>

        <div class="min-w-0 flex-1">
          <p [class]="titleClasses()">{{ task().title }}</p>
          @if (task().description) {
            <p class="mt-0.5 line-clamp-2 text-xs text-muted-foreground">
              {{ task().description }}
            </p>
          }

          <div class="mt-2 flex flex-wrap items-center gap-1.5">
            @if (task().domain) {
              <span [class]="badgeClasses()">{{ label() }}</span>
            }
            <span class="flex items-center gap-0.5 text-[10px] text-muted-foreground">
              <svg [appIcon]="Clock" class="h-3 w-3"></svg>
              {{ task().estimated_minutes }}m
            </span>
            @if (questionCount() > 0) {
              <span class="flex items-center gap-0.5 text-[10px] text-muted-foreground">
                <svg [appIcon]="ListChecks" class="h-3 w-3"></svg>
                {{ questionCount() }} questions
              </span>
            }
          </div>

          @if (chapter(); as ch) {
            <div class="mt-1.5">
              <app-book-hint-chip [chapter]="ch" />
            </div>
          }
        </div>
      </div>
    </div>

    <app-dialog [(open)]="detailOpen" class="sm:max-w-md">
      <div appDialogHeader>
        <h2 appDialogTitle class="pr-6 leading-snug">{{ task().title }}</h2>
      </div>
      <div class="space-y-3 pt-1">
        @if (task().description) {
          <p class="text-sm text-muted-foreground">{{ task().description }}</p>
        }
        <div class="flex flex-wrap items-center gap-3">
          @if (task().domain) {
            <span [class]="dialogBadgeClasses()">{{ label() }}</span>
          }
          <span class="flex items-center gap-1 text-xs text-muted-foreground">
            <svg [appIcon]="Clock" class="h-3.5 w-3.5"></svg>
            {{ task().estimated_minutes }} min
          </span>
          @if (questionCount() > 0) {
            <span class="text-xs text-muted-foreground">{{ questionCount() }} questions</span>
          }
        </div>
        @if (task().topic) {
          <p class="text-xs text-muted-foreground">
            Topic: <span class="font-medium text-foreground">{{ task().topic }}</span>
          </p>
        }
        @if (chapter(); as ch) {
          <app-book-nudge [chapter]="ch" variant="full" />
        }
        @if (!task().is_completed) {
          <button
            type="button"
            class="w-full rounded-md border border-primary/30 bg-primary/5 py-2 text-sm font-semibold text-primary transition-colors hover:bg-primary/10"
            (click)="completeFromDialog()"
          >
            Mark as complete
          </button>
        }
      </div>
    </app-dialog>
  `,
  styles: `
    @keyframes tick-in {
      from {
        transform: scale(0.2);
      }
      60% {
        transform: scale(1.15);
      }
      to {
        transform: scale(1);
      }
    }
    .tick-in {
      animation: tick-in 280ms cubic-bezier(0.2, 1.4, 0.5, 1);
    }
  `,
  host: { class: 'contents' },
})
export class TaskRow {
  readonly task = input.required<StudyPlanTask>();
  readonly complete = output<number>();

  protected readonly CheckCircle2 = CheckCircle2;
  protected readonly Circle = Circle;
  protected readonly Clock = Clock;
  protected readonly ListChecks = ListChecks;

  protected readonly detailOpen = signal(false);
  protected readonly questionCount = computed(() => taskQuestionCount(this.task()));
  protected readonly chapter = computed(() => taskChapter(this.task()));
  protected readonly label = computed(() => domainLabel(this.task().domain));

  protected readonly rowClasses = computed(() =>
    cn(
      'cursor-pointer rounded-lg border p-3 transition-all',
      this.task().is_completed
        ? 'border-muted bg-muted/40 opacity-60'
        : 'bg-card hover:-translate-y-0.5 hover:border-primary/30 hover:shadow-sm motion-reduce:transform-none',
    ),
  );
  protected readonly titleClasses = computed(() =>
    cn(
      'text-sm font-medium leading-snug',
      this.task().is_completed && 'text-muted-foreground line-through',
    ),
  );
  protected readonly badgeClasses = computed(() =>
    cn('rounded-full px-1.5 py-0.5 text-[10px] font-medium', domainBadgeClass(this.task().domain)),
  );
  protected readonly dialogBadgeClasses = computed(() =>
    cn('rounded-full px-2 py-0.5 text-xs font-medium', domainBadgeClass(this.task().domain)),
  );

  protected markComplete(event: Event): void {
    event.stopPropagation();
    if (!this.task().is_completed) this.complete.emit(this.task().id);
  }

  protected completeFromDialog(): void {
    this.complete.emit(this.task().id);
    this.detailOpen.set(false);
  }
}

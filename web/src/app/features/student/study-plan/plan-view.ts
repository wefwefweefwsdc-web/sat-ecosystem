import { DatePipe } from '@angular/common';
import { Component, computed, input, output } from '@angular/core';
import { CalendarDays, Sparkles, Target, Trash2 } from 'lucide';
import { Icon } from '@ui';
import type { StudyPlan, StudyPlanTask } from '@core/study-plan';
import { countUp } from '../../../lib/count-up';
import { cn } from '../../../lib/utils';
import { booksForDomains } from '../../../data/book-topics';
import { BookShelf } from '../book-recommendation';
import { domainBadgeClass, domainLabel } from './domain-styles';
import { WeekCarousel } from './week-carousel';

/**
 * The active plan: its header card, the week of day cards, and the shelf it points at.
 * Port of the PlanView inside frontend/src/pages/student/StudyPlanPage.tsx.
 */
@Component({
  selector: 'app-plan-view',
  imports: [DatePipe, Icon, WeekCarousel, BookShelf],
  template: `
    <div class="space-y-6">
      <div class="rise-in motion-reduce:animate-none space-y-3 rounded-xl border bg-card p-5">
        <div class="flex items-start justify-between gap-4">
          <div>
            <div class="mb-1 flex items-center gap-2">
              <svg [appIcon]="Sparkles" class="h-4 w-4 text-primary"></svg>
              <span class="text-xs font-semibold uppercase tracking-widest text-muted-foreground">
                AI Generated
              </span>
            </div>
            <h2 class="text-xl font-bold">{{ plan().title }}</h2>
            @if (plan().description) {
              <p class="mt-1 text-sm text-muted-foreground">{{ plan().description }}</p>
            }
          </div>
          <div class="shrink-0 text-right">
            <p class="text-2xl font-bold tabular-nums">
              {{ doneCount() }}/{{ plan().total_tasks }}
            </p>
            <p class="text-xs text-muted-foreground">tasks done</p>
          </div>
        </div>

        <div>
          <div class="mb-1 flex justify-between text-xs text-muted-foreground">
            <span>Progress</span>
            <span class="tabular-nums">{{ progressLabel() }}%</span>
          </div>
          <div class="h-2 overflow-hidden rounded-full bg-muted">
            <div
              class="h-full rounded-full bg-primary motion-reduce:transition-none"
              style="transition: width 700ms cubic-bezier(0.22, 1, 0.36, 1)"
              [style.width.%]="progress()"
            ></div>
          </div>
        </div>

        <div class="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
          @if (plan().target_date) {
            <span class="flex items-center gap-1">
              <svg [appIcon]="CalendarDays" class="h-3.5 w-3.5"></svg>
              {{ plan().target_date | date: 'MMM d, y' }}
            </span>
          }
          @if (plan().target_score) {
            <span class="flex items-center gap-1">
              <svg [appIcon]="Target" class="h-3.5 w-3.5"></svg>
              Target {{ plan().target_score }}
            </span>
          }
          @if (focusBadges().length > 0) {
            <div class="flex flex-wrap gap-1">
              @for (badge of focusBadges(); track badge.domain) {
                <span [class]="badge.classes">{{ badge.label }}</span>
              }
            </div>
          }
        </div>
      </div>

      <app-week-carousel [tasks]="tasks()" (taskComplete)="taskComplete.emit($event)" />

      <app-book-shelf [books]="shelf()" />

      <div class="flex justify-end">
        <button
          type="button"
          class="flex items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-destructive"
          (click)="deletePlan.emit()"
        >
          <svg [appIcon]="Trash2" class="h-3 w-3"></svg>
          Delete plan and start over
        </button>
      </div>
    </div>
  `,
  styles: `
    @keyframes rise-in {
      from {
        opacity: 0;
        transform: translateY(12px);
      }
      to {
        opacity: 1;
        transform: none;
      }
    }
    .rise-in {
      animation: rise-in 380ms cubic-bezier(0.2, 1, 0.3, 1);
    }
  `,
  host: { class: 'contents' },
})
export class PlanView {
  readonly plan = input.required<StudyPlan>();
  readonly tasks = input.required<StudyPlanTask[]>();
  readonly deletePlan = output<void>();
  readonly taskComplete = output<number>();

  protected readonly Sparkles = Sparkles;
  protected readonly CalendarDays = CalendarDays;
  protected readonly Target = Target;
  protected readonly Trash2 = Trash2;

  protected readonly progress = computed(() => {
    const plan = this.plan();
    return plan.total_tasks > 0 ? (plan.completed_tasks / plan.total_tasks) * 100 : 0;
  });
  protected readonly progressLabel = computed(() => Math.round(this.progress()));
  protected readonly doneCount = countUp(() => this.plan().completed_tasks);

  protected readonly focusBadges = computed(() =>
    (this.plan().focus_domains ?? []).map((domain) => ({
      domain,
      label: domainLabel(domain),
      classes: cn('rounded-full px-1.5 py-0.5 text-[10px] font-medium', domainBadgeClass(domain)),
    })),
  );

  /**
   * The shelf is built from the same weak domains the plan was generated from, falling back
   * to the domains the tasks actually cover when the plan record carries none.
   */
  protected readonly shelf = computed(() => {
    const focus = this.plan().focus_domains;
    const domains =
      focus && focus.length > 0
        ? focus
        : Array.from(
            new Set(
              this.tasks()
                .map((t) => t.domain)
                .filter(Boolean),
            ),
          );
    return booksForDomains(domains, 3);
  });
}

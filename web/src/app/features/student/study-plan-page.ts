import { Component, DestroyRef, computed, inject, isDevMode, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { BookOpen, Sparkles } from 'lucide';
import {
  ALERT_DIALOG,
  Button,
  CARD,
  Icon,
  Input,
  Label,
  Select,
  ToastService,
} from '@ui';
import { apiErrorMessage } from '@core/api/api-error';
import { StudyPlanService, type PlanWithTasks } from '@core/study-plan';
import { satDateOptions, satDatesExhaustedAt, upcomingSatDates } from '@lib/sat-dates';
import { GeneratingOverlay } from './study-plan/generating-overlay';
import { PlanView } from './study-plan/plan-view';

/** Port of frontend/src/pages/student/StudyPlanPage.tsx. */

@Component({
  selector: 'app-study-plan-page',
  imports: [
    ...ALERT_DIALOG,
    ...CARD,
    Button,
    Icon,
    Input,
    Label,
    Select,
    GeneratingOverlay,
    PlanView,
  ],
  template: `
    @if (plansLoading()) {
      <div class="mx-auto max-w-6xl px-4 py-8">
        <div class="mb-4 h-8 w-48 animate-pulse rounded bg-muted"></div>
        <div class="h-40 animate-pulse rounded-xl bg-muted"></div>
      </div>
    } @else {
      <div class="mx-auto max-w-6xl space-y-8 px-4 py-8">
        <div>
          <h1 class="flex items-center gap-2 text-2xl font-bold">
            <svg [appIcon]="Sparkles" class="h-6 w-6 text-primary"></svg>
            AI Study Plan
          </h1>
          <p class="mt-1 text-sm text-muted-foreground">
            Select your exam date. The AI analyzes your weak areas and builds a 7-day plan.
          </p>
        </div>

        <!-- How it works -->
        <div class="space-y-3 rounded-xl border bg-muted/40 px-5 py-4">
          <p class="text-sm font-semibold text-foreground">How the plan is built</p>
          <div
            class="grid grid-cols-1 gap-3 text-sm text-muted-foreground sm:grid-cols-2 lg:grid-cols-4"
          >
            <div class="flex gap-2.5">
              <span
                class="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-bold text-primary"
              >
                1
              </span>
              <div>
                <p class="font-medium text-foreground">Your test history</p>
                <p>
                  We look at every answer you have submitted to find which domains and skills you
                  miss most often.
                </p>
              </div>
            </div>
            <div class="flex gap-2.5">
              <span
                class="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-bold text-primary"
              >
                2
              </span>
              <div>
                <p class="font-medium text-foreground">Time until your exam</p>
                <p>
                  The number of days left sets the intensity: more days means a lighter pace, fewer
                  days means a heavier load.
                </p>
              </div>
            </div>
            <div class="flex gap-2.5">
              <span
                class="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-bold text-primary"
              >
                3
              </span>
              <div>
                <p class="font-medium text-foreground">AI scheduling</p>
                <p>
                  An AI coach takes your weak areas and the intensity level and writes a focused
                  7-day plan with daily tasks and question counts.
                </p>
              </div>
            </div>
            <div class="flex gap-2.5">
              <span
                class="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary"
              >
                <svg [appIcon]="BookOpen" class="h-3 w-3"></svg>
              </span>
              <div>
                <p class="font-medium text-foreground">The matching chapter</p>
                <p>
                  Every task is matched to the chapter of our printed books that teaches that exact
                  topic, so you can read it up before you drill it.
                </p>
              </div>
            </div>
          </div>
        </div>

        @if (isGenerating()) {
          <app-generating-overlay />
        } @else if (activePlan(); as active) {
          <app-plan-view
            [plan]="active.plan"
            [tasks]="active.tasks"
            (deletePlan)="confirmDelete.set(true)"
            (taskComplete)="completeTask($event)"
          />
        } @else {
          <div appCard class="max-w-md">
            <div appCardHeader>
              <h2 appCardTitle class="text-base">Create your plan</h2>
            </div>
            <div appCardContent class="space-y-4">
              <div class="space-y-1.5">
                <label appLabel>SAT Exam Date</label>
                <app-select
                  [options]="dateOptions"
                  placeholder="Choose a date"
                  [(value)]="dateSelection"
                />
              </div>

              @if (dateSelection() === 'custom') {
                <div class="space-y-1.5">
                  <label appLabel>Custom date</label>
                  <input
                    appInput
                    type="date"
                    [min]="today"
                    [value]="customDate()"
                    (input)="customDate.set(inputValue($event))"
                  />
                </div>
              }

              <div class="space-y-1.5">
                <label appLabel>Target score (optional)</label>
                <input
                  appInput
                  type="number"
                  placeholder="e.g. 1400"
                  min="400"
                  max="1600"
                  step="10"
                  [value]="targetScore()"
                  (input)="targetScore.set(inputValue($event))"
                />
              </div>

              <button
                appButton
                class="w-full"
                [disabled]="!examDate() || isGenerating()"
                (click)="generate()"
              >
                <svg [appIcon]="Sparkles" class="mr-2 h-4 w-4"></svg>
                Generate Plan
              </button>
            </div>
          </div>
        }

        @if (activePlan() && !isGenerating()) {
          <div appCard class="max-w-md">
            <div appCardHeader>
              <h2 appCardTitle class="text-sm font-normal text-muted-foreground">Regenerate</h2>
            </div>
            <div appCardContent class="space-y-4">
              <div class="space-y-1.5">
                <label appLabel>New exam date</label>
                <app-select
                  [options]="dateOptions"
                  placeholder="Choose a date"
                  [(value)]="dateSelection"
                />
              </div>
              @if (dateSelection() === 'custom') {
                <input
                  appInput
                  type="date"
                  [min]="today"
                  [value]="customDate()"
                  (input)="customDate.set(inputValue($event))"
                />
              }
              <div class="space-y-1.5">
                <label appLabel>Target score (optional)</label>
                <input
                  appInput
                  type="number"
                  placeholder="e.g. 1400"
                  min="400"
                  max="1600"
                  step="10"
                  [value]="targetScore()"
                  (input)="targetScore.set(inputValue($event))"
                />
              </div>
              <button
                appButton
                variant="outline"
                class="w-full"
                [disabled]="!examDate()"
                (click)="generate()"
              >
                <svg [appIcon]="Sparkles" class="mr-2 h-4 w-4"></svg>
                Regenerate Plan
              </button>
            </div>
          </div>
        }

        <app-alert-dialog [(open)]="confirmDelete">
          <div appAlertDialogHeader>
            <h2 appAlertDialogTitle>Delete this plan?</h2>
            <p appAlertDialogDescription>
              This will permanently delete your current study plan. You can generate a new one
              anytime.
            </p>
          </div>
          <div appAlertDialogFooter>
            <button appAlertDialogCancel (click)="confirmDelete.set(false)">Cancel</button>
            <button
              appAlertDialogAction
              class="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              [disabled]="deletePending()"
              (click)="deletePlan()"
            >
              {{ deletePending() ? 'Deleting...' : 'Delete' }}
            </button>
          </div>
        </app-alert-dialog>
      </div>
    }
  `,
  host: { class: 'contents' },
})
export class StudyPlanPage {
  private readonly studyPlans = inject(StudyPlanService);
  private readonly toast = inject(ToastService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly Sparkles = Sparkles;
  protected readonly BookOpen = BookOpen;
  /** Future administrations only - see web/src/app/lib/sat-dates.ts. */
  protected readonly dateOptions = satDateOptions();
  /** A custom date may not be in the past. */
  protected readonly today = new Date().toISOString().split('T')[0];

  protected readonly plansLoading = signal(true);
  protected readonly activePlan = signal<PlanWithTasks | null>(null);
  protected readonly dateSelection = signal<string | null>('');
  protected readonly customDate = signal('');
  protected readonly targetScore = signal('');
  protected readonly isGenerating = signal(false);
  protected readonly confirmDelete = signal(false);
  protected readonly deletePending = signal(false);

  protected readonly examDate = computed(() => {
    const selected = this.dateSelection();
    return selected === 'custom' ? this.customDate() : (selected ?? '');
  });

  constructor() {
    this.loadPlans();
    // The list in sat-dates.ts is hand-maintained, and the last time it ran out nobody noticed
    // until a student was offered a dropdown of exams that had already happened.
    if (isDevMode() && upcomingSatDates().length < 3) {
      console.warn(
        '[sat-dates] Fewer than 3 future SAT dates remain (last known: ' +
          satDatesExhaustedAt +
          '). Update web/src/app/lib/sat-dates.ts.',
      );
    }
  }

  protected inputValue(event: Event): string {
    return (event.target as HTMLInputElement).value;
  }

  protected generate(): void {
    const examDate = this.examDate();
    if (!examDate) {
      this.toast.toast({ title: 'Select an exam date', variant: 'destructive' });
      return;
    }
    const score = this.targetScore().trim();
    this.isGenerating.set(true);
    this.studyPlans
      .generate(examDate, score ? Number(score) : undefined)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (data) => {
          this.isGenerating.set(false);
          this.activePlan.set(data);
          this.loadPlans();
          this.toast.toast({ title: 'Plan ready!' });
        },
        error: (err) => {
          this.isGenerating.set(false);
          this.toast.toast({
            title: 'Failed to generate plan',
            description: apiErrorMessage(err, 'Please try again.'),
            variant: 'destructive',
          });
        },
      });
  }

  protected completeTask(taskId: number): void {
    const current = this.activePlan();
    if (!current) return;
    // Paint the tick immediately; the reload below is the source of truth.
    this.activePlan.set({
      plan: { ...current.plan, completed_tasks: current.plan.completed_tasks + 1 },
      tasks: current.tasks.map((t) => (t.id === taskId ? { ...t, is_completed: true } : t)),
    });
    this.studyPlans
      .completeTask(current.plan.id, taskId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => this.loadPlans(),
        // React's mutation has no error handler either: the optimistic tick stays put and
        // the next reload corrects it.
        error: () => {},
      });
  }

  protected deletePlan(): void {
    const current = this.activePlan();
    if (!current) return;
    this.deletePending.set(true);
    this.studyPlans
      .deletePlan(current.plan.id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.deletePending.set(false);
          this.activePlan.set(null);
          this.confirmDelete.set(false);
          this.loadPlans();
          this.toast.toast({ title: 'Plan deleted' });
        },
        error: () => this.deletePending.set(false),
      });
  }

  /**
   * The list only carries summaries, so the active plan is fetched again by id to get its
   * tasks. A student with no active plan keeps whatever is on screen — deleting is the only
   * thing that clears it.
   */
  private loadPlans(): void {
    this.studyPlans
      .getPlans()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (res) => {
          this.plansLoading.set(false);
          const active = res.plans.find((p) => p.is_active);
          if (active) this.loadPlan(active.id);
        },
        error: () => this.plansLoading.set(false),
      });
  }

  private loadPlan(id: number): void {
    this.studyPlans
      .getPlan(id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (data) => this.activePlan.set(data),
        error: () => {},
      });
  }
}

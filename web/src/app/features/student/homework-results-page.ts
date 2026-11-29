import { Component, DestroyRef, computed, effect, inject, input, signal } from '@angular/core';
import { Router } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { CheckCircle2, ChevronLeft, MinusCircle, RotateCcw, Timer, XCircle } from 'lucide';
import { Badge, Button, Icon, ToastService } from '@ui';
import { CourseService, type HomeworkAttemptResult } from '@core/courses';
import { cn } from '../../lib/utils';

/**
 * Port of frontend/src/pages/student/HomeworkResultsPage.tsx.
 *
 * The just-finished score arrives in the navigation state, as it did in React; the past
 * attempts are fetched. React's RingChart and AttemptCard components are inlined here —
 * both were pure markup with no state of their own.
 */

/** RingChart's geometry: r = 70 on a 180×180 box. */
const RING_RADIUS = 70;
const RING_CENTRE = 90;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

interface HomeworkScoreState {
  score_correct?: number;
  score_total?: number;
  percentage?: number;
}

@Component({
  selector: 'app-homework-results-page',
  imports: [Badge, Button, Icon],
  template: `
    <div class="mx-auto max-w-2xl space-y-6">
      <div class="flex items-center justify-between">
        <button appButton variant="ghost" size="sm" (click)="backToCourse()">
          <svg [appIcon]="ChevronLeft" class="mr-1 h-4 w-4"></svg>
          Back to course
        </button>
        <button appButton variant="outline" size="sm" (click)="retake()" [disabled]="retaking()">
          <svg [appIcon]="RotateCcw" class="mr-1 h-4 w-4"></svg>
          {{ retaking() ? 'Starting…' : 'Retake Homework' }}
        </button>
      </div>

      <!-- Score card -->
      <div class="space-y-3 rounded-2xl border bg-card p-8 text-center">
        <p class="text-sm text-muted-foreground">Homework Score</p>
        <p [class]="scoreClasses()">{{ round(percentage) }}%</p>
        <p class="text-xl font-semibold">{{ scoreCorrect }} / {{ scoreTotal }} correct</p>
        <span appBadge [variant]="percentage >= 70 ? 'default' : 'secondary'">
          {{
            percentage >= 70
              ? 'Great job!'
              : percentage >= 50
                ? 'Keep practicing'
                : 'Needs improvement'
          }}
        </span>
      </div>

      <!-- Past attempts -->
      @if (attempts().length > 0) {
        <div class="space-y-4">
          <h2 class="text-lg font-bold">Past attempts</h2>
          <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
            @for (attempt of attempts(); track attempt.attempt_id) {
              @let color = attempt.passed ? '#16a34a' : '#dc2626';
              @let pct = round(attempt.percentage);
              @let time = formatTime(attempt.time_spent_seconds);
              <div [class]="cardClasses(attempt.passed)">
                <div class="flex items-center gap-2">
                  <span
                    appBadge
                    [class]="
                      attempt.passed
                        ? 'bg-green-600 hover:bg-green-600'
                        : 'bg-red-500 hover:bg-red-500'
                    "
                  >
                    {{ attempt.passed ? 'Pass' : 'Fail' }}
                  </span>
                  <span class="text-sm font-medium text-muted-foreground"
                    >Attempt #{{ attempt.attempt_id }}</span
                  >
                </div>

                <button appButton variant="outline" size="sm" (click)="review(attempt.attempt_id)">
                  Review Results
                </button>

                <div class="relative flex justify-center">
                  <div class="relative">
                    <svg width="180" height="180" viewBox="0 0 180 180">
                      <circle
                        [attr.cx]="ringCentre"
                        [attr.cy]="ringCentre"
                        [attr.r]="ringRadius"
                        fill="none"
                        stroke="#e5e7eb"
                        stroke-width="14"
                      />
                      <circle
                        [attr.cx]="ringCentre"
                        [attr.cy]="ringCentre"
                        [attr.r]="ringRadius"
                        fill="none"
                        [attr.stroke]="color"
                        stroke-width="14"
                        [attr.stroke-dasharray]="ringCircumference"
                        [attr.stroke-dashoffset]="ringOffset(pct)"
                        stroke-linecap="round"
                        [attr.transform]="ringTransform"
                      />
                    </svg>
                    <div class="absolute inset-0 flex flex-col items-center justify-center">
                      <span class="text-2xl font-black" [style.color]="color">
                        {{ attempt.score_correct }} / {{ attempt.score_total }}
                      </span>
                      <span class="text-xs text-muted-foreground">{{ pct }}% score</span>
                      @if (time) {
                        <div class="mt-1 flex items-center gap-1 text-xs text-amber-600">
                          <svg [appIcon]="Timer" class="h-3 w-3"></svg>
                          {{ time }}
                        </div>
                      }
                    </div>
                  </div>
                </div>

                <div class="space-y-2">
                  <div class="flex items-center gap-2 text-sm">
                    <span
                      class="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-full bg-green-600"
                    >
                      <svg [appIcon]="CheckCircle2" class="h-4 w-4 text-white"></svg>
                    </span>
                    <span class="font-medium text-green-700">
                      {{ attempt.score_correct }} Correct
                    </span>
                    <span
                      class="ml-2 flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-full bg-red-500"
                    >
                      <svg [appIcon]="XCircle" class="h-4 w-4 text-white"></svg>
                    </span>
                    <span class="font-medium text-red-600">{{ attempt.score_wrong }} Wrong</span>
                  </div>
                  <div class="flex items-center gap-2 text-sm">
                    <span
                      class="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-full bg-gray-400"
                    >
                      <svg [appIcon]="MinusCircle" class="h-4 w-4 text-white"></svg>
                    </span>
                    <span class="font-medium text-gray-500">
                      {{ attempt.score_unanswered }} Unanswered
                    </span>
                  </div>
                </div>
              </div>
            }
          </div>
        </div>
      }
    </div>
  `,
  host: { class: 'contents' },
})
export class HomeworkResultsPage {
  readonly courseId = input.required<string>();
  readonly topicId = input.required<string>();
  readonly attemptId = input.required<string>();

  private readonly api = inject(CourseService);
  private readonly router = inject(Router);
  private readonly toasts = inject(ToastService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly ChevronLeft = ChevronLeft;
  protected readonly RotateCcw = RotateCcw;
  protected readonly Timer = Timer;
  protected readonly CheckCircle2 = CheckCircle2;
  protected readonly XCircle = XCircle;
  protected readonly MinusCircle = MinusCircle;

  protected readonly ringRadius = RING_RADIUS;
  protected readonly ringCentre = RING_CENTRE;
  protected readonly ringCircumference = RING_CIRCUMFERENCE;
  protected readonly ringTransform = `rotate(-90 ${RING_CENTRE} ${RING_CENTRE})`;

  /** The submit handed the score over in the navigation state; zeroes if it is missing. */
  private readonly navState = (history.state ?? {}) as HomeworkScoreState;
  protected readonly scoreCorrect = this.navState.score_correct ?? 0;
  protected readonly scoreTotal = this.navState.score_total ?? 0;
  protected readonly percentage = this.navState.percentage ?? 0;

  protected readonly attempts = signal<HomeworkAttemptResult[]>([]);
  protected readonly retaking = signal(false);

  protected readonly scoreClasses = computed(() =>
    cn(
      'text-6xl font-black',
      this.percentage >= 70
        ? 'text-green-600'
        : this.percentage >= 50
          ? 'text-yellow-600'
          : 'text-red-600',
    ),
  );

  constructor() {
    effect(() => {
      const courseId = Number(this.courseId());
      const topicId = Number(this.topicId());
      this.api
        .getHomeworkAttempts(courseId, topicId)
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe({
          next: (items) => this.attempts.set(items),
          error: () => this.attempts.set([]),
        });
    });
  }

  protected round(value: number): number {
    return Math.round(value);
  }

  protected formatTime(seconds: number | null): string | null {
    if (seconds == null) return null;
    return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  }

  protected ringOffset(pct: number): number {
    return RING_CIRCUMFERENCE * (1 - Math.min(pct, 100) / 100);
  }

  protected cardClasses(passed: boolean): string {
    return cn(
      'rounded-xl border p-5 space-y-4',
      passed ? 'border-green-200 bg-green-50/30' : 'border-red-200 bg-red-50/30',
    );
  }

  protected backToCourse(): void {
    void this.router.navigate(['/courses', this.courseId()]);
  }

  protected review(attemptId: number): void {
    void this.router.navigate([
      '/courses',
      this.courseId(),
      'topics',
      this.topicId(),
      'homework',
      attemptId,
      'review',
    ]);
  }

  protected retake(): void {
    if (this.retaking()) return;
    this.retaking.set(true);
    this.api
      .startHomework(Number(this.courseId()), Number(this.topicId()))
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (data) => {
          void this.router.navigate(
            ['/courses', this.courseId(), 'topics', this.topicId(), 'homework'],
            { state: { attemptId: data.attempt_id, questionIds: data.question_ids } },
          );
        },
        error: () => {
          this.retaking.set(false);
          this.toasts.toast({ title: 'Failed to start retake', variant: 'destructive' });
        },
      });
  }
}

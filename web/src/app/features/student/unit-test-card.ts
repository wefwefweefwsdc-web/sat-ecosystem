import { Component, DestroyRef, computed, inject, input, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { BookOpen, CheckCircle2, ClipboardCheck, Clock, Lock, Play, RotateCcw } from 'lucide';
import { Button, Icon, ToastService } from '@ui';
import { apiErrorMessage } from '@core/api/api-error';
import type { StudentUnitTest } from '@core/courses';
import { ExamService } from '@core/exam';

/**
 * A course unit test on the course page, after the topic of the lesson it follows. It reads as a
 * checkpoint in the roadmap, not as one more topic: a divider with a "Unit test n" pill across
 * the list, then a navy-bordered card. Start opens the real exam UI: one module, the timer, the
 * navigator, the review screen. The server decides the format
 * (api/src/modules/courses/unitTests.ts), so this only starts it, resumes it, or says why it is
 * shut.
 */
@Component({
  selector: 'app-unit-test-card',
  imports: [RouterLink, Button, Icon],
  template: `
    @let t = test();
    @let done = !!t.best && t.is_accessible;
    <!-- The checkpoint divider: it cuts across the topic list so the test reads as its own step. -->
    <div class="mb-2 flex items-center gap-3" aria-hidden="true">
      <span
        [class]="
          'h-0.5 flex-1 rounded-full bg-gradient-to-r from-transparent ' +
          (!t.is_accessible ? 'to-muted-foreground/30' : done ? 'to-emerald-500/60' : 'to-primary/50')
        "
      ></span>
      <span
        [class]="
          'inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[11px] font-bold uppercase tracking-wider shadow-sm ' +
          (!t.is_accessible
            ? 'bg-muted text-muted-foreground'
            : done
              ? 'bg-emerald-600 text-white'
              : 'bg-primary text-primary-foreground')
        "
      >
        <svg [appIcon]="!t.is_accessible ? Lock : done ? CheckCircle2 : ClipboardCheck" class="h-3.5 w-3.5"></svg>
        Unit test{{ number() ? ' ' + number() : '' }}
      </span>
      <span
        [class]="
          'h-0.5 flex-1 rounded-full bg-gradient-to-l from-transparent ' +
          (!t.is_accessible ? 'to-muted-foreground/30' : done ? 'to-emerald-500/60' : 'to-primary/50')
        "
      ></span>
    </div>

    <div
      [class]="
        'rounded-2xl border-2 p-4 shadow-sm transition-shadow hover:shadow-md sm:p-5 ' +
        (!t.is_accessible
          ? 'border-dashed border-muted-foreground/30 bg-muted/40'
          : done
            ? 'border-emerald-400/70 bg-emerald-50 dark:border-emerald-600/60 dark:bg-emerald-950/30'
            : 'border-primary/40 bg-primary/5')
      "
    >
      <div class="flex flex-col gap-4 sm:flex-row sm:items-center">
        <div class="flex min-w-0 flex-1 items-start gap-3">
          <span
            [class]="
              'flex h-11 w-11 shrink-0 items-center justify-center rounded-xl shadow-sm ' +
              (!t.is_accessible
                ? 'bg-muted text-muted-foreground'
                : done
                  ? 'bg-emerald-600 text-white'
                  : 'bg-primary text-primary-foreground')
            "
          >
            <svg [appIcon]="t.is_accessible ? ClipboardCheck : Lock" class="h-5 w-5"></svg>
          </span>
          <div class="min-w-0">
            <p
              [class]="
                'text-[11px] font-semibold uppercase tracking-wider ' +
                (!t.is_accessible ? 'text-muted-foreground' : done ? 'text-emerald-700 dark:text-emerald-400' : 'text-primary')
              "
            >
              Checkpoint · covers up to "{{ t.after_lesson_title }}"
            </p>
            <p class="mt-0.5 font-semibold leading-tight">{{ t.title }}</p>
            <div class="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
              @if (t.time_limit_minutes) {
                <span class="flex items-center gap-1">
                  <svg [appIcon]="Clock" class="h-3.5 w-3.5"></svg>
                  {{ t.time_limit_minutes }} min
                </span>
              }
              <span class="flex items-center gap-1">
                <svg [appIcon]="BookOpen" class="h-3.5 w-3.5"></svg>
                {{ t.question_count }} questions
              </span>
              @if (section()) {
                <span>{{ section() }}</span>
              }
            </div>
            @if (!t.is_accessible && t.locked_reason) {
              <p class="mt-1.5 text-xs font-medium text-muted-foreground">{{ t.locked_reason }}</p>
            } @else if (t.best) {
              <p class="mt-1.5 flex items-center gap-1.5 text-sm font-semibold text-emerald-600 dark:text-emerald-400">
                <svg [appIcon]="CheckCircle2" class="h-4 w-4 shrink-0"></svg>
                Best: {{ t.best.pct }}% · {{ t.best.correct }}/{{ t.best.total }}
                <a
                  [routerLink]="['/results', t.best.attempt_id]"
                  class="ml-1 text-xs font-medium text-primary hover:underline"
                >
                  See results
                </a>
              </p>
            } @else {
              <p class="mt-1.5 text-xs text-muted-foreground">Timed, like the real exam: one sitting, your score at the end.</p>
            }
          </div>
        </div>

        <button
          appButton
          [class]="'w-full shrink-0 sm:mt-6 sm:w-auto' + (t.is_accessible ? ' btn-premium' : '')"
          [variant]="t.is_accessible ? 'default' : 'outline'"
          [disabled]="!t.is_accessible || starting()"
          (click)="start()"
        >
          {{ label() }}
          @if (t.is_accessible && !starting()) {
            <svg [appIcon]="t.best && !t.in_progress_attempt_id ? RotateCcw : Play" class="ml-2 h-4 w-4"></svg>
          }
        </button>
      </div>
    </div>
  `,
  host: { class: 'block animate-fade-in py-2' },
})
export class UnitTestCard {
  readonly test = input.required<StudentUnitTest>();
  /** Its place among the course's unit tests (1-based), for the divider's "Unit test n". */
  readonly number = input<number | null>(null);

  private readonly exams = inject(ExamService);
  private readonly router = inject(Router);
  private readonly toasts = inject(ToastService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly BookOpen = BookOpen;
  protected readonly CheckCircle2 = CheckCircle2;
  protected readonly ClipboardCheck = ClipboardCheck;
  protected readonly Clock = Clock;
  protected readonly Lock = Lock;
  protected readonly Play = Play;
  protected readonly RotateCcw = RotateCcw;

  protected readonly starting = signal(false);

  protected readonly section = computed(() => {
    const s = this.test().section;
    return s === 'math' ? 'Math' : s === 'reading_writing' ? 'Reading and Writing' : null;
  });

  protected readonly label = computed(() => {
    const t = this.test();
    if (!t.is_accessible) return 'Locked';
    if (this.starting()) return 'Opening…';
    if (t.in_progress_attempt_id) return 'Continue';
    return t.best ? 'Retake' : 'Start test';
  });

  protected start(): void {
    const t = this.test();
    if (!t.is_accessible || this.starting()) return;
    // An unfinished sitting resumes where it stopped; the exam page restores it.
    if (t.in_progress_attempt_id) {
      void this.enterExam(t.in_progress_attempt_id);
      return;
    }
    this.starting.set(true);
    this.exams
      .startAttempt(t.id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (attempt) => void this.enterExam(attempt.id),
        error: (err) => {
          this.starting.set(false);
          this.toasts.toast({
            variant: 'destructive',
            title: 'The unit test did not start',
            description: apiErrorMessage(err, 'Something went wrong'),
          });
        },
      });
  }

  /** Awaited, like the mock page's: a navigation that does not land has to say so. */
  private async enterExam(attemptId: number): Promise<void> {
    const url = this.router.serializeUrl(this.router.createUrlTree(['/exam', attemptId]));
    let landed = false;
    try {
      landed = (await this.router.navigateByUrl(url)) && this.router.url === url;
    } catch {
      landed = false;
    }
    this.starting.set(false);
    if (!landed) {
      this.toasts.toast({
        variant: 'destructive',
        title: 'The exam did not open',
        description: 'Reload the page and press Continue on the unit test.',
      });
    }
  }
}

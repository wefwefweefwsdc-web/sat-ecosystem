import { Component, DestroyRef, computed, effect, inject, input, signal } from '@angular/core';
import { Router } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  Calculator as CalculatorIcon,
  CheckCircle,
  ChevronLeft,
  ChevronRight,
  Clock,
  Flag,
} from 'lucide';
import { Button, Icon, RichContent, SafeImage, ToastService } from '@ui';
import { CourseService, type HomeworkQuestion, type QuestionOption } from '@core/courses';
import { BugReport } from '@core/support';
import { Calculator } from '../exam/calculator';
import { cn, getFullImageUrl } from '../../lib/utils';
import { optionImageStyle } from '@lib/option-image';

/**
 * Port of frontend/src/pages/student/HomeworkPage.tsx.
 *
 * React Router handed the attempt over in `location.state`; Angular's router writes the
 * same object into `history.state`, so that is where the attempt id and the question ids
 * are read from — including after a refresh, exactly as in React.
 */

const OPTION_LABELS = ['A', 'B', 'C', 'D', 'E'];

/** Answers are keyed by question id; a cleared grid-in is stored as null, as in React. */
type AnswerMap = Record<number, string | null>;

interface HomeworkNavState {
  attemptId?: number;
  questionIds?: number[];
}

/** The same 32-bit linear congruential generator React seeded the shuffle with. */
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s;
  };
}

function formatTime(s: number): string {
  const minutes = Math.floor(s / 60)
    .toString()
    .padStart(2, '0');
  const seconds = (s % 60).toString().padStart(2, '0');
  return `${minutes}:${seconds}`;
}

@Component({
  selector: 'app-homework-page',
  imports: [Button, Icon, RichContent, SafeImage, Calculator],
  template: `
    @if (attemptId === null || questionIds === null) {
      <div class="mt-16 text-center">
        <p class="text-muted-foreground">No active homework session.</p>
        <button appButton class="mt-4" (click)="backToCourse()">Back to course</button>
      </div>
    } @else if (isLoading() || questions() === null) {
      <div class="flex min-h-[300px] items-center justify-center">
        <div class="h-8 w-8 animate-spin rounded-full border-b-2 border-primary"></div>
      </div>
    } @else {
      <div class="mx-auto max-w-3xl space-y-6">
        <!-- Timer + Calculator row -->
        <div class="flex items-center justify-between gap-2">
          <button
            appButton
            variant="outline"
            size="sm"
            class="shrink-0"
            (click)="calcOpen.set(!calcOpen())"
          >
            <svg [appIcon]="CalculatorIcon" class="h-4 w-4 sm:mr-1.5"></svg>
            <span class="hidden sm:inline">Calculator</span>
          </button>
          <div [class]="timerClasses()">
            <svg [appIcon]="Clock" class="h-4 w-4 sm:h-6 sm:w-6"></svg>
            {{ timeLabel() }}
            <span class="ml-1 hidden text-sm font-normal text-muted-foreground sm:inline"
              >remaining</span
            >
          </div>
          <!-- Domla is bug reports only during homework: no AI help with the answers. -->
          <button
            appButton
            variant="outline"
            size="sm"
            class="shrink-0"
            aria-label="Report a bug"
            title="Report a bug (not for help with answers)"
            (click)="bugReport.open()"
          >
            <svg [appIcon]="Flag" class="h-4 w-4 sm:mr-1.5"></svg>
            <span class="hidden sm:inline">Report a bug</span>
          </button>
        </div>
        <app-calculator [(open)]="calcOpen" />

        <!-- Progress -->
        <div>
          <div class="mb-1 flex justify-between text-xs text-muted-foreground">
            <span>Question {{ current() + 1 }} of {{ totalQ() }}</span>
            <span>{{ answeredCount() }} answered</span>
          </div>
          <div class="h-2 overflow-hidden rounded-full bg-muted">
            <div class="h-full bg-primary transition-all" [style.width.%]="progress()"></div>
          </div>
        </div>

        <!-- Question card. The single-item @for is React's key={q.id}: a new question
             replaces the node, so the fade-in plays again. -->
        @for (q of currentAsList(); track q.id) {
          <div class="animate-fade-in space-y-4 rounded-xl border bg-card p-6">
            @if (q.passage?.text; as passageText) {
              <div
                class="max-h-48 overflow-y-auto rounded-lg border bg-muted/40 p-4 text-sm text-muted-foreground"
              >
                <app-rich-content [content]="passageText" class="text-sm" />
              </div>
            }

            <app-rich-content
              [content]="q.question_text"
              class="text-base font-medium leading-relaxed"
            />

            @if (isMCQ() && q.options) {
              <div class="space-y-2">
                @for (opt of options(); track opt.id; let idx = $index) {
                  @let label = optionLabel(idx);
                  @let selected = currentAnswer() === opt.id;
                  <button
                    [class]="optionClasses(selected)"
                    (click)="selectOption(opt.id)"
                    type="button"
                  >
                    <span [class]="badgeClasses(selected)">{{ label }}</span>
                    <div class="flex-1">
                      @if (opt.image_url) {
                        <app-safe-image
                          [src]="imageUrl(opt.image_url)"
                          [alt]="opt.image_alt || 'Option ' + label"
                          class="mb-1.5 rounded-lg border"
                          [style]="optionImageStyle(opt.image_width)"
                          fallbackClass="w-32 h-20 mb-1.5"
                        />
                      }
                      <app-rich-content [content]="opt.text" class="text-sm" [inline]="true" />
                    </div>
                  </button>
                }
              </div>
            } @else {
              <div>
                <label class="mb-2 block text-sm text-muted-foreground" [attr.for]="'grid-in'"
                  >Your answer:</label
                >
                <input
                  id="grid-in"
                  type="text"
                  class="w-full rounded-lg border px-4 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                  placeholder="Enter your answer..."
                  [value]="gridInput()"
                  (input)="gridInput.set(inputValue($event))"
                />
              </div>
            }
          </div>
        }

        <!-- Navigation -->
        <div class="flex items-center justify-between">
          <button appButton variant="outline" (click)="prev()" [disabled]="current() === 0">
            <svg [appIcon]="ChevronLeft" class="mr-1 h-4 w-4"></svg>
            Previous
          </button>

          <button appButton (click)="next()" [disabled]="submitting()">
            @if (isLast()) {
              <svg [appIcon]="CheckCircle" class="mr-2 h-4 w-4"></svg>
              {{ submitting() ? 'Submitting...' : 'Submit' }}
            } @else {
              Next
              <svg [appIcon]="ChevronRight" class="ml-1 h-4 w-4"></svg>
            }
          </button>
        </div>
      </div>
    }
  `,
  host: { class: 'contents' },
})
export class HomeworkPage {
  protected readonly optionImageStyle = optionImageStyle;
  readonly courseId = input.required<string>();
  readonly topicId = input.required<string>();

  private readonly api = inject(CourseService);
  private readonly router = inject(Router);
  private readonly toasts = inject(ToastService);
  private readonly destroyRef = inject(DestroyRef);
  protected readonly bugReport = inject(BugReport);

  protected readonly CalculatorIcon = CalculatorIcon;
  protected readonly CheckCircle = CheckCircle;
  protected readonly ChevronLeft = ChevronLeft;
  protected readonly ChevronRight = ChevronRight;
  protected readonly Clock = Clock;
  protected readonly Flag = Flag;

  /**
   * `startHomework()` navigated here with { state: { attemptId, questionIds } }, which the
   * router stores on the history entry — the same place React Router kept location.state.
   */
  private readonly navState = (history.state ?? {}) as HomeworkNavState;
  protected readonly attemptId = this.navState.attemptId ?? null;
  protected readonly questionIds = this.navState.questionIds ?? null;

  protected readonly isLoading = signal(this.attemptId !== null);
  protected readonly questions = signal<HomeworkQuestion[] | null>(null);
  protected readonly current = signal(0);
  protected readonly answers = signal<AnswerMap>({});
  protected readonly gridInput = signal('');
  protected readonly timeLeft = signal(30 * 60);
  protected readonly calcOpen = signal(false);
  protected readonly submitting = signal(false);

  protected readonly totalQ = computed(() => this.questions()?.length ?? 0);
  protected readonly currentQuestion = computed<HomeworkQuestion | null>(
    () => this.questions()?.[this.current()] ?? null,
  );
  /** A one-element list so @for can key the card on the question id. */
  protected readonly currentAsList = computed<HomeworkQuestion[]>(() => {
    const q = this.currentQuestion();
    return q ? [q] : [];
  });
  protected readonly isLast = computed(() => this.current() === this.totalQ() - 1);
  protected readonly isMCQ = computed(() => {
    const type = this.currentQuestion()?.question_type;
    return type === 'multiple_choice' || type === 'multiple_choice_math';
  });
  protected readonly currentAnswer = computed<string | null>(() => {
    const q = this.currentQuestion();
    return q ? (this.answers()[q.id] ?? null) : null;
  });
  protected readonly answeredCount = computed(
    () => Object.values(this.answers()).filter((a) => a !== null).length,
  );
  protected readonly progress = computed(() =>
    this.totalQ() > 0 ? ((this.current() + 1) / this.totalQ()) * 100 : 0,
  );
  protected readonly timeLabel = computed(() => formatTime(this.timeLeft()));
  protected readonly timerClasses = computed(() => {
    const left = this.timeLeft();
    return cn(
      'flex items-center gap-1.5 px-3 sm:px-6 py-2 sm:py-3 rounded-xl font-mono font-bold text-lg sm:text-2xl border-2',
      left <= 60
        ? 'bg-red-50 border-red-400 text-red-600 animate-pulse'
        : left <= 300
          ? 'bg-amber-50 border-amber-400 text-amber-600'
          : 'bg-muted border-border text-foreground',
    );
  });

  /**
   * Options are shuffled per question with a seed built from the attempt and the question,
   * so every attempt gets its own order and that order survives a refresh.
   */
  private readonly shuffledOptions = computed<Record<number, QuestionOption[] | null>>(() => {
    const questions = this.questions();
    const attemptId = this.attemptId;
    if (!questions || !attemptId) return {};
    const result: Record<number, QuestionOption[] | null> = {};
    for (const q of questions) {
      if (!q.options || q.options.length < 2) {
        result[q.id] = q.options;
        continue;
      }
      const rng = lcg(attemptId * 10007 + q.id);
      const arr = [...q.options];
      for (let i = arr.length - 1; i > 0; i--) {
        const j = rng() % (i + 1);
        [arr[i], arr[j]] = [arr[j], arr[i]];
      }
      result[q.id] = arr;
    }
    return result;
  });

  protected readonly options = computed<QuestionOption[]>(() => {
    const q = this.currentQuestion();
    if (!q) return [];
    return this.shuffledOptions()[q.id] ?? q.options ?? [];
  });

  constructor() {
    // Route params are bound after construction, so the fetch lives in an effect.
    effect(() => {
      const courseId = Number(this.courseId());
      const topicId = Number(this.topicId());
      const attemptId = this.attemptId;
      if (attemptId === null) return;
      this.isLoading.set(true);
      this.api
        .getHomeworkQuestions(courseId, topicId, attemptId)
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe({
          next: (items) => {
            this.questions.set(items);
            this.isLoading.set(false);
          },
          error: () => this.isLoading.set(false),
        });
    });

    if (this.attemptId !== null) this.startTimer();
  }

  /** 30-minute countdown; hitting zero submits whatever has been answered. */
  private startTimer(): void {
    const timer = setInterval(() => {
      const prev = this.timeLeft();
      if (prev <= 1) {
        this.timeLeft.set(0);
        clearInterval(timer);
        this.timeUp();
        return;
      }
      this.timeLeft.set(prev - 1);
    }, 1000);
    this.destroyRef.onDestroy(() => clearInterval(timer));
  }

  private timeUp(): void {
    if (this.attemptId === null || this.questionIds === null || this.submitting()) return;
    this.toasts.toast({ title: 'Time is up!', description: 'Homework submitted automatically.' });
    this.submitAttempt();
  }

  protected optionLabel(index: number): string {
    return OPTION_LABELS[index] ?? String(index + 1);
  }

  protected optionClasses(selected: boolean): string {
    return cn(
      'w-full flex items-center gap-3 p-3 rounded-lg border text-left transition-all text-sm',
      'active:scale-[0.98]',
      selected
        ? 'border-primary bg-primary/10 text-primary font-semibold'
        : 'border-border hover:border-primary/40 hover:bg-muted/40',
    );
  }

  protected badgeClasses(selected: boolean): string {
    return cn(
      'w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold flex-shrink-0',
      selected ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground',
    );
  }

  protected imageUrl(url: string | null | undefined): string {
    return getFullImageUrl(url) || '';
  }

  protected inputValue(event: Event): string {
    return (event.target as HTMLInputElement).value;
  }

  protected selectOption(optionId: string): void {
    const q = this.currentQuestion();
    if (!q) return;
    this.answers.update((prev) => ({ ...prev, [q.id]: optionId }));
  }

  /** Grid-in answers are only committed when the student leaves the question. */
  private commitGridInput(questionId: number): void {
    const value = this.gridInput().trim() || null;
    this.answers.update((prev) => ({ ...prev, [questionId]: value }));
  }

  protected next(): void {
    const q = this.currentQuestion();
    const questions = this.questions();
    if (!q || !questions) return;
    const isMCQ = this.isMCQ();
    if (!isMCQ) {
      this.commitGridInput(q.id);
      this.gridInput.set('');
    }
    if (this.isLast()) {
      this.submitAttempt();
      return;
    }
    const index = this.current() + 1;
    this.current.set(index);
    if (!isMCQ) {
      const nextQ = questions[index];
      this.gridInput.set((nextQ ? this.answers()[nextQ.id] : null) ?? '');
    }
  }

  protected prev(): void {
    const q = this.currentQuestion();
    const questions = this.questions();
    if (!q || !questions) return;
    if (!this.isMCQ()) this.commitGridInput(q.id);
    const index = this.current() - 1;
    this.current.set(index);
    const prevQ = questions[index];
    if (prevQ && prevQ.question_type === 'student_produced_response') {
      this.gridInput.set(this.answers()[prevQ.id] ?? '');
    }
  }

  private submitAttempt(): void {
    const attemptId = this.attemptId;
    const questionIds = this.questionIds;
    if (attemptId === null || questionIds === null || this.submitting()) return;
    this.submitting.set(true);
    const answers = this.answers();
    const answerList = questionIds.map((qid) => ({
      question_id: qid,
      answer: answers[qid] ?? null,
    }));
    this.api
      .submitHomework(Number(this.courseId()), Number(this.topicId()), attemptId, answerList)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (data) => {
          void this.router.navigate(
            [
              '/courses',
              this.courseId(),
              'topics',
              this.topicId(),
              'homework',
              data.attempt_id,
              'results',
            ],
            {
              replaceUrl: true,
              state: {
                score_correct: data.score_correct,
                score_total: data.score_total,
                percentage: data.percentage,
              },
            },
          );
        },
        error: () => {
          this.submitting.set(false);
          this.toasts.toast({ title: 'Submission failed', variant: 'destructive' });
        },
      });
  }

  protected backToCourse(): void {
    void this.router.navigate(['/courses', this.courseId()]);
  }
}

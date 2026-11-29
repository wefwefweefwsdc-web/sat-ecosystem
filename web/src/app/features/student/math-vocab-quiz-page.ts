import { Component, DestroyRef, computed, effect, inject, input, signal } from '@angular/core';
import { Router } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ArrowLeft, RotateCcw, Trophy } from 'lucide';
import { Button, Icon } from '@ui';
import {
  MathVocabService,
  type MathVocabQuizStart,
  type MathVocabSubmitResult,
} from '@core/math-vocab';
import { cn } from '@lib/utils';

/** Port of frontend/src/pages/student/MathVocabQuizPage.tsx. */

@Component({
  selector: 'app-math-vocab-quiz-page',
  imports: [Button, Icon],
  template: `
    @if (isLoading()) {
      <div class="flex min-h-64 items-center justify-center">
        <div class="h-8 w-8 animate-spin rounded-full border-b-2 border-primary"></div>
      </div>
    } @else if (!quiz()) {
      <p class="mt-20 text-center text-muted-foreground">Failed to load quiz.</p>
    } @else if (result(); as result) {
      <div class="mx-auto flex max-w-lg flex-col items-center gap-6 px-4 py-12 text-center">
        <svg [appIcon]="Trophy" [class]="trophyClass()"></svg>
        <h2 class="text-3xl font-bold">{{ result.score_correct }} / {{ result.score_total }}</h2>
        <p class="text-xl font-semibold text-muted-foreground">{{ result.percentage }}%</p>
        @if (result.passed) {
          <div class="w-full rounded-xl border border-green-200 bg-green-50 p-4">
            <p class="font-semibold text-green-700">Passed! 🎉</p>
            <p class="mt-1 text-sm text-green-600">Next unit is now unlocked.</p>
          </div>
        } @else {
          <div class="w-full rounded-xl border border-orange-200 bg-orange-50 p-4">
            <p class="font-semibold text-orange-700">Not quite. Need 70% to pass.</p>
            <p class="mt-1 text-sm text-orange-600">Review the flashcards and try again.</p>
          </div>
        }
        <div class="flex flex-wrap justify-center gap-3">
          @if (result.passed) {
            <button appButton variant="outline" (click)="review(result.attempt_id)">
              Review Mistakes
            </button>
          }
          <button appButton variant="outline" (click)="retake()">
            <svg [appIcon]="RotateCcw" class="mr-1 h-4 w-4"></svg>
            Retake Quiz
          </button>
          <button appButton (click)="backToUnits()">Back to Units</button>
        </div>
      </div>
    } @else if (question(); as q) {
      <div class="mx-auto max-w-2xl space-y-6 px-4 py-8">
        <div class="flex items-center gap-3">
          <button appButton variant="ghost" size="sm" (click)="backToUnits()">
            <svg [appIcon]="ArrowLeft" class="mr-1 h-4 w-4"></svg>
            Back
          </button>
          <span class="ml-auto text-sm text-muted-foreground">
            {{ current() + 1 }} / {{ total() }}
          </span>
        </div>

        <div class="h-2 w-full rounded-full bg-gray-100">
          <div
            class="h-2 rounded-full bg-primary transition-all"
            [style.width]="progress() + '%'"
          ></div>
        </div>

        <div class="rounded-2xl border-2 border-primary/20 bg-card p-8 text-center shadow-sm">
          <span class="text-xs font-medium uppercase tracking-widest text-primary/60">
            Choose the definition for
          </span>
          <p class="mt-2 text-3xl font-bold text-gray-900">{{ q.word }}</p>
        </div>

        <div class="grid grid-cols-1 gap-3">
          @for (opt of q.options; track $index) {
            <button (click)="pick(opt)" [class]="optionClass(opt)">{{ opt }}</button>
          }
        </div>

        @if (current() === total() - 1 && canSubmit()) {
          <button appButton class="w-full" (click)="submit()" [disabled]="submitting()">
            {{ submitting() ? 'Submitting…' : 'Submit Quiz' }}
          </button>
        }
      </div>
    }
  `,
  host: { class: 'contents' },
})
export class MathVocabQuizPage {
  readonly unitId = input.required<string>();

  private readonly api = inject(MathVocabService);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly ArrowLeft = ArrowLeft;
  protected readonly RotateCcw = RotateCcw;
  protected readonly Trophy = Trophy;

  protected readonly isLoading = signal(true);
  protected readonly quiz = signal<MathVocabQuizStart | null>(null);
  protected readonly result = signal<MathVocabSubmitResult | null>(null);
  protected readonly submitting = signal(false);

  private readonly answers = signal<Record<number, string>>({});
  private readonly selected = signal<Record<number, string>>({});
  protected readonly current = signal(0);

  private advanceTimer: ReturnType<typeof setTimeout> | null = null;

  protected readonly total = computed(() => this.quiz()?.questions.length ?? 0);
  protected readonly question = computed(() => this.quiz()?.questions[this.current()] ?? null);
  protected readonly progress = computed(() => {
    const total = this.total();
    return total === 0 ? 0 : Math.round(((this.current() + 1) / total) * 100);
  });
  protected readonly canSubmit = computed(
    () => Object.keys(this.answers()).length === this.total(),
  );
  protected readonly trophyClass = computed(() =>
    cn('h-20 w-20', this.result()?.passed ? 'text-yellow-400' : 'text-gray-300'),
  );

  constructor() {
    effect(() => {
      // React's query was `staleTime: Infinity`, so a unit change is the only refetch.
      this.unitId();
      this.load(true);
    });
    this.destroyRef.onDestroy(() => {
      if (this.advanceTimer !== null) clearTimeout(this.advanceTimer);
    });
  }

  /**
   * React Query kept `isLoading` false on a refetch that already had data, so a retake swapped
   * the questions in place instead of flashing the spinner. `showSpinner` reproduces that.
   */
  private load(showSpinner: boolean): void {
    if (showSpinner) this.isLoading.set(true);
    this.api
      .startQuiz(Number(this.unitId()))
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (quiz) => {
          this.quiz.set(quiz);
          this.isLoading.set(false);
        },
        error: () => {
          this.quiz.set(null);
          this.isLoading.set(false);
        },
      });
  }

  protected optionClass(opt: string): string {
    const answered = this.selected()[this.question()?.word_id ?? -1];
    const isSelected = opt === answered;
    return cn(
      'p-4 rounded-xl border-2 text-left text-sm font-medium transition-all',
      !answered && 'border-gray-100 hover:border-primary/30 hover:bg-primary/5 bg-white',
      isSelected && 'border-primary bg-primary/10 text-primary',
      !isSelected && answered && 'border-gray-100 bg-white opacity-50',
    );
  }

  protected pick(opt: string): void {
    const q = this.question();
    if (!q) return;
    if (this.advanceTimer !== null) clearTimeout(this.advanceTimer);
    this.selected.update((s) => ({ ...s, [q.word_id]: opt }));
    this.answers.update((a) => ({ ...a, [q.word_id]: opt }));
    if (this.current() + 1 < this.total()) {
      this.advanceTimer = setTimeout(() => {
        this.advanceTimer = null;
        this.current.update((c) => c + 1);
      }, 700);
    }
  }

  protected submit(): void {
    const quiz = this.quiz();
    if (!quiz || this.submitting()) return;
    this.submitting.set(true);
    this.api
      .submitQuiz(Number(this.unitId()), quiz.attempt_id, this.answers())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (result) => {
          this.result.set(result);
          this.submitting.set(false);
        },
        error: () => this.submitting.set(false),
      });
  }

  protected retake(): void {
    if (this.advanceTimer !== null) {
      clearTimeout(this.advanceTimer);
      this.advanceTimer = null;
    }
    this.answers.set({});
    this.selected.set({});
    this.current.set(0);
    this.result.set(null);
    this.load(false);
  }

  protected review(attemptId: number): void {
    void this.router.navigate(['/math-vocab', 'units', this.unitId(), 'quiz', attemptId, 'review']);
  }

  protected backToUnits(): void {
    void this.router.navigate(['/math-vocab']);
  }
}

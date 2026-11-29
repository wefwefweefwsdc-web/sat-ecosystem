import { Component, DestroyRef, effect, inject, input, signal } from '@angular/core';
import { Router } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ArrowLeft, XCircle } from 'lucide';
import { Button, Icon } from '@ui';
import { MathVocabService, type MathVocabReview } from '@core/math-vocab';

/** Port of frontend/src/pages/student/MathVocabReviewPage.tsx. */

@Component({
  selector: 'app-math-vocab-review-page',
  imports: [Button, Icon],
  template: `
    @if (isLoading()) {
      <div class="flex min-h-64 items-center justify-center">
        <div class="h-8 w-8 animate-spin rounded-full border-b-2 border-primary"></div>
      </div>
    } @else if (data(); as data) {
      <div class="mx-auto max-w-2xl space-y-6 px-4 py-8">
        <div class="flex items-center gap-3">
          <button appButton variant="ghost" size="sm" (click)="backToUnits()">
            <svg [appIcon]="ArrowLeft" class="mr-1 h-4 w-4"></svg>
            Back to Units
          </button>
        </div>

        <div>
          <h1 class="text-2xl font-bold">Mistakes Review</h1>
          <p class="mt-1 text-sm text-muted-foreground">
            {{ data.score_correct }} / {{ data.score_total }} correct ({{ data.percentage }}%)
          </p>
        </div>

        @if (data.wrong_answers.length === 0) {
          <div class="py-10 text-center font-semibold text-green-600">
            No mistakes! Perfect score.
          </div>
        } @else {
          <div class="space-y-4">
            @for (item of data.wrong_answers; track item.word_id) {
              <div class="rounded-xl border border-red-200 bg-red-50 p-5">
                <div class="flex items-start gap-3">
                  <svg [appIcon]="XCircle" class="mt-0.5 h-5 w-5 shrink-0 text-red-500"></svg>
                  <div class="flex-1 space-y-2">
                    <p class="font-bold text-gray-900">{{ item.word }}</p>
                    @if (item.your_answer) {
                      <div>
                        <span class="text-xs font-medium uppercase tracking-wide text-red-600">
                          Your answer
                        </span>
                        <p class="mt-0.5 text-sm text-red-700">{{ item.your_answer }}</p>
                      </div>
                    }
                    <div>
                      <span class="text-xs font-medium uppercase tracking-wide text-green-600">
                        Correct answer
                      </span>
                      <p class="mt-0.5 text-sm font-medium text-green-800">
                        {{ item.correct_answer }}
                      </p>
                    </div>
                    @if (item.example_sentence) {
                      <p class="text-xs italic text-muted-foreground">
                        "{{ item.example_sentence }}"
                      </p>
                    }
                  </div>
                </div>
              </div>
            }
          </div>
        }
      </div>
    } @else {
      <div class="mx-auto max-w-lg py-20 text-center">
        <p class="text-muted-foreground">Review not available.</p>
        <button appButton class="mt-4" (click)="backToUnits()">Back to Units</button>
      </div>
    }
  `,
  host: { class: 'contents' },
})
export class MathVocabReviewPage {
  readonly unitId = input.required<string>();
  readonly attemptId = input.required<string>();

  private readonly api = inject(MathVocabService);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly ArrowLeft = ArrowLeft;
  protected readonly XCircle = XCircle;

  protected readonly isLoading = signal(true);
  protected readonly data = signal<MathVocabReview | null>(null);

  constructor() {
    effect(() => {
      const unitId = Number(this.unitId());
      const attemptId = Number(this.attemptId());
      this.isLoading.set(true);
      this.api
        .getReview(unitId, attemptId)
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe({
          next: (data) => {
            this.data.set(data);
            this.isLoading.set(false);
          },
          error: () => {
            this.data.set(null);
            this.isLoading.set(false);
          },
        });
    });
  }

  protected backToUnits(): void {
    void this.router.navigate(['/math-vocab']);
  }
}

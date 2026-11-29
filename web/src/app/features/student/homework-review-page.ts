import { Component, DestroyRef, computed, effect, inject, input, signal } from '@angular/core';
import { Location } from '@angular/common';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ChevronLeft, Lock, MinusCircle, XCircle } from 'lucide';
import { Badge, Button, Icon, RichContent, SafeImage } from '@ui';
import {
  CourseService,
  type HomeworkAnswerReview,
  type HomeworkReviewResponse,
} from '@core/courses';
import { cn, getFullImageUrl } from '../../lib/utils';
import { optionImageStyle } from '@lib/option-image';

/**
 * Port of frontend/src/pages/student/HomeworkReviewPage.tsx. React's QuestionReviewCard is
 * inlined into the loop — it held no state, only markup.
 */

@Component({
  selector: 'app-homework-review-page',
  imports: [Badge, Button, Icon, RichContent, SafeImage],
  template: `
    @if (isLoading()) {
      <div class="mx-auto max-w-2xl pt-12 text-center text-muted-foreground">Loading review…</div>
    } @else if (data(); as data) {
      @if (!passed()) {
        <div class="mx-auto max-w-2xl space-y-6 pb-12">
          <div class="flex items-center">
            <button appButton variant="ghost" size="sm" (click)="back()">
              <svg [appIcon]="ChevronLeft" class="mr-1 h-4 w-4"></svg>
              Back
            </button>
          </div>
          <div class="space-y-4 rounded-2xl border bg-card p-10 text-center">
            <svg [appIcon]="Lock" class="mx-auto h-12 w-12 text-muted-foreground"></svg>
            <h1 class="text-xl font-bold">Review not available</h1>
            <p class="text-muted-foreground">
              Answer review is only unlocked after passing with 70% or more.<br />
              Your score: <span class="font-semibold text-red-600">{{ pct() }}%</span>
            </p>
            <button appButton (click)="back()">Go Back &amp; Retake</button>
          </div>
        </div>
      } @else {
        <div class="mx-auto max-w-2xl space-y-6 pb-12">
          <div class="flex items-center">
            <button appButton variant="ghost" size="sm" (click)="back()">
              <svg [appIcon]="ChevronLeft" class="mr-1 h-4 w-4"></svg>
              Back
            </button>
          </div>

          <div class="space-y-3 rounded-2xl border bg-card p-8 text-center">
            <h1 class="text-lg font-bold text-muted-foreground">Incorrect Answers Review</h1>
            <p class="text-5xl font-black text-green-600">{{ pct() }}%</p>
            <p class="text-xl font-semibold">
              {{ data.score_correct }} / {{ data.score_total }} correct
            </p>
            <span appBadge>
              {{ wrongAnswers().length }} mistake{{ wrongAnswers().length !== 1 ? 's' : '' }} to
              review
            </span>
          </div>

          @if (wrongAnswers().length === 0) {
            <div class="rounded-xl border p-8 text-center text-muted-foreground">
              No mistakes — perfect score!
            </div>
          } @else {
            <div class="space-y-4">
              @for (answer of wrongAnswers(); track answer.question_id; let index = $index) {
                @let unanswered = answer.user_answer === null;
                <div [class]="cardClasses(unanswered)">
                  <div class="flex items-start gap-3">
                    <div [class]="markerClasses(unanswered)">
                      <svg
                        [appIcon]="unanswered ? MinusCircle : XCircle"
                        class="h-4 w-4 text-white"
                      ></svg>
                    </div>
                    <div class="flex-1">
                      <div class="mb-1 flex items-center gap-2">
                        <p class="text-xs font-medium text-muted-foreground">
                          Question {{ index + 1 }}
                        </p>
                        @if (unanswered) {
                          <span
                            class="rounded bg-gray-100 px-1.5 py-0.5 text-xs font-semibold text-gray-500"
                            >Not answered</span
                          >
                        }
                      </div>
                      <app-rich-content
                        [content]="answer.question_text"
                        class="text-sm font-medium"
                      />
                    </div>
                  </div>

                  @if (answer.options; as options) {
                    <div class="space-y-1.5 pl-10">
                      @for (opt of options; track opt.id) {
                        @let isUserAnswer = answer.user_answer === opt.id;
                        @let isCorrectAnswer = answer.correct_answer.includes(opt.id);
                        <div [class]="optionClasses(isUserAnswer, isCorrectAnswer)">
                          <span [class]="optionBadgeClasses(isUserAnswer, isCorrectAnswer)">
                            {{ opt.id }}
                          </span>
                          <div class="flex-1">
                            @if (opt.image_url) {
                              <app-safe-image
                                [src]="imageUrl(opt.image_url)"
                                [alt]="opt.image_alt || 'Option ' + opt.id"
                                class="mb-1.5 rounded-lg border"
                                [style]="optionImageStyle(opt.image_width)"
                                fallbackClass="w-32 h-20 mb-1.5"
                              />
                            }
                            <app-rich-content [content]="opt.text" class="text-sm" />
                          </div>
                          @if (isCorrectAnswer && !isUserAnswer) {
                            <span class="text-xs font-medium text-green-700">Correct</span>
                          }
                          @if (isUserAnswer && isCorrectAnswer) {
                            <span class="text-xs font-medium text-green-700">Your answer ✓</span>
                          }
                          @if (isUserAnswer && !isCorrectAnswer) {
                            <span class="text-xs font-medium text-red-600">Your answer</span>
                          }
                        </div>
                      }
                    </div>
                  } @else {
                    <div class="space-y-1 pl-10 text-sm">
                      <p>
                        <span class="text-muted-foreground">Your answer: </span>
                        @if (answer.user_answer != null) {
                          <span class="font-medium text-red-600">{{ answer.user_answer }}</span>
                        } @else {
                          <em class="text-muted-foreground">Not answered</em>
                        }
                      </p>
                      @if (answer.correct_answer.length > 0) {
                        <p>
                          <span class="text-muted-foreground">Correct: </span>
                          <span class="font-medium text-green-700">{{
                            answer.correct_answer.join(' or ')
                          }}</span>
                        </p>
                      }
                    </div>
                  }

                  @if (answer.explanation) {
                    <div class="pl-10">
                      <div class="rounded-md bg-muted/50 px-3 py-2 text-sm">
                        <p class="mb-0.5 font-medium text-foreground">Explanation</p>
                        <app-rich-content
                          [content]="answer.explanation"
                          class="text-sm text-muted-foreground"
                        />
                      </div>
                    </div>
                  }
                </div>
              }
            </div>
          }
        </div>
      }
    } @else {
      <div class="mx-auto max-w-2xl pt-12 text-center">
        <p class="mb-4 text-muted-foreground">Failed to load review data.</p>
        <button appButton variant="outline" (click)="back()">Go Back</button>
      </div>
    }
  `,
  host: { class: 'contents' },
})
export class HomeworkReviewPage {
  protected readonly optionImageStyle = optionImageStyle;
  readonly courseId = input.required<string>();
  readonly topicId = input.required<string>();
  readonly attemptId = input.required<string>();

  private readonly api = inject(CourseService);
  private readonly location = inject(Location);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly ChevronLeft = ChevronLeft;
  protected readonly Lock = Lock;
  protected readonly XCircle = XCircle;
  protected readonly MinusCircle = MinusCircle;

  protected readonly isLoading = signal(true);
  protected readonly data = signal<HomeworkReviewResponse | null>(null);

  protected readonly pct = computed(() => Math.round(this.data()?.percentage ?? 0));
  protected readonly passed = computed(() => this.pct() >= 70);
  protected readonly wrongAnswers = computed<HomeworkAnswerReview[]>(
    () => this.data()?.answers.filter((a) => !a.is_correct) ?? [],
  );

  constructor() {
    effect(() => {
      const courseId = Number(this.courseId());
      const topicId = Number(this.topicId());
      const attemptId = Number(this.attemptId());
      this.isLoading.set(true);
      this.api
        .reviewHomework(courseId, topicId, attemptId)
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe({
          next: (res) => {
            this.data.set(res);
            this.isLoading.set(false);
          },
          error: () => {
            this.data.set(null);
            this.isLoading.set(false);
          },
        });
    });
  }

  protected imageUrl(url: string | null | undefined): string {
    return getFullImageUrl(url) || '';
  }

  protected cardClasses(unanswered: boolean): string {
    return cn(
      'rounded-xl border p-5 space-y-3',
      unanswered ? 'border-gray-200 bg-gray-50/30' : 'border-red-200 bg-red-50/20',
    );
  }

  protected markerClasses(unanswered: boolean): string {
    return cn(
      'flex-shrink-0 w-7 h-7 rounded-full flex items-center justify-center mt-0.5',
      unanswered ? 'bg-gray-400' : 'bg-red-500',
    );
  }

  protected optionClasses(isUserAnswer: boolean, isCorrectAnswer: boolean): string {
    return cn(
      'flex items-center gap-2 rounded-md px-3 py-1.5 text-sm',
      isCorrectAnswer
        ? 'bg-green-100 text-green-800 font-medium'
        : isUserAnswer
          ? 'bg-red-100 text-red-800'
          : 'text-muted-foreground',
    );
  }

  protected optionBadgeClasses(isUserAnswer: boolean, isCorrectAnswer: boolean): string {
    return cn(
      'w-5 h-5 rounded-full border flex-shrink-0 flex items-center justify-center text-xs font-bold',
      isCorrectAnswer
        ? 'border-green-600 bg-green-600 text-white'
        : isUserAnswer
          ? 'border-red-500 bg-red-500 text-white'
          : 'border-border',
    );
  }

  protected back(): void {
    this.location.back();
  }
}

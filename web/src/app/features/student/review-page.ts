import { Component, DestroyRef, computed, effect, inject, input, signal } from '@angular/core';
import { DomSanitizer, type SafeResourceUrl } from '@angular/platform-browser';
import { Router } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  ArrowLeft,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Eye,
  Keyboard,
  Lightbulb,
  Sparkles,
  Target,
  Timer,
  TrendingUp,
  X,
  Zap,
} from 'lucide';
import { Icon, QuestionContent, SafeImage, ToastService } from '@ui';
import { ExamService, type AttemptReview, type QuestionReview } from '@core/exam';
import type { QuestionContext } from '@core/ai-chat';
import { AiChatPanel } from '../exam/ai-chat-panel';
import { cn, getFullImageUrl } from '../../lib/utils';
import { optionImageStyle } from '@lib/option-image';

/** Port of frontend/src/pages/student/ReviewPage.tsx. */

type FilterType = 'all' | 'correct' | 'incorrect' | 'skipped';

/** A question carries its module's identity around with it once the modules are flattened. */
interface ReviewQuestion extends QuestionReview {
  section: string;
  module_id: number;
  module_type: string;
  module_video_url: string | null;
  /** 1-based place in its module. Shown instead of the stored question_number, which has gaps
   *  wherever a question was deleted or an import skipped one. */
  position: number;
}

const DOMAIN_LABELS: Record<string, string> = {
  craft_and_structure: 'Craft & Structure',
  information_and_ideas: 'Information & Ideas',
  standard_english_conventions: 'Standard English',
  expression_of_ideas: 'Expression of Ideas',
  algebra: 'Algebra',
  advanced_math: 'Advanced Math',
  problem_solving_data_analysis: 'Problem Solving',
  geometry_trigonometry: 'Geometry & Trig',
};

const DOMAIN_COLORS: Record<string, string> = {
  craft_and_structure: 'from-violet-500 to-purple-600',
  information_and_ideas: 'from-sky-500 to-blue-600',
  standard_english_conventions: 'from-teal-500 to-emerald-600',
  expression_of_ideas: 'from-indigo-500 to-blue-600',
  algebra: 'from-orange-500 to-amber-600',
  advanced_math: 'from-rose-500 to-pink-600',
  problem_solving_data_analysis: 'from-cyan-500 to-teal-600',
  geometry_trigonometry: 'from-purple-500 to-violet-600',
};

function formatTime(seconds: number): string {
  if (!seconds) return '—';
  if (seconds < 60) return `${seconds}s`;
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
}

function domainLabel(domain: string): string {
  return DOMAIN_LABELS[domain] || domain;
}

/** The accuracy ring on the dark score card. */
@Component({
  selector: 'app-circular-progress',
  template: `
    <div [class]="classes()">
      <svg [attr.width]="size()" [attr.height]="size()" class="-rotate-90 transform">
        <circle
          [attr.cx]="center()"
          [attr.cy]="center()"
          [attr.r]="radius()"
          fill="none"
          stroke="currentColor"
          [attr.stroke-width]="strokeWidth()"
          class="text-muted/30"
        />
        <circle
          [attr.cx]="center()"
          [attr.cy]="center()"
          [attr.r]="radius()"
          fill="none"
          stroke="url(#review-ring-gradient)"
          [attr.stroke-width]="strokeWidth()"
          stroke-linecap="round"
          [attr.stroke-dasharray]="circumference()"
          [attr.stroke-dashoffset]="offset()"
          class="transition-all duration-1000 ease-out"
        />
        <defs>
          <linearGradient id="review-ring-gradient" x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stop-color="hsl(var(--secondary))" />
            <stop offset="100%" stop-color="hsl(38, 92%, 60%)" />
          </linearGradient>
        </defs>
      </svg>
      <div class="absolute inset-0 flex items-center justify-center">
        <span class="text-xl font-bold text-foreground">{{ rounded() }}%</span>
      </div>
    </div>
  `,
  host: { class: 'contents' },
})
export class CircularProgress {
  readonly value = input.required<number>();
  readonly size = input<number>(80);
  readonly strokeWidth = input<number>(6);
  readonly userClass = input<string>('', { alias: 'class' });

  protected readonly classes = computed(() =>
    cn('relative inline-flex items-center justify-center', this.userClass()),
  );
  protected readonly center = computed(() => this.size() / 2);
  protected readonly radius = computed(() => (this.size() - this.strokeWidth()) / 2);
  protected readonly circumference = computed(() => this.radius() * 2 * Math.PI);
  protected readonly offset = computed(
    () => this.circumference() - (this.value() / 100) * this.circumference(),
  );
  protected readonly rounded = computed(() => Math.round(this.value()));
}

@Component({
  selector: 'app-review-page',
  imports: [Icon, QuestionContent, SafeImage, CircularProgress, AiChatPanel],
  template: `
    @if (isLoading()) {
      <div class="flex items-center justify-center py-32">
        <div class="space-y-4 text-center">
          <div
            class="mx-auto h-12 w-12 animate-spin rounded-full border-4 border-primary/20 border-t-primary"
          ></div>
          <p class="text-sm text-muted-foreground">Loading review...</p>
        </div>
      </div>
    } @else if (!review()) {
      <div class="flex items-center justify-center py-32">
        <div class="space-y-4 text-center">
          <div class="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-red-50">
            <svg [appIcon]="X" class="h-8 w-8 text-red-500"></svg>
          </div>
          <p class="text-muted-foreground">Unable to load review</p>
          <button
            type="button"
            class="text-sm text-primary hover:underline"
            (click)="goDashboard()"
          >
            ← Back to Dashboard
          </button>
        </div>
      </div>
    } @else if (review(); as data) {
      <div class="flex items-start gap-6">
        <!-- Premium Sidebar -->
        <aside class="hidden w-80 shrink-0 flex-col space-y-6 lg:flex">
          <div class="flex items-center gap-4">
            <button
              type="button"
              class="rounded-xl border bg-card p-2.5 shadow-sm transition-all hover:-translate-x-0.5 hover:shadow-md"
              (click)="goResults()"
            >
              <svg [appIcon]="ArrowLeft" class="h-5 w-5 text-muted-foreground"></svg>
            </button>
            <div class="min-w-0 flex-1">
              <h1 class="truncate text-lg font-bold text-foreground">{{ data.test_title }}</h1>
              <p class="text-xs text-muted-foreground">Test Review</p>
            </div>
          </div>

          <!-- Accuracy Card -->
          <div
            class="relative overflow-hidden rounded-2xl bg-gradient-to-br from-slate-900 via-slate-800 to-slate-900 p-6 text-white"
          >
            <div class="relative flex items-center justify-between">
              <div>
                <p class="mb-1 text-sm text-white/60">Your Score</p>
                <div class="flex items-baseline gap-2">
                  <span class="text-4xl font-bold">{{ stats().correct }}</span>
                  <span class="text-xl text-white/50">/ {{ stats().total }}</span>
                </div>
              </div>
              <app-circular-progress
                [value]="accuracy()"
                [size]="90"
                [strokeWidth]="8"
                class="text-white"
              />
            </div>

            <div class="relative mt-6 flex items-center gap-4 border-t border-white/10 pt-4">
              <div class="flex items-center gap-2">
                <div class="h-3 w-3 rounded-full bg-emerald-400"></div>
                <span class="text-sm">{{ stats().correct }} correct</span>
              </div>
              <div class="flex items-center gap-2">
                <div class="h-3 w-3 rounded-full bg-red-400"></div>
                <span class="text-sm">{{ stats().incorrect }} wrong</span>
              </div>
              @if (stats().skipped > 0) {
                <div class="flex items-center gap-2">
                  <div class="h-3 w-3 rounded-full bg-white/30"></div>
                  <span class="text-sm">{{ stats().skipped }} skipped</span>
                </div>
              }
            </div>
          </div>

          <!-- Time Analytics -->
          @if (timeStats(); as time) {
            <div class="space-y-4 rounded-2xl border bg-card p-5">
              <div class="flex items-center gap-2">
                <div class="flex h-8 w-8 items-center justify-center rounded-lg bg-brand-100/40">
                  <svg [appIcon]="Timer" class="h-4 w-4 text-brand-600"></svg>
                </div>
                <span class="text-sm font-semibold text-foreground">Time Analytics</span>
              </div>
              <div class="grid grid-cols-2 gap-3">
                <div
                  class="rounded-xl border border-brand-100 bg-gradient-to-br from-brand-100 to-brand-100/40 p-3"
                >
                  <p class="mb-0.5 text-xs font-medium text-brand-600">Total Time</p>
                  <p class="text-lg font-bold text-brand-950">{{ time.totalLabel }}</p>
                </div>
                <div
                  class="rounded-xl border border-amber-100 bg-gradient-to-br from-amber-50 to-orange-50 p-3"
                >
                  <p class="mb-0.5 text-xs font-medium text-amber-700">Avg per Question</p>
                  <p class="text-lg font-bold text-amber-900">{{ time.avgLabel }}</p>
                </div>
              </div>
            </div>
          }

          <!-- Domain Performance -->
          @if (domainStats().length > 0) {
            <div class="space-y-4 rounded-2xl border bg-card p-5">
              <div class="flex items-center gap-2">
                <div class="flex h-8 w-8 items-center justify-center rounded-lg bg-amber-50">
                  <svg [appIcon]="TrendingUp" class="h-4 w-4 text-amber-600"></svg>
                </div>
                <span class="text-sm font-semibold text-foreground">Performance by Domain</span>
              </div>
              <div class="space-y-3">
                @for (domain of domainStats(); track domain.domain) {
                  <div class="space-y-1.5">
                    <div class="flex items-center justify-between text-sm">
                      <span class="truncate pr-2 text-muted-foreground">{{ domain.label }}</span>
                      <span [class]="domain.accuracyClasses">{{ domain.rounded }}%</span>
                    </div>
                    <div class="h-2 overflow-hidden rounded-full bg-muted">
                      <div [class]="domain.barClasses" [style.width.%]="domain.accuracy"></div>
                    </div>
                  </div>
                }
              </div>
            </div>
          }

          <!-- Display Options -->
          <div class="space-y-4 rounded-2xl border bg-card p-5">
            <div class="flex items-center gap-2">
              <div class="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-100">
                <svg [appIcon]="Eye" class="h-4 w-4 text-slate-600"></svg>
              </div>
              <span class="text-sm font-semibold text-foreground">Display Options</span>
            </div>
            <div class="space-y-3">
              <label class="group flex cursor-pointer items-center justify-between">
                <span
                  class="text-sm text-muted-foreground transition-colors group-hover:text-foreground"
                >
                  Show Correct Answers
                </span>
                <button
                  type="button"
                  [class]="toggleClasses(showCorrectAnswer())"
                  (click)="showCorrectAnswer.set(!showCorrectAnswer())"
                >
                  <div [class]="knobClasses(showCorrectAnswer())"></div>
                </button>
              </label>
              <label class="group flex cursor-pointer items-center justify-between">
                <span
                  class="text-sm text-muted-foreground transition-colors group-hover:text-foreground"
                >
                  Show Explanations
                </span>
                <button
                  type="button"
                  [class]="toggleClasses(showExplanation())"
                  (click)="showExplanation.set(!showExplanation())"
                >
                  <div [class]="knobClasses(showExplanation())"></div>
                </button>
              </label>
            </div>
          </div>

          <!-- AI Companion Button -->
          <button
            type="button"
            class="flex w-full items-center justify-center gap-3 rounded-2xl bg-brand-800 px-5 py-3.5 text-sm font-semibold text-white transition-colors hover:bg-brand-900"
            (click)="aiOpen.set(true)"
          >
            <svg [appIcon]="Sparkles" class="h-4 w-4"></svg>
            AI Companion
          </button>

          <!-- Practice Wrong Button -->
          @if (wrongCount() > 0) {
            <button
              type="button"
              class="flex w-full items-center justify-center gap-3 rounded-2xl bg-gradient-to-r from-primary to-primary/80 px-5 py-4 text-sm font-semibold text-primary-foreground shadow-lg shadow-primary/25 transition-all hover:opacity-90 disabled:opacity-50"
              [disabled]="practicePending()"
              (click)="practiceWrong()"
            >
              <svg [appIcon]="Zap" class="h-5 w-5"></svg>
              Practice Wrong Answers ({{ wrongCount() }})
            </button>
          }

          <!-- Keyboard Hints -->
          <div class="flex items-center justify-center gap-3 text-xs text-muted-foreground">
            <svg [appIcon]="Keyboard" class="h-3.5 w-3.5"></svg>
            <span>
              Use
              <kbd class="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px]">←</kbd>
              <kbd class="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px]">→</kbd>
              to navigate
            </span>
          </div>
        </aside>

        <!-- Main Content -->
        <div class="min-w-0 flex-1 space-y-6">
          <!-- Mobile Header -->
          <div class="flex items-center gap-3 lg:hidden">
            <button
              type="button"
              class="rounded-xl border bg-card p-2 shadow-sm"
              (click)="goResults()"
            >
              <svg [appIcon]="ArrowLeft" class="h-5 w-5 text-muted-foreground"></svg>
            </button>
            <div class="min-w-0 flex-1">
              <h1 class="truncate text-lg font-bold text-foreground">{{ data.test_title }}</h1>
              <p class="text-xs text-muted-foreground">
                {{ stats().correct }}/{{ stats().total }} correct
              </p>
            </div>
          </div>

          <!-- Filter Tabs -->
          <div class="flex flex-wrap items-center gap-4">
            <div class="flex items-center rounded-xl border bg-card p-1.5 shadow-sm">
              @for (tab of filterTabs(); track tab.key) {
                <button type="button" [class]="tab.classes" (click)="setFilter(tab.key)">
                  @if (tab.key === 'all') {
                    <span
                      >All <span class="opacity-60">({{ stats().total }})</span></span
                    >
                  } @else if (tab.key === 'correct') {
                    <span class="flex items-center gap-1.5">
                      <svg [appIcon]="Check" class="h-3.5 w-3.5"></svg>
                      {{ stats().correct }}
                    </span>
                  } @else if (tab.key === 'incorrect') {
                    <span class="flex items-center gap-1.5">
                      <svg [appIcon]="X" class="h-3.5 w-3.5"></svg>
                      {{ stats().incorrect }}
                    </span>
                  } @else {
                    <span class="opacity-70">Skipped ({{ stats().skipped }})</span>
                  }
                </button>
              }
            </div>

            @if (data.modules.length > 1) {
              <div
                class="flex items-center overflow-x-auto rounded-xl border bg-card p-1.5 shadow-sm"
              >
                <button type="button" [class]="moduleTabClasses(null)" (click)="setModule('all')">
                  All Modules
                </button>
                @for (mod of moduleTabs(); track mod.id) {
                  <button type="button" [class]="mod.classes" (click)="setModule(mod.id)">
                    {{ mod.label }}
                  </button>
                }
              </div>
            }
          </div>

          <!-- Question Navigator -->
          <div class="flex flex-wrap gap-2">
            @for (pill of navPills(); track pill.key) {
              <button type="button" [class]="pill.classes" (click)="currentIndex.set(pill.index)">
                {{ pill.number }}
                @if (pill.slow) {
                  <span
                    class="absolute -bottom-0.5 left-1/2 h-1.5 w-1.5 -translate-x-1/2 rounded-full bg-amber-500"
                  ></span>
                }
              </button>
            }
          </div>

          <!-- Current Question Card -->
          @if (current(); as question) {
            <div class="animate-fade-in overflow-hidden rounded-3xl border bg-card shadow-lg">
              <!-- Question Header -->
              <div
                class="flex flex-wrap items-center gap-4 border-b bg-gradient-to-r from-slate-50 to-white px-8 py-5"
              >
                <div class="flex items-center gap-3">
                  <span
                    class="flex h-10 w-10 items-center justify-center rounded-xl bg-slate-900 font-bold text-white"
                  >
                    {{ question.position }}
                  </span>
                  <div [class]="sectionBadgeClasses()">{{ sectionLabel() }}</div>
                </div>

                @if (question.domain) {
                  <div
                    class="rounded-lg bg-slate-100 px-3 py-1.5 text-xs font-medium text-slate-600"
                  >
                    {{ currentDomainLabel() }}
                  </div>
                }

                @if (timeBadge(); as badge) {
                  <div [class]="badge.classes">
                    <svg [appIcon]="Clock" class="h-3.5 w-3.5"></svg>
                    {{ badge.label }}
                  </div>
                }

                <div class="ml-auto flex items-center gap-4">
                  <span class="text-sm font-medium text-muted-foreground">
                    {{ currentIndex() + 1 }} of {{ filteredQuestions().length }}
                  </span>
                  <div [class]="verdictClasses()">
                    @if (question.is_correct === true) {
                      <svg [appIcon]="Check" class="h-4 w-4"></svg>
                      Correct
                    } @else if (question.is_correct === false) {
                      <svg [appIcon]="X" class="h-4 w-4"></svg>
                      Incorrect
                    } @else if (question.user_answer === null) {
                      Skipped
                    }
                  </div>
                </div>
              </div>

              <!-- Question Content -->
              <div class="p-8 lg:p-10">
                @if (question.passage; as passage) {
                  <div
                    class="mb-10 rounded-2xl border border-slate-200 bg-gradient-to-br from-slate-50 to-slate-100/50 p-8"
                  >
                    @if (passage.title) {
                      <p class="mb-4 text-xs font-bold uppercase tracking-wider text-slate-500">
                        {{ passage.title }}
                      </p>
                    }
                    <app-question-content [content]="passage.content" variant="passage" />
                  </div>
                }

                <app-question-content
                  [content]="question.question_text"
                  variant="question"
                  size="lg"
                  class="mb-10"
                />

                @if (question.question_image_url) {
                  <app-safe-image
                    [src]="imageUrl(question.question_image_url)"
                    alt="Question illustration"
                    class="mb-10 max-w-full rounded-2xl border shadow-sm"
                    fallbackClass="h-40 w-full mb-10"
                  />
                }

                <!-- Answer Options -->
                @if (optionRows(); as options) {
                  <div class="space-y-4">
                    @for (option of options; track option.id) {
                      <div [class]="option.rowClasses">
                        <span [class]="option.markerClasses">{{ option.id }}</span>
                        <div class="flex-1 pt-0.5">
                          @if (option.imageUrl) {
                            <app-safe-image
                              [src]="option.imageUrl"
                              [alt]="option.imageAlt"
                              class="mb-3 rounded-2xl border"
                              [style]="option.imageStyle"
                              fallbackClass="h-24 w-40 mb-3"
                            />
                          }
                          <app-question-content [content]="option.text" variant="option" />
                        </div>
                        <div class="flex shrink-0 items-center gap-3 pt-1">
                          @if (option.showCorrect) {
                            <svg [appIcon]="Check" class="h-6 w-6 text-emerald-600"></svg>
                          }
                          @if (option.showWrong) {
                            <svg [appIcon]="X" class="h-6 w-6 text-red-500"></svg>
                          }
                          @if (option.isUser) {
                            <span class="text-xs font-bold uppercase tracking-wider text-slate-400">
                              Your answer
                            </span>
                          }
                        </div>
                      </div>
                    }
                  </div>
                } @else {
                  <div class="grid grid-cols-2 gap-6">
                    <div [class]="gridInClasses()">
                      <p class="mb-2 text-xs font-bold uppercase tracking-wider text-slate-500">
                        Your Answer
                      </p>
                      <p class="font-mono text-3xl font-bold text-slate-900">
                        {{ question.user_answer || '—' }}
                      </p>
                    </div>
                    @if (showCorrectAnswer()) {
                      <div class="rounded-2xl border-2 border-emerald-300 bg-emerald-50 p-6">
                        <p class="mb-2 text-xs font-bold uppercase tracking-wider text-emerald-600">
                          Correct Answer
                        </p>
                        <p class="font-mono text-3xl font-bold text-emerald-700">
                          {{ question.correct_answer.join(' or ') }}
                        </p>
                      </div>
                    }
                  </div>
                }

                <!-- Explanation -->
                @if (showExplanation() && question.explanation) {
                  <div
                    class="mt-10 rounded-2xl border border-blue-200 bg-gradient-to-br from-blue-50 to-brand-100/50 p-8"
                  >
                    <div class="mb-4 flex items-center gap-3 text-blue-700">
                      <div
                        class="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-100"
                      >
                        <svg [appIcon]="Lightbulb" class="h-5 w-5"></svg>
                      </div>
                      <span class="text-lg font-bold">Explanation</span>
                    </div>
                    <app-question-content
                      [content]="question.explanation"
                      variant="explanation"
                      class="text-blue-900/80"
                    />
                  </div>
                }

                @if (showExplanation()) {
                  @if (videoUrl(); as embed) {
                    <div class="mt-6 overflow-hidden rounded-xl border border-blue-200">
                      <iframe
                        width="100%"
                        height="315"
                        [src]="embed"
                        title="Video Explanation"
                        allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                        allowfullscreen
                        class="aspect-video w-full"
                      ></iframe>
                    </div>
                  }
                }
              </div>

              <!-- Navigation Footer -->
              <div
                class="flex items-center justify-between border-t bg-gradient-to-r from-slate-50 to-white px-8 py-5"
              >
                <button
                  type="button"
                  class="flex items-center gap-2 rounded-xl px-5 py-3 text-sm font-semibold text-slate-600 transition-all hover:bg-slate-100 hover:text-slate-900 disabled:opacity-30"
                  [disabled]="currentIndex() === 0"
                  (click)="goPrev()"
                >
                  <svg [appIcon]="ChevronLeft" class="h-5 w-5"></svg>
                  Previous
                </button>
                <div class="flex items-center gap-2">
                  @for (dot of dots(); track dot.index) {
                    <button
                      type="button"
                      [class]="dot.classes"
                      (click)="currentIndex.set(dot.index)"
                    ></button>
                  }
                </div>
                <button
                  type="button"
                  class="flex items-center gap-2 rounded-xl px-5 py-3 text-sm font-semibold text-slate-600 transition-all hover:bg-slate-100 hover:text-slate-900 disabled:opacity-30"
                  [disabled]="currentIndex() >= filteredQuestions().length - 1"
                  (click)="goNext()"
                >
                  Next
                  <svg [appIcon]="ChevronRight" class="h-5 w-5"></svg>
                </button>
              </div>
            </div>
          } @else {
            <div class="rounded-3xl border bg-card p-16 text-center">
              <div
                class="mx-auto mb-6 flex h-16 w-16 items-center justify-center rounded-2xl bg-slate-100"
              >
                <svg [appIcon]="Target" class="h-8 w-8 text-slate-400"></svg>
              </div>
              <p class="mb-4 text-lg text-muted-foreground">No questions match this filter</p>
              <button
                type="button"
                class="text-sm font-semibold text-primary hover:underline"
                (click)="showAll()"
              >
                Show all questions
              </button>
            </div>
          }
        </div>

        <!-- AI Panel — inline 3rd column, sticky -->
        @if (aiOpen()) {
          <div class="sticky top-4 hidden w-72 shrink-0 self-start lg:block xl:w-80">
            <app-ai-chat-panel
              [context]="aiContext()"
              class="h-[calc(100vh-5rem)]"
              (close)="aiOpen.set(false)"
            />
          </div>
        }
      </div>
    }
  `,
  host: { class: 'contents' },
})
export class ReviewPage {
  /** Bound from the `review/:attemptId` route by withComponentInputBinding(). */
  readonly attemptId = input.required<string>();

  private readonly exam = inject(ExamService);
  private readonly toast = inject(ToastService);
  private readonly router = inject(Router);
  private readonly sanitizer = inject(DomSanitizer);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly ArrowLeft = ArrowLeft;
  protected readonly Check = Check;
  protected readonly ChevronLeft = ChevronLeft;
  protected readonly ChevronRight = ChevronRight;
  protected readonly Clock = Clock;
  protected readonly Eye = Eye;
  protected readonly Keyboard = Keyboard;
  protected readonly Lightbulb = Lightbulb;
  protected readonly Sparkles = Sparkles;
  protected readonly Target = Target;
  protected readonly Timer = Timer;
  protected readonly TrendingUp = TrendingUp;
  protected readonly X = X;
  protected readonly Zap = Zap;

  protected readonly review = signal<AttemptReview | null>(null);
  protected readonly isLoading = signal(true);
  protected readonly currentIndex = signal(0);
  protected readonly filter = signal<FilterType>('all');
  protected readonly selectedModule = signal<string>('all');
  protected readonly showCorrectAnswer = signal(true);
  protected readonly showExplanation = signal(true);
  protected readonly aiOpen = signal(false);
  protected readonly practicePending = signal(false);

  private readonly allQuestions = computed<ReviewQuestion[]>(() => {
    const review = this.review();
    if (!review) return [];
    return review.modules.flatMap((mod) =>
      mod.questions.map((question, i) => ({
        ...question,
        section: mod.section,
        module_id: mod.module_id,
        module_type: mod.module_type,
        module_video_url: mod.explanation_video_url ?? null,
        position: i + 1,
      })),
    );
  });

  protected readonly filteredQuestions = computed(() => {
    let questions = this.allQuestions();
    const selected = this.selectedModule();
    if (selected !== 'all') {
      questions = questions.filter((q) => q.module_id.toString() === selected);
    }
    switch (this.filter()) {
      case 'correct':
        return questions.filter((q) => q.is_correct === true);
      case 'incorrect':
        return questions.filter((q) => q.is_correct === false);
      case 'skipped':
        return questions.filter((q) => q.user_answer === null);
      default:
        return questions;
    }
  });

  protected readonly current = computed<ReviewQuestion | undefined>(
    () => this.filteredQuestions()[this.currentIndex()],
  );

  protected readonly stats = computed(() => {
    const questions = this.allQuestions();
    return {
      correct: questions.filter((q) => q.is_correct === true).length,
      incorrect: questions.filter((q) => q.is_correct === false).length,
      skipped: questions.filter((q) => q.user_answer === null).length,
      total: questions.length,
    };
  });

  protected readonly accuracy = computed(() => {
    const stats = this.stats();
    return stats.total > 0 ? (stats.correct / stats.total) * 100 : 0;
  });

  protected readonly wrongCount = computed(() => this.stats().incorrect + this.stats().skipped);

  protected readonly domainStats = computed(() => {
    const byDomain = this.review()?.summary?.by_domain;
    if (!byDomain) return [];
    return Object.entries(byDomain)
      .map(([domain, value]) => ({
        domain,
        label: domainLabel(domain),
        accuracy: value.accuracy,
        rounded: Math.round(value.accuracy),
        accuracyClasses: cn(
          'font-bold tabular-nums',
          value.accuracy >= 70
            ? 'text-emerald-600'
            : value.accuracy >= 50
              ? 'text-amber-600'
              : 'text-red-500',
        ),
        barClasses: cn(
          'h-full rounded-full bg-gradient-to-r transition-all duration-500',
          DOMAIN_COLORS[domain] || 'from-gray-400 to-gray-500',
        ),
      }))
      .sort((a, b) => a.accuracy - b.accuracy);
  });

  protected readonly timeStats = computed(() => {
    const withTime = this.allQuestions().filter((q) => q.time_spent_seconds);
    if (withTime.length === 0) return null;
    const total = withTime.reduce((sum, q) => sum + (q.time_spent_seconds || 0), 0);
    const avg = Math.round(total / withTime.length);
    return { totalLabel: formatTime(total), avgLabel: formatTime(avg), count: withTime.length };
  });

  protected readonly filterTabs = computed(() =>
    (['all', 'correct', 'incorrect', 'skipped'] as FilterType[]).map((key) => ({
      key,
      classes: cn(
        'rounded-lg px-4 py-2 text-sm font-medium transition-all duration-200',
        this.filter() === key
          ? 'bg-primary text-primary-foreground shadow-sm'
          : 'text-muted-foreground hover:bg-muted/50 hover:text-foreground',
      ),
    })),
  );

  protected readonly moduleTabs = computed(() =>
    (this.review()?.modules ?? []).map((mod) => {
      const id = mod.module_id.toString();
      const selected = this.selectedModule() === id;
      const isRW = mod.section === 'reading_writing';
      return {
        id,
        label: `${isRW ? 'R&W' : 'Math'} M${mod.module_type === 'module_1' ? '1' : '2'}`,
        classes: cn(
          'whitespace-nowrap rounded-lg px-4 py-2 text-sm font-medium transition-all duration-200',
          selected
            ? isRW
              ? 'bg-blue-100 text-blue-700'
              : 'bg-amber-100 text-amber-700'
            : 'text-muted-foreground hover:text-foreground',
        ),
      };
    }),
  );

  protected readonly navPills = computed(() =>
    this.filteredQuestions().map((question, index) => ({
      key: `${question.id}-${index}`,
      index,
      number: question.position,
      slow: (question.time_spent_seconds ?? 0) > 120,
      classes: cn(
        'relative flex h-11 w-11 items-center justify-center rounded-xl border-2 text-sm font-bold transition-all duration-200',
        question.is_correct === true &&
          'border-emerald-300 bg-emerald-50 text-emerald-700 hover:bg-emerald-100',
        question.is_correct === false && 'border-red-300 bg-red-50 text-red-600 hover:bg-red-100',
        question.user_answer === null &&
          'border-slate-200 bg-slate-50 text-slate-400 hover:bg-slate-100',
        this.currentIndex() === index && 'scale-110 ring-2 ring-slate-900 ring-offset-2',
      ),
    })),
  );

  /** The five dots around the current question in the footer. */
  protected readonly dots = computed(() => {
    const start = Math.max(0, this.currentIndex() - 2);
    return this.filteredQuestions()
      .slice(start, this.currentIndex() + 3)
      .map((_, i) => {
        const index = start + i;
        return {
          index,
          classes: cn(
            'h-2.5 w-2.5 rounded-full transition-all',
            index === this.currentIndex()
              ? 'scale-125 bg-slate-900'
              : 'bg-slate-300 hover:bg-slate-400',
          ),
        };
      });
  });

  protected readonly sectionLabel = computed(() =>
    this.current()?.section === 'reading_writing' ? 'Reading & Writing' : 'Math',
  );
  protected readonly sectionBadgeClasses = computed(() =>
    cn(
      'rounded-lg px-3 py-1.5 text-xs font-bold uppercase tracking-wide',
      this.current()?.section === 'reading_writing'
        ? 'bg-blue-100 text-blue-700'
        : 'bg-amber-100 text-amber-700',
    ),
  );
  protected readonly currentDomainLabel = computed(() => {
    const domain = this.current()?.domain;
    return domain ? domainLabel(domain) : '';
  });

  protected readonly timeBadge = computed(() => {
    const seconds = this.current()?.time_spent_seconds;
    if (seconds === null || seconds === undefined || seconds <= 0) return null;
    return {
      label: formatTime(seconds),
      classes: cn(
        'flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium',
        seconds > 120 ? 'bg-amber-50 text-amber-700' : 'bg-brand-100/40 text-brand-800',
      ),
    };
  });

  protected readonly verdictClasses = computed(() => {
    const question = this.current();
    return cn(
      'flex items-center gap-2 rounded-full px-4 py-2 text-sm font-bold',
      question?.is_correct === true && 'bg-emerald-100 text-emerald-700',
      question?.is_correct === false && 'bg-red-100 text-red-600',
      question?.user_answer === null && 'bg-slate-100 text-slate-500',
    );
  });

  /** Null for a grid-in, which shows the two answer boxes instead. */
  protected readonly optionRows = computed(() => {
    const question = this.current();
    if (!question) return null;
    const isChoice =
      question.question_type === 'multiple_choice' ||
      question.question_type === 'multiple_choice_math';
    if (!isChoice || !question.options) return null;
    return question.options.map((option) => {
      const isUser = question.user_answer === option.id;
      const isCorrect = (question.correct_answer ?? []).includes(option.id);
      const showCorrect = this.showCorrectAnswer() && isCorrect;
      const showWrong = isUser && !isCorrect;
      const plain = !showCorrect && !showWrong;
      return {
        id: option.id,
        text: option.text,
        imageUrl: option.image_url ? getFullImageUrl(option.image_url) : null,
        imageAlt: option.image_alt || `Option ${option.id}`,
        imageStyle: optionImageStyle(option.image_width),
        isUser,
        showCorrect,
        showWrong,
        rowClasses: cn(
          'flex items-start gap-5 rounded-2xl border-2 p-6 transition-all duration-200',
          showCorrect && 'border-emerald-300 bg-emerald-50 shadow-sm',
          showWrong && 'border-red-300 bg-red-50 shadow-sm',
          plain && 'border-slate-200 hover:border-slate-300',
        ),
        markerClasses: cn(
          'flex h-12 w-12 shrink-0 items-center justify-center rounded-xl text-base font-bold transition-all',
          showCorrect && 'bg-emerald-500 text-white shadow-lg shadow-emerald-200',
          showWrong && 'bg-red-500 text-white shadow-lg shadow-red-200',
          plain && 'bg-slate-100 text-slate-600',
        ),
      };
    });
  });

  protected readonly gridInClasses = computed(() => {
    const question = this.current();
    return cn(
      'rounded-2xl border-2 p-6',
      question && !question.is_correct && question.user_answer !== null
        ? 'border-red-300 bg-red-50'
        : 'border-slate-200 bg-slate-50',
    );
  });

  /**
   * A module-level video with a per-question timecode wins over the question's own link;
   * a YouTube URL is turned into its embed form, keeping the start time.
   */
  protected readonly videoUrl = computed<SafeResourceUrl | null>(() => {
    const question = this.current();
    if (!question) return null;
    const moduleVideo = question.module_video_url;
    const startSeconds = question.explanation_video_start_seconds;
    const rawUrl =
      moduleVideo && startSeconds != null
        ? `${moduleVideo}${moduleVideo.includes('?') ? '&' : '?'}t=${startSeconds}`
        : question.explanation_video_url;
    if (!rawUrl) return null;
    const ytId = rawUrl.match(/(?:youtube\.com\/watch\?v=|youtu\.be\/)([^&?]+)/)?.[1];
    const startSec = rawUrl.match(/[?&]t=(\d+)/)?.[1];
    const embed = ytId
      ? `https://www.youtube.com/embed/${ytId}${startSec ? `?start=${startSec}` : ''}`
      : rawUrl;
    // An iframe src is a trusted-resource-URL binding; it comes from an admin-authored field.
    return this.sanitizer.bypassSecurityTrustResourceUrl(embed);
  });

  protected readonly aiContext = computed<QuestionContext>(() => {
    const question = this.current();
    if (!question) return { question_text: '' };
    return {
      question_text: question.question_text,
      options: question.options,
      correct_answer: question.correct_answer,
      explanation: question.explanation,
      domain: question.domain,
      user_answer: question.user_answer,
      is_correct: question.is_correct,
      passage_title: question.passage?.title,
      passage_content: question.passage?.content,
      question_image_url: question.question_image_url,
    };
  });

  constructor() {
    effect(() => {
      const id = Number(this.attemptId());
      if (!id) return;
      this.isLoading.set(true);
      this.exam
        .getAttemptReview(id)
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe({
          next: (data) => {
            this.review.set(data);
            this.isLoading.set(false);
          },
          error: () => {
            this.review.set(null);
            this.isLoading.set(false);
          },
        });
    });

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.target instanceof HTMLInputElement) return;
      if (event.key === 'ArrowRight' || event.key === 'j') this.goNext();
      if (event.key === 'ArrowLeft' || event.key === 'k') this.goPrev();
    };
    window.addEventListener('keydown', onKeyDown);
    this.destroyRef.onDestroy(() => window.removeEventListener('keydown', onKeyDown));
  }

  protected imageUrl(url: string): string {
    return getFullImageUrl(url);
  }

  protected toggleClasses(on: boolean): string {
    return cn(
      'relative h-7 w-12 rounded-full transition-all duration-200',
      on ? 'bg-primary' : 'bg-muted',
    );
  }

  protected knobClasses(on: boolean): string {
    return cn(
      'absolute top-1 h-5 w-5 rounded-full bg-white shadow-sm transition-all duration-200',
      on ? 'left-6' : 'left-1',
    );
  }

  protected moduleTabClasses(id: string | null): string {
    return cn(
      'whitespace-nowrap rounded-lg px-4 py-2 text-sm font-medium transition-all duration-200',
      this.selectedModule() === (id ?? 'all')
        ? 'bg-slate-100 text-slate-900'
        : 'text-muted-foreground hover:text-foreground',
    );
  }

  /** A new filter starts at the first question that matches it. */
  protected setFilter(filter: FilterType): void {
    this.filter.set(filter);
    this.currentIndex.set(0);
  }

  protected setModule(id: string): void {
    this.selectedModule.set(id);
    this.currentIndex.set(0);
  }

  protected showAll(): void {
    this.filter.set('all');
    this.selectedModule.set('all');
    this.currentIndex.set(0);
  }

  protected goNext(): void {
    if (this.currentIndex() < this.filteredQuestions().length - 1) {
      this.currentIndex.update((i) => i + 1);
    }
  }

  protected goPrev(): void {
    if (this.currentIndex() > 0) this.currentIndex.update((i) => i - 1);
  }

  protected goDashboard(): void {
    void this.router.navigate(['/dashboard']);
  }

  protected goResults(): void {
    void this.router.navigate(['/results', this.attemptId()]);
  }

  protected practiceWrong(): void {
    this.practicePending.set(true);
    this.exam
      .getPracticeWrongQuestions(Number(this.attemptId()))
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (data) => {
          this.practicePending.set(false);
          this.toast.toast({
            title: 'Practice session created',
            description: `${data.question_count} questions ready`,
          });
        },
        // React's mutation has no error handler either.
        error: () => this.practicePending.set(false),
      });
  }
}

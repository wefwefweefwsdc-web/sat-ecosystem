import {
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  input,
  linkedSignal,
  signal,
  untracked,
} from '@angular/core';
import { Router } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  ArrowLeft,
  Check,
  ChevronLeft,
  ChevronRight,
  Eye,
  Lightbulb,
  Target,
  TrendingUp,
  X,
} from 'lucide';
import { Icon, RichContent } from '@ui';
import {
  TrialService,
  type TrialReview,
  type TrialReviewModule,
  type TrialReviewQuestion,
} from '@core/trial';
import { apiErrorMessage } from '@core/api/api-error';
import { cn } from '@lib/utils';

/**
 * Port of frontend/src/pages/TrialReviewPage.tsx — `/trial/review?token=…`.
 *
 * The guest's own answer sheet, one question at a time, with a sidebar that scores the
 * attempt by content domain. `/trial/{token}/review` is only served once the attempt has
 * been claimed, which is why the results page sends an unclaimed visitor to /register first.
 *
 * The display toggles are hand-rolled pills rather than the `Switch` primitive, exactly as
 * React had them — a label with a 12×7 track and a sliding dot.
 */

type FilterType = 'all' | 'correct' | 'incorrect' | 'skipped';

const FILTERS: FilterType[] = ['all', 'correct', 'incorrect', 'skipped'];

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

/** The sidebar ring is 90px with an 8px stroke. */
const RING_SIZE = 90;
const RING_STROKE = 8;
const RING_RADIUS = (RING_SIZE - RING_STROKE) / 2;
const RING_CIRCUMFERENCE = RING_RADIUS * 2 * Math.PI;

interface QuestionWithModule extends TrialReviewQuestion {
  module_id: number;
  /** 1-based place in its module, shown instead of the stored question_number, which has gaps. */
  position: number;
}

interface DomainStat {
  domain: string;
  label: string;
  correct: number;
  total: number;
  accuracy: number;
}

@Component({
  selector: 'app-trial-review-page',
  imports: [Icon, RichContent],
  host: {
    class: 'contents',
    '(window:keydown)': 'onKeydown($event)',
  },
  template: `
    @if (isLoading()) {
      <div class="flex items-center justify-center py-32">
        <div class="space-y-4 text-center">
          <div
            class="mx-auto h-12 w-12 animate-spin rounded-full border-4 border-primary/20 border-t-primary"
          ></div>
          <p class="text-sm text-muted-foreground">Loading review…</p>
        </div>
      </div>
    } @else if (error() || !review()) {
      <div class="flex items-center justify-center py-32">
        <div class="space-y-4 text-center">
          <svg [appIcon]="X" class="mx-auto h-12 w-12 text-red-500"></svg>
          <p class="text-muted-foreground">{{ error() || 'Unable to load review' }}</p>
          <button type="button" class="text-sm text-primary hover:underline" (click)="goHome()">
            ← Back to Home
          </button>
        </div>
      </div>
    } @else if (review(); as rev) {
      <div class="min-h-screen bg-background">
        <div class="container mx-auto flex max-w-7xl items-start gap-6 px-4 py-8">
          <!-- Sidebar -->
          <aside class="hidden w-80 shrink-0 flex-col space-y-6 lg:flex">
            <div class="flex items-center gap-4">
              <button
                type="button"
                class="rounded-xl border bg-card p-2.5 shadow-sm transition-all hover:-translate-x-0.5 hover:shadow-md"
                (click)="backToResults()"
              >
                <svg [appIcon]="ArrowLeft" class="h-5 w-5 text-muted-foreground"></svg>
              </button>
              <div class="min-w-0 flex-1">
                <h1 class="truncate text-lg font-bold text-foreground">Trial Review</h1>
                <p class="text-xs text-muted-foreground">
                  {{ rev.guest_name }} {{ rev.guest_surname }}
                </p>
              </div>
            </div>

            <!-- Score card -->
            <div
              class="relative overflow-hidden rounded-2xl bg-gradient-to-br from-slate-900 via-slate-800 to-slate-900 p-6 text-white"
            >
              <div class="relative flex items-center justify-between">
                <div>
                  <p class="mb-1 text-sm text-white/60">Your Score</p>
                  <div class="flex items-baseline gap-2">
                    <span class="text-4xl font-bold">{{ correctCount() }}</span>
                    <span class="text-xl text-white/50">/ {{ totalCount() }}</span>
                  </div>
                  @if (rev.total_score) {
                    <div class="mt-2 text-2xl font-bold text-white/90">
                      {{ rev.total_score }}<span class="text-base text-white/40"> / 1600</span>
                    </div>
                  }
                </div>

                <div class="relative inline-flex items-center justify-center">
                  <svg [attr.width]="ringSize" [attr.height]="ringSize" class="-rotate-90 transform">
                    <circle
                      [attr.cx]="ringSize / 2"
                      [attr.cy]="ringSize / 2"
                      [attr.r]="ringRadius"
                      fill="none"
                      stroke="currentColor"
                      [attr.stroke-width]="ringStroke"
                      class="text-muted/30"
                    />
                    <circle
                      [attr.cx]="ringSize / 2"
                      [attr.cy]="ringSize / 2"
                      [attr.r]="ringRadius"
                      fill="none"
                      stroke="url(#tg)"
                      [attr.stroke-width]="ringStroke"
                      stroke-linecap="round"
                      [attr.stroke-dasharray]="ringCircumference"
                      [attr.stroke-dashoffset]="ringOffset()"
                      class="transition-all duration-1000 ease-out"
                    />
                    <defs>
                      <linearGradient id="tg" x1="0%" y1="0%" x2="100%" y2="0%">
                        <stop offset="0%" stop-color="hsl(var(--secondary))" />
                        <stop offset="100%" stop-color="hsl(38, 92%, 60%)" />
                      </linearGradient>
                    </defs>
                  </svg>
                  <div class="absolute inset-0 flex items-center justify-center">
                    <span class="text-xl font-bold text-foreground">{{ roundedAccuracy() }}%</span>
                  </div>
                </div>
              </div>

              <div class="relative mt-6 flex items-center gap-4 border-t border-white/10 pt-4">
                <div class="flex items-center gap-2">
                  <div class="h-3 w-3 rounded-full bg-emerald-400"></div>
                  <span class="text-sm">{{ correctCount() }} correct</span>
                </div>
                <div class="flex items-center gap-2">
                  <div class="h-3 w-3 rounded-full bg-red-400"></div>
                  <span class="text-sm">{{ incorrectCount() }} wrong</span>
                </div>
              </div>
            </div>

            <!-- Domain stats -->
            @if (domainStats().length > 0) {
              <div class="space-y-4 rounded-2xl border bg-card p-5">
                <div class="flex items-center gap-2">
                  <div class="flex h-8 w-8 items-center justify-center rounded-lg bg-amber-50">
                    <svg [appIcon]="TrendingUp" class="h-4 w-4 text-amber-600"></svg>
                  </div>
                  <span class="text-sm font-semibold text-foreground">By Domain</span>
                </div>
                <div class="space-y-3">
                  @for (d of domainStats(); track d.domain) {
                    <div class="space-y-1.5">
                      <div class="flex items-center justify-between text-sm">
                        <span class="truncate pr-2 text-muted-foreground">{{ d.label }}</span>
                        <span [class]="domainPercentClass(d)">{{ round(d.accuracy) }}%</span>
                      </div>
                      <div class="h-2 overflow-hidden rounded-full bg-muted">
                        <div [class]="domainBarClass(d)" [style.width.%]="d.accuracy"></div>
                      </div>
                    </div>
                  }
                </div>
              </div>
            }

            <!-- Display options -->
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
                    >Show Correct Answers</span
                  >
                  <button
                    type="button"
                    [class]="toggleTrackClass(showCorrectAnswer())"
                    (click)="showCorrectAnswer.set(!showCorrectAnswer())"
                  >
                    <div [class]="toggleDotClass(showCorrectAnswer())"></div>
                  </button>
                </label>
                <label class="group flex cursor-pointer items-center justify-between">
                  <span
                    class="text-sm text-muted-foreground transition-colors group-hover:text-foreground"
                    >Show Explanations</span
                  >
                  <button
                    type="button"
                    [class]="toggleTrackClass(showExplanation())"
                    (click)="showExplanation.set(!showExplanation())"
                  >
                    <div [class]="toggleDotClass(showExplanation())"></div>
                  </button>
                </label>
              </div>
            </div>

            <div class="flex items-center justify-center gap-3 text-xs text-muted-foreground">
              <span>
                Use
                <kbd class="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px]">←</kbd>
                <kbd class="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px]">→</kbd>
                to navigate
              </span>
            </div>
          </aside>

          <!-- Main content -->
          <div class="min-w-0 flex-1 space-y-6">
            <!-- Mobile header -->
            <div class="flex items-center gap-3 lg:hidden">
              <button
                type="button"
                class="rounded-xl border bg-card p-2 shadow-sm"
                (click)="backToResults()"
              >
                <svg [appIcon]="ArrowLeft" class="h-5 w-5 text-muted-foreground"></svg>
              </button>
              <div class="min-w-0 flex-1">
                <h1 class="text-lg font-bold text-foreground">Trial Review</h1>
                <p class="text-xs text-muted-foreground">
                  {{ correctCount() }}/{{ totalCount() }} correct
                </p>
              </div>
            </div>

            <!-- Filter tabs -->
            <div class="flex flex-wrap items-center gap-4">
              <div class="flex items-center rounded-xl border bg-card p-1.5 shadow-sm">
                @for (f of filters; track f) {
                  <button type="button" [class]="filterTabClass(f)" (click)="filter.set(f)">
                    @switch (f) {
                      @case ('all') {
                        <span>All <span class="opacity-60">({{ totalCount() }})</span></span>
                      }
                      @case ('correct') {
                        <span class="flex items-center gap-1.5">
                          <svg [appIcon]="Check" class="h-3.5 w-3.5"></svg> {{ correctCount() }}
                        </span>
                      }
                      @case ('incorrect') {
                        <span class="flex items-center gap-1.5">
                          <svg [appIcon]="X" class="h-3.5 w-3.5"></svg> {{ incorrectCount() }}
                        </span>
                      }
                      @case ('skipped') {
                        <span class="opacity-70">Skipped ({{ skippedCount() }})</span>
                      }
                    }
                  </button>
                }
              </div>

              @if (rev.modules.length > 1) {
                <div
                  class="flex items-center overflow-x-auto rounded-xl border bg-card p-1.5 shadow-sm"
                >
                  <button
                    type="button"
                    [class]="moduleTabClass(null)"
                    (click)="selectedModule.set('all')"
                  >
                    All Modules
                  </button>
                  @for (m of rev.modules; track m.module_id) {
                    <button
                      type="button"
                      [class]="moduleTabClass(m)"
                      (click)="selectedModule.set(m.module_id.toString())"
                    >
                      {{ moduleTabLabel(m) }}
                    </button>
                  }
                </div>
              }
            </div>

            <!-- Question pills -->
            <div class="flex flex-wrap gap-2">
              @for (q of filteredQuestions(); track $index; let i = $index) {
                <button type="button" [class]="pillClass(q, i)" (click)="currentIndex.set(i)">
                  {{ q.position }}
                </button>
              }
            </div>

            <!-- Question card -->
            @if (current(); as c) {
              <div class="overflow-hidden rounded-3xl border bg-card shadow-lg">
                <!-- Header -->
                <div
                  class="flex flex-wrap items-center gap-4 border-b bg-gradient-to-r from-slate-50 to-white px-8 py-5"
                >
                  <div class="flex items-center gap-3">
                    <span
                      class="flex h-10 w-10 items-center justify-center rounded-xl bg-slate-900 font-bold text-white"
                    >
                      {{ c.position }}
                    </span>
                    <div [class]="sectionChipClass(c)">{{ sectionLabel(c) }}</div>
                  </div>

                  @if (c.domain) {
                    <div class="rounded-lg bg-slate-100 px-3 py-1.5 text-xs font-medium text-slate-600">
                      {{ domainLabel(c.domain) }}
                    </div>
                  }

                  <div class="ml-auto flex items-center gap-4">
                    <span class="text-sm font-medium text-muted-foreground">
                      {{ currentIndex() + 1 }} of {{ filteredQuestions().length }}
                    </span>
                    <div [class]="verdictChipClass(c)">
                      @if (c.is_correct === true) {
                        <svg [appIcon]="Check" class="h-4 w-4"></svg> Correct
                      } @else if (c.is_correct === false) {
                        <svg [appIcon]="X" class="h-4 w-4"></svg> Incorrect
                      }
                      @if (c.user_answer === null) {
                        Skipped
                      }
                    </div>
                  </div>
                </div>

                <!-- Body -->
                <div class="p-8 lg:p-10">
                  @if (c.passage; as passage) {
                    <div
                      class="mb-10 rounded-2xl border border-slate-200 bg-gradient-to-br from-slate-50 to-slate-100/50 p-8"
                    >
                      @if (passage.title) {
                        <p class="mb-4 text-xs font-bold uppercase tracking-wider text-slate-500">
                          {{ passage.title }}
                        </p>
                      }
                      <app-rich-content
                        [content]="passage.content"
                        class="text-sm leading-relaxed"
                      />
                    </div>
                  }

                  <app-rich-content [content]="c.question_text" class="mb-10 text-base" />

                  @if (c.question_image_url) {
                    <img
                      [src]="c.question_image_url"
                      alt="Question"
                      class="mb-10 max-w-full rounded-2xl border shadow-sm"
                    />
                  }

                  @if (hasOptions(c)) {
                    <div class="space-y-4">
                      @for (opt of c.options; track opt.id) {
                        <div [class]="optionRowClass(c, opt.id)">
                          <span [class]="optionLetterClass(c, opt.id)">{{ opt.id }}</span>
                          <div class="flex-1 pt-0.5">
                            @if (opt.image_url) {
                              <img
                                [src]="opt.image_url"
                                [alt]="'Option ' + opt.id"
                                class="mb-3 max-w-xs rounded-2xl border"
                              />
                            }
                            <app-rich-content [content]="opt.text" class="text-sm" />
                          </div>
                          <div class="flex shrink-0 items-center gap-3 pt-1">
                            @if (highlightCorrect(c, opt.id)) {
                              <svg [appIcon]="Check" class="h-6 w-6 text-emerald-600"></svg>
                            }
                            @if (isWrongPick(c, opt.id)) {
                              <svg [appIcon]="X" class="h-6 w-6 text-red-500"></svg>
                            }
                            @if (c.user_answer === opt.id) {
                              <span
                                class="text-xs font-bold uppercase tracking-wider text-slate-400"
                                >Your answer</span
                              >
                            }
                          </div>
                        </div>
                      }
                    </div>
                  } @else {
                    <div class="grid grid-cols-2 gap-6">
                      <div [class]="gridInAnswerClass(c)">
                        <p class="mb-2 text-xs font-bold uppercase tracking-wider text-slate-500">
                          Your Answer
                        </p>
                        <p class="font-mono text-3xl font-bold text-slate-900">
                          {{ c.user_answer || '—' }}
                        </p>
                      </div>
                      @if (showCorrectAnswer()) {
                        <div class="rounded-2xl border-2 border-emerald-300 bg-emerald-50 p-6">
                          <p
                            class="mb-2 text-xs font-bold uppercase tracking-wider text-emerald-600"
                          >
                            Correct Answer
                          </p>
                          <p class="font-mono text-3xl font-bold text-emerald-700">
                            {{ c.correct_answer.join(' or ') }}
                          </p>
                        </div>
                      }
                    </div>
                  }

                  @if (showExplanation() && c.explanation) {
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
                      <app-rich-content
                        [content]="c.explanation"
                        class="text-sm text-blue-900/80"
                      />
                    </div>
                  }
                </div>

                <!-- Footer nav -->
                <div
                  class="flex items-center justify-between border-t bg-gradient-to-r from-slate-50 to-white px-8 py-5"
                >
                  <button
                    type="button"
                    class="flex items-center gap-2 rounded-xl px-5 py-3 text-sm font-semibold text-slate-600 transition-all hover:bg-slate-100 hover:text-slate-900 disabled:opacity-30"
                    [disabled]="currentIndex() === 0"
                    (click)="goPrev()"
                  >
                    <svg [appIcon]="ChevronLeft" class="h-5 w-5"></svg> Previous
                  </button>
                  <div class="flex items-center gap-2">
                    @for (idx of footerDots(); track idx) {
                      <button
                        type="button"
                        [class]="footerDotClass(idx)"
                        (click)="currentIndex.set(idx)"
                      ></button>
                    }
                  </div>
                  <button
                    type="button"
                    class="flex items-center gap-2 rounded-xl px-5 py-3 text-sm font-semibold text-slate-600 transition-all hover:bg-slate-100 hover:text-slate-900 disabled:opacity-30"
                    [disabled]="currentIndex() >= filteredQuestions().length - 1"
                    (click)="goNext()"
                  >
                    Next <svg [appIcon]="ChevronRight" class="h-5 w-5"></svg>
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
                  (click)="resetFilters()"
                >
                  Show all questions
                </button>
              </div>
            }
          </div>
        </div>
      </div>
    }
  `,
})
export class TrialReviewPage {
  private readonly trial = inject(TrialService);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);

  /** `?token=` — bound by `withComponentInputBinding()`. */
  readonly token = input('');

  protected readonly ArrowLeft = ArrowLeft;
  protected readonly Check = Check;
  protected readonly ChevronLeft = ChevronLeft;
  protected readonly ChevronRight = ChevronRight;
  protected readonly Eye = Eye;
  protected readonly Lightbulb = Lightbulb;
  protected readonly Target = Target;
  protected readonly TrendingUp = TrendingUp;
  protected readonly X = X;

  protected readonly filters = FILTERS;
  protected readonly ringSize = RING_SIZE;
  protected readonly ringStroke = RING_STROKE;
  protected readonly ringRadius = RING_RADIUS;
  protected readonly ringCircumference = RING_CIRCUMFERENCE;

  protected readonly review = signal<TrialReview | null>(null);
  protected readonly isLoading = signal(true);
  protected readonly error = signal('');

  protected readonly filter = signal<FilterType>('all');
  protected readonly selectedModule = signal('all');
  protected readonly showCorrectAnswer = signal(true);
  protected readonly showExplanation = signal(true);

  /**
   * Changing either filter sends you back to the first match — React did it with an effect,
   * a `linkedSignal` says the same thing without a second render pass.
   */
  protected readonly currentIndex = linkedSignal<number>(() => {
    this.filter();
    this.selectedModule();
    return 0;
  });

  private readonly allQuestions = computed<QuestionWithModule[]>(() => {
    const review = this.review();
    if (!review) return [];
    return review.modules.flatMap((m) =>
      m.questions.map((q, i) => ({ ...q, module_id: m.module_id, position: i + 1 })),
    );
  });

  protected readonly filteredQuestions = computed<QuestionWithModule[]>(() => {
    let qs = this.allQuestions();
    const selected = this.selectedModule();
    if (selected !== 'all') qs = qs.filter((q) => q.module_id.toString() === selected);
    switch (this.filter()) {
      case 'correct':
        return qs.filter((q) => q.is_correct === true);
      case 'incorrect':
        return qs.filter((q) => q.is_correct === false);
      case 'skipped':
        return qs.filter((q) => q.user_answer === null);
      default:
        return qs;
    }
  });

  protected readonly current = computed<QuestionWithModule | null>(
    () => this.filteredQuestions()[this.currentIndex()] ?? null,
  );

  protected readonly correctCount = computed(
    () => this.allQuestions().filter((q) => q.is_correct === true).length,
  );
  protected readonly incorrectCount = computed(
    () => this.allQuestions().filter((q) => q.is_correct === false).length,
  );
  protected readonly skippedCount = computed(
    () => this.allQuestions().filter((q) => q.user_answer === null).length,
  );
  protected readonly totalCount = computed(() => this.allQuestions().length);

  private readonly accuracy = computed(() =>
    this.totalCount() > 0 ? (this.correctCount() / this.totalCount()) * 100 : 0,
  );
  protected readonly roundedAccuracy = computed(() => Math.round(this.accuracy()));
  protected readonly ringOffset = computed(
    () => RING_CIRCUMFERENCE - (this.accuracy() / 100) * RING_CIRCUMFERENCE,
  );

  /** Weakest domain first — that is the one worth studying. */
  protected readonly domainStats = computed<DomainStat[]>(() => {
    const map: Record<string, { correct: number; total: number }> = {};
    for (const q of this.allQuestions()) {
      if (!q.domain) continue;
      const bucket = (map[q.domain] ??= { correct: 0, total: 0 });
      bucket.total++;
      if (q.is_correct) bucket.correct++;
    }
    return Object.entries(map)
      .map(([key, val]) => ({
        domain: key,
        label: DOMAIN_LABELS[key] || key,
        correct: val.correct,
        total: val.total,
        accuracy: val.total > 0 ? (val.correct / val.total) * 100 : 0,
      }))
      .sort((a, b) => a.accuracy - b.accuracy);
  });

  /** React showed the two neighbours on each side of the current question. */
  protected readonly footerDots = computed(() => {
    const start = Math.max(0, this.currentIndex() - 2);
    return this.filteredQuestions()
      .slice(start, this.currentIndex() + 3)
      .map((_, i) => start + i);
  });

  constructor() {
    effect(() => {
      const token = this.token();
      untracked(() => {
        if (!token) {
          this.error.set('Invalid link');
          this.isLoading.set(false);
          return;
        }
        this.trial
          .getReview(token)
          .pipe(takeUntilDestroyed(this.destroyRef))
          .subscribe({
            next: (r) => {
              this.review.set(r);
              this.isLoading.set(false);
            },
            error: (err: unknown) => {
              this.error.set(apiErrorMessage(err, 'Request failed'));
              this.isLoading.set(false);
            },
          });
      });
    });
  }

  protected round(value: number): number {
    return Math.round(value);
  }

  protected domainLabel(domain: string): string {
    return DOMAIN_LABELS[domain] || domain;
  }

  protected sectionLabel(q: QuestionWithModule): string {
    return q.section === 'reading_writing' ? 'Reading & Writing' : 'Math';
  }

  protected moduleTabLabel(m: TrialReviewModule): string {
    const section = m.section === 'reading_writing' ? 'R&W' : 'Math';
    return `${section} M${m.module_type === 'module_1' ? '1' : '2'}`;
  }

  protected goHome(): void {
    void this.router.navigate(['/']);
  }

  protected backToResults(): void {
    void this.router.navigate(['/trial/results'], { queryParams: { token: this.token() } });
  }

  protected goNext(): void {
    if (this.currentIndex() < this.filteredQuestions().length - 1) {
      this.currentIndex.update((i) => i + 1);
    }
  }

  protected goPrev(): void {
    if (this.currentIndex() > 0) this.currentIndex.update((i) => i - 1);
  }

  protected resetFilters(): void {
    this.filter.set('all');
    this.selectedModule.set('all');
  }

  protected onKeydown(event: KeyboardEvent): void {
    if (event.target instanceof HTMLInputElement) return;
    if (event.key === 'ArrowRight' || event.key === 'j') this.goNext();
    if (event.key === 'ArrowLeft' || event.key === 'k') this.goPrev();
  }

  // ── Option state ───────────────────────────────────────────────────────────

  protected hasOptions(q: QuestionWithModule): boolean {
    return (
      (q.question_type === 'multiple_choice' || q.question_type === 'multiple_choice_math') &&
      !!q.options
    );
  }

  protected highlightCorrect(q: QuestionWithModule, optionId: string): boolean {
    return this.showCorrectAnswer() && q.correct_answer.includes(optionId);
  }

  protected isWrongPick(q: QuestionWithModule, optionId: string): boolean {
    return q.user_answer === optionId && !q.correct_answer.includes(optionId);
  }

  // ── Class helpers ──────────────────────────────────────────────────────────

  protected domainPercentClass(d: DomainStat): string {
    return cn(
      'font-bold tabular-nums',
      d.accuracy >= 70 ? 'text-emerald-600' : d.accuracy >= 50 ? 'text-amber-600' : 'text-red-500',
    );
  }

  protected domainBarClass(d: DomainStat): string {
    return cn(
      'h-full rounded-full bg-gradient-to-r transition-all duration-500',
      DOMAIN_COLORS[d.domain] || 'from-gray-400 to-gray-500',
    );
  }

  protected toggleTrackClass(on: boolean): string {
    return cn(
      'w-12 h-7 rounded-full transition-all duration-200 relative',
      on ? 'bg-primary' : 'bg-muted',
    );
  }

  protected toggleDotClass(on: boolean): string {
    return cn(
      'absolute top-1 w-5 h-5 rounded-full bg-white shadow-sm transition-all duration-200',
      on ? 'left-6' : 'left-1',
    );
  }

  protected filterTabClass(f: FilterType): string {
    return cn(
      'px-4 py-2 text-sm font-medium rounded-lg transition-all duration-200',
      this.filter() === f
        ? 'bg-primary text-primary-foreground shadow-sm'
        : 'text-muted-foreground hover:text-foreground hover:bg-muted/50',
    );
  }

  /** `null` is the "All Modules" tab. */
  protected moduleTabClass(m: TrialReviewModule | null): string {
    const base =
      'px-4 py-2 text-sm font-medium rounded-lg transition-all duration-200 whitespace-nowrap';
    if (!m) {
      return cn(
        base,
        this.selectedModule() === 'all'
          ? 'bg-slate-100 text-slate-900'
          : 'text-muted-foreground hover:text-foreground',
      );
    }
    const active = this.selectedModule() === m.module_id.toString();
    return cn(
      base,
      active
        ? m.section === 'reading_writing'
          ? 'bg-blue-100 text-blue-700'
          : 'bg-amber-100 text-amber-700'
        : 'text-muted-foreground hover:text-foreground',
    );
  }

  protected pillClass(q: QuestionWithModule, i: number): string {
    return cn(
      'relative w-11 h-11 rounded-xl text-sm font-bold flex items-center justify-center transition-all duration-200 border-2',
      q.is_correct === true && 'bg-emerald-50 border-emerald-300 text-emerald-700 hover:bg-emerald-100',
      q.is_correct === false && 'bg-red-50 border-red-300 text-red-600 hover:bg-red-100',
      q.user_answer === null && 'bg-slate-50 border-slate-200 text-slate-400 hover:bg-slate-100',
      this.currentIndex() === i && 'ring-2 ring-offset-2 ring-slate-900 scale-110',
    );
  }

  protected sectionChipClass(q: QuestionWithModule): string {
    return cn(
      'px-3 py-1.5 rounded-lg text-xs font-bold uppercase tracking-wide',
      q.section === 'reading_writing' ? 'bg-blue-100 text-blue-700' : 'bg-amber-100 text-amber-700',
    );
  }

  protected verdictChipClass(q: QuestionWithModule): string {
    return cn(
      'px-4 py-2 rounded-full text-sm font-bold flex items-center gap-2',
      q.is_correct === true && 'bg-emerald-100 text-emerald-700',
      q.is_correct === false && 'bg-red-100 text-red-600',
      q.user_answer === null && 'bg-slate-100 text-slate-500',
    );
  }

  protected optionRowClass(q: QuestionWithModule, optionId: string): string {
    const correct = this.highlightCorrect(q, optionId);
    const wrong = this.isWrongPick(q, optionId);
    return cn(
      'flex items-start gap-5 p-6 rounded-2xl border-2 transition-all duration-200',
      correct && 'bg-emerald-50 border-emerald-300 shadow-sm',
      wrong && 'bg-red-50 border-red-300 shadow-sm',
      !correct && !wrong && 'border-slate-200 hover:border-slate-300',
    );
  }

  protected optionLetterClass(q: QuestionWithModule, optionId: string): string {
    const correct = this.highlightCorrect(q, optionId);
    const wrong = this.isWrongPick(q, optionId);
    return cn(
      'w-12 h-12 rounded-xl flex items-center justify-center text-base font-bold shrink-0',
      correct && 'bg-emerald-500 text-white shadow-lg shadow-emerald-200',
      wrong && 'bg-red-500 text-white shadow-lg shadow-red-200',
      !correct && !wrong && 'bg-slate-100 text-slate-600',
    );
  }

  protected gridInAnswerClass(q: QuestionWithModule): string {
    return cn(
      'p-6 rounded-2xl border-2',
      !q.is_correct && q.user_answer ? 'border-red-300 bg-red-50' : 'border-slate-200 bg-slate-50',
    );
  }

  protected footerDotClass(idx: number): string {
    return cn(
      'w-2.5 h-2.5 rounded-full transition-all',
      idx === this.currentIndex() ? 'bg-slate-900 scale-125' : 'bg-slate-300 hover:bg-slate-400',
    );
  }
}

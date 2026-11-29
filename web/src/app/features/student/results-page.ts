import { Component, DestroyRef, computed, effect, inject, input, signal } from '@angular/core';
import { Router } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  ArrowLeft,
  Award,
  BadgeCheck,
  BookOpen,
  Calculator,
  CheckCircle2,
  ChevronRight,
  Clock,
  Copy,
  FileText,
  Gift,
  Loader2,
  Mail,
  Share2,
  Sparkles,
  Target,
  TrendingUp,
  Trophy,
  XCircle,
  type IconNode,
} from 'lucide';
import { Badge, BubbleLoader, Button, CountUp, Icon, Input, Progress, ToastService, burstConfetti } from '@ui';
import { apiErrorMessage } from '@core/api/api-error';
import { ExamService, type TestAttemptDetail, type TrialPromo } from '@core/exam';
import { AuthService, AuthStore, daysLeft, planLabel, type SubscriptionPlan } from '@core/auth';
import { PaymentService } from '@core/payments';
import { TestService } from '@core/tests';
import { UserService } from '@core/users';
import { cn } from '../../lib/utils';
import { booksForDomains } from '../../data/book-topics';
import { BookShelf } from './book-recommendation';

/** Port of frontend/src/pages/student/ResultsPage.tsx. */

const RW_DOMAINS = [
  'craft_and_structure',
  'information_and_ideas',
  'standard_english_conventions',
  'expression_of_ideas',
];
const MATH_DOMAINS = [
  'algebra',
  'advanced_math',
  'problem_solving_data_analysis',
  'geometry_trigonometry',
];

interface Tier {
  label: string;
  color: string;
  icon: IconNode;
}

/** The banner above the headline score. */
function tierFor(score: number): Tier {
  if (score >= 1500)
    return {
      label: 'Outstanding',
      color: 'bg-gradient-to-r from-purple-500 to-pink-500',
      icon: Trophy,
    };
  if (score >= 1400)
    return {
      label: 'Excellent',
      color: 'bg-gradient-to-r from-emerald-500 to-teal-500',
      icon: Award,
    };
  if (score >= 1200)
    return {
      label: 'Good Progress',
      color: 'bg-gradient-to-r from-blue-500 to-cyan-500',
      icon: TrendingUp,
    };
  if (score >= 1000)
    return {
      label: 'On Track',
      color: 'bg-gradient-to-r from-amber-500 to-orange-500',
      icon: Sparkles,
    };
  return { label: 'Keep Practicing', color: 'bg-slate-500', icon: Target };
}

/** "problem_solving_data_analysis" → "Problem Solving Data Analysis". */
function formatDomain(domain: string): string {
  return domain.replace(/_/g, ' ').replace(/\b\w/g, (l) => l.toUpperCase());
}

function accuracyTone(percentage: number): string {
  if (percentage >= 80) return 'text-emerald-600';
  if (percentage >= 60) return 'text-blue-600';
  return 'text-amber-600';
}

/** One of the two big section cards. */
@Component({
  selector: 'app-animated-score',
  imports: [Icon],
  template: `
    <div class="relative">
      <div [class]="glowClasses()"></div>
      <div
        class="relative rounded-3xl border border-white/20 bg-white/80 p-8 shadow-2xl backdrop-blur-xl dark:bg-card/80"
      >
        <div class="mb-4 flex items-center gap-3">
          <div [class]="badgeClasses()">
            <svg [appIcon]="isRw() ? BookOpen : Calculator" class="h-5 w-5"></svg>
          </div>
          <span class="text-sm font-medium uppercase tracking-wider text-muted-foreground">
            {{ label() }}
          </span>
        </div>
        <div class="flex items-baseline gap-2">
          <span [class]="scoreClasses()">{{ score() }}</span>
          <span class="text-2xl font-light text-muted-foreground">/ {{ max() }}</span>
        </div>
        <div class="mt-4">
          <div class="mb-2 flex justify-between text-xs text-muted-foreground">
            <span>Performance</span>
            <span>{{ percentage() }}%</span>
          </div>
          <div class="h-2 overflow-hidden rounded-full bg-slate-100 dark:bg-muted">
            <div [class]="barClasses()" [style.width.%]="percentage()"></div>
          </div>
        </div>
      </div>
    </div>
  `,
  host: { class: 'contents' },
})
export class AnimatedScore {
  readonly score = input.required<number>();
  readonly max = input.required<number>();
  readonly label = input.required<string>();
  /** 'blue' is Reading & Writing, 'amber' is Math. */
  readonly color = input.required<'blue' | 'amber'>();

  protected readonly BookOpen = BookOpen;
  protected readonly Calculator = Calculator;

  protected readonly isRw = computed(() => this.color() === 'blue');
  protected readonly percentage = computed(() => Math.round((this.score() / this.max()) * 100));
  protected readonly glowClasses = computed(() =>
    cn(
      'absolute inset-0 rounded-3xl opacity-20 blur-3xl',
      this.isRw() ? 'bg-blue-500' : 'bg-amber-500',
    ),
  );
  protected readonly badgeClasses = computed(() =>
    cn(
      'flex h-10 w-10 items-center justify-center rounded-xl',
      this.isRw() ? 'bg-blue-500/10 text-blue-600' : 'bg-amber-500/10 text-amber-600',
    ),
  );
  protected readonly scoreClasses = computed(() =>
    cn('text-6xl font-bold tracking-tight', this.isRw() ? 'text-blue-600' : 'text-amber-600'),
  );
  protected readonly barClasses = computed(() =>
    cn(
      'h-full rounded-full transition-all duration-1000',
      this.isRw()
        ? 'bg-gradient-to-r from-blue-500 to-blue-600'
        : 'bg-gradient-to-r from-amber-500 to-amber-600',
    ),
  );
}

/** One content domain, with its bar and a Strong / Needs Work verdict. */
@Component({
  selector: 'app-domain-card',
  imports: [Icon, Button, Progress],
  template: `
    <div
      class="group relative rounded-2xl border bg-white p-6 transition-all hover:border-primary/30 hover:shadow-lg dark:bg-card"
    >
      <div class="mb-4 flex items-start justify-between">
        <div class="flex items-center gap-3">
          <div [class]="iconClasses()">
            <svg [appIcon]="isRW() ? BookOpen : Calculator" class="h-5 w-5"></svg>
          </div>
          <div>
            <h4 class="text-sm font-semibold">{{ formatted() }}</h4>
            <p class="mt-0.5 text-xs text-muted-foreground">
              {{ correct() }} of {{ total() }} correct
            </p>
          </div>
        </div>
        <div [class]="percentClasses()">{{ percentage() }}%</div>
      </div>
      <app-progress [value]="percentage()" class="h-2" />
      <div class="mt-4 flex items-center justify-between text-xs">
        <span [class]="verdictClasses()">
          <svg [appIcon]="strong() ? CheckCircle2 : XCircle" class="h-3 w-3"></svg>
          {{ strong() ? 'Strong' : 'Needs Work' }}
        </span>
        <button
          appButton
          variant="ghost"
          size="sm"
          class="h-7 text-xs opacity-0 transition-opacity group-hover:opacity-100"
        >
          Practice
          <svg [appIcon]="ChevronRight" class="ml-1 h-3 w-3"></svg>
        </button>
      </div>
    </div>
  `,
  host: { class: 'contents' },
})
export class DomainCard {
  readonly domain = input.required<string>();
  readonly correct = input.required<number>();
  readonly total = input.required<number>();
  readonly isRW = input.required<boolean>();

  protected readonly BookOpen = BookOpen;
  protected readonly Calculator = Calculator;
  protected readonly CheckCircle2 = CheckCircle2;
  protected readonly XCircle = XCircle;
  protected readonly ChevronRight = ChevronRight;

  protected readonly percentage = computed(() =>
    this.total() > 0 ? Math.round((this.correct() / this.total()) * 100) : 0,
  );
  protected readonly formatted = computed(() => formatDomain(this.domain()));
  protected readonly strong = computed(() => this.percentage() >= 70);
  protected readonly iconClasses = computed(() =>
    cn(
      'flex h-10 w-10 items-center justify-center rounded-xl',
      this.isRW() ? 'bg-blue-500/10 text-blue-600' : 'bg-amber-500/10 text-amber-600',
    ),
  );
  protected readonly percentClasses = computed(() =>
    cn('text-2xl font-bold', accuracyTone(this.percentage())),
  );
  protected readonly verdictClasses = computed(() =>
    cn('flex items-center gap-1', this.strong() ? 'text-emerald-600' : 'text-muted-foreground'),
  );
}

@Component({
  selector: 'app-results-page',
  imports: [
    Badge, BubbleLoader, Button, CountUp, Icon, Input, Progress, AnimatedScore, DomainCard, BookShelf,
  ],
  template: `
    @if (isLoading()) {
      <div
        class="flex min-h-screen items-center justify-center bg-gradient-to-br from-slate-50 to-slate-100 dark:from-background dark:to-card"
      >
        <div class="flex flex-col items-center gap-5 text-center">
          <app-bubble-loader />
          <p class="font-medium text-muted-foreground">Calculating your results...</p>
        </div>
      </div>
    } @else if (!result()) {
      <div class="flex min-h-screen flex-col items-center justify-center">
        <svg [appIcon]="XCircle" class="mb-4 h-16 w-16 text-muted-foreground"></svg>
        <h2 class="text-xl font-semibold">Results not found</h2>
        <button appButton variant="outline" class="mt-4" (click)="goDashboard()">
          Return to Dashboard
        </button>
      </div>
    } @else if (result(); as res) {
      <div
        class="min-h-screen bg-gradient-to-br from-slate-50 via-white to-slate-50 dark:from-background dark:via-card dark:to-background"
      >
        <!-- Header -->
        <div class="sticky top-0 z-50 border-b bg-white/80 backdrop-blur-xl dark:bg-card/80">
          <div class="container mx-auto flex items-center justify-between px-6 py-4">
            <button appButton variant="ghost" class="gap-2" (click)="goDashboard()">
              <svg [appIcon]="ArrowLeft" class="h-4 w-4"></svg>
              Dashboard
            </button>
            <button appButton size="sm" class="gap-2" (click)="goReview()">
              <svg [appIcon]="FileText" class="h-4 w-4"></svg>
              Review Answers
            </button>
          </div>
        </div>

        <div class="container mx-auto max-w-6xl px-6 py-12">
          <!-- Hero Score Section -->
          <div class="mb-16 text-center">
            @if (isMockTest()) {
              <span
                appBadge
                class="mb-4 gap-2 border-brand-100 bg-brand-100 px-4 py-1.5 text-sm text-brand-800"
              >
                <svg [appIcon]="BadgeCheck" class="h-4 w-4"></svg>
                Mock Test
              </span>
            }
            @if (!isSingleModule()) {
              <div [class]="tierClasses()">
                <svg [appIcon]="tier().icon" class="h-4 w-4"></svg>
                {{ tier().label }}
              </div>
            }
            @if (isNewBest()) {
              <div
                class="pop-in-late ml-2 inline-flex items-center gap-2 rounded-full bg-gradient-to-r from-amber-400 to-amber-500 px-4 py-2 text-sm font-bold text-amber-950 shadow-[0_6px_20px_-6px_rgba(245,158,11,0.7)]"
              >
                <svg [appIcon]="Trophy" class="h-4 w-4"></svg>
                New personal best
              </div>
            }

            <div class="relative mt-8">
              <div
                class="absolute inset-0 rounded-full bg-gradient-to-r from-brand-600/20 via-brand-800/20 to-amber-500/20 blur-3xl"
              ></div>
              <h1
                class="relative bg-gradient-to-r from-slate-900 via-slate-700 to-slate-900 bg-clip-text text-8xl font-bold tracking-tighter text-transparent dark:from-white dark:via-slate-200 dark:to-white md:text-9xl"
              >
                <span class="tabular-nums" [appCountUp]="headlineNumber()" [countUpDuration]="1400"></span>{{ isSingleModule() ? '%' : '' }}
              </h1>
            </div>
            <p class="mt-4 text-xl text-muted-foreground">{{ headlineCaption() }}</p>

            <!-- Where the score sits on its scale, and the best it had to beat -->
            <div class="mx-auto mt-6 max-w-md px-2">
              <div class="relative h-2.5 rounded-full bg-muted">
                <div
                  class="score-fill h-full rounded-full bg-gradient-to-r from-brand-700 via-brand-500 to-amber-400"
                  [style.width.%]="scaleFill()"
                ></div>
                @if (previousBestMark(); as mark) {
                  <div
                    class="fade-in-late absolute -top-1.5 h-[22px] w-0.5 -translate-x-1/2 rounded-full bg-foreground/70"
                    [style.left.%]="mark.at"
                    [attr.title]="'Previous best: ' + mark.score"
                  ></div>
                }
              </div>
              <div class="mt-2 flex justify-between font-mono text-xs text-muted-foreground">
                <span>{{ scale().min }}{{ isSingleModule() ? '%' : '' }}</span>
                @if (previousBestMark(); as mark) {
                  <span class="fade-in-late">
                    Previous best {{ mark.score }}
                    @if (isNewBest()) {
                      <span class="font-semibold text-amber-600 dark:text-amber-400">+{{ totalScore() - mark.score }}</span>
                    }
                  </span>
                }
                <span>{{ scale().max }}{{ isSingleModule() ? '%' : '' }}</span>
              </div>
            </div>

            @if (isSingleModule()) {
              <div class="mt-4 text-muted-foreground">
                {{ totalCorrect() }} correct out of {{ totalQuestions() }} questions
              </div>
            }

            @if (completedLabel(); as completed) {
              <div
                class="mt-6 flex items-center justify-center gap-6 text-sm text-muted-foreground"
              >
                <span class="flex items-center gap-2">
                  <svg [appIcon]="Clock" class="h-4 w-4"></svg>
                  {{ completed }}
                </span>
              </div>
            }
          </div>

          <!-- The free week this mock sitting earned -->
          @if (trial(); as promo) {
            <div
              class="mb-16 rounded-2xl border border-emerald-200 bg-gradient-to-r from-emerald-50 to-emerald-50/30 p-8 dark:border-emerald-900/60 dark:from-emerald-950/60 dark:to-emerald-950/20"
            >
              <div class="flex flex-col gap-6 lg:flex-row lg:items-center lg:justify-between">
                <div class="flex items-start gap-4">
                  <div
                    class="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-emerald-100 text-emerald-700 dark:bg-emerald-900 dark:text-emerald-300"
                  >
                    <svg [appIcon]="promo.activated_at ? CheckCircle2 : Gift" class="h-6 w-6"></svg>
                  </div>
                  <div>
                    @if (promo.activated_at) {
                      <h3 class="text-xl font-bold text-emerald-950 dark:text-emerald-100">
                        Standard is unlocked
                      </h3>
                      <p class="mt-1 text-sm text-emerald-800/80 dark:text-emerald-200/70">
                        You activated this code, so your {{ promo.duration_days }} free days are
                        already running.
                      </p>
                    } @else {
                      <h3 class="text-xl font-bold text-emerald-950 dark:text-emerald-100">
                        {{ promo.duration_days }} days of Standard, on us
                      </h3>
                      <p class="mt-1 text-sm text-emerald-800/80 dark:text-emerald-200/70">
                        For sitting this mock. The code is yours alone &#8212; it will not work on
                        another account. Activate it by {{ trialDeadline() }}.
                      </p>
                    }
                  </div>
                </div>

                <div class="flex shrink-0 flex-col gap-3 sm:flex-row sm:items-center">
                  <button
                    type="button"
                    class="flex items-center justify-center gap-2 rounded-xl border border-dashed border-emerald-300 bg-white px-4 py-2.5 font-mono text-sm font-semibold tracking-wider text-emerald-900 transition hover:bg-emerald-50 dark:border-emerald-800 dark:bg-card dark:text-emerald-200 dark:hover:bg-muted"
                    (click)="copyTrialCode()"
                  >
                    {{ promo.code }}
                    <svg [appIcon]="Copy" class="h-4 w-4 opacity-60"></svg>
                  </button>

                  @if (!promo.activated_at) {
                    <button
                      appButton
                      class="shrink-0 bg-emerald-600 text-white hover:bg-emerald-700"
                      [disabled]="isActivatingTrial()"
                      (click)="activateTrial()"
                    >
                      @if (isActivatingTrial()) {
                        <svg [appIcon]="Loader2" class="h-4 w-4 animate-spin"></svg>
                      } @else {
                        Activate
                      }
                    </button>
                  }
                </div>
              </div>
            </div>
          }

          <!-- The link a pupil sends home. Shown on the server's word, never the client's. -->
          @if (shareUrl(); as link) {
            <div
              class="mb-16 rounded-2xl border bg-gradient-to-r from-slate-50 to-white p-8 dark:border-border dark:from-card dark:to-background"
            >
              <div class="flex items-start gap-4">
                <div
                  class="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-700 dark:bg-muted dark:text-slate-200"
                >
                  <svg [appIcon]="Share2" class="h-6 w-6"></svg>
                </div>
                <div class="min-w-0 flex-1">
                  <h3 class="text-xl font-bold">Send this result to your parents</h3>
                  <p class="mt-1 text-sm text-muted-foreground">
                    They open the link and see this score. No account, no sign-in.
                  </p>

                  <div class="mt-5 flex flex-col gap-3 sm:flex-row">
                    <input
                      appInput
                      class="h-11 flex-1 font-mono text-xs"
                      readonly
                      [value]="link"
                      (focus)="selectAll($event)"
                    />
                    <button appButton class="h-11 shrink-0" (click)="copyShareLink()">
                      <svg [appIcon]="Copy" class="mr-2 h-4 w-4"></svg>
                      {{ shareCopied() ? 'Copied' : 'Copy link' }}
                    </button>
                  </div>

                  <!--
                    The ask. A pupil who registered before the field existed has no parent number
                    on file, and this is the moment they actually want one recorded - they are
                    already trying to send the result home. Nothing is ever guessed from their
                    own number.
                  -->
                  @if (!hasParentPhone()) {
                    <div class="mt-5 rounded-xl border border-dashed p-4 dark:border-[hsl(var(--border-strong))]">
                      <p class="text-sm font-medium">We do not have your parent&#39;s number yet</p>
                      <p class="mt-1 text-xs text-muted-foreground">
                        Add it and your teacher can send this link by SMS for you.
                      </p>
                      <div class="mt-3 flex flex-col gap-3 sm:flex-row">
                        <input
                          appInput
                          class="h-11 flex-1"
                          type="tel"
                          placeholder="+998 90 123 45 67"
                          [value]="parentPhoneDraft()"
                          (input)="parentPhoneDraft.set(inputValue($event))"
                        />
                        <button
                          appButton
                          class="h-11 shrink-0"
                          [disabled]="isSavingParentPhone() || parentPhoneDraft().trim().length < 7"
                          (click)="saveParentPhone()"
                        >
                          @if (isSavingParentPhone()) {
                            <svg [appIcon]="Loader2" class="h-4 w-4 animate-spin"></svg>
                          } @else {
                            Save
                          }
                        </button>
                      </div>
                    </div>
                  }

                  <button
                    type="button"
                    class="mt-4 text-xs font-medium text-muted-foreground underline-offset-4 hover:underline"
                    [disabled]="isChangingShare()"
                    (click)="revokeShare()"
                  >
                    Turn this link off
                  </button>
                </div>
              </div>
            </div>
          } @else if (shareRevoked()) {
            <div
              class="mb-16 flex flex-col gap-4 rounded-2xl border border-dashed p-6 sm:flex-row sm:items-center sm:justify-between"
            >
              <div>
                <h3 class="font-semibold">Sharing is off for this result</h3>
                <p class="mt-1 text-sm text-muted-foreground">
                  The link you sent no longer opens. Turning sharing back on creates a
                  <em>new</em> link &#8212; the old one stays dead.
                </p>
              </div>
              <button appButton class="shrink-0" [disabled]="isChangingShare()" (click)="enableShare()">
                @if (isChangingShare()) {
                  <svg [appIcon]="Loader2" class="h-4 w-4 animate-spin"></svg>
                } @else {
                  Create a new link
                }
              </button>
            </div>
          }

          <!-- Module Breakdown -->
          @if (moduleRows().length > 0) {
            <div class="mb-16">
              <h2 class="mb-6 text-2xl font-bold">Module Breakdown</h2>
              <div class="grid gap-6 md:grid-cols-2">
                @for (mod of moduleRows(); track $index) {
                  <div class="rounded-xl border bg-white p-6 shadow-sm dark:bg-card">
                    <div class="mb-4 flex items-start justify-between">
                      <div class="flex items-center gap-3">
                        <div [class]="mod.iconClasses">
                          <svg [appIcon]="mod.isRW ? BookOpen : Calculator" class="h-5 w-5"></svg>
                        </div>
                        <div>
                          <h4 class="text-sm font-semibold">{{ mod.sectionLabel }}</h4>
                          <p class="text-xs capitalize text-muted-foreground">{{ mod.subtitle }}</p>
                        </div>
                      </div>
                      <div [class]="mod.percentClasses">{{ mod.percentage }}%</div>
                    </div>

                    <div class="space-y-3">
                      <div class="flex justify-between text-sm">
                        <span class="text-muted-foreground">Accuracy</span>
                        <span class="font-medium">
                          {{ mod.correct }} of {{ mod.total }} correct
                        </span>
                      </div>
                      <app-progress [value]="mod.percentage" class="h-2" />

                      <div class="mt-3 flex justify-between border-t pt-2 text-sm">
                        <span class="text-muted-foreground">Time Spent</span>
                        <span class="font-medium">{{ mod.time }}</span>
                      </div>
                    </div>
                  </div>
                }
              </div>
            </div>
          }

          <!-- Section Scores -->
          <div class="mb-16 grid gap-8 md:grid-cols-2">
            @if (isFull() || isRWOnly()) {
              <app-animated-score
                [score]="rwScore()"
                [max]="800"
                label="Reading & Writing"
                color="blue"
              />
            }
            @if (isFull() || isMathOnly()) {
              <app-animated-score [score]="mathScore()" [max]="800" label="Math" color="amber" />
            }
          </div>

          <!-- Domain Breakdown -->
          @if (breakdown().length > 0) {
            <div class="space-y-8">
              <div class="flex items-center justify-between">
                <div>
                  <h2 class="text-2xl font-bold">Skill Breakdown</h2>
                  <p class="mt-1 text-muted-foreground">Performance by content domain</p>
                </div>
              </div>

              @if (showRwSection()) {
                <div class="space-y-4">
                  <h3
                    class="flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-blue-600"
                  >
                    <svg [appIcon]="BookOpen" class="h-4 w-4"></svg>
                    Reading &amp; Writing
                  </h3>
                  <div class="grid gap-4 sm:grid-cols-2">
                    @for (domain of rwBreakdown(); track domain.domain) {
                      <app-domain-card
                        [domain]="domain.domain"
                        [correct]="domain.correct"
                        [total]="domain.total"
                        [isRW]="true"
                      />
                    }
                  </div>
                </div>
              }

              @if (showMathSection()) {
                <div class="space-y-4">
                  <h3
                    class="flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-amber-600"
                  >
                    <svg [appIcon]="Calculator" class="h-4 w-4"></svg>
                    Math
                  </h3>
                  <div class="grid gap-4 sm:grid-cols-2">
                    @for (domain of mathBreakdown(); track domain.domain) {
                      <app-domain-card
                        [domain]="domain.domain"
                        [correct]="domain.correct"
                        [total]="domain.total"
                        [isRW]="false"
                      />
                    }
                  </div>
                </div>
              }
            </div>
          }

          <!-- The books that teach whatever this sitting exposed -->
          <app-book-shelf
            [books]="recommendedBooks()"
            [heading]="shelfHeading()"
            [subtitle]="shelfSubtitle()"
            class="mt-16"
          />

          <!-- Mock Test Email Report -->
          @if (isMockTest()) {
            <div
              class="mt-16 rounded-2xl border border-brand-100 bg-gradient-to-r from-brand-100 to-brand-100/40 p-8 text-center"
            >
              <div
                class="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-brand-100 text-brand-600"
              >
                <svg [appIcon]="Mail" class="h-7 w-7"></svg>
              </div>
              <h3 class="mb-1 text-xl font-bold text-brand-950">Get Your Full Report</h3>
              <p class="mb-6 text-sm text-brand-600">
                Receive a detailed performance breakdown in your inbox
              </p>
              @if (reportSent()) {
                <div class="flex items-center justify-center gap-2 font-medium text-emerald-600">
                  <svg [appIcon]="CheckCircle2" class="h-5 w-5"></svg>
                  Report sent successfully!
                </div>
              } @else {
                <div class="mx-auto flex max-w-sm gap-3">
                  <input
                    appInput
                    type="email"
                    placeholder="your@email.com"
                    class="bg-white"
                    [value]="reportEmail()"
                    (input)="reportEmail.set(inputValue($event))"
                    (keydown.enter)="sendReport()"
                  />
                  <button
                    appButton
                    class="shrink-0 bg-brand-800 text-white hover:bg-brand-900"
                    [disabled]="!reportEmail().trim() || isSendingReport()"
                    (click)="sendReport()"
                  >
                    @if (isSendingReport()) {
                      <svg [appIcon]="Loader2" class="h-4 w-4 animate-spin"></svg>
                    } @else {
                      Send
                    }
                  </button>
                </div>
              }
            </div>
          }

          <!-- Call to Action -->
          <div class="mt-16 text-center">
            <div class="inline-flex flex-col gap-4 sm:flex-row">
              <button appButton size="lg" class="gap-2" (click)="goReview()">
                <svg [appIcon]="FileText" class="h-5 w-5"></svg>
                Review All Answers
              </button>
              <button appButton size="lg" variant="outline" class="gap-2" (click)="goDashboard()">
                <svg [appIcon]="TrendingUp" class="h-5 w-5"></svg>
                Back to Dashboard
              </button>
            </div>
          </div>
        </div>
      </div>
    }
  `,
  host: { class: 'contents' },
})
export class ResultsPage {
  /** Bound from the `results/:attemptId` route by withComponentInputBinding(). */
  readonly attemptId = input.required<string>();

  private readonly exam = inject(ExamService);
  private readonly tests = inject(TestService);
  private readonly users = inject(UserService);
  private readonly payments = inject(PaymentService);
  private readonly auth = inject(AuthStore);
  private readonly authApi = inject(AuthService);
  private readonly toast = inject(ToastService);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly ArrowLeft = ArrowLeft;
  protected readonly BadgeCheck = BadgeCheck;
  protected readonly BookOpen = BookOpen;
  protected readonly Calculator = Calculator;
  protected readonly CheckCircle2 = CheckCircle2;
  protected readonly Clock = Clock;
  protected readonly Copy = Copy;
  protected readonly FileText = FileText;
  protected readonly Gift = Gift;
  protected readonly Loader2 = Loader2;
  protected readonly Mail = Mail;
  protected readonly Share2 = Share2;
  protected readonly TrendingUp = TrendingUp;
  protected readonly Trophy = Trophy;
  protected readonly XCircle = XCircle;

  protected readonly isLoading = signal(true);
  protected readonly result = signal<TestAttemptDetail | null>(null);
  protected readonly isMockTest = signal(false);
  protected readonly reportEmail = signal('');
  protected readonly reportSent = signal(false);
  protected readonly isSendingReport = signal(false);

  /**
   * Held apart from `result()` so activating can flip the banner to its receipt state without a
   * second round trip. The server stays the authority: the next load reads `used_at` back.
   */
  protected readonly trial = signal<TrialPromo | null>(null);
  protected readonly isActivatingTrial = signal(false);

  /**
   * The parent link, held apart from `result()` so revoking and re-enabling can flip the card
   * without a second round trip. Null on anything that is not a finished coded sitting - and
   * the server is the only thing that decides that.
   */
  protected readonly shareUrl = signal<string | null>(null);
  protected readonly shareRevoked = signal(false);
  protected readonly isChangingShare = signal(false);
  protected readonly shareCopied = signal(false);
  protected readonly parentPhoneDraft = signal('');
  protected readonly isSavingParentPhone = signal(false);
  protected readonly hasParentPhone = computed(() => !!this.auth.user()?.parent_phone?.trim());

  protected readonly scope = computed(() => this.result()?.scope);
  protected readonly isRWOnly = computed(() => this.scope() === 'rw_only');
  protected readonly isMathOnly = computed(() => this.scope() === 'math_only');
  protected readonly isSingleModule = computed(() => this.scope() === 'single_module');
  protected readonly isFull = computed(() => !this.scope() || this.scope() === 'full');

  protected readonly rwScore = computed(() => this.result()?.reading_writing_scaled_score || 0);
  protected readonly mathScore = computed(() => this.result()?.math_scaled_score || 0);
  protected readonly totalScore = computed(() => this.result()?.total_score || 0);

  protected readonly breakdown = computed(() => this.result()?.domain_breakdown ?? []);
  protected readonly totalCorrect = computed(() =>
    this.breakdown().reduce((sum, d) => sum + d.correct, 0),
  );
  protected readonly totalQuestions = computed(() =>
    this.breakdown().reduce((sum, d) => sum + d.total, 0),
  );
  /** A single module has no scaled score, so the headline is its accuracy instead. */
  protected readonly accuracy = computed(() => {
    const total = this.totalQuestions();
    return total > 0 ? Math.round((this.totalCorrect() / total) * 100) : 0;
  });

  protected readonly tier = computed(() =>
    tierFor(
      this.isRWOnly()
        ? this.rwScore() * 2
        : this.isMathOnly()
          ? this.mathScore() * 2
          : this.totalScore(),
    ),
  );
  protected readonly tierClasses = computed(() =>
    cn(
      'inline-flex items-center gap-2 rounded-full px-4 py-2 text-sm font-medium text-white',
      this.tier().color,
    ),
  );

  protected readonly headlineScore = computed(() => {
    if (this.isSingleModule()) return `${this.accuracy()}%`;
    if (this.isRWOnly()) return this.rwScore();
    if (this.isMathOnly()) return this.mathScore();
    return this.totalScore();
  });
  /** The headline as a number, for the count-up; the % of a single module is added in the template. */
  protected readonly headlineNumber = computed(() => {
    if (this.isSingleModule()) return this.accuracy();
    if (this.isRWOnly()) return this.rwScore();
    if (this.isMathOnly()) return this.mathScore();
    return this.totalScore();
  });

  /** The scale the headline is read on: 400-1600 for a full test, 200-800 for a section. */
  protected readonly scale = computed(() => {
    if (this.isSingleModule()) return { min: 0, max: 100 };
    if (this.isRWOnly() || this.isMathOnly()) return { min: 200, max: 800 };
    return { min: 400, max: 1600 };
  });
  protected readonly scaleFill = computed(() => {
    const { min, max } = this.scale();
    return Math.max(2, Math.min(100, ((this.headlineNumber() - min) / (max - min)) * 100));
  });

  /**
   * The best full-test score finished before this one, from the attempts list. Full tests
   * only, like the dashboard's Best Score: a section-only attempt's total_score is floored at
   * 400, so it cannot be compared with anything. Null until known, and when there is none.
   */
  protected readonly previousBest = signal<number | null>(null);
  protected readonly isNewBest = signal(false);
  protected readonly previousBestMark = computed(() => {
    const score = this.previousBest();
    if (score == null || !this.isFull()) return null;
    return { score, at: Math.max(0, Math.min(100, ((score - 400) / 1200) * 100)) };
  });

  protected readonly headlineCaption = computed(() => {
    if (this.isSingleModule()) return 'Module Accuracy';
    return this.isRWOnly() || this.isMathOnly() ? 'out of 800' : 'out of 1600';
  });

  /** The deadline to *claim* the free week, which is not the day the free week ends. */
  protected readonly trialDeadline = computed(() => {
    const expires = this.trial()?.expires_at;
    if (!expires) return null;
    return new Date(expires).toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    });
  });

  protected readonly completedLabel = computed(() => {
    const completed = this.result()?.completed_at;
    if (!completed) return null;
    return new Date(completed).toLocaleDateString('en-US', {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    });
  });

  protected readonly moduleRows = computed(() =>
    (this.result()?.module_results ?? []).map((mod) => {
      const percentage = Math.round((mod.correct_count / mod.total_count) * 100);
      const isRW = mod.section === 'reading_writing';
      const seconds = mod.time_spent_seconds ?? 0;
      const difficulty = mod.next_module_difficulty
        ? ` • ${mod.next_module_difficulty} Difficulty`
        : '';
      return {
        isRW,
        percentage,
        correct: mod.correct_count,
        total: mod.total_count,
        sectionLabel: isRW ? 'Reading & Writing' : 'Math',
        subtitle: `${mod.module_type.replace('_', ' ')}${difficulty}`,
        time: `${Math.floor(seconds / 60)}m ${seconds % 60}s`,
        iconClasses: cn(
          'flex h-10 w-10 items-center justify-center rounded-xl',
          isRW ? 'bg-blue-500/10 text-blue-600' : 'bg-amber-500/10 text-amber-600',
        ),
        percentClasses: cn('text-xl font-bold', accuracyTone(percentage)),
      };
    }),
  );

  protected readonly rwBreakdown = computed(() =>
    this.breakdown().filter((d) => RW_DOMAINS.includes(d.domain)),
  );
  protected readonly mathBreakdown = computed(() =>
    this.breakdown().filter((d) => MATH_DOMAINS.includes(d.domain)),
  );
  /** A single-module attempt only shows the section its questions came from. */
  protected readonly showRwSection = computed(
    () =>
      this.isFull() || this.isRWOnly() || (this.isSingleModule() && this.rwBreakdown().length > 0),
  );
  protected readonly showMathSection = computed(
    () =>
      this.isFull() ||
      this.isMathOnly() ||
      (this.isSingleModule() && this.mathBreakdown().length > 0),
  );

  /**
   * Every domain this sitting actually asked about, weakest first.
   *
   * The ratio is recomputed from `correct`/`total` rather than read off the server's
   * `percentage`, so the shelf and the domain cards above can never disagree about which
   * domains went badly — it is literally the same arithmetic DomainCard does.
   */
  private readonly domainsWeakestFirst = computed(() =>
    this.breakdown()
      .filter((d) => d.total > 0)
      .map((d) => ({ domain: d.domain, ratio: d.correct / d.total }))
      .sort((a, b) => a.ratio - b.ratio),
  );

  /** Under 70% is exactly the line the cards draw between Strong and Needs Work. */
  private readonly weakDomains = computed(() =>
    this.domainsWeakestFirst().filter((d) => Math.round(d.ratio * 100) < 70),
  );

  /**
   * One book per weak domain, at most three, weakest domain first.
   *
   * A pupil who was above the line everywhere still gets a shelf, built from their
   * relatively weakest domains — "nothing to fix" is not "nothing left to read". The
   * empty cases need no guard here: `booksForDomains` returns `[]` when nothing matches
   * and `app-book-shelf` renders nothing for an empty list, so an attempt with no domain
   * breakdown at all simply has no shelf rather than an empty card.
   */
  protected readonly recommendedBooks = computed(() => {
    const weak = this.weakDomains();
    const ranked = weak.length > 0 ? weak : this.domainsWeakestFirst();
    return booksForDomains(
      ranked.map((d) => d.domain),
      3,
    );
  });

  /** The shelf's own copy names the pupil's mistakes — wrong for somebody who made none. */
  protected readonly shelfHeading = computed(() =>
    this.weakDomains().length > 0
      ? 'Xatolaringiz shu kitoblarda yozilgan'
      : 'Keyingi bosqich shu kitoblarda',
  );
  protected readonly shelfSubtitle = computed(() =>
    this.weakDomains().length > 0
      ? "Eng ko'p xato qilgan mavzularingiz aynan shu kitoblarda batafsil tushuntirilgan."
      : 'Bu sinovda hammasi joyida — ballingizni yanada oshirish uchun shu kitoblardan davom eting.',
  );

  constructor() {
    effect(() => {
      const id = Number(this.attemptId());
      if (!id) return;
      this.isLoading.set(true);
      this.exam
        .getAttemptResult(id)
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe({
          next: (res) => {
            this.result.set(res);
            this.trial.set(res.trial_promo ?? null);
            this.shareUrl.set(res.share_url ?? null);
            this.shareRevoked.set(res.share_revoked === true);
            this.isLoading.set(false);
            this.loadTest(res.test_id);
            this.checkPersonalBest(id, res);
          },
          error: () => {
            this.result.set(null);
            this.isLoading.set(false);
          },
        });
    });
  }

  protected inputValue(event: Event): string {
    return (event.target as HTMLInputElement).value;
  }

  protected goDashboard(): void {
    void this.router.navigate(['/dashboard']);
  }

  protected goReview(): void {
    void this.router.navigate(['/review', this.attemptId()]);
  }

  /** Tapping a read-only field should hand you the whole link, not a caret in the middle of it. */
  protected selectAll(event: Event): void {
    (event.target as HTMLInputElement).select();
  }

  protected copyShareLink(): void {
    const link = this.shareUrl();
    if (!link) return;
    void navigator.clipboard.writeText(link);
    this.shareCopied.set(true);
    setTimeout(() => this.shareCopied.set(false), 2000);
    this.toast.toast({ title: 'Link copied', description: 'Send it to your parents.' });
  }

  /**
   * Saved through PATCH /users/me, then written back into the store so the ask disappears
   * without a reload. The server answers with the whole user row, so the store gets the
   * server's version of it rather than the string that was typed.
   */
  protected saveParentPhone(): void {
    const phone = this.parentPhoneDraft().trim();
    if (phone.length < 7 || this.isSavingParentPhone()) return;
    this.isSavingParentPhone.set(true);
    this.users
      .updateMe({ parent_phone: phone })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (user) => {
          this.isSavingParentPhone.set(false);
          this.auth.setUser(user);
          this.parentPhoneDraft.set('');
          this.toast.toast({ title: 'Saved', description: "Your parent's number is on file." });
        },
        error: (err: unknown) => {
          this.isSavingParentPhone.set(false);
          this.toast.toast({
            variant: 'destructive',
            title: 'Could not save',
            description: apiErrorMessage(err, 'Check the number and try again.'),
          });
        },
      });
  }

  protected revokeShare(): void {
    if (this.isChangingShare()) return;
    this.isChangingShare.set(true);
    this.exam
      .revokeShare(Number(this.attemptId()))
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.isChangingShare.set(false);
          this.shareUrl.set(null);
          this.shareRevoked.set(true);
          this.toast.toast({ title: 'Sharing off', description: 'That link no longer opens.' });
        },
        error: (err: unknown) => {
          this.isChangingShare.set(false);
          this.toast.toast({
            variant: 'destructive',
            title: 'Could not turn it off',
            description: apiErrorMessage(err, 'Try again in a moment.'),
          });
        },
      });
  }

  protected enableShare(): void {
    if (this.isChangingShare()) return;
    this.isChangingShare.set(true);
    this.exam
      .enableShare(Number(this.attemptId()))
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (res) => {
          this.isChangingShare.set(false);
          this.shareUrl.set(res.share_url);
          this.shareRevoked.set(false);
        },
        error: (err: unknown) => {
          this.isChangingShare.set(false);
          this.toast.toast({
            variant: 'destructive',
            title: 'Could not create a link',
            description: apiErrorMessage(err, 'Try again in a moment.'),
          });
        },
      });
  }

  protected copyTrialCode(): void {
    const code = this.trial()?.code;
    if (!code) return;
    void navigator.clipboard.writeText(code);
    this.toast.toast({ title: 'Copied', description: 'Your trial code is on the clipboard.' });
  }

  /**
   * `ActivateTrialResponse.plan` carries the column's own value — 'BASIC' or 'PREMIUM' — not the
   * lowercase the rest of the client speaks, so it is normalised here rather than in the shared
   * contract, which mobile also reads. Falls back to Standard because that is what the trial
   * grants (TRIAL_PLAN, api/src/modules/attempts/service.ts:445); a pupil already on a live Pro
   * keeps Pro through a redemption (promoCodes/routes.ts:651-652) and has to be told so, rather
   * than being congratulated on a downgrade that did not happen.
   */
  private trialPlanLabel(plan: string): string {
    const key = plan.toLowerCase();
    return key === 'free' || key === 'basic' || key === 'premium'
      ? planLabel(key as SubscriptionPlan)
      : 'Standard';
  }

  protected activateTrial(): void {
    const promo = this.trial();
    if (!promo || promo.activated_at || this.isActivatingTrial()) return;
    this.isActivatingTrial.set(true);
    this.payments
      .activateTrial(promo.code)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (res) => {
          this.isActivatingTrial.set(false);
          if (!res.activated) {
            // Nothing was spent: the account already had access the trial cannot improve on, and
            // the code is still there to use later.
            this.toast.toast({ title: 'Already unlocked', description: res.message });
            return;
          }
          this.trial.set({ ...promo, activated_at: new Date().toISOString() });

          /*
           * Report the TOTAL, not the increment.
           *
           * This used to print `promo.duration_days` — the seven days the code is worth — which
           * is true of the code and false of the account. A redemption extends whatever expiry
           * is already on the row rather than replacing it (api/src/modules/promoCodes/routes.ts
           * :647), and nothing caps how many a pupil may stack, so somebody carrying weeks of
           * banked time was told "7 days of full access" every single time they claimed one.
           *
           * The route already reads the resulting row back out of the table and returns it
           * (routes.ts:670-677). The page was simply throwing that away.
           */
          const label = this.trialPlanLabel(res.plan);
          const total = daysLeft(res.expires_at);
          const until = res.expires_at
            ? new Date(res.expires_at).toLocaleDateString(undefined, { day: 'numeric', month: 'long' })
            : null;
          this.toast.toast({
            title: `${label} unlocked`,
            description:
              total === null || until === null
                ? `Your free week is on. ${label} access, with no end date.`
                : `Your free week is on. That runs your ${label} access to ${until} — ` +
                  `${total} ${total === 1 ? 'day' : 'days'} in total.`,
          });

          /*
           * The plan badge in the avatar menu and on the dashboard greeting both read AuthStore,
           * which still holds the subscription as it was at page load. Without this the toast
           * would announce the new total while the badge a few pixels away went on showing the
           * old one until the next navigation — a worse version of the confusion being fixed.
           * A failure here is silently ignored: the trial is already granted, and the badge
           * catches up on the next load either way.
           */
          this.authApi
            .getMe()
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe({ next: (user) => this.auth.setUser(user), error: () => {} });
        },
        error: (err: unknown) => {
          this.isActivatingTrial.set(false);
          /*
           * Show what the server said, not a guess.
           *
           * This used to hardcode "Reload the page and try once more", which is advice that can
           * never work for the rejection this route now has: the free week is once per pupil, so
           * a pupil who has already taken theirs is refused permanently and would reload forever.
           * The route answers with a plain-language Uzbek `detail` for both refusals — the vague
           * one about the code and the specific one about the account — and the page was throwing
           * it away. The fallback stays for a network error, which has no detail to show.
           */
          this.toast.toast({
            variant: 'destructive',
            title: 'Could not activate',
            description: apiErrorMessage(err, 'This code could not be used. Please try again.'),
          });
        },
      });
  }

  protected sendReport(): void {
    const email = this.reportEmail().trim();
    if (!email) return;
    this.isSendingReport.set(true);
    this.exam
      .emailReport(Number(this.attemptId()), email)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.isSendingReport.set(false);
          this.reportSent.set(true);
          this.toast.toast({
            title: 'Report sent!',
            description: `Score breakdown sent to ${email}`,
          });
        },
        error: () => {
          this.isSendingReport.set(false);
          this.toast.toast({
            variant: 'destructive',
            title: 'Failed to send',
            description: 'Check your email address and try again.',
          });
        },
      });
  }

  /** Only the mock flag is used, and only mock tests get the email-report block. */
  private checkPersonalBest(id: number, res: TestAttemptDetail): void {
    this.previousBest.set(null);
    this.isNewBest.set(false);
    if ((res.scope || 'full') !== 'full' || !res.total_score || !res.completed_at) return;
    const finished = stampTime(res.completed_at);
    this.exam
      .getAttempts(100)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: ({ items }) => {
          const earlier = items.filter(
            (attempt) =>
              attempt.id !== id &&
              attempt.status === 'completed' &&
              (attempt.scope || 'full') === 'full' &&
              !!attempt.total_score &&
              stampTime(attempt.completed_at) < finished,
          );
          if (earlier.length === 0) return;
          const best = Math.max(...earlier.map((attempt) => attempt.total_score || 0));
          this.previousBest.set(best);
          if ((res.total_score || 0) > best) {
            this.isNewBest.set(true);
            celebrateOnce(id);
          }
        },
        error: () => undefined,
      });
  }

  private loadTest(testId: number): void {
    if (!testId) return;
    this.tests
      .getTest(testId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (test) => this.isMockTest.set(test.is_mock === true),
        error: () => this.isMockTest.set(false),
      });
  }
}

/** An API timestamp in ms; microseconds trimmed so every engine parses it. Missing is +Infinity. */
function stampTime(stamp: string | null | undefined): number {
  if (!stamp) return Number.POSITIVE_INFINITY;
  const ms = Date.parse(stamp.replace(/(\.\d{3})\d+/, '$1'));
  return Number.isNaN(ms) ? Number.POSITIVE_INFINITY : ms;
}

/**
 * Confetti for a new personal best, once per attempt per browser: reopening the results later
 * still shows the badge, but does not throw confetti every time.
 */
function celebrateOnce(attemptId: number): void {
  const key = `sat-best-celebrated:${attemptId}`;
  try {
    if (localStorage.getItem(key)) return;
    localStorage.setItem(key, '1');
  } catch {
    // Storage blocked: celebrate anyway, it only means it may happen again.
  }
  setTimeout(() => burstConfetti(), 900);
}

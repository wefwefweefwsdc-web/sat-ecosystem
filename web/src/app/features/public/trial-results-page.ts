import { Component, DestroyRef, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  ArrowLeft,
  Award,
  BadgeCheck,
  BookOpen,
  Calculator,
  CheckCircle2,
  Clock,
  FileText,
  Loader2,
  Lock,
  Sparkles,
  Target,
  TrendingUp,
  Trophy,
  XCircle,
} from 'lucide';
import { Badge, Button, Icon, Progress } from '@ui';
import {
  TrialService,
  type TrialClaimResponse,
  type TrialResults,
} from '@core/trial';
import { AuthStore } from '@core/auth';
import { apiErrorMessage } from '@core/api/api-error';
import { cn } from '@lib/utils';

/**
 * Port of frontend/src/pages/TrialResultsPage.tsx — `/trial/results?token=…`.
 *
 * The page is the sales pitch: the accuracy is given away, the 1600-scale score is blurred
 * behind "create a free account". Claiming is what reveals it, and claiming is the one call
 * in the trial flow that needs a bearer, so it happens the moment the visitor turns out to
 * be logged in — either because they already were, or because they just came back from
 * /register?trial=… .
 *
 * One deviation: React ran two effects that both auto-claimed — a general one for any
 * authenticated visitor and a second for the `pending_trial_token` hand-off — so a returning
 * registrant fired `claim` twice. There is one claim here, and it clears the hand-off key.
 */

interface Tier {
  label: string;
  color: string;
  icon: typeof Trophy;
}

/** The four thresholds React used, highest first. */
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

/** One of the two section scores, glass card and all. */
@Component({
  selector: 'app-trial-score-card',
  imports: [Icon],
  host: { class: 'relative block' },
  template: `
    <div [class]="glowClass()"></div>
    <div
      class="relative rounded-3xl border border-white/20 bg-white/80 p-8 shadow-2xl backdrop-blur-xl dark:bg-slate-900/80"
    >
      <div class="mb-4 flex items-center gap-3">
        <div [class]="iconWrapClass()">
          <svg [appIcon]="color() === 'blue' ? BookOpen : Calculator" class="h-5 w-5"></svg>
        </div>
        <span class="text-sm font-medium uppercase tracking-wider text-muted-foreground">
          {{ label() }}
        </span>
      </div>
      <div class="flex items-baseline gap-2">
        <span [class]="scoreClass()">{{ score() }}</span>
        <span class="text-2xl font-light text-muted-foreground">/ {{ max() }}</span>
      </div>
      <div class="mt-4">
        <div class="mb-2 flex justify-between text-xs text-muted-foreground">
          <span>Performance</span>
          <span>{{ percentage() }}%</span>
        </div>
        <div class="h-2 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
          <div [class]="barClass()" [style.width.%]="percentage()"></div>
        </div>
      </div>
    </div>
  `,
})
export class TrialScoreCard {
  readonly score = input.required<number>();
  readonly max = input.required<number>();
  readonly label = input.required<string>();
  readonly color = input.required<'blue' | 'amber'>();

  protected readonly BookOpen = BookOpen;
  protected readonly Calculator = Calculator;

  protected readonly percentage = computed(() => Math.round((this.score() / this.max()) * 100));

  protected glowClass(): string {
    return cn(
      'absolute inset-0 rounded-3xl blur-3xl opacity-20',
      this.color() === 'blue' ? 'bg-blue-500' : 'bg-amber-500',
    );
  }

  protected iconWrapClass(): string {
    return cn(
      'w-10 h-10 rounded-xl flex items-center justify-center',
      this.color() === 'blue' ? 'bg-blue-500/10 text-blue-600' : 'bg-amber-500/10 text-amber-600',
    );
  }

  protected scoreClass(): string {
    return cn(
      'text-6xl font-bold tracking-tight',
      this.color() === 'blue' ? 'text-blue-600' : 'text-amber-600',
    );
  }

  protected barClass(): string {
    return cn(
      'h-full rounded-full transition-all duration-1000',
      this.color() === 'blue'
        ? 'bg-gradient-to-r from-blue-500 to-blue-600'
        : 'bg-gradient-to-r from-amber-500 to-amber-600',
    );
  }
}

@Component({
  selector: 'app-trial-results-page',
  imports: [Icon, Button, Badge, Progress, RouterLink, TrialScoreCard],
  host: { class: 'contents' },
  template: `
    @if (isLoading()) {
      <div
        class="flex min-h-screen items-center justify-center bg-gradient-to-br from-slate-50 to-slate-100 dark:from-slate-950 dark:to-slate-900"
      >
        <div class="space-y-4 text-center">
          <div class="relative mx-auto h-20 w-20">
            <div class="absolute inset-0 rounded-full border-4 border-primary/20"></div>
            <div
              class="absolute inset-0 animate-spin rounded-full border-4 border-primary border-t-transparent"
            ></div>
          </div>
          <p class="font-medium text-muted-foreground">Calculating your results…</p>
        </div>
      </div>
    } @else if (error() || !results()) {
      <div class="flex min-h-screen flex-col items-center justify-center">
        <svg [appIcon]="XCircle" class="mb-4 h-16 w-16 text-muted-foreground"></svg>
        <h2 class="text-xl font-semibold">Results not found</h2>
        <p class="mb-4 mt-2 text-muted-foreground">
          {{ error() || 'Could not load your trial results.' }}
        </p>
        <button appButton type="button" variant="outline" (click)="goHome()">
          Back to Homepage
        </button>
      </div>
    } @else if (results(); as r) {
      <div
        class="min-h-screen bg-gradient-to-br from-slate-50 via-white to-slate-50 dark:from-slate-950 dark:via-slate-900 dark:to-slate-950"
      >
        <!-- Header -->
        <div class="sticky top-0 z-50 border-b bg-white/80 backdrop-blur-xl dark:bg-slate-900/80">
          <div class="container mx-auto flex items-center justify-between px-6 py-4">
            <button appButton type="button" variant="ghost" class="gap-2" (click)="goHome()">
              <svg [appIcon]="ArrowLeft" class="h-4 w-4"></svg> Back to Home
            </button>
            <div class="flex items-center gap-2">
              <button
                appButton
                type="button"
                variant="outline"
                size="sm"
                class="gap-2"
                (click)="reviewAnswers()"
              >
                <svg [appIcon]="FileText" class="h-4 w-4"></svg> Review Answers
              </button>
              @if (claimed()) {
                <button appButton type="button" size="sm" class="gap-2" (click)="goDashboard()">
                  <svg [appIcon]="TrendingUp" class="h-4 w-4"></svg> My Dashboard
                </button>
              }
            </div>
          </div>
        </div>

        <div class="container mx-auto max-w-4xl px-6 py-12">
          <!-- Hero score -->
          <div class="mb-16 text-center">
            <span
              appBadge
              class="mb-4 gap-2 border-brand-100 bg-brand-100 px-4 py-1.5 text-sm text-brand-800"
            >
              <svg [appIcon]="BadgeCheck" class="h-4 w-4"></svg> Trial Mock Test
            </span>

            @if (claimed()) {
              <div [class]="tierClass()">
                <svg [appIcon]="tier().icon" class="h-4 w-4"></svg>
                {{ tier().label }}
              </div>
            }

            <div class="relative mt-8">
              <div [class]="heroGlowClass()"></div>
              <h1 [class]="heroScoreClass()">
                {{ claimed() ? claimed()!.total_score : '1200' }}
              </h1>
            </div>

            <p class="mt-4 text-xl text-muted-foreground">
              {{ claimed() ? 'out of 1600' : 'Sign in to reveal your SAT score' }}
            </p>

            <p class="mt-3 text-lg font-medium">{{ r.guest_name }} {{ r.guest_surname }}</p>

            <div
              class="mt-6 flex items-center justify-center gap-6 text-sm text-muted-foreground"
            >
              <span class="flex items-center gap-2">
                <svg [appIcon]="Clock" class="h-4 w-4"></svg>
                {{ today }}
              </span>
            </div>
          </div>

          <!-- Accuracy — always visible -->
          <div class="mb-10 rounded-2xl border bg-white p-8 shadow-sm dark:bg-slate-900">
            <h2 class="mb-6 text-sm font-semibold uppercase tracking-wider text-muted-foreground">
              Your Performance
            </h2>
            <div class="flex flex-col items-center justify-between gap-8 sm:flex-row">
              <div class="text-center">
                <div class="text-5xl font-bold text-slate-900 dark:text-white">
                  {{ r.correct_count
                  }}<span class="text-2xl font-light text-muted-foreground">
                    / {{ r.total_questions }}</span
                  >
                </div>
                <p class="mt-2 text-sm text-muted-foreground">Correct Answers</p>
              </div>

              <div class="w-full max-w-xs flex-1">
                <div class="mb-2 flex justify-between text-sm text-muted-foreground">
                  <span>Accuracy</span>
                  <span [class]="accuracyTextClass()">{{ r.accuracy }}%</span>
                </div>
                <app-progress [value]="r.accuracy" class="h-3" />
                <div class="mt-3 flex items-center gap-2 text-sm">
                  @if (r.accuracy >= 70) {
                    <svg [appIcon]="CheckCircle2" class="h-4 w-4 text-emerald-600"></svg>
                    <span class="font-medium text-emerald-600">Strong performance!</span>
                  } @else if (r.accuracy >= 50) {
                    <svg [appIcon]="CheckCircle2" class="h-4 w-4 text-amber-600"></svg>
                    <span class="font-medium text-amber-600">Good start, keep practicing!</span>
                  } @else {
                    <svg [appIcon]="XCircle" class="h-4 w-4 text-red-500"></svg>
                    <span class="text-muted-foreground">More practice will help.</span>
                  }
                </div>
              </div>

              <div class="text-center">
                <div [class]="accuracyBigClass()">{{ r.accuracy }}%</div>
                <p class="mt-2 text-sm text-muted-foreground">Accuracy</p>
              </div>
            </div>
          </div>

          <!-- Section scores — blurred until claimed -->
          <div class="relative mb-10">
            <div [class]="sectionGridClass()">
              <app-trial-score-card
                [score]="claimed()?.rw_score ?? 600"
                [max]="800"
                label="Reading &amp; Writing"
                color="blue"
              />
              <app-trial-score-card
                [score]="claimed()?.math_score ?? 600"
                [max]="800"
                label="Math"
                color="amber"
              />
            </div>

            @if (!claimed()) {
              <div class="absolute inset-0 flex items-center justify-center">
                <div
                  class="mx-4 max-w-sm rounded-2xl border bg-white/90 p-8 text-center shadow-xl backdrop-blur-md dark:bg-slate-900/90"
                >
                  @if (isClaiming()) {
                    <div class="space-y-3">
                      <svg
                        [appIcon]="Loader2"
                        class="mx-auto h-8 w-8 animate-spin text-brand-600"
                      ></svg>
                      <p class="text-sm text-muted-foreground">Unlocking your results…</p>
                    </div>
                  } @else {
                    <div
                      class="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-brand-100/40 dark:bg-brand-900/30"
                    >
                      <svg [appIcon]="Lock" class="h-7 w-7 text-brand-600"></svg>
                    </div>
                    <h3 class="mb-2 text-lg font-bold">Unlock Your SAT Score</h3>
                    <p class="mb-6 text-sm text-muted-foreground">
                      Create a free account to see your Reading &amp; Writing and Math section
                      scores.
                    </p>
                    <div class="flex flex-col gap-3">
                      <a
                        routerLink="/register"
                        [queryParams]="{ trial: token() }"
                        class="flex items-center justify-center gap-2 rounded-xl bg-brand-800 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-brand-900"
                      >
                        Sign Up Free
                      </a>
                      <a
                        routerLink="/login"
                        [queryParams]="{ trial: token() }"
                        class="flex items-center justify-center gap-2 rounded-xl bg-slate-100 px-5 py-2.5 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                      >
                        Log In
                      </a>
                    </div>
                  }
                </div>
              </div>
            }
          </div>

          <!-- Post-claim CTA -->
          @if (claimed(); as c) {
            <div
              class="mt-4 rounded-2xl border border-brand-100 bg-gradient-to-r from-brand-100 to-brand-100/40 p-8 text-center dark:border-brand-800 dark:from-brand-900/20 dark:to-brand-950/20"
            >
              <div
                class="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-brand-100 text-brand-600 dark:bg-brand-900/50"
              >
                <svg [appIcon]="Trophy" class="h-7 w-7"></svg>
              </div>
              <h3 class="mb-2 text-xl font-bold text-brand-950 dark:text-brand-100">
                Results Saved!
              </h3>
              <p class="mx-auto mb-6 max-w-sm text-sm text-brand-800 dark:text-brand-400">
                {{ c.message }} Keep practicing to improve your score.
              </p>
              <button
                appButton
                type="button"
                size="lg"
                class="gap-2 bg-brand-800 text-white hover:bg-brand-900"
                (click)="goDashboard()"
              >
                <svg [appIcon]="TrendingUp" class="h-5 w-5"></svg> Go to My Dashboard
              </button>
            </div>
          }

          @if (!claimed() && !isClaiming()) {
            <p class="mt-8 text-center text-sm text-muted-foreground">
              Already have an account?
              <a
                routerLink="/login"
                [queryParams]="{ trial: token() }"
                class="font-medium text-brand-600 hover:underline"
                >Log in</a
              >
              to unlock your full score.
            </p>
          }
        </div>
      </div>
    }
  `,
})
export class TrialResultsPage {
  private readonly trial = inject(TrialService);
  private readonly auth = inject(AuthStore);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);

  /** `?token=` — bound by `withComponentInputBinding()`. */
  readonly token = input('');

  protected readonly ArrowLeft = ArrowLeft;
  protected readonly BadgeCheck = BadgeCheck;
  protected readonly CheckCircle2 = CheckCircle2;
  protected readonly Clock = Clock;
  protected readonly FileText = FileText;
  protected readonly Loader2 = Loader2;
  protected readonly Lock = Lock;
  protected readonly TrendingUp = TrendingUp;
  protected readonly Trophy = Trophy;
  protected readonly XCircle = XCircle;

  /** React stamped the *current* date, not the attempt's — a trial has no stored finish time. */
  protected readonly today = new Date().toLocaleDateString('en-US', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });

  protected readonly results = signal<TrialResults | null>(null);
  protected readonly claimed = signal<TrialClaimResponse | null>(null);
  protected readonly isLoading = signal(true);
  protected readonly isClaiming = signal(false);
  protected readonly error = signal('');

  protected readonly tier = computed(() => tierFor(this.claimed()?.total_score ?? 0));

  constructor() {
    effect(() => {
      const token = this.token();
      untracked(() => {
        if (!token) {
          this.error.set('Invalid results link');
          this.isLoading.set(false);
          return;
        }
        this.trial
          .getResults(token)
          .pipe(takeUntilDestroyed(this.destroyRef))
          .subscribe({
            next: (r) => {
              this.results.set(r);
              this.isLoading.set(false);
            },
            error: (err: unknown) => {
              this.error.set(apiErrorMessage(err, 'Request failed'));
              this.isLoading.set(false);
            },
          });
      });
    });

    // Claim as soon as the visitor turns out to be signed in — on arrival, or on the way back
    // from /register?trial=… . One claim, whichever route brought them here.
    effect(() => {
      const ready = this.results() !== null && this.auth.isAuthenticated() && !this.claimed();
      if (!ready) return;
      untracked(() => {
        try {
          if (sessionStorage.getItem('pending_trial_token') === this.token()) {
            sessionStorage.removeItem('pending_trial_token');
          }
        } catch {
          /* no session storage: the claim below still runs */
        }
        this.isClaiming.set(true);
        this.trial
          .claim(this.token())
          .pipe(takeUntilDestroyed(this.destroyRef))
          .subscribe({
            next: (c) => {
              this.claimed.set(c);
              this.isClaiming.set(false);
            },
            error: () => this.isClaiming.set(false),
          });
      });
    });
  }

  protected goHome(): void {
    void this.router.navigate(['/']);
  }

  protected goDashboard(): void {
    void this.router.navigate(['/dashboard']);
  }

  /** Reviewing is only possible once the attempt belongs to an account. */
  protected reviewAnswers(): void {
    if (this.claimed()) {
      void this.router.navigate(['/trial/review'], { queryParams: { token: this.token() } });
    } else {
      void this.router.navigate(['/register'], { queryParams: { trial: this.token() } });
    }
  }

  protected tierClass(): string {
    return cn(
      'inline-flex items-center gap-2 px-4 py-2 rounded-full text-white font-medium text-sm',
      this.tier().color,
    );
  }

  protected heroGlowClass(): string {
    return cn(
      'absolute inset-0 bg-gradient-to-r from-brand-600/20 via-brand-800/20 to-amber-500/20 blur-3xl rounded-full',
      !this.claimed() && 'opacity-30',
    );
  }

  protected heroScoreClass(): string {
    return cn(
      'relative text-8xl md:text-9xl font-bold tracking-tighter bg-clip-text text-transparent transition-all duration-500',
      this.claimed()
        ? 'bg-gradient-to-r from-slate-900 via-slate-700 to-slate-900 dark:from-white dark:via-slate-200 dark:to-white'
        : 'bg-gradient-to-r from-slate-300 via-slate-400 to-slate-300 dark:from-slate-700 dark:via-slate-600 dark:to-slate-700 blur-md select-none',
    );
  }

  protected accuracyTextClass(): string {
    const accuracy = this.results()?.accuracy ?? 0;
    return cn(
      'font-semibold',
      accuracy >= 70 ? 'text-emerald-600' : accuracy >= 50 ? 'text-amber-600' : 'text-red-500',
    );
  }

  protected accuracyBigClass(): string {
    const accuracy = this.results()?.accuracy ?? 0;
    return cn(
      'text-5xl font-bold',
      accuracy >= 70 ? 'text-emerald-600' : accuracy >= 50 ? 'text-amber-600' : 'text-red-500',
    );
  }

  protected sectionGridClass(): string {
    return cn(
      'grid md:grid-cols-2 gap-8 transition-all duration-500',
      !this.claimed() && 'blur-md opacity-50 pointer-events-none select-none',
    );
  }
}

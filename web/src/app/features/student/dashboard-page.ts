import { DatePipe } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { Component, DestroyRef, computed, effect, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  AlertTriangle,
  ArrowRight,
  Award,
  BarChart3,
  Calculator,
  ChevronRight,
  Clock,
  Copy,
  Crown,
  Dumbbell,
  FlaskConical,
  KeyRound,
  Percent,
  Star,
  Target,
  Trash2,
  TrendingDown,
  TrendingUp,
  Zap,
} from 'lucide';
import {
  ALERT_DIALOG,
  Badge,
  Button,
  CARD,
  CountUp,
  DIALOG,
  DomainPerformance,
  Icon,
  Input,
  LineChart,
  TABS,
  ToastService,
  type ChartSeries,
} from '@ui';
import { AuthStore, planBadgeText, planStanding, type PlanStanding } from '@core/auth';
import { ApiClient } from '@core/api/api-client';
import { apiErrorMessage } from '@core/api/api-error';
import { AnalyticsService, type StudentAnalytics } from '@core/analytics';
import { DrillService, type DrillHistoryResponse } from '@core/drills';
import { ExamService, type Test, type TestAttempt } from '@core/exam';
import { ChunkRecovery } from '@core/router/chunk-recovery';
import { CrmService } from '@core/crm/crm.service';
import { PaymentService, type PostTrialOffer } from '@core/payments';
import {
  MockSessionService,
  TestService,
  type MockSessionPreview,
} from '@core/tests';
import { BluebookGate } from '../exam/bluebook-gate';
import { DrillConfigDialog } from '../exam/drill-config-dialog';
import { ScoreCalculator } from '../exam/score-calculator';
import { TestConfigDialog, type TestConfig } from '../exam/test-config-dialog';
import { BookNudge } from './book-recommendation';
import { MockSessionJoinDialog } from './mock-session-join-dialog';
import { StreakStrip } from './practice-streak';
import {
  AiPlanCard,
  MotivationalCard,
  SatCountdown,
  ScoreDisplay,
  TelegramNudge,
  WhatsNewPopup,
  entryTrialEnd,
} from './dashboard-widgets';
import { CentreAccountCard, type CrmMyLinked } from './centre-account-card';
import { UpgradeModal } from './upgrade-modal';
import { matchChapter, type BookChapter } from '../../data/book-topics';

/**
 * Port of frontend/src/pages/student/DashboardPage.tsx — the student's home page.
 *
 * React Query's five queries become five plain fetches on construction; the one option that
 * carried behaviour, `refetchOnWindowFocus` with a 30 s `staleTime` on the attempts list, is
 * reproduced by hand below so a student who finishes an exam in another tab comes back to an
 * up-to-date history. A sixth fetch with no React original, `GET /preview/mine`, asks whether
 * this account is a tester. Everything a template needs precomputed — colour ladders, labels,
 * chart series — is a `computed`, because Angular templates cannot call helper functions the
 * way JSX can.
 */

const DOMAIN_LABELS: Record<string, { label: string; section: string }> = {
  algebra: { label: 'Algebra', section: 'Math' },
  advanced_math: { label: 'Advanced Math', section: 'Math' },
  problem_solving_data_analysis: { label: 'Problem Solving & Data', section: 'Math' },
  geometry_trigonometry: { label: 'Geometry & Trig', section: 'Math' },
  craft_and_structure: { label: 'Craft & Structure', section: 'R&W' },
  information_and_ideas: { label: 'Information & Ideas', section: 'R&W' },
  standard_english_conventions: { label: 'Standard English', section: 'R&W' },
  expression_of_ideas: { label: 'Expression of Ideas', section: 'R&W' },
};

/** `information_and_ideas` → `Information And Ideas`, the fallback React used inline. */
function titleCase(domain: string): string {
  return domain.replace(/_/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());
}

/** The raw-score fields the attempts list carries but the list schema does not name. */
type AttemptWithRaw = TestAttempt & {
  reading_writing_raw_score?: number | null;
  math_raw_score?: number | null;
};

/** GET /preview/mine — see api/src/modules/preview/routes.ts. */
interface PreviewMineFeature {
  name: string;
  label: string;
  description: string;
}

interface PreviewMine {
  is_tester: boolean;
  features: PreviewMineFeature[];
}

interface HistoryRow {
  attempt: TestAttempt;
  rank: number;
  scoreClasses: string;
}

interface WeakDomainRow {
  domain: string;
  label: string;
  accuracy: number;
  chapter: BookChapter | null;
}

interface InsightRow {
  domain: string;
  label: string;
  section: string;
  accuracy: number;
  count: number;
  correct: number;
  barColor: string;
  pctClasses: string;
  cardClasses: string;
  sectionClasses: string;
}

interface SectionSummary {
  avg: number;
  correct: number;
  count: number;
  pctClasses: string;
  barClasses: string;
}

interface SkillRow {
  skill: string;
  label: string;
  accuracy: number;
  barColor: string;
  pctClasses: string;
}

interface DrillRow {
  id: number;
  accuracy: number;
  badgeClasses: string;
  barClasses: string;
  correctLabel: string;
  isDaily: boolean;
  dateLabel: string;
}

const RED = '#EF4444';
const AMBER = '#F59E0B';
const EMERALD = '#10B981';

function accuracyColor(accuracy: number): string {
  if (accuracy < 50) return RED;
  if (accuracy < 70) return AMBER;
  return EMERALD;
}

function accuracyTextClasses(accuracy: number): string {
  if (accuracy < 50) return 'text-red-600';
  if (accuracy < 70) return 'text-amber-600';
  return 'text-emerald-600';
}

function accuracyBarClasses(accuracy: number): string {
  if (accuracy < 50) return 'h-full rounded-full bg-red-500';
  if (accuracy < 70) return 'h-full rounded-full bg-amber-500';
  return 'h-full rounded-full bg-emerald-500';
}

@Component({
  selector: 'app-dashboard-page',
  imports: [
    DatePipe,
    Icon,
    Button,
    Badge,
    Input,
    ...CARD,
    ...TABS,
    ...DIALOG,
    ...ALERT_DIALOG,
    LineChart,
    DomainPerformance,
    ScoreCalculator,
    TestConfigDialog,
    DrillConfigDialog,
    BluebookGate,
    BookNudge,
    MockSessionJoinDialog,
    TelegramNudge,
    WhatsNewPopup,
    UpgradeModal,
    SatCountdown,
    ScoreDisplay,
    AiPlanCard,
    MotivationalCard,
    CentreAccountCard,
    StreakStrip,
    CountUp,
  ],
  template: `
    <!-- flex + gap, not space-y: the widgets' hosts are display: contents, which margins miss. -->
    <div class="rise-stagger flex flex-col gap-8 pb-8">
      <!-- Welcome Header -->
      <div
        class="relative overflow-hidden rounded-2xl text-white"
        style="background: linear-gradient(135deg,#0B4A8F 0%,#00356B 55%,#001F3F 100%)"
      >
        <!-- Decorative blobs -->
        <div class="absolute -top-12 -right-12 w-64 h-64 rounded-full bg-white/5"></div>
        <div
          class="absolute bottom-0 left-1/2 w-48 h-48 rounded-full bg-brand-400/10 translate-y-1/2"
        ></div>
        <div
          class="absolute top-1/2 right-1/4 w-20 h-20 rounded-xl bg-white/5 rotate-12 -translate-y-1/2 hidden md:block"
        ></div>

        <!-- Illustration strip — right side, large semi-transparent icons -->
        <div
          class="absolute right-8 top-1/2 -translate-y-1/2 hidden lg:flex items-end gap-3 opacity-[0.12] pointer-events-none select-none"
        >
          <div class="flex flex-col items-center gap-1">
            <div class="w-10 h-14 rounded-t-sm bg-white"></div>
            <div class="w-12 h-2 bg-white rounded"></div>
          </div>
          <div class="flex flex-col items-center gap-1 mb-4">
            <div class="w-8 h-11 rounded-t-sm bg-white"></div>
            <div class="w-10 h-2 bg-white rounded"></div>
          </div>
          <div class="flex flex-col items-center gap-1">
            <div class="w-12 h-16 rounded-t-sm bg-white"></div>
            <div class="w-14 h-2 bg-white rounded"></div>
          </div>
          <div class="w-2 h-20 bg-white rounded-full mb-6"></div>
          <div class="w-14 h-14 rounded-full border-4 border-white mb-2"></div>
        </div>

        <div
          class="relative z-10 p-7 md:p-10 flex flex-col md:flex-row md:items-center md:justify-between gap-6"
        >
          <div class="min-w-0">
            <p class="text-[11px] font-bold tracking-[0.18em] text-brand-100/80 uppercase mb-1.5">
              {{ dateLabel }}
            </p>
            <div class="flex items-center gap-3 flex-wrap">
              <h1 class="text-3xl md:text-4xl font-bold tracking-tight leading-snug">
                {{ greeting }}, {{ firstName() }}!
              </h1>
              @if (plan(); as p) {
                <span appBadge variant="outline" [class]="planBadgeClass(p)">
                  <svg [appIcon]="Crown" class="w-3 h-3"></svg>
                  {{ planBadgeText(p) }}
                </span>
              }
              @if (isTester()) {
                <span
                  appBadge
                  variant="outline"
                  class="gap-1.5 border-white/30 bg-white/10 text-white backdrop-blur-sm"
                >
                  <svg [appIcon]="FlaskConical" class="w-3 h-3"></svg>
                  Tester
                </span>
              }
            </div>
            <p class="text-brand-100/75 mt-2 text-sm max-w-sm leading-relaxed">
              {{ heroSubtitle() }}
            </p>
            @if (!isLoadingAttempts()) {
              <app-streak-strip [stamps]="practiceStamps()" />
            }
          </div>

          <!-- Quick Stats -->
          <div
            class="flex items-center gap-3 sm:gap-6 bg-white/10 backdrop-blur-sm rounded-2xl px-5 py-4 shrink-0 border border-white/10"
          >
            <app-score-display [score]="highestScore()" label="Best Score" />
            <div class="w-px h-10 bg-white/20 shrink-0"></div>
            <app-score-display [score]="averageScore()" label="Average" />
            <div class="w-px h-10 bg-white/20 shrink-0"></div>
            <div class="text-center shrink-0">
              <div
                class="text-3xl md:text-4xl font-bold tracking-tight font-mono tabular-nums"
                [appCountUp]="totalTests()"
                [countUpDuration]="900"
              ></div>
              <div class="text-xs text-brand-100/80 mt-1 font-medium">Tests Done</div>
            </div>
          </div>
        </div>
      </div>

      <!-- Proctored mock exam — access code entry -->
      <div appCard class="border-dashed">
        <div
          appCardContent
          class="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-6"
        >
          <div class="flex items-center gap-3">
            <div
              class="w-10 h-10 rounded-full bg-primary/10 flex items-center justify-center shrink-0"
            >
              <svg [appIcon]="KeyRound" class="w-5 h-5 text-primary"></svg>
            </div>
            <div>
              <h3 class="font-semibold text-sm">Have an access code?</h3>
              <p class="text-xs text-muted-foreground">
                Enter it to start your proctored mock exam
              </p>
            </div>
          </div>
          <button
            appButton
            variant="outline"
            size="sm"
            class="gap-2 shrink-0"
            (click)="codeDialogOpen.set(true)"
          >
            <svg [appIcon]="KeyRound" class="h-4 w-4"></svg>
            Enter Code
          </button>
        </div>
      </div>

      <!-- The 24 free hours: buying is open the whole time, not only once they run out -->
      @if (trialEnd()) {
        <div appCard class="border-dashed border-brand-600/40">
          <div
            appCardContent
            class="flex flex-col gap-3 pt-6 sm:flex-row sm:items-center sm:justify-between"
          >
            <div class="flex items-center gap-3">
              <div
                class="w-10 h-10 rounded-full bg-brand-600/10 flex items-center justify-center shrink-0"
              >
                <svg [appIcon]="Clock" class="w-5 h-5 text-brand-700 dark:text-brand-200"></svg>
              </div>
              <div>
                <h3 class="font-semibold text-sm">
                  Free Standard access &#8212; {{ trialHoursLeft() }} left
                </h3>
                <p class="text-xs text-muted-foreground">
                  Buy now and nothing closes. The paid month starts when the free hours end, so
                  none of them are lost.
                </p>
              </div>
            </div>
            <button appButton size="sm" class="gap-2 shrink-0" (click)="upgradeOpen.set(true)">
              <svg [appIcon]="Zap" class="h-4 w-4"></svg>
              Buy a plan
            </button>
          </div>
        </div>
      }

      <!-- The personal discount that follows the free week or the free hours -->
      @if (offer(); as deal) {
        <div appCard class="border-dashed border-emerald-500/40">
          <div
            appCardContent
            class="flex flex-col gap-3 pt-6 sm:flex-row sm:items-center sm:justify-between"
          >
            <div class="flex items-center gap-3">
              <div
                class="w-10 h-10 rounded-full bg-emerald-500/10 flex items-center justify-center shrink-0"
              >
                <svg
                  [appIcon]="Percent"
                  class="w-5 h-5 text-emerald-600 dark:text-emerald-400"
                ></svg>
              </div>
              <div>
                <h3 class="font-semibold text-sm">
                  Your free access is over &#8212; Standard for {{ offerPrice() }} so'm with this code
                </h3>
                <p class="text-xs text-muted-foreground">
                  {{ deal.discount_percent }}% off.
                  @if (deal.expires_at) {
                    Use it by {{ offerDeadline() }}.
                  }
                  @if (deal.personal) {
                    The code is yours alone.
                  } @else {
                    Enter it at checkout.
                  }
                </p>
              </div>
            </div>
            <div class="flex shrink-0 flex-col gap-2 sm:flex-row sm:items-center">
              <button
                type="button"
                class="flex items-center justify-center gap-2 rounded-xl border border-dashed border-emerald-300 bg-white px-4 py-2.5 font-mono text-sm font-semibold tracking-wider text-emerald-900 transition hover:bg-emerald-50 dark:border-emerald-800 dark:bg-card dark:text-emerald-200 dark:hover:bg-muted"
                (click)="copyOffer()"
              >
                {{ deal.code }}
                <svg [appIcon]="Copy" class="h-4 w-4 opacity-60"></svg>
              </button>
              <!-- The modal fills the code in by itself -->
              <button appButton size="sm" class="gap-2" (click)="upgradeOpen.set(true)">
                <svg [appIcon]="Zap" class="h-4 w-4"></svg>
                Buy now
              </button>
            </div>
          </div>
        </div>
      }

      <!-- The balance a manager keeps for this pupil at the centre (the CRM), read-only -->
      @if (centre(); as account) {
        <app-centre-account-card [account]="account" />
      }

      <!-- Preview mode — what this account is seeing before anybody else -->
      @if (isTester()) {
        <div appCard class="border-dashed border-amber-500/40">
          <div appCardContent class="pt-6 space-y-3">
            <div class="flex items-center gap-3">
              <div
                class="w-10 h-10 rounded-full bg-amber-500/10 flex items-center justify-center shrink-0"
              >
                <svg
                  [appIcon]="FlaskConical"
                  class="w-5 h-5 text-amber-600 dark:text-amber-400"
                ></svg>
              </div>
              <div>
                <h3 class="font-semibold text-sm">You're a tester</h3>
                <p class="text-xs text-muted-foreground">
                  You get new things before anyone else, and we want to hear when one is wrong.
                </p>
              </div>
            </div>
            @if (testerFeatures().length > 0) {
              <ul class="space-y-2 border-t pt-3">
                @for (feature of testerFeatures(); track feature.name) {
                  <li class="text-xs leading-relaxed">
                    <span class="font-medium">{{ feature.label }}</span>
                    <span class="text-muted-foreground"> — {{ feature.description }}</span>
                  </li>
                }
              </ul>
            } @else {
              <p class="text-xs text-muted-foreground border-t pt-3">
                Nothing is being tested right now. When something new is ready you will see it
                here first.
              </p>
            }
          </div>
        </div>
      }

      <!-- Motivational quote + author -->
      <app-motivational-card [targetScore]="targetScore" [highestScore]="highestScore()" />

      <!-- Telegram connect popup, once a day until linked; gives way to what's-new -->
      <app-telegram-nudge />

      <!-- What's new: the 24-hour trial, then the post-trial code, each shown once -->
      <app-whats-new [offer]="offer()" (upgrade)="upgradeOpen.set(true)" />

      <!-- SAT Countdown -->
      <app-sat-countdown />

      <!-- AI Study Plan Card -->
      <app-ai-plan-card />

      <!-- Continue Section -->
      @if (inProgressAttempts().length > 0) {
        <section class="space-y-4">
          <div class="flex items-center gap-3">
            <div class="w-2 h-6 rounded-full bg-secondary"></div>
            <h2 class="text-xl font-semibold">Continue Where You Left Off</h2>
          </div>

          <div class="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            @for (attempt of inProgressAttempts(); track attempt.id) {
              <div
                appCard
                class="card-premium border-l-4 border-l-secondary cursor-pointer hover:shadow-lg transition-all"
                (click)="continueAttempt(attempt.id)"
              >
                <div appCardContent class="pt-6">
                  <div class="flex items-start justify-between gap-4">
                    <div class="flex-1">
                      <h3 class="font-semibold text-lg">{{ attempt.test_title }}</h3>
                      <p class="text-sm text-muted-foreground mt-1">
                        Started {{ attempt.started_at | date: 'MMM d, h:mm a' }}
                      </p>
                    </div>
                    <div
                      class="w-10 h-10 rounded-full bg-secondary/10 flex items-center justify-center"
                    >
                      <svg [appIcon]="Clock" class="w-5 h-5 text-secondary"></svg>
                    </div>
                  </div>

                  <div class="flex gap-2 mt-4">
                    <button appButton class="flex-1 btn-gold" (click)="continueAttempt(attempt.id)">
                      Resume Test
                      <svg [appIcon]="ArrowRight" class="w-4 h-4 ml-2"></svg>
                    </button>
                    <button
                      appButton
                      variant="outline"
                      size="icon"
                      class="shrink-0 text-muted-foreground hover:text-destructive hover:border-destructive transition-colors"
                      [disabled]="deletePending()"
                      (click)="promptDelete($event, attempt.id)"
                    >
                      <svg [appIcon]="Trash2" class="w-4 h-4"></svg>
                    </button>
                  </div>
                </div>
              </div>
            }
          </div>
        </section>
      }

      <!-- Quick Practice Section -->
      <section class="space-y-4">
        <div class="flex items-center justify-between">
          <div class="flex items-center gap-3">
            <div class="w-2 h-6 rounded-full bg-primary"></div>
            <h2 class="text-xl font-semibold">Quick Practice</h2>
          </div>
          <button appButton class="btn-gold" (click)="isDrillOpen.set(true)">
            <svg [appIcon]="Zap" class="w-4 h-4 mr-2"></svg>
            Create Drill
          </button>
        </div>
        <p class="text-sm text-muted-foreground">
          Practice specific domains, focus on weak areas, or create custom drills.
        </p>
      </section>

      <!-- Main Content Tabs -->
      <app-tabs [(value)]="tab" class="space-y-6">
        <div class="overflow-x-auto -mx-1 pb-1">
          <div appTabsList class="bg-muted/50 p-1 h-auto sm:h-12 min-w-max">
            <button
              appTabsTrigger
              value="history"
              class="data-[state=active]:bg-white data-[state=active]:shadow-sm h-9 sm:h-10 px-3 sm:px-6 text-xs sm:text-sm"
            >
              <svg [appIcon]="BarChart3" class="w-3.5 h-3.5 sm:w-4 sm:h-4 mr-1.5 sm:mr-2"></svg>
              Test History
            </button>
            <button
              appTabsTrigger
              value="insights"
              class="data-[state=active]:bg-white data-[state=active]:shadow-sm h-9 sm:h-10 px-3 sm:px-6 text-xs sm:text-sm"
            >
              <svg [appIcon]="TrendingDown" class="w-3.5 h-3.5 sm:w-4 sm:h-4 mr-1.5 sm:mr-2"></svg>
              Insights
            </button>
            <button
              appTabsTrigger
              value="calculator"
              class="data-[state=active]:bg-white data-[state=active]:shadow-sm h-9 sm:h-10 px-3 sm:px-6 text-xs sm:text-sm"
            >
              <svg [appIcon]="Calculator" class="w-3.5 h-3.5 sm:w-4 sm:h-4 mr-1.5 sm:mr-2"></svg>
              Score Calculator
            </button>
          </div>
        </div>

        <!-- History Tab -->
        <app-tabs-content value="history" class="animate-fade-in space-y-6">
          <!-- Charts Row 1: Score & Time -->
          <div class="grid gap-6 lg:grid-cols-2">
            <!-- Score Progression -->
            <div appCard>
              <div appCardHeader>
                <h3 appCardTitle class="flex items-center gap-2">
                  <svg [appIcon]="TrendingUp" class="w-5 h-5 text-blue-600"></svg>
                  Score Progression
                </h3>
                <p appCardDescription>Your full test scores over time</p>
              </div>
              <div appCardContent class="min-h-[280px]">
                @if (fullSorted().length > 0) {
                  <app-line-chart
                    [series]="scoreSeries()"
                    [categories]="fullCategories()"
                    [height]="250"
                    [colors]="SCORE_COLORS"
                  />
                } @else {
                  <div class="h-[250px] flex items-center justify-center text-muted-foreground">
                    <p class="text-center">Complete your first full test to see your score trend</p>
                  </div>
                }
              </div>
            </div>

            <!-- Practice Accuracy Trend -->
            <div appCard>
              <div appCardHeader>
                <h3 appCardTitle class="flex items-center gap-2">
                  <svg [appIcon]="Target" class="w-5 h-5 text-emerald-600"></svg>
                  Practice Accuracy
                </h3>
                <p appCardDescription>Accuracy (%) in single module/section tests</p>
              </div>
              <div appCardContent class="min-h-[280px]">
                @if (practiceSorted().length > 0) {
                  <app-line-chart
                    [series]="practiceSeries()"
                    [categories]="practiceCategories()"
                    [height]="250"
                    [colors]="ACCURACY_COLORS"
                  />
                } @else {
                  <div class="h-[250px] flex items-center justify-center text-muted-foreground">
                    <p class="text-center">Single module/section tests will appear here</p>
                  </div>
                }
              </div>
            </div>

            <!-- Time Trend -->
            <div appCard>
              <div appCardHeader>
                <h3 appCardTitle class="flex items-center gap-2">
                  <svg [appIcon]="Clock" class="w-5 h-5 text-amber-600"></svg>
                  Time Management
                </h3>
                <p appCardDescription>Average time spent per test (minutes)</p>
              </div>
              <div appCardContent class="min-h-[280px]">
                @if (fullSorted().length > 0) {
                  <app-line-chart
                    [series]="timeSeries()"
                    [categories]="fullCategories()"
                    [height]="250"
                    [colors]="TIME_COLORS"
                  />
                } @else {
                  <div class="h-[250px] flex items-center justify-center text-muted-foreground">
                    <p class="text-center">Complete your first full test to see your time trend</p>
                  </div>
                }
              </div>
            </div>
          </div>

          <!-- Charts Row 2: Domain Performance -->
          <div appCard>
            <div appCardHeader>
              <h3 appCardTitle class="flex items-center gap-2">
                <svg [appIcon]="BarChart3" class="w-5 h-5 text-brand-800"></svg>
                Performance by Domain
              </h3>
              <p appCardDescription>Your accuracy across all SAT domains</p>
            </div>
            <div appCardContent class="min-h-[280px]">
              @if (domainPerformance().length > 0) {
                <app-domain-performance [domains]="domainPerformance()" [height]="250" />
              } @else {
                <div class="h-[250px] flex items-center justify-center text-muted-foreground">
                  <p class="text-center">Complete more tests to see your domain performance</p>
                </div>
              }
            </div>
          </div>

          <!-- Weak Areas Alert -->
          @if (weakDomainRows().length > 0) {
            <div appCard class="border-amber-200 bg-amber-50/50">
              <div appCardContent class="pt-6">
                <div class="flex items-start gap-4">
                  <div
                    class="w-10 h-10 rounded-full bg-amber-100 flex items-center justify-center shrink-0"
                  >
                    <svg [appIcon]="AlertTriangle" class="w-5 h-5 text-amber-600"></svg>
                  </div>
                  <div class="flex-1 space-y-4">
                    <div>
                      <h4 class="font-semibold text-amber-900">Areas to Focus On</h4>
                      <p class="text-sm text-amber-700 mt-1">
                        Your performance in these domains is below 60%. Recommended: Review topic
                        guides and practice these specific questions.
                      </p>
                    </div>

                    <div class="grid gap-3 md:grid-cols-2">
                      @for (row of weakDomainRows(); track row.domain) {
                        <div class="bg-white/60 rounded-lg p-3 border border-amber-200/50">
                          <div class="flex justify-between items-center mb-1.5">
                            <span class="font-medium text-sm text-amber-900">{{ row.label }}</span>
                            <span class="text-xs font-bold text-amber-700"
                              >{{ row.accuracy }}%</span
                            >
                          </div>
                          <div class="h-2 rounded-full bg-amber-100 overflow-hidden mb-2">
                            <div
                              class="h-full bg-amber-500 rounded-full"
                              [style.width.%]="row.accuracy"
                            ></div>
                          </div>
                          <button
                            appButton
                            size="sm"
                            variant="outline"
                            class="w-full h-7 text-xs border-amber-300 text-amber-800 hover:bg-amber-100"
                            (click)="drillDomain(row.domain)"
                          >
                            Practice →
                          </button>
                          @if (row.chapter; as chapter) {
                            <app-book-nudge [chapter]="chapter" class="mt-2" />
                          }
                        </div>
                      }
                    </div>
                  </div>
                </div>
              </div>
            </div>
          }

          <!-- Strong Areas -->
          @if (strongDomains().length > 0) {
            <div appCard class="border-emerald-200 bg-emerald-50/50">
              <div appCardContent class="pt-6">
                <div class="flex items-start gap-4">
                  <div
                    class="w-10 h-10 rounded-full bg-emerald-100 flex items-center justify-center"
                  >
                    <svg [appIcon]="Star" class="w-5 h-5 text-emerald-600"></svg>
                  </div>
                  <div class="flex-1">
                    <h4 class="font-semibold text-emerald-900">Your Strengths</h4>
                    <p class="text-sm text-emerald-700 mt-1">
                      You're doing great in these areas! Keep it up:
                    </p>
                    <div class="flex flex-wrap gap-2 mt-3">
                      @for (domain of strongDomains(); track domain.key) {
                        <span appBadge variant="outline" class="bg-white border-emerald-300">
                          {{ domain.label }}
                        </span>
                      }
                    </div>
                  </div>
                </div>
              </div>
            </div>
          }

          <!-- Test History List -->
          <div appCard class="card-premium">
            <div appCardHeader>
              <h3 appCardTitle>Test History</h3>
              <p appCardDescription>Click on a test to review your answers</p>
            </div>
            <div appCardContent class="p-0">
              @if (isLoadingAttempts()) {
                <div class="p-8 text-center text-muted-foreground">Loading history...</div>
              } @else if (historyRows().length > 0) {
                <div class="divide-y">
                  @for (row of historyRows(); track row.attempt.id) {
                    <div
                      class="p-4 md:p-6 flex items-center gap-4 hover:bg-muted/50 transition-colors cursor-pointer"
                      (click)="viewResults(row.attempt.id)"
                    >
                      <!-- Rank/Order -->
                      <div
                        class="w-8 h-8 rounded-full bg-muted flex items-center justify-center text-sm font-medium"
                      >
                        {{ row.rank }}
                      </div>

                      <!-- Test Info -->
                      <div class="flex-1 min-w-0">
                        <h4 class="font-medium">{{ row.attempt.test_title }}</h4>
                        <p class="text-sm text-muted-foreground">
                          {{ row.attempt.completed_at | date: 'MMM d, y • h:mm a' }}
                        </p>
                      </div>

                      <!-- Score -->
                      <div class="text-right">
                        <div [class]="row.scoreClasses">
                          {{ row.attempt.total_score || '--' }}
                        </div>
                        <div class="text-xs text-muted-foreground">Total Score</div>
                      </div>

                      <!-- Action -->
                      <svg [appIcon]="ChevronRight" class="w-5 h-5 text-muted-foreground"></svg>
                    </div>
                  }
                </div>
              } @else {
                <div class="p-12 text-center">
                  <div
                    class="w-16 h-16 rounded-full bg-muted flex items-center justify-center mx-auto mb-4"
                  >
                    <svg [appIcon]="Award" class="w-8 h-8 text-muted-foreground"></svg>
                  </div>
                  <h3 class="font-semibold text-lg">No completed tests yet</h3>
                  <p class="text-muted-foreground mt-1 max-w-sm mx-auto">
                    Complete your first practice test to see your score history and track your
                    progress.
                  </p>
                  <button
                    appButton
                    class="mt-6 btn-premium"
                    [disabled]="isLoadingTestDetails()"
                    (click)="openFirstTest()"
                  >
                    {{ isLoadingTestDetails() ? 'Loading...' : 'Take Your First Test' }}
                    @if (!isLoadingTestDetails()) {
                      <svg [appIcon]="ArrowRight" class="w-4 h-4 ml-2"></svg>
                    }
                  </button>
                </div>
              }
            </div>
          </div>
        </app-tabs-content>

        <!-- Insights Tab -->
        <app-tabs-content value="insights" class="animate-fade-in space-y-6">
          <!-- Header -->
          <div class="flex items-center justify-between flex-wrap gap-3">
            <div>
              <h3 class="text-lg font-semibold">Weakness Analysis</h3>
              <p class="text-sm text-muted-foreground mt-0.5">
                Based on questions you actually practiced in drills
              </p>
            </div>
            <button appButton class="btn-premium" (click)="drillAllWeakAreas()">
              <svg [appIcon]="Dumbbell" class="w-4 h-4 mr-2"></svg>
              Drill All Weak Areas
            </button>
          </div>

          <!-- Section Overview Cards -->
          @if (insightRows().length > 0) {
            <div class="grid grid-cols-2 md:grid-cols-4 gap-3">
              <div appCard class="border-blue-200 bg-blue-50/50">
                <div appCardContent class="pt-4 pb-4">
                  <p class="text-xs font-semibold text-blue-600 uppercase tracking-wide mb-1">
                    Math
                  </p>
                  <p [class]="mathSummary().pctClasses">{{ mathSummary().avg }}%</p>
                  <p class="text-xs text-muted-foreground mt-0.5">
                    {{ mathSummary().correct }}/{{ mathSummary().count }} correct
                  </p>
                  <div class="mt-2 h-1.5 rounded-full bg-blue-100 overflow-hidden">
                    <div
                      [class]="mathSummary().barClasses"
                      [style.width.%]="mathSummary().avg"
                    ></div>
                  </div>
                </div>
              </div>
              <div appCard class="border-violet-200 bg-violet-50/50">
                <div appCardContent class="pt-4 pb-4">
                  <p class="text-xs font-semibold text-violet-600 uppercase tracking-wide mb-1">
                    Reading &amp; Writing
                  </p>
                  <p [class]="rwSummary().pctClasses">{{ rwSummary().avg }}%</p>
                  <p class="text-xs text-muted-foreground mt-0.5">
                    {{ rwSummary().correct }}/{{ rwSummary().count }} correct
                  </p>
                  <div class="mt-2 h-1.5 rounded-full bg-violet-100 overflow-hidden">
                    <div [class]="rwSummary().barClasses" [style.width.%]="rwSummary().avg"></div>
                  </div>
                </div>
              </div>
              <div appCard class="border-orange-200 bg-orange-50/50">
                <div appCardContent class="pt-4 pb-4">
                  <p class="text-xs font-semibold text-orange-600 uppercase tracking-wide mb-1">
                    Drills Done
                  </p>
                  <p class="text-3xl font-bold">{{ totalDrills() }}</p>
                  <p class="text-xs text-muted-foreground mt-0.5">
                    {{ drillHistory()?.total_questions ?? 0 }} questions
                  </p>
                  <div class="mt-2 h-1.5 rounded-full bg-orange-100 overflow-hidden">
                    <div
                      class="h-full rounded-full bg-orange-400"
                      [style.width.%]="drillProgressWidth()"
                    ></div>
                  </div>
                </div>
              </div>
              <div appCard class="border-emerald-200 bg-emerald-50/50">
                <div appCardContent class="pt-4 pb-4">
                  <p class="text-xs font-semibold text-emerald-600 uppercase tracking-wide mb-1">
                    Overall Drill Accuracy
                  </p>
                  <p [class]="overallAccuracyClasses()">{{ overallAccuracy() }}%</p>
                  <p class="text-xs text-muted-foreground mt-0.5">
                    Best: {{ drillHistory()?.best_accuracy ?? 0 }}%
                  </p>
                  <div class="mt-2 h-1.5 rounded-full bg-emerald-100 overflow-hidden">
                    <div
                      class="h-full rounded-full bg-emerald-500"
                      [style.width.%]="overallAccuracy()"
                    ></div>
                  </div>
                </div>
              </div>
            </div>
          }

          @if (insightRows().length === 0) {
            <div appCard>
              <div appCardContent class="pt-12 pb-12 text-center">
                <div
                  class="w-16 h-16 rounded-full bg-muted flex items-center justify-center mx-auto mb-4"
                >
                  <svg [appIcon]="TrendingDown" class="w-8 h-8 text-muted-foreground"></svg>
                </div>
                <h3 class="font-semibold text-lg">No data yet</h3>
                <p class="text-muted-foreground mt-2 max-w-sm mx-auto text-sm">
                  Complete a practice test or a few drills to unlock your personal weakness
                  analysis.
                </p>
              </div>
            </div>
          } @else {
            <!-- Domain Performance Grid -->
            <div>
              <h4 class="text-sm font-semibold text-muted-foreground uppercase tracking-wide mb-3">
                Domain Performance — worst first
              </h4>
              <div class="grid gap-3 md:grid-cols-2">
                @for (row of insightRows(); track row.domain) {
                  <div [class]="row.cardClasses">
                    <!-- Big percentage -->
                    <div class="shrink-0 text-center w-14">
                      <span [class]="row.pctClasses">{{ row.accuracy }}%</span>
                    </div>
                    <!-- Content -->
                    <div class="flex-1 min-w-0">
                      <div class="flex items-center gap-1.5 mb-1.5">
                        <span class="font-semibold text-sm leading-tight">{{ row.label }}</span>
                        <span [class]="row.sectionClasses">{{ row.section }}</span>
                      </div>
                      <div class="h-2 rounded-full bg-muted overflow-hidden mb-1.5">
                        <div
                          class="h-full rounded-full transition-all"
                          [style.width.%]="row.accuracy"
                          [style.backgroundColor]="row.barColor"
                        ></div>
                      </div>
                      <div class="flex items-center justify-between">
                        <span class="text-xs text-muted-foreground">
                          {{ row.correct }}/{{ row.count }} correct
                        </span>
                        <button
                          type="button"
                          class="text-xs font-semibold text-primary hover:underline"
                          (click)="drillDomain(row.domain)"
                        >
                          Practice →
                        </button>
                      </div>
                    </div>
                  </div>
                }
              </div>
            </div>

            <!-- Weak Skills -->
            @if (skillRows().length > 0) {
              <div>
                <h4
                  class="text-sm font-semibold text-muted-foreground uppercase tracking-wide mb-3"
                >
                  Skills to Work On
                </h4>
                <div class="rounded-xl border overflow-hidden divide-y bg-card">
                  @for (row of skillRows(); track row.skill; let idx = $index) {
                    <div
                      class="flex items-center gap-4 px-4 py-3 hover:bg-muted/40 transition-colors"
                    >
                      <span
                        class="w-5 h-5 shrink-0 rounded-full bg-muted flex items-center justify-center text-[10px] font-bold text-muted-foreground"
                      >
                        {{ idx + 1 }}
                      </span>
                      <div class="flex-1 min-w-0">
                        <div class="flex items-center justify-between mb-1">
                          <span class="text-sm font-semibold">{{ row.label }}</span>
                          <span [class]="row.pctClasses">{{ row.accuracy }}%</span>
                        </div>
                        <div class="h-1.5 rounded-full bg-muted overflow-hidden">
                          <div
                            class="h-full rounded-full"
                            [style.width.%]="row.accuracy"
                            [style.backgroundColor]="row.barColor"
                          ></div>
                        </div>
                      </div>
                      <button
                        appButton
                        size="sm"
                        variant="outline"
                        class="h-7 text-xs shrink-0 font-semibold"
                        (click)="drillSkill(row.skill)"
                      >
                        Drill
                      </button>
                    </div>
                  }
                </div>
              </div>
            }

            <!-- Recent Drill History -->
            @if (recentDrills().length > 0) {
              <div>
                <h4
                  class="text-sm font-semibold text-muted-foreground uppercase tracking-wide mb-3"
                >
                  Recent Drill Sessions
                </h4>
                <div appCard>
                  <div appCardContent class="pt-0 pb-0 divide-y">
                    @for (row of recentDrills(); track row.id) {
                      <div class="flex items-center gap-4 py-3 px-4">
                        <div [class]="row.badgeClasses">{{ row.accuracy }}%</div>
                        <div class="flex-1 min-w-0">
                          <div class="flex items-center gap-2">
                            <span class="text-sm font-medium">{{ row.correctLabel }}</span>
                            @if (row.isDaily) {
                              <span appBadge variant="outline" class="text-xs py-0">Daily</span>
                            }
                          </div>
                          <p class="text-xs text-muted-foreground">{{ row.dateLabel }}</p>
                        </div>
                        <div class="w-20 h-1.5 rounded-full bg-muted overflow-hidden shrink-0">
                          <div [class]="row.barClasses" [style.width.%]="row.accuracy"></div>
                        </div>
                      </div>
                    }
                  </div>
                </div>
              </div>
            }
          }
        </app-tabs-content>

        <!-- Score Calculator Tab -->
        <app-tabs-content value="calculator" class="animate-fade-in">
          <div class="mb-4">
            <h3 class="text-lg font-semibold">SAT Score Calculator</h3>
            <p class="text-sm text-muted-foreground mt-1">
              Enter correct answers per module and instantly see your estimated SAT score.
            </p>
          </div>
          <app-score-calculator />
        </app-tabs-content>
      </app-tabs>
    </div>

    <!-- The dialogs sit outside that column: an empty host in it would still cost a gap. -->
    <app-upgrade-modal [(open)]="upgradeOpen" />

    <app-alert-dialog [(open)]="isDeleteConfirmOpen">
      <div appAlertDialogHeader>
        <h2 appAlertDialogTitle>Are you sure?</h2>
        <p appAlertDialogDescription>
          This will permanently delete this test attempt and all its data. This action cannot be
          undone.
        </p>
      </div>
      <div appAlertDialogFooter>
        <button appAlertDialogCancel (click)="isDeleteConfirmOpen.set(false)">Cancel</button>
        <button
          appAlertDialogAction
          class="bg-destructive text-destructive-foreground hover:bg-destructive/90"
          (click)="confirmDelete()"
        >
          {{ deletePending() ? 'Deleting...' : 'Delete Attempt' }}
        </button>
      </div>
    </app-alert-dialog>

    <!-- Dialogs -->

    <!-- Test Configuration Dialog -->
    <app-test-config-dialog
      [test]="selectedTest()"
      [(open)]="isConfigOpen"
      [isLoading]="startPending()"
      (start)="startTest($event)"
    />

    <!-- Drill Configuration Dialog -->
    <app-drill-config-dialog [(open)]="isDrillOpen" />

    <!-- Access Code Entry -->
    <app-dialog [(open)]="codeDialogOpen" class="sm:max-w-sm">
      <div appDialogHeader>
        <h2 appDialogTitle>Enter Access Code</h2>
        <p appDialogDescription>
          Enter the code your teacher gave you to start your proctored mock exam.
        </p>
      </div>
      <div class="space-y-3 pt-2">
        <input
          appInput
          placeholder="e.g. ABC123"
          [value]="codeInput()"
          (input)="onCodeInput($event)"
          (keydown.enter)="submitCode()"
          [disabled]="codeLoading()"
        />
        @if (codeError()) {
          <p class="text-sm text-destructive">{{ codeError() }}</p>
        }
        <button
          appButton
          class="w-full"
          [disabled]="codeLoading() || !codeInput().trim()"
          (click)="submitCode()"
        >
          {{ codeLoading() ? 'Checking…' : 'Continue' }}
        </button>
      </div>
    </app-dialog>

    <!-- A sitting code stops here first: which school, and the name that gets printed -->
    <app-mock-session-join-dialog
      [(open)]="sittingJoinOpen"
      [preview]="sittingPreview()"
      [accountName]="accountName()"
      [submitting]="joinPending()"
      [error]="joinError()"
      (joinSitting)="joinSitting($event)"
    />

    <!-- Bluebook-style rules → full-screen → start sequence -->
    <app-bluebook-gate
      [test]="codedTest()"
      [open]="isBluebookGateOpen()"
      [isStarting]="startCodedPending()"
      [startError]="startCodedError()"
      [canReload]="lastAttemptId() !== null"
      (close)="closeGate()"
      (confirmStart)="confirmBluebookStart()"
      (reloadRequested)="openExamDirectly()"
    />
  `,
  host: { class: 'contents' },
})
export class DashboardPage {
  private readonly router = inject(Router);
  private readonly recovery = inject(ChunkRecovery);
  private readonly toasts = inject(ToastService);
  private readonly auth = inject(AuthStore);
  private readonly exams = inject(ExamService);
  private readonly tests = inject(TestService);
  private readonly sittings = inject(MockSessionService);
  private readonly analyticsService = inject(AnalyticsService);
  private readonly drills = inject(DrillService);
  private readonly payments = inject(PaymentService);
  private readonly crm = inject(CrmService);
  private readonly api = inject(ApiClient);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly AlertTriangle = AlertTriangle;
  protected readonly ArrowRight = ArrowRight;
  protected readonly Award = Award;
  protected readonly BarChart3 = BarChart3;
  protected readonly Calculator = Calculator;
  protected readonly ChevronRight = ChevronRight;
  protected readonly Clock = Clock;
  protected readonly Dumbbell = Dumbbell;
  protected readonly FlaskConical = FlaskConical;
  protected readonly Crown = Crown;
  protected readonly KeyRound = KeyRound;
  protected readonly Percent = Percent;
  protected readonly Copy = Copy;
  protected readonly Star = Star;
  protected readonly Target = Target;
  protected readonly Trash2 = Trash2;
  protected readonly TrendingDown = TrendingDown;
  protected readonly TrendingUp = TrendingUp;
  protected readonly Zap = Zap;

  /** Stable arrays: a fresh literal in the template would rebuild the chart on every tick. */
  protected readonly SCORE_COLORS = ['#3b82f6'];
  protected readonly ACCURACY_COLORS = ['#10b981'];
  protected readonly TIME_COLORS = ['#d97706'];

  protected readonly tab = signal('history');

  // Test config dialog
  protected readonly selectedTest = signal<Test | null>(null);
  protected readonly isConfigOpen = signal(false);
  protected readonly isLoadingTestDetails = signal(false);
  protected readonly isDrillOpen = signal(false);
  protected readonly attemptToDelete = signal<number | null>(null);
  protected readonly isDeleteConfirmOpen = signal(false);

  // Access-code → Bluebook-style proctored exam flow
  protected readonly codeDialogOpen = signal(false);
  protected readonly codeInput = signal('');
  protected readonly codeError = signal('');
  protected readonly codeLoading = signal(false);
  protected readonly codedTest = signal<Test | null>(null);
  protected readonly isBluebookGateOpen = signal(false);

  // A code that belongs to a sitting gets one screen of its own before the gate.
  protected readonly sittingPreview = signal<MockSessionPreview | null>(null);
  protected readonly sittingCode = signal('');
  protected readonly sittingJoinOpen = signal(false);
  protected readonly joinError = signal('');
  protected readonly joinPending = signal(false);

  protected readonly startPending = signal(false);
  protected readonly startCodedPending = signal(false);
  /** Shown inside the gate. See BluebookGate.startError for why it is not a toast. */
  protected readonly startCodedError = signal<string | null>(null);
  /**
   * The attempt the server created, kept so "Open the exam" has somewhere to go. Null while the
   * server has refused to create one, which is why the gate takes it as its own input rather
   * than inferring the button from the error alone.
   */
  protected readonly lastAttemptId = signal<number | null>(null);
  protected readonly deletePending = signal(false);

  /** Set once on the way in, exactly as React read it during render. */
  protected readonly targetScore = readTargetScore();

  private readonly allTests = signal<Test[]>([]);
  private readonly attempts = signal<TestAttempt[]>([]);
  protected readonly isLoadingAttempts = signal(true);
  private readonly analytics = signal<StudentAnalytics | null>(null);
  protected readonly domainPerformance = signal<
    { domain: string; correct: number; total: number; percentage: number }[]
  >([]);
  protected readonly drillHistory = signal<DrillHistoryResponse | null>(null);

  /** When the attempts list was last loaded, for the window-focus refetch. */
  private attemptsLoadedAt = 0;

  // ── Derived state ────────────────────────────────────────────────────────

  protected readonly inProgressAttempts = computed(() =>
    this.attempts().filter((attempt) => attempt.status === 'in_progress'),
  );
  private readonly completedAttempts = computed(() =>
    this.attempts().filter((attempt) => attempt.status === 'completed'),
  );

  /** Full-length tests drive every trend; anything narrower is "practice". */
  private readonly fullTests = computed(() =>
    this.completedAttempts().filter((attempt) => (attempt.scope || 'full') === 'full'),
  );
  private readonly practiceTests = computed(() =>
    this.completedAttempts().filter((attempt) => (attempt.scope || 'full') !== 'full'),
  );

  protected readonly fullSorted = computed(() => sortByDate(this.fullTests()));
  protected readonly practiceSorted = computed(() => sortByDate(this.practiceTests()));

  protected readonly totalTests = computed(() => this.fullTests().length);
  protected readonly highestScore = computed(
    () =>
      this.fullTests().reduce((max, attempt) => Math.max(max, attempt.total_score || 0), 0) || null,
  );
  protected readonly averageScore = computed(() => {
    const tests = this.fullTests();
    if (tests.length === 0) return null;
    return Math.round(
      tests.reduce((sum, attempt) => sum + (attempt.total_score || 0), 0) / tests.length,
    );
  });

  /** Everything that counts towards the streak: a test started or finished, a drill finished. */
  protected readonly practiceStamps = computed(() => [
    ...this.attempts().flatMap((attempt) => [attempt.started_at, attempt.completed_at]),
    ...(this.drillHistory()?.attempts ?? []).map((drill) => drill.completed_at),
  ]);

  private readonly scoreTrend = computed(() => {
    const sorted = this.fullSorted();
    if (sorted.length < 2) return null;
    return (sorted[sorted.length - 1]?.total_score || 0) - (sorted[0]?.total_score || 0);
  });

  /** What the sitting's name field starts on — the pupil can type over it. */
  protected readonly accountName = computed(() => this.auth.user()?.full_name ?? '');

  protected readonly firstName = computed(
    () => this.auth.user()?.full_name?.split(' ')[0] || 'Student',
  );
  protected readonly greeting = greetingFor(new Date().getHours());
  protected readonly dateLabel = new Date()
    .toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })
    .toUpperCase();

  protected readonly heroSubtitle = computed(() => {
    if (this.totalTests() === 0) {
      return 'Take your first SAT practice test to start tracking your progress.';
    }
    const trend = this.scoreTrend() ?? 0;
    return trend > 0
      ? `Your score is up ${trend} pts — keep the momentum going!`
      : "Practice daily and watch your score climb. You've got this.";
  });

  /**
   * Preview mode, from the server rather than from `auth.user()?.is_preview`.
   *
   * The flag does ride on the user object, but it is a localStorage copy that can be a login
   * out of date, it says nothing about PREVIEW_EMAILS accounts, and it cannot name the features
   * the card has to list. Left null until the request answers, so the badge is never drawn from
   * a guess and then taken away again — on a page that already fetches five other things on
   * construction, arriving a moment late is the normal shape here.
   */
  private readonly previewMine = signal<PreviewMine | null>(null);

  /**
   * The half-price code a pupil is owed once their free week has run out, or null.
   *
   * Null covers every ordinary case — never took a week, still inside one, already spent the
   * code, not a preview account — so the card simply is not drawn and nobody is told about a
   * discount that does not exist. The request is what mints it: there is no scheduler anywhere
   * in this platform, so the first read after the week ends is the event.
   */
  protected readonly offer = signal<PostTrialOffer | null>(null);
  /** The pupil's centre account, when a manager linked one that has something on it. */
  protected readonly centre = signal<CrmMyLinked | null>(null);
  /** The what's-new popup's "Get Standard" opens this; it fills the offer's code in itself. */
  protected readonly upgradeOpen = signal(false);
  /** When the 24 free hours end, while they are still running. */
  protected readonly trialEnd = computed(() => entryTrialEnd(this.auth.user()));
  protected readonly isTester = computed(() => this.previewMine()?.is_tester === true);
  protected readonly testerFeatures = computed(() => this.previewMine()?.features ?? []);

  /**
   * The plan badge beside the greeting. Null for a free account — somebody who has not paid is
   * told nothing rather than "Free".
   *
   * No request: `GET /users/me` has always carried the subscription and AuthStore persists it,
   * so this is the same object the page already has. See core/auth/subscription.ts for why the
   * count comes off `expires_at` and never off `status`.
   */
  protected readonly plan = computed(() => planStanding(this.auth.user()?.subscription));

  protected readonly planBadgeText = planBadgeText;

  /** Amber in the last week, red once it has run out — the same vocabulary as the admin table. */
  protected planBadgeClass(p: PlanStanding): string {
    const base = 'gap-1.5 backdrop-blur-sm ';
    if (p.expired) return base + 'border-red-300/40 bg-red-500/20 text-red-50';
    if (p.endingSoon) return base + 'border-amber-300/50 bg-amber-400/20 text-amber-50';
    return base + 'border-white/30 bg-white/10 text-white';
  }

  // ── Charts ───────────────────────────────────────────────────────────────

  protected readonly scoreSeries = computed<ChartSeries[]>(() => [
    { name: 'Total Score', data: this.fullSorted().map((a) => a.total_score || 0) },
  ]);
  protected readonly fullCategories = computed(() =>
    this.fullSorted().map((_, index) => `Test ${index + 1}`),
  );
  protected readonly timeSeries = computed<ChartSeries[]>(() => [
    {
      name: 'Time (min)',
      data: this.fullSorted().map((a) => Math.round((a.time_spent_seconds || 0) / 60)),
    },
  ]);
  protected readonly practiceSeries = computed<ChartSeries[]>(() => [
    { name: 'Accuracy', data: this.practiceSorted().map(practiceAccuracy) },
  ]);
  protected readonly practiceCategories = computed(() =>
    this.practiceSorted().map((_, index) => `Practice ${index + 1}`),
  );

  // ── History tab ──────────────────────────────────────────────────────────

  protected readonly weakDomainRows = computed<WeakDomainRow[]>(() => {
    const analytics = this.analytics();
    if (!analytics?.weak_domains?.length) return [];
    return analytics.weak_domains.map((domain) => {
      const performance = analytics.domain_performance?.[domain];
      return {
        domain,
        label: DOMAIN_LABELS[domain]?.label ?? titleCase(domain),
        accuracy: performance ? Math.round(performance.accuracy * 100) : 0,
        // The chapter of our own books that teaches this domain, or null when nothing
        // matches confidently enough to name.
        chapter: matchChapter({ domain }),
      };
    });
  });

  protected readonly strongDomains = computed(() =>
    (this.analytics()?.strong_domains ?? []).map((domain) => ({
      key: domain,
      label: domain.replace(/_/g, ' '),
    })),
  );

  protected readonly historyRows = computed<HistoryRow[]>(() => {
    const completed = this.completedAttempts();
    return completed.map((attempt, index) => ({
      attempt,
      rank: completed.length - index,
      scoreClasses: historyScoreClasses(attempt.total_score),
    }));
  });

  // ── Insights tab ─────────────────────────────────────────────────────────

  /**
   * Accuracy comes from drills alone: exam data inflates denominators with hundreds of
   * answered questions, which makes drill performance look negligible. Domains the student
   * has never drilled are filled in from the exam analytics afterwards.
   */
  protected readonly insightRows = computed<InsightRow[]>(() => {
    const rows: InsightRow[] = [];
    const seen = new Set<string>();

    for (const [domain, totals] of Object.entries(this.drillHistory()?.domain_totals ?? {})) {
      seen.add(domain);
      rows.push(insightRow(domain, Math.round(totals.accuracy), totals.total, totals.correct));
    }

    for (const [domain, stats] of Object.entries(this.analytics()?.domain_performance ?? {})) {
      if (seen.has(domain) || stats.count <= 0) continue;
      rows.push(
        insightRow(domain, Math.round(stats.accuracy * 100), stats.count ?? 0, stats.correct ?? 0),
      );
    }

    return rows.sort((a, b) => a.accuracy - b.accuracy);
  });

  protected readonly mathSummary = computed(() =>
    sectionSummary(this.insightRows().filter((row) => row.section === 'Math')),
  );
  protected readonly rwSummary = computed(() =>
    sectionSummary(this.insightRows().filter((row) => row.section === 'R&W')),
  );

  protected readonly totalDrills = computed(() => this.drillHistory()?.total_drills ?? 0);
  protected readonly drillProgressWidth = computed(() => Math.min(100, this.totalDrills() * 5));
  protected readonly overallAccuracy = computed(() => this.drillHistory()?.overall_accuracy ?? 0);
  protected readonly overallAccuracyClasses = computed(
    () => `text-3xl font-bold ${accuracyTextClasses(this.overallAccuracy())}`,
  );

  protected readonly skillRows = computed<SkillRow[]>(() => {
    const analytics = this.analytics();
    if (!analytics?.weak_skills?.length) return [];
    return analytics.weak_skills.map((skill) => {
      const performance = analytics.skill_performance?.[skill];
      const accuracy = performance ? Math.round(performance.accuracy * 100) : 0;
      return {
        skill,
        label: skill.replace(/[_-]/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase()),
        accuracy,
        barColor: accuracyColor(accuracy),
        pctClasses: `text-sm font-bold tabular-nums ${accuracyTextClasses(accuracy)}`,
      };
    });
  });

  protected readonly recentDrills = computed<DrillRow[]>(() =>
    (this.drillHistory()?.attempts ?? []).slice(0, 5).map((attempt) => ({
      id: attempt.id,
      accuracy: Math.round(attempt.accuracy),
      badgeClasses: `w-10 h-10 rounded-full flex items-center justify-center text-sm font-bold shrink-0 ${drillBadgeClasses(attempt.accuracy)}`,
      barClasses: drillBarClasses(attempt.accuracy),
      correctLabel: `${attempt.correct_count}/${attempt.total_questions} correct`,
      isDaily: attempt.section === 'daily',
      dateLabel: new Date(attempt.completed_at).toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      }),
    })),
  );

  constructor() {
    this.loadTests();
    this.loadAttempts();
    this.loadAnalytics();
    this.loadDomainPerformance();
    this.loadDrillHistory();
    this.loadPreviewMine();
    this.loadOffer();
    this.loadCentre();

    // React Query's refetchOnWindowFocus with a 30 s staleTime, by hand.
    const onFocus = () => {
      if (Date.now() - this.attemptsLoadedAt > 30_000) this.loadAttempts();
    };
    window.addEventListener('focus', onFocus);
    this.destroyRef.onDestroy(() => window.removeEventListener('focus', onFocus));

    // Closing the access-code dialog clears what was typed, as React's onOpenChange did.
    effect(() => {
      if (this.codeDialogOpen()) return;
      this.codeInput.set('');
      this.codeError.set('');
    });
  }

  // ── Navigation ───────────────────────────────────────────────────────────

  protected continueAttempt(attemptId: number): void {
    void this.router.navigate(['/exam', attemptId]);
  }

  protected viewResults(attemptId: number): void {
    void this.router.navigate(['/results', attemptId]);
  }

  // ── Starting a test ──────────────────────────────────────────────────────

  protected openFirstTest(): void {
    const test = this.allTests()[0];
    if (test) this.openTestConfig(test);
  }

  /** Fetches the full test — the config dialog needs its modules to offer a single one. */
  private openTestConfig(test: Test): void {
    this.isLoadingTestDetails.set(true);
    this.tests
      .getTest(test.id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (fullTest) => {
          this.selectedTest.set(fullTest);
          this.isConfigOpen.set(true);
          this.isLoadingTestDetails.set(false);
        },
        error: () => {
          this.toasts.toast({
            variant: 'destructive',
            title: 'Failed to load test details',
            description: 'Please try again',
          });
          this.isLoadingTestDetails.set(false);
        },
      });
  }

  protected startTest(config: TestConfig): void {
    const test = this.selectedTest();
    if (!test) return;
    this.startPending.set(true);
    this.exams
      .startAttempt(test.id, {
        time_multiplier: config.timeMultiplier,
        scope: config.scope,
        selected_module_id: config.selectedModuleId ?? null,
      })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (attempt) => {
          void this.enterExam(attempt.id, 'toast');
        },
        error: (err) => {
          this.startPending.set(false);
          this.toasts.toast({
            variant: 'destructive',
            title: 'Failed to start test',
            description: apiErrorMessage(err, 'Something went wrong'),
          });
        },
      });
  }

  // ── Access code → Bluebook gate ──────────────────────────────────────────

  protected onCodeInput(event: Event): void {
    this.codeInput.set((event.target as HTMLInputElement).value);
    this.codeError.set('');
  }

  /**
   * A code is either a sitting's or a test's own.
   *
   * Sittings are asked first, because only they have something to show before the exam: which
   * school, how many seats are left, and the name that goes on the results sheet. A code that
   * is not a sitting's — every code printed before sittings existed — falls through to the
   * path below, which is the old one unchanged, so those codes behave exactly as they always
   * have. The cost is one 404 on the way past, which is cheaper than widening the test payload.
   */
  protected submitCode(): void {
    const code = this.codeInput().trim();
    if (!code) return;
    this.codeError.set('');
    this.codeLoading.set(true);
    this.sittings
      .resolve(code)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (preview) => {
          this.codeLoading.set(false);
          this.codeDialogOpen.set(false);
          this.codeInput.set('');
          this.sittingCode.set(code);
          this.sittingPreview.set(preview);
          this.joinError.set('');
          this.sittingJoinOpen.set(true);
        },
        error: (err: unknown) => {
          // openSessionByCode answers 404 for an unknown, draft or closed code alike, so a 404
          // is the whole of "not a sitting code" and falls through to the older path. A 500, a
          // timeout or a dead network is not a verdict about the code, and treating it as one
          // sent the pupil down the legacy path to be told their code was invalid.
          if (err instanceof HttpErrorResponse && err.status === 404) {
            this.startLegacyCode(code);
            return;
          }
          this.codeLoading.set(false);
          this.codeError.set(apiErrorMessage(err, 'Could not check that code. Please try again.'));
        },
      });
  }

  /** The pre-sittings path: resolve the code to a test and open the Bluebook gate. */
  private startLegacyCode(code: string): void {
    this.tests
      .getTestByCode(code)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (test) => {
          this.codedTest.set(test);
          this.codeDialogOpen.set(false);
          this.codeInput.set('');
          this.isBluebookGateOpen.set(true);
          this.codeLoading.set(false);
        },
        error: (err) => {
          this.codeError.set(apiErrorMessage(err, 'Invalid or expired code'));
          this.codeLoading.set(false);
        },
      });
  }

  /**
   * Claims the seat, then hands over to the same gate every coded exam goes through.
   *
   * The seat is claimed here and not at the start of the attempt, so a pupil who joins and then
   * walks away still holds their place on the roster and is marked absent when the sitting
   * closes — which is the number the school's sheet has to show.
   */
  protected joinSitting(displayName: string): void {
    const code = this.sittingCode();
    if (!code) return;
    this.joinError.set('');
    this.joinPending.set(true);
    this.sittings
      .join(code, displayName)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (joined) => {
          this.sittingPreview.set(joined);
          this.tests
            .getTestByCode(code)
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe({
              next: (test) => {
                this.joinPending.set(false);
                this.sittingJoinOpen.set(false);
                this.codedTest.set(test);
                this.isBluebookGateOpen.set(true);
              },
              error: (err) => {
                this.joinPending.set(false);
                this.joinError.set(apiErrorMessage(err, 'Invalid or expired code'));
              },
            });
        },
        error: (err) => {
          this.joinPending.set(false);
          this.joinError.set(apiErrorMessage(err, 'Could not take a seat in this sitting'));
        },
      });
  }

  protected closeGate(): void {
    this.isBluebookGateOpen.set(false);
    this.codedTest.set(null);
    this.startCodedError.set(null);
    this.lastAttemptId.set(null);
  }

  /** The "Open the exam" button: a full page load, which is the one thing a stale tab cannot fail. */
  protected openExamDirectly(): void {
    const id = this.lastAttemptId();
    if (id === null) return;
    this.recovery.openDirectly(this.router.serializeUrl(this.router.createUrlTree(['/exam', id])));
  }

  /**
   * The server has created the attempt; this is the part that puts the pupil in front of it.
   *
   * It was `void this.router.navigate(['/exam', id])` in both callers, which discards a promise
   * that rejects whenever the lazy chunk cannot load - and then the gate is already closed, so
   * the pupil is left on a bare dashboard with nothing said. The router now recovers a stale
   * tab on its own (app.config.ts), but not every navigation failure is a stale chunk, and a
   * guard that quietly redirects resolves `true` rather than rejecting. So: await it, and treat
   * "we are not actually at that URL" as the failure it is.
   */
  private async enterExam(attemptId: number, onFailure: 'gate' | 'toast'): Promise<void> {
    this.lastAttemptId.set(attemptId);
    // serializeUrl rather than a template string, so the comparison below is exact.
    const url = this.router.serializeUrl(this.router.createUrlTree(['/exam', attemptId]));
    let landed = false;
    try {
      landed = (await this.router.navigateByUrl(url)) && this.router.url === url;
    } catch {
      landed = false;
    }

    this.startPending.set(false);
    this.startCodedPending.set(false);
    if (landed) {
      this.isConfigOpen.set(false);
      this.isBluebookGateOpen.set(false);
      this.codedTest.set(null);
      this.startCodedError.set(null);
      return;
    }
    // The document is being replaced. Leave the spinner up rather than flashing an error for
    // the half second before the page goes away.
    if (this.recovery.recovering()) return;

    const message =
      'We could not open it in this tab. Press "Open the exam" to load it fresh - your exam is ' +
      'saved and nothing has been lost.';
    if (onFailure === 'gate') {
      this.startCodedError.set(message);
    } else {
      this.isConfigOpen.set(false);
      this.toasts.toast({
        variant: 'destructive',
        title: 'The exam did not open',
        description: message,
      });
    }
    // Either way the attempt exists now, so refresh so "Continue Where You Left Off" shows it.
    this.loadAttempts();
  }

  /**
   * A coded exam always runs full-length at standard timing — no config dialog, matching a
   * real Bluebook session.
   */
  protected confirmBluebookStart(): void {
    const test = this.codedTest();
    if (!test) return;
    this.startCodedPending.set(true);
    this.startCodedError.set(null);
    this.exams
      .startAttempt(test.id, { time_multiplier: 1, scope: 'full' })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (attempt) => {
          void this.enterExam(attempt.id, 'gate');
        },
        error: (err) => {
          this.startCodedPending.set(false);
          // Into the gate, not a toast: the gate is still open and covers the toast viewport.
          // Before this, a refused start froze on "Ready to Begin" saying nothing at all.
          this.startCodedError.set(apiErrorMessage(err, 'Something went wrong'));
        },
      });
  }

  // ── Deleting an attempt ──────────────────────────────────────────────────

  protected promptDelete(event: Event, attemptId: number): void {
    event.stopPropagation();
    this.attemptToDelete.set(attemptId);
    this.isDeleteConfirmOpen.set(true);
  }

  protected confirmDelete(): void {
    const attemptId = this.attemptToDelete();
    if (!attemptId) return;
    this.deletePending.set(true);
    this.exams
      .deleteAttempt(attemptId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.deletePending.set(false);
          this.loadAttempts();
          this.loadAnalytics();
          this.toasts.toast({
            title: 'Attempt deleted',
            description: 'The test attempt has been removed.',
          });
          this.isDeleteConfirmOpen.set(false);
          this.attemptToDelete.set(null);
        },
        error: (err) => {
          this.deletePending.set(false);
          this.toasts.toast({
            variant: 'destructive',
            title: 'Failed to delete attempt',
            description: apiErrorMessage(err, 'Something went wrong'),
          });
        },
      });
  }

  // ── Drills ───────────────────────────────────────────────────────────────

  protected drillDomain(domain: string): void {
    this.launchDrill({ domains: [domain], question_count: 10 });
  }

  protected drillSkill(skill: string): void {
    this.launchDrill({ skill_tags: [skill], question_count: 10 });
  }

  private launchDrill(config: {
    domains?: string[];
    skill_tags?: string[];
    question_count: number;
  }): void {
    this.drills
      .createDrill(config)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (session) => {
          sessionStorage.setItem('drill_session', JSON.stringify(session));
          void this.router.navigate(['/drill']);
        },
        error: () =>
          this.toasts.toast({
            variant: 'destructive',
            title: 'Failed to start drill',
            description: 'Please try again.',
          }),
      });
  }

  protected drillAllWeakAreas(): void {
    this.drills
      .getWeakAreasDrill(15)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (session) => {
          sessionStorage.setItem('drill_session', JSON.stringify(session));
          void this.router.navigate(['/drill']);
        },
        error: () => this.toasts.toast({ variant: 'destructive', title: 'Failed to start drill' }),
      });
  }

  // ── Loading ──────────────────────────────────────────────────────────────

  private loadTests(): void {
    this.tests
      .getAllTests()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({ next: (tests) => this.allTests.set(tests), error: () => {} });
  }

  private loadAttempts(): void {
    this.isLoadingAttempts.set(true);
    this.exams
      .getAttempts(100)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (response) => {
          this.attempts.set(response.items);
          this.attemptsLoadedAt = Date.now();
          this.isLoadingAttempts.set(false);
        },
        error: () => this.isLoadingAttempts.set(false),
      });
  }

  private loadAnalytics(): void {
    this.analyticsService
      .getMyAnalytics()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({ next: (analytics) => this.analytics.set(analytics), error: () => {} });
  }

  private loadDomainPerformance(): void {
    this.analyticsService
      .getDomainPerformance()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({ next: (rows) => this.domainPerformance.set(rows), error: () => {} });
  }

  private loadDrillHistory(): void {
    this.drills
      .getDrillHistory(50)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({ next: (history) => this.drillHistory.set(history), error: () => {} });
  }

  /**
   * The deadline, spelled the way the rest of the dashboard spells dates.
   *
   * Computed rather than piped because the card reads it once and the template has no date pipe
   * in scope on that branch.
   */
  protected offerDeadline(): string {
    const deal = this.offer();
    if (!deal?.expires_at) return '';
    return new Date(deal.expires_at).toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
  }

  /** "5 h 20 min", read at render: the card is a nudge, not a countdown. */
  protected trialHoursLeft(): string {
    const end = this.trialEnd();
    if (!end) return '';
    const mins = Math.max(0, Math.floor((end.getTime() - Date.now()) / 60_000));
    const h = Math.floor(mins / 60);
    return h > 0 ? h + ' h ' + (mins % 60) + ' min' : (mins % 60) + ' min';
  }

  /** 9900 as "9 900", the way the email prints it. */
  protected offerPrice(): string {
    return (this.offer()?.price_uzs ?? 0).toLocaleString('en-US').replace(/,/g, '\u00a0');
  }

  protected copyOffer(): void {
    const code = this.offer()?.code;
    if (!code) return;
    void navigator.clipboard.writeText(code);
    this.toasts.toast({ title: 'Copied', description: 'Your discount code is on the clipboard.' });
  }

  /**
   * Errors are swallowed and a spent code is dropped. "No offer" is a null, not an error: one is
   * minted for testers always and for everyone else only while the post-trial rule is On, and
   * one already made is still returned after the rule goes Off. A pupil who has already used
   * their discount should not be shown a card offering it again.
   */
  private loadOffer(): void {
    this.payments
      .getMyOffer()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (deal) => this.offer.set(deal && !deal.used_at ? deal : null),
        error: () => {},
      });
  }

  /**
   * Errors are swallowed: almost nobody is a centre pupil, and the card is extra. A linked
   * account with nothing recorded yet draws nothing either.
   */
  private loadCentre(): void {
    this.crm
      .me()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (a) => this.centre.set(a.linked && (a.entries_total > 0 || a.balance_uzs !== 0) ? a : null),
        error: () => {},
      });
  }

  /** Errors are swallowed: a pupil who is not a tester has nothing to be told about this. */
  private loadPreviewMine(): void {
    this.api
      .get<PreviewMine>('/preview/mine')
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({ next: (res) => this.previewMine.set(res), error: () => {} });
  }
}

function readTargetScore(): number {
  const saved = localStorage.getItem('targetScore');
  return saved ? parseInt(saved, 10) : 1500;
}

function greetingFor(hour: number): string {
  if (hour < 12) return 'Good Morning';
  if (hour < 17) return 'Good Afternoon';
  return 'Good Evening';
}

function sortByDate(attempts: TestAttempt[]): TestAttempt[] {
  return [...attempts].sort(
    (a, b) => new Date(a.started_at).getTime() - new Date(b.started_at).getTime(),
  );
}

/**
 * A practice run has no scaled total, so accuracy is estimated from the raw scores against
 * the question count its scope implies, and only falls back to the 400–1600 scale when there
 * are no raw scores at all.
 */
function practiceAccuracy(attempt: TestAttempt): number {
  const withRaw = attempt as AttemptWithRaw;
  const totalRaw = (withRaw.reading_writing_raw_score || 0) + (withRaw.math_raw_score || 0);
  const estimatedTotal = (attempt.scope || 'section') === 'module' ? 27 : 54;

  if (totalRaw > 0) return Math.min(100, Math.round((totalRaw / estimatedTotal) * 100));

  const totalScore = attempt.total_score || 0;
  if (totalScore > 0) return Math.round(((totalScore - 400) / 1200) * 100);

  return 0;
}

function historyScoreClasses(score: number | null | undefined): string {
  const base = 'text-2xl font-bold font-mono';
  if (score && score >= 1400) return `${base} text-green-600`;
  if (score && score >= 1200) return `${base} text-blue-600`;
  return `${base} text-foreground`;
}

function insightRow(domain: string, accuracy: number, count: number, correct: number): InsightRow {
  const section = DOMAIN_LABELS[domain]?.section ?? '?';
  const border =
    accuracy < 50
      ? 'border-l-red-400'
      : accuracy < 70
        ? 'border-l-amber-400'
        : 'border-l-emerald-400';
  return {
    domain,
    label: DOMAIN_LABELS[domain]?.label ?? titleCase(domain),
    section,
    accuracy,
    count,
    correct,
    barColor: accuracyColor(accuracy),
    pctClasses: `text-2xl font-black tabular-nums ${accuracyTextClasses(accuracy)}`,
    cardClasses: `rounded-xl border border-l-4 ${border} bg-card p-4 flex gap-4 items-center shadow-sm`,
    sectionClasses:
      section === 'Math'
        ? 'text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-blue-100 text-blue-700'
        : 'text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-violet-100 text-violet-700',
  };
}

function sectionSummary(rows: InsightRow[]): SectionSummary {
  const count = rows.reduce((sum, row) => sum + row.count, 0);
  const correct = rows.reduce((sum, row) => sum + row.correct, 0);
  const avg = count > 0 ? Math.round((correct / count) * 100) : 0;
  return {
    avg,
    correct,
    count,
    pctClasses: `text-3xl font-bold ${accuracyTextClasses(avg)}`,
    barClasses: accuracyBarClasses(avg),
  };
}

function drillBadgeClasses(accuracy: number): string {
  if (accuracy >= 70) return 'bg-emerald-100 text-emerald-700';
  if (accuracy >= 50) return 'bg-amber-100 text-amber-700';
  return 'bg-red-100 text-red-600';
}

function drillBarClasses(accuracy: number): string {
  if (accuracy >= 70) return 'h-full rounded-full bg-emerald-500';
  if (accuracy >= 50) return 'h-full rounded-full bg-amber-500';
  return 'h-full rounded-full bg-red-500';
}

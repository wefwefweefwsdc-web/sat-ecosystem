import { TelegramCenter } from './telegram-center';
import { Component, computed, inject, input, signal } from '@angular/core';
import { Router } from '@angular/router';
import {
  Activity,
  AlertTriangle,
  Award,
  BarChart3,
  BookOpen,
  CheckCircle2,
  Loader2,
  Mail,
  SendHorizonal,
  TrendingUp,
  Trophy,
  Users,
  type IconNode,
} from 'lucide';
import {
  AreaChart,
  Badge,
  Button,
  CARD,
  type ChartSeries,
  Icon,
  Input,
  LineChart,
  Progress,
  ScoreDistribution,
  TABS,
  Textarea,
  ToastService,
} from '@ui';
import {
  AdminService,
  type AdminDashboardData,
  type ScoreDistributionData,
  type TestAnalyticsData,
  type TrendsData,
  type UserAnalyticsData,
} from '@core/admin';
import { ApiClient } from '@core/api/api-client';
import { cn } from '../../lib/utils';

/**
 * Port of frontend/src/pages/admin/DashboardPage.tsx — `/admin`.
 *
 * Five independent React Query calls become five independent subscriptions, each with its own
 * loading flag, so the page paints section by section exactly as it did before: the stat row
 * fills in from `/analytics/admin/dashboard` while the three charts are still fetching.
 */

/** date-fns `format(d, 'MMM d')`. */
function shortDate(value: string): string {
  return new Date(value).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

/** date-fns `format(d, 'MMM d, h:mm a')`. */
function dateTime(value: string): string {
  return new Date(value).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
}

type StatColor = 'blue' | 'green' | 'amber' | 'purple' | 'red';

const COLOR_MAP: Record<StatColor, { icon: string; bar: string }> = {
  blue: { icon: 'bg-blue-500/10 text-blue-600', bar: 'bg-blue-500' },
  green: { icon: 'bg-emerald-500/10 text-emerald-600', bar: 'bg-emerald-500' },
  amber: { icon: 'bg-amber-500/10 text-amber-600', bar: 'bg-amber-500' },
  purple: { icon: 'bg-purple-500/10 text-purple-600', bar: 'bg-purple-500' },
  red: { icon: 'bg-red-500/10 text-red-600', bar: 'bg-red-500' },
};

export interface StatTrend {
  value: number;
  label: string;
}

/** React's <StatCard>: a coloured hairline on top, the number, and a tinted icon tile. */
@Component({
  selector: 'app-admin-stat-card',
  imports: [Icon, ...CARD],
  host: { class: 'block' },
  template: `
    <div appCard class="overflow-hidden">
      <div [class]="barClass()"></div>
      <div appCardContent class="pb-5 pt-4">
        <div class="flex items-start justify-between gap-3">
          <div class="min-w-0 space-y-0.5">
            <p class="text-xs font-medium uppercase tracking-wider text-muted-foreground">
              {{ title() }}
            </p>
            <p class="text-3xl font-bold tabular-nums tracking-tight">{{ value() }}</p>
            @if (subtitle()) {
              <p class="text-xs text-muted-foreground">{{ subtitle() }}</p>
            }
            @if (trend(); as t) {
              <div [class]="trendClass()">
                <svg [appIcon]="TrendingUp" [class]="trendIconClass()"></svg>
                {{ trendSign() }}{{ t.value }}% {{ t.label }}
              </div>
            }
          </div>
          <div [class]="iconTileClass()">
            <svg [appIcon]="icon()" class="h-5 w-5"></svg>
          </div>
        </div>
      </div>
    </div>
  `,
})
export class AdminStatCard {
  readonly title = input.required<string>();
  readonly value = input.required<string | number>();
  readonly subtitle = input<string | undefined>(undefined);
  readonly icon = input.required<IconNode>();
  readonly trend = input<StatTrend | undefined>(undefined);
  readonly color = input<StatColor>('blue');

  protected readonly TrendingUp = TrendingUp;

  private readonly palette = computed(() => COLOR_MAP[this.color()]);
  protected readonly barClass = computed(() => cn('h-1', this.palette().bar));
  protected readonly iconTileClass = computed(() =>
    cn('w-11 h-11 rounded-xl flex items-center justify-center shrink-0', this.palette().icon),
  );
  protected readonly trendClass = computed(() => {
    const v = this.trend()?.value ?? 0;
    return cn(
      'flex items-center gap-1 text-xs font-semibold mt-1',
      v > 0 ? 'text-emerald-600' : v < 0 ? 'text-red-500' : 'text-muted-foreground',
    );
  });
  protected readonly trendIconClass = computed(() =>
    cn('w-3 h-3', (this.trend()?.value ?? 0) < 0 && 'rotate-180'),
  );
  protected readonly trendSign = computed(() => ((this.trend()?.value ?? 0) > 0 ? '+' : ''));
}

@Component({
  selector: 'app-admin-dashboard-page',
  imports: [TelegramCenter,
    AdminStatCard,
    AreaChart,
    Badge,
    Button,
    Icon,
    Input,
    LineChart,
    Progress,
    ScoreDistribution,
    Textarea,
    ...CARD,
    ...TABS,
  ],
  host: { class: 'block' },
  template: `
    <div class="space-y-6 pb-8">
      <!-- Header -->
      <div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p class="text-xs font-medium uppercase tracking-wider text-muted-foreground">
            {{ today }}
          </p>
          <h1 class="mt-0.5 text-2xl font-bold tracking-tight">Platform Overview</h1>
        </div>
        <span
          appBadge
          variant="outline"
          class="gap-1.5 self-start border-emerald-200 bg-emerald-50 text-emerald-600 dark:bg-emerald-900/20 sm:self-auto"
        >
          <span class="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500"></span>
          Live Data
        </span>
      </div>

      <!-- Top Stats Row -->
      <div class="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
        <app-admin-stat-card
          title="Total Users"
          [value]="dashboard()?.users?.total ?? '--'"
          [subtitle]="usersSubtitle()"
          [icon]="Users"
          [trend]="usersTrend()"
          color="blue"
        />
        <app-admin-stat-card
          title="Total Tests"
          [value]="dashboard()?.tests?.total ?? '--'"
          [subtitle]="testsSubtitle()"
          [icon]="BookOpen"
          color="purple"
        />
        <app-admin-stat-card
          title="Tests Completed"
          [value]="dashboard()?.attempts?.completed ?? '--'"
          [subtitle]="completedSubtitle()"
          [icon]="CheckCircle2"
          color="green"
        />
        <app-admin-stat-card
          title="Average Score"
          [value]="dashboard()?.scores?.average ?? '--'"
          [subtitle]="averageSubtitle()"
          [icon]="Trophy"
          color="amber"
        />
      </div>

      <!-- Charts Row -->
      <div class="grid gap-6 lg:grid-cols-2">
        <div appCard>
          <div appCardHeader>
            <h2 appCardTitle class="flex items-center gap-2">
              <svg [appIcon]="TrendingUp" class="h-5 w-5 text-blue-600"></svg>
              User Growth
            </h2>
            <p appCardDescription>Cumulative user registrations over time</p>
          </div>
          <div appCardContent>
            @if (loadingUserAnalytics()) {
              <div class="flex h-[300px] items-center justify-center">
                <span class="text-muted-foreground">Loading chart...</span>
              </div>
            } @else {
              <app-area-chart
                [series]="growthSeries()"
                [categories]="growthCategories()"
                [height]="300"
                [colors]="growthColors"
              />
            }
          </div>
        </div>

        <div appCard>
          <div appCardHeader>
            <h2 appCardTitle class="flex items-center gap-2">
              <svg [appIcon]="BarChart3" class="h-5 w-5 text-amber-600"></svg>
              Score Distribution
            </h2>
            <p appCardDescription>{{ scoreCount() }} total scores analyzed</p>
          </div>
          <div appCardContent>
            @if (loadingScoreDistribution()) {
              <div class="flex h-[300px] items-center justify-center">
                <span class="text-muted-foreground">Loading chart...</span>
              </div>
            } @else if (hasDistribution()) {
              <app-score-distribution [distribution]="distributionMap()" [height]="300" />
            } @else {
              <div class="flex h-[300px] items-center justify-center text-muted-foreground">
                No score data available
              </div>
            }
          </div>
        </div>
      </div>

      <!-- Activity & Tests Chart -->
      <div appCard>
        <div appCardHeader>
          <h2 appCardTitle class="flex items-center gap-2">
            <svg [appIcon]="Activity" class="h-5 w-5 text-emerald-600"></svg>
            Daily Activity
          </h2>
          <p appCardDescription>Active users, tests completed, and new signups per day</p>
        </div>
        <div appCardContent>
          @if (loadingTrends()) {
            <div class="flex h-[300px] items-center justify-center">
              <span class="text-muted-foreground">Loading chart...</span>
            </div>
          } @else {
            <app-line-chart
              [series]="trendSeries()"
              [categories]="trendCategories()"
              [height]="300"
              [colors]="trendColors"
            />
          }
        </div>
      </div>

      <!-- Tabs for detailed views -->
      <app-tabs [(value)]="tab" class="space-y-4">
        <div appTabsList>
          <button appTabsTrigger value="activity">Recent Activity</button>
          <button appTabsTrigger value="performers">Top Performers</button>
          <button appTabsTrigger value="tests">Popular Tests</button>
          <button appTabsTrigger value="difficult">Difficult Questions</button>
          <button appTabsTrigger value="broadcast" class="gap-1">
            <svg [appIcon]="Mail" class="h-3 w-3"></svg>
            Email Broadcast
          </button>
        </div>

        <!-- Recent Activity -->
        <app-tabs-content value="activity">
          <div appCard>
            <div appCardHeader>
              <h2 appCardTitle>Recent Test Completions</h2>
              <p appCardDescription>Latest tests completed by students</p>
            </div>
            <div appCardContent>
              @if (loadingDashboard()) {
                <div class="py-8 text-center text-muted-foreground">Loading...</div>
              } @else if (recentActivity().length) {
                <div class="-mx-6 divide-y">
                  @for (activity of recentActivity(); track $index) {
                    <div class="flex items-center gap-4 px-6 py-3 transition-colors hover:bg-muted/40">
                      <div
                        class="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary/10"
                      >
                        <span class="text-sm font-bold text-primary">
                          {{ initial(activity.user_name) }}
                        </span>
                      </div>
                      <div class="min-w-0 flex-1">
                        <p class="truncate text-sm font-medium">{{ activity.user_name }}</p>
                        <p class="truncate text-xs text-muted-foreground">
                          {{ activity.test_title }}
                        </p>
                      </div>
                      <div class="shrink-0 text-right">
                        <p [class]="activityScoreClass(activity.score)">
                          {{ activity.score ?? '—' }}
                        </p>
                        <p class="text-[11px] text-muted-foreground">
                          {{ activity.completed_at ? dateTime(activity.completed_at) : '' }}
                        </p>
                      </div>
                    </div>
                  }
                </div>
              } @else {
                <div class="py-8 text-center text-muted-foreground">No recent activity</div>
              }
            </div>
          </div>
        </app-tabs-content>

        <!-- Top Performers -->
        <app-tabs-content value="performers">
          <div appCard>
            <div appCardHeader>
              <h2 appCardTitle class="flex items-center gap-2">
                <svg [appIcon]="Award" class="h-5 w-5 text-amber-500"></svg>
                Top Performers (Last 30 Days)
              </h2>
              <p appCardDescription>Students with highest scores</p>
            </div>
            <div appCardContent>
              @if (loadingDashboard()) {
                <div class="py-8 text-center text-muted-foreground">Loading...</div>
              } @else if (topPerformers().length) {
                <div class="space-y-3">
                  @for (performer of topPerformers(); track performer.user_id; let i = $index) {
                    <div class="flex items-center gap-4 rounded-lg bg-muted/30 p-4">
                      <div [class]="rankClass(i)">{{ i + 1 }}</div>
                      <div class="flex-1">
                        <p class="font-medium">{{ performer.user_name }}</p>
                      </div>
                      <div class="text-right">
                        <p class="text-2xl font-bold text-emerald-600">
                          {{ performer.best_score }}
                        </p>
                        <p class="text-xs text-muted-foreground">Best Score</p>
                      </div>
                    </div>
                  }
                </div>
              } @else {
                <div class="py-8 text-center text-muted-foreground">No data available</div>
              }
            </div>
          </div>
        </app-tabs-content>

        <!-- Popular Tests -->
        <app-tabs-content value="tests">
          <div appCard>
            <div appCardHeader>
              <h2 appCardTitle>Most Popular Tests</h2>
              <p appCardDescription>Tests with the most attempts</p>
            </div>
            <div appCardContent>
              @if (loadingTestAnalytics()) {
                <div class="py-8 text-center text-muted-foreground">Loading...</div>
              } @else if (popularTests().length) {
                <div class="space-y-4">
                  @for (test of popularTests(); track test.test_id) {
                    <div class="flex items-center justify-between rounded-lg bg-muted/30 p-4">
                      <div class="flex items-center gap-4">
                        <div
                          class="flex h-10 w-10 items-center justify-center rounded-lg bg-primary/10"
                        >
                          <svg [appIcon]="BookOpen" class="h-5 w-5 text-primary"></svg>
                        </div>
                        <div>
                          <p class="font-medium">{{ test.title }}</p>
                          <span appBadge variant="secondary" class="mt-1 text-xs">
                            {{ humanize(test.test_type) }}
                          </span>
                        </div>
                      </div>
                      <div class="text-right">
                        <p class="text-2xl font-bold">{{ test.attempt_count }}</p>
                        <p class="text-xs text-muted-foreground">attempts</p>
                      </div>
                    </div>
                  }
                </div>
              } @else {
                <div class="py-8 text-center text-muted-foreground">No test data available</div>
              }
            </div>
          </div>
        </app-tabs-content>

        <!-- Difficult Questions -->
        <app-tabs-content value="difficult">
          <div appCard>
            <div appCardHeader>
              <h2 appCardTitle class="flex items-center gap-2">
                <svg [appIcon]="AlertTriangle" class="h-5 w-5 text-amber-500"></svg>
                Most Difficult Questions
              </h2>
              <p appCardDescription>Questions with lowest accuracy rates</p>
            </div>
            <div appCardContent>
              @if (loadingTestAnalytics()) {
                <div class="py-8 text-center text-muted-foreground">Loading...</div>
              } @else if (difficultQuestions().length) {
                <div class="space-y-3">
                  @for (q of difficultQuestions(); track q.question_id) {
                    <div [class]="difficultRowClass(q.test_id)" (click)="openQuestion(q)">
                      <div class="flex items-center gap-4">
                        <div
                          class="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-red-500/10"
                        >
                          <span class="text-sm font-bold text-red-600">Q{{ q.question_number }}</span>
                        </div>
                        <div>
                          <p class="font-medium">Question #{{ q.question_number }}</p>
                          @if (q.test_title) {
                            <p class="max-w-[200px] truncate text-xs font-medium text-primary">
                              {{ q.test_title }}
                            </p>
                          }
                          @if (q.domain) {
                            <p class="text-xs capitalize text-muted-foreground">
                              {{ humanizeAll(q.domain) }}{{ moduleSuffix(q.module) }}
                            </p>
                          }
                        </div>
                      </div>
                      <div class="text-right">
                        <div class="flex items-center gap-2">
                          <app-progress [value]="q.accuracy" class="h-2 w-24" />
                          <span [class]="accuracyClass(q.accuracy)">{{ q.accuracy }}%</span>
                        </div>
                        <p class="mt-1 text-xs text-muted-foreground">
                          {{ q.times_answered }} attempts
                        </p>
                      </div>
                    </div>
                  }
                </div>
              } @else {
                <div class="py-8 text-center text-muted-foreground">
                  Not enough data yet (questions need at least 5 attempts)
                </div>
              }
            </div>
          </div>
        </app-tabs-content>

        <!-- Email Broadcast -->
        <app-tabs-content value="broadcast">
          <app-telegram-center />
          <div appCard>
            <div appCardHeader>
              <h2 appCardTitle class="flex items-center gap-2">
                <svg [appIcon]="Mail" class="h-5 w-5 text-brand-600"></svg>
                Email Broadcast
              </h2>
              <p appCardDescription>
                Send an announcement email to all active users on the platform.
              </p>
            </div>
            <div appCardContent class="max-w-2xl space-y-4">
              <div class="space-y-2">
                <label class="text-sm font-medium">Subject</label>
                <input
                  appInput
                  placeholder="e.g. Important update about your SAT prep"
                  [value]="broadcastSubject()"
                  (input)="broadcastSubject.set($any($event.target).value)"
                />
              </div>
              <div class="space-y-2">
                <label class="text-sm font-medium">Message Body</label>
                <textarea
                  appTextarea
                  [placeholder]="bodyPlaceholder"
                  rows="8"
                  [value]="broadcastBody()"
                  (input)="broadcastBody.set($any($event.target).value)"
                ></textarea>
              </div>
              <button
                appButton
                class="gap-2"
                [disabled]="broadcasting() || !broadcastSubject().trim() || !broadcastBody().trim()"
                (click)="sendBroadcast()"
              >
                @if (broadcasting()) {
                  <svg [appIcon]="Loader2" class="h-4 w-4 animate-spin"></svg>
                } @else {
                  <svg [appIcon]="SendHorizonal" class="h-4 w-4"></svg>
                }
                Send to All Users
              </button>
            </div>
          </div>
        </app-tabs-content>
      </app-tabs>
    </div>
  `,
})
export class AdminDashboardPage {
  private readonly admin = inject(AdminService);
  private readonly api = inject(ApiClient);
  private readonly router = inject(Router);
  private readonly toast = inject(ToastService);

  protected readonly Activity = Activity;
  protected readonly AlertTriangle = AlertTriangle;
  protected readonly Award = Award;
  protected readonly BarChart3 = BarChart3;
  protected readonly BookOpen = BookOpen;
  protected readonly CheckCircle2 = CheckCircle2;
  protected readonly Loader2 = Loader2;
  protected readonly Mail = Mail;
  protected readonly SendHorizonal = SendHorizonal;
  protected readonly TrendingUp = TrendingUp;
  protected readonly Trophy = Trophy;
  protected readonly Users = Users;

  /** The ellipsis is typed, not written inline, so the template stays a plain template literal. */
  protected readonly bodyPlaceholder = 'Write your message here…';
  protected readonly today = new Date().toLocaleDateString('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  });
  protected readonly growthColors = ['#3b82f6'];
  protected readonly trendColors = ['#8b5cf6', '#10b981', '#3b82f6'];

  protected readonly tab = signal('activity');
  protected readonly broadcastSubject = signal('');
  protected readonly broadcastBody = signal('');
  protected readonly broadcasting = signal(false);

  protected readonly dashboard = signal<AdminDashboardData | null>(null);
  protected readonly userAnalytics = signal<UserAnalyticsData | null>(null);
  protected readonly trends = signal<TrendsData | null>(null);
  protected readonly scoreDistribution = signal<ScoreDistributionData | null>(null);
  protected readonly testAnalytics = signal<TestAnalyticsData | null>(null);

  protected readonly loadingDashboard = signal(true);
  protected readonly loadingUserAnalytics = signal(true);
  protected readonly loadingTrends = signal(true);
  protected readonly loadingScoreDistribution = signal(true);
  protected readonly loadingTestAnalytics = signal(true);

  protected readonly recentActivity = computed(() => this.dashboard()?.recent_activity ?? []);
  protected readonly topPerformers = computed(() => this.dashboard()?.top_performers ?? []);
  protected readonly popularTests = computed(() => this.testAnalytics()?.popular_tests ?? []);
  protected readonly difficultQuestions = computed(
    () => this.testAnalytics()?.difficult_questions ?? [],
  );
  protected readonly scoreCount = computed(() => this.scoreDistribution()?.stats.count ?? 0);
  protected readonly distributionMap = computed(
    () => this.scoreDistribution()?.distribution ?? {},
  );
  protected readonly hasDistribution = computed(() => !!this.scoreDistribution()?.distribution);

  protected readonly usersSubtitle = computed(() => `${this.dashboard()?.users.active ?? 0} active`);
  protected readonly testsSubtitle = computed(
    () => `${this.dashboard()?.tests.published ?? 0} published`,
  );
  protected readonly completedSubtitle = computed(
    () => `${this.dashboard()?.attempts.this_week ?? 0} this week`,
  );
  protected readonly averageSubtitle = computed(
    () => `${this.dashboard()?.attempts.completion_rate ?? 0}% completion rate`,
  );

  /** New users this week as a percentage of the base they grew from — undefined when zero. */
  protected readonly usersTrend = computed<StatTrend | undefined>(() => {
    const users = this.dashboard()?.users;
    if (!users?.new_this_week) return undefined;
    const base = Math.max(users.total - users.new_this_week, 1);
    return { value: Math.round((users.new_this_week / base) * 100), label: 'this week' };
  });

  private readonly growth = computed(() => this.userAnalytics()?.cumulative_growth ?? []);
  protected readonly growthSeries = computed<ChartSeries[]>(() => [
    { name: 'Total Users', data: this.growth().map((d) => d.total) },
  ]);
  protected readonly growthCategories = computed(() =>
    this.growth().map((d) => shortDate(d.date)),
  );

  private readonly daily = computed(() => this.trends()?.daily ?? []);
  protected readonly trendSeries = computed<ChartSeries[]>(() => [
    { name: 'Active Users', data: this.daily().map((d) => d.active_users ?? 0) },
    { name: 'Tests Completed', data: this.daily().map((d) => d.tests_completed) },
    { name: 'New Users', data: this.daily().map((d) => d.new_users) },
  ]);
  protected readonly trendCategories = computed(() => this.daily().map((d) => shortDate(d.date)));

  constructor() {
    this.admin.getDashboard().subscribe({
      next: (data) => {
        this.dashboard.set(data);
        this.loadingDashboard.set(false);
      },
      error: () => this.loadingDashboard.set(false),
    });
    this.admin.getUserAnalytics(30).subscribe({
      next: (data) => {
        this.userAnalytics.set(data);
        this.loadingUserAnalytics.set(false);
      },
      error: () => this.loadingUserAnalytics.set(false),
    });
    this.admin.getTrends(30).subscribe({
      next: (data) => {
        this.trends.set(data);
        this.loadingTrends.set(false);
      },
      error: () => this.loadingTrends.set(false),
    });
    this.admin.getScoreDistribution().subscribe({
      next: (data) => {
        this.scoreDistribution.set(data);
        this.loadingScoreDistribution.set(false);
      },
      error: () => this.loadingScoreDistribution.set(false),
    });
    this.admin.getTestAnalytics().subscribe({
      next: (data) => {
        this.testAnalytics.set(data);
        this.loadingTestAnalytics.set(false);
      },
      error: () => this.loadingTestAnalytics.set(false),
    });
  }

  protected dateTime(value: string): string {
    return dateTime(value);
  }

  protected initial(name: string | null): string {
    return name?.charAt(0)?.toUpperCase() || '?';
  }

  protected humanize(value: string): string {
    return value.replace('_', ' ');
  }

  protected humanizeAll(value: string): string {
    return value.replace(/_/g, ' ');
  }

  protected moduleSuffix(module: string | null): string {
    return module ? ` · ${module.replace(/_/g, ' ')}` : '';
  }

  protected activityScoreClass(score: number | null): string {
    return cn(
      'text-base font-bold tabular-nums',
      score && score >= 1400
        ? 'text-emerald-600'
        : score && score >= 1200
          ? 'text-blue-600'
          : 'text-foreground',
    );
  }

  protected rankClass(index: number): string {
    return cn(
      'w-8 h-8 rounded-full flex items-center justify-center font-bold text-sm',
      index === 0
        ? 'bg-amber-500 text-white'
        : index === 1
          ? 'bg-slate-400 text-white'
          : index === 2
            ? 'bg-amber-700 text-white'
            : 'bg-muted text-muted-foreground',
    );
  }

  protected difficultRowClass(testId: number | null): string {
    return cn(
      'flex items-center justify-between p-4 rounded-lg bg-muted/30 transition-colors',
      testId && 'cursor-pointer hover:bg-muted/60',
    );
  }

  protected accuracyClass(accuracy: number): string {
    return cn(
      'font-bold',
      accuracy < 40 ? 'text-red-600' : accuracy < 60 ? 'text-amber-600' : 'text-emerald-600',
    );
  }

  protected openQuestion(q: { test_id: number | null; question_id: number }): void {
    if (!q.test_id) return;
    void this.router.navigate(['/admin/tests', q.test_id], {
      queryParams: { questionId: q.question_id },
    });
  }

  /** Sends to every active user; the button is the only thing that triggers it. */
  protected sendBroadcast(): void {
    this.broadcasting.set(true);
    this.api
      .post<{ message: string }>('/users/broadcast', {
        subject: this.broadcastSubject(),
        body: this.broadcastBody(),
      })
      .subscribe({
        next: (data) => {
          this.broadcasting.set(false);
          this.toast.toast({ title: 'Broadcast sent!', description: data.message });
          this.broadcastSubject.set('');
          this.broadcastBody.set('');
        },
        error: () => {
          this.broadcasting.set(false);
          this.toast.toast({
            variant: 'destructive',
            title: 'Broadcast failed',
            description: 'Check SMTP settings in .env file.',
          });
        },
      });
  }
}

import { Component, computed, input, output } from '@angular/core';
import type { ChartConfiguration, ChartType, TooltipItem } from 'chart.js';
import { CreditCard, Gift, PiggyBank, Trophy, Wallet } from 'lucide';
import { Badge, CARD, Icon, Progress, TABLE } from '@ui';
import { TIER_LABELS, type SubscriptionTier } from '@core/payments/payment.service';
import { formatTashkent } from '@lib/tashkent-time';
import {
  PromoChart,
  abbreviate,
  formatMonthLabel,
  gradient,
  grid,
  ticks,
  token,
  tooltipStyle,
} from './promo-chart.component';
import { formatTiyin, formatUzs, typeBadge } from './promo-codes.service';
import type { PromoCodeStats, PromoRedemption, PromoTopCode } from './promo-codes.types';

/**
 * Revenue is this one amber on both money charts, and what the codes gave away is violet beside
 * it. Checked as a pair for colour-blind separation on both themes; a lighter amber was not.
 */
const CHARGED = '#d97706';
const GIVEN = '#8b5cf6';

function count(n: number): string {
  return n.toLocaleString('en-US');
}

/**
 * The Analytics tab of `/admin/promo-codes`: what the codes earned, what they gave away, which
 * of them did the work, and whether the pupils who used one ever paid again.
 *
 * The monthly charts, the two retention funnels and the roster are the old page's Statistics
 * tab, carried over. The leaderboard, "Money saved" and the Payme share are new, and read
 * `top_codes`, `money.discount_tiyin` and `payme` from the same GET /promo-codes/stats.
 *
 * The shell owns the request; this only draws what it is given, so a code saved on the first
 * tab can refresh these numbers without the tab knowing why.
 */
@Component({
  selector: 'app-promo-codes-analytics',
  imports: [Badge, Icon, Progress, PromoChart, ...CARD, ...TABLE],
  host: { class: 'block space-y-6' },
  template: `
    @if (loading() && !stats()) {
      <div class="flex h-64 items-center justify-center text-muted-foreground">Loading…</div>
    } @else if (stats(); as s) {
      <!-- What the codes were worth -->
      <div class="grid grid-cols-1 gap-4 md:grid-cols-3">
        <div appCard>
          <div appCardHeader class="flex flex-row items-center justify-between pb-2">
            <h3 appCardTitle class="text-sm font-medium text-muted-foreground">
              Revenue with a code
            </h3>
            <div
              class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-orange-100 dark:bg-orange-900/30"
            >
              <svg [appIcon]="Wallet" class="h-5 w-5 text-orange-600 dark:text-orange-400"></svg>
            </div>
          </div>
          <div appCardContent>
            <p class="break-all text-xl font-bold leading-tight">{{ revenue() }}</p>
            <p class="mt-1 text-xs text-muted-foreground">{{ revenueNote() }}</p>
          </div>
        </div>

        <div appCard>
          <div appCardHeader class="flex flex-row items-center justify-between pb-2">
            <h3 appCardTitle class="text-sm font-medium text-muted-foreground">Money saved</h3>
            <div
              class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-purple-100 dark:bg-purple-900/30"
            >
              <svg [appIcon]="PiggyBank" class="h-5 w-5 text-purple-600 dark:text-purple-400"></svg>
            </div>
          </div>
          <div appCardContent>
            <p class="break-all text-xl font-bold leading-tight">{{ saved() }}</p>
            <p class="mt-1 text-xs text-muted-foreground">{{ savedNote() }}</p>
          </div>
        </div>

        <div appCard>
          <div appCardHeader class="flex flex-row items-center justify-between pb-2">
            <h3 appCardTitle class="text-sm font-medium text-muted-foreground">Payme share</h3>
            <div
              class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-blue-100 dark:bg-blue-900/30"
            >
              <svg [appIcon]="CreditCard" class="h-5 w-5 text-blue-600 dark:text-blue-400"></svg>
            </div>
          </div>
          <div appCardContent class="space-y-2">
            <p class="text-3xl font-bold">{{ paymeShare() }}</p>
            <app-progress [value]="s.payme.share_percent" />
            <p class="text-xs text-muted-foreground">{{ paymeNote() }}</p>
          </div>
        </div>
      </div>

      <div appCard>
        <div appCardHeader>
          <h3 appCardTitle>Codes created and redeemed, by month</h3>
          <p class="text-sm text-muted-foreground">
            The last twelve months, in Tashkent time. A code is usually created and spent in
            different months, so the two lines are not meant to meet.
          </p>
        </div>
        <div appCardContent>
          <app-promo-chart [height]="280" [config]="monthlyConfig()" />
        </div>
      </div>

      <div appCard>
        <div appCardHeader>
          <h3 appCardTitle>Money taken on orders that carried a code</h3>
          <p class="text-sm text-muted-foreground">
            What was actually charged after the discount — not what the order would have cost.
          </p>
        </div>
        <div appCardContent>
          <app-promo-chart [height]="260" [config]="revenueConfig()" />
        </div>
      </div>

      <!-- The leaderboard -->
      <div appCard>
        <div appCardHeader>
          <h3 appCardTitle class="flex items-center gap-2">
            <svg [appIcon]="Trophy" class="h-4 w-4 text-amber-500"></svg>
            Top codes
          </h3>
          <p class="text-sm text-muted-foreground">
            The codes spent most, then those behind the most paid orders. A use that a cancelled
            payment gave back is not counted.
          </p>
        </div>
        <div appCardContent class="space-y-4">
          @if (s.top_codes.length === 0) {
            <p class="py-10 text-center text-sm text-muted-foreground">
              No code has been spent yet.
            </p>
          } @else {
            @if (moneyRows().length > 0) {
              <div>
                <p class="mb-1 text-sm font-medium">Revenue per code</p>
                <p class="mb-2 text-xs text-muted-foreground">
                  Each bar is what its orders listed at: the part the pupils were charged, and the
                  part the code took off. A free-week code has no order, so no bar.
                </p>
                <app-promo-chart [height]="topChartHeight()" [config]="topCodesConfig()" />
              </div>
            }

            <div appTableWrapper class="rounded-xl border">
              <table appTable>
                <thead appTableHeader class="bg-muted/50">
                  <tr appTableRow>
                    <th appTableHead class="w-10 px-4">#</th>
                    <th appTableHead class="px-4">Code</th>
                    <th appTableHead class="px-4">Value</th>
                    <th appTableHead class="px-4 text-right">Uses</th>
                    <th appTableHead class="px-4 text-right">Paid orders</th>
                    <th appTableHead class="px-4 text-right">Revenue</th>
                    <th appTableHead class="px-4 text-right">Discount given</th>
                  </tr>
                </thead>
                <tbody appTableBody>
                  @for (row of topRows(); track row.code.id) {
                    <tr appTableRow>
                      <td appTableCell class="px-4 tabular-nums text-muted-foreground">
                        {{ row.rank }}
                      </td>
                      <td appTableCell class="px-4">
                        <button
                          type="button"
                          class="font-mono font-bold tracking-widest underline-offset-4 hover:text-primary hover:underline"
                          title="Open details"
                          (click)="details.emit(row.code.id)"
                        >
                          {{ row.code.code }}
                        </button>
                      </td>
                      <td appTableCell class="px-4">
                        <span appBadge variant="outline" [class]="row.badge.class">
                          {{ row.badge.label }}
                        </span>
                      </td>
                      <td appTableCell class="px-4 text-right tabular-nums">{{ row.uses }}</td>
                      <td appTableCell class="px-4 text-right tabular-nums">
                        {{ row.paidOrders }}
                      </td>
                      <td appTableCell class="whitespace-nowrap px-4 text-right tabular-nums">
                        {{ row.revenue }}
                      </td>
                      <td
                        appTableCell
                        class="whitespace-nowrap px-4 text-right tabular-nums text-muted-foreground"
                      >
                        {{ row.discount }}
                      </td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
          }
        </div>
      </div>

      <div class="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div appCard>
          <div appCardHeader>
            <h3 appCardTitle>Did they come back?</h3>
            <p class="text-sm text-muted-foreground">
              Counted per pupil, against their most recent discounted order.
            </p>
          </div>
          <div appCardContent class="space-y-3">
            <app-promo-chart [height]="220" [config]="retentionConfig()" />
            <p class="text-xs text-muted-foreground">
              “Renewed after it ended” is the strict answer: a second payment that lands while the
              discounted days are still running is a top-up, not a renewal.
              {{ gapSentence() }}
            </p>
          </div>
        </div>

        <div appCard>
          <div appCardHeader>
            <h3 appCardTitle class="flex items-center gap-2">
              <svg [appIcon]="Gift" class="h-4 w-4"></svg>
              The free week
            </h3>
            <p class="text-sm text-muted-foreground">
              The codes a mock sitting mints, one per sitting. A trial code an admin made is in the
              codes list and the leaderboard instead.
            </p>
          </div>
          <div appCardContent class="space-y-3">
            <p class="text-xs text-muted-foreground">
              {{ s.trial.minted }} codes minted · {{ s.trial.activated }} activated ·
              {{ s.trial.expired_unused }} expired unused
            </p>
            <app-promo-chart [height]="220" [config]="trialConfig()" />
            <p class="text-xs text-muted-foreground">
              Counted per student, not per code — a pupil who sits two mocks is given two codes.
              {{ s.trial.still_running }} free weeks are still running, so those students have not
              had the chance to renew yet.
            </p>
          </div>
        </div>
      </div>

      <div appCard>
        <div appCardHeader>
          <h3 appCardTitle>Who used a code</h3>
          <p class="text-sm text-muted-foreground">
            @if (s.redemption_total > s.redemptions.length) {
              Showing the {{ s.redemptions.length }} most recent of {{ s.redemption_total }}.
            } @else {
              Every redemption, newest first.
            }
            One row per code, under whoever spent it last — a code's details list every spend.
            Pupils' own post-trial offers are here too.
          </p>
        </div>
        <div appCardContent>
          @if (s.redemptions.length === 0) {
            <p class="py-10 text-center text-sm text-muted-foreground">
              Nobody has spent a code yet.
            </p>
          } @else {
            <div appTableWrapper class="rounded-xl border">
              <table appTable>
                <thead appTableHeader class="bg-muted/50">
                  <tr appTableRow>
                    <th appTableHead class="px-4">Code</th>
                    <th appTableHead class="px-4">Student</th>
                    <th appTableHead class="px-4">Used</th>
                    <th appTableHead class="px-4">Paid</th>
                    <th appTableHead class="px-4">For</th>
                    <th appTableHead class="px-4">Came back</th>
                  </tr>
                </thead>
                <tbody appTableBody>
                  @for (r of s.redemptions; track r.promo_code_id) {
                    <tr appTableRow>
                      <td appTableCell class="px-4 py-3">
                        <span class="font-mono font-bold tracking-widest">{{ r.code }}</span>
                        <span class="ml-2 text-xs text-primary">{{ discountLabel(r) }}</span>
                      </td>
                      <td appTableCell class="px-4 py-3">
                        <p class="font-medium">{{ r.full_name || '—' }}</p>
                        <p class="text-xs text-muted-foreground">{{ r.email }}</p>
                      </td>
                      <td appTableCell class="whitespace-nowrap px-4 py-3 text-muted-foreground">
                        {{ day(r.used_at) }}
                      </td>
                      <td appTableCell class="whitespace-nowrap px-4 py-3">
                        @if (r.amount_tiyin === null) {
                          <span class="text-muted-foreground">no paid order</span>
                        } @else {
                          <span class="font-medium">{{ money(r.amount_tiyin) }}</span>
                        }
                      </td>
                      <td appTableCell class="px-4 py-3 text-muted-foreground">
                        {{ boughtLabel(r) }}
                      </td>
                      <td appTableCell class="px-4 py-3">
                        <span [class]="returnClass(r)">{{ returnLabel(r) }}</span>
                      </td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
          }
        </div>
      </div>
    } @else {
      <div class="flex h-64 items-center justify-center text-destructive">
        Could not load the statistics.
      </div>
    }
  `,
})
export class PromoCodesAnalyticsComponent {
  /** GET /promo-codes/stats, as the shell last loaded it. Null until it has, or if it failed. */
  readonly stats = input<PromoCodeStats | null>(null);
  /** True while the shell's request is in flight; with no stats yet, the tab says so. */
  readonly loading = input(false);
  /** A leaderboard code was clicked: the shell opens its details dialog. */
  readonly details = output<number>();

  protected readonly CreditCard = CreditCard;
  protected readonly Gift = Gift;
  protected readonly PiggyBank = PiggyBank;
  protected readonly Trophy = Trophy;
  protected readonly Wallet = Wallet;

  protected readonly revenue = computed(() => formatTiyin(this.stats()?.money.revenue_tiyin ?? 0));
  protected readonly saved = computed(() => formatTiyin(this.stats()?.money.discount_tiyin ?? 0));

  protected readonly revenueNote = computed(() => {
    const orders = this.stats()?.money.paid_orders ?? 0;
    return orders === 1
      ? 'Charged on 1 paid order, after the discount'
      : 'Charged on ' + count(orders) + ' paid orders, after the discount';
  });

  /** An average says more than the total once the orders number in the dozens. */
  protected readonly savedNote = computed(() => {
    const money = this.stats()?.money;
    if (!money || money.paid_orders === 0) return 'What pupils did not pay on their orders';
    return (
      'What pupils did not pay · ' +
      formatTiyin(money.discount_tiyin / money.paid_orders) +
      ' per order on average'
    );
  });

  protected readonly paymeShare = computed(
    () =>
      (this.stats()?.payme.share_percent ?? 0).toLocaleString('en-US', {
        maximumFractionDigits: 1,
      }) + '%',
  );

  protected readonly paymeNote = computed(() => {
    const p = this.stats()?.payme;
    if (!p) return '';
    return count(p.promo_orders) + ' of ' + count(p.paid_orders) + ' paid orders carried a code';
  });

  protected readonly gapSentence = computed(() => {
    const gap = this.stats()?.retention.avg_gap_days;
    if (gap === null || gap === undefined) return '';
    return `Those who returned did so ${gap} days after their discounted period ended, on average.`;
  });

  /** The leaderboard's cells, spelled once here rather than per change detection. */
  protected readonly topRows = computed(() =>
    (this.stats()?.top_codes ?? []).map((code, i) => ({
      code,
      rank: i + 1,
      badge: typeBadge(code),
      uses: count(code.uses),
      paidOrders: count(code.paid_orders),
      revenue: code.paid_orders > 0 ? formatTiyin(code.revenue_tiyin) : '—',
      discount: code.paid_orders > 0 ? formatTiyin(code.discount_tiyin) : '—',
    })),
  );

  /**
   * The leaderboard rows that have money behind them, richest first. The server ranks by uses,
   * but a bar chart read in an order its bars do not follow looks broken; and a free-week code
   * or one nobody has paid with yet would only be an empty row.
   */
  protected readonly moneyRows = computed<PromoTopCode[]>(() =>
    (this.stats()?.top_codes ?? [])
      .filter((t) => t.revenue_tiyin + t.discount_tiyin > 0)
      .sort((a, b) => b.revenue_tiyin + b.discount_tiyin - (a.revenue_tiyin + a.discount_tiyin)),
  );

  protected readonly topChartHeight = computed(() =>
    Math.max(160, this.moneyRows().length * 34 + 70),
  );

  /** Two lines: codes created in a month against codes spent in it. */
  protected readonly monthlyConfig = computed<ChartConfiguration>(() => {
    const rows = this.stats()?.monthly ?? [];
    return {
      type: 'line',
      data: {
        labels: rows.map((d) => formatMonthLabel(d.month)),
        datasets: [
          {
            label: 'Created',
            data: rows.map((d) => d.created),
            borderColor: '#3b82f6',
            borderWidth: 2,
            cubicInterpolationMode: 'monotone',
            pointRadius: 3,
            pointBackgroundColor: '#3b82f6',
            pointHoverRadius: 5,
            fill: 'origin',
            backgroundColor: gradient('#3b82f6'),
          },
          {
            label: 'Redeemed',
            data: rows.map((d) => d.used),
            borderColor: '#10b981',
            borderWidth: 2,
            cubicInterpolationMode: 'monotone',
            pointRadius: 3,
            pointBackgroundColor: '#10b981',
            pointHoverRadius: 5,
            fill: 'origin',
            backgroundColor: gradient('#10b981'),
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        layout: { padding: { top: 10, right: 16, left: 0, bottom: 0 } },
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { display: true, position: 'bottom', labels: { boxWidth: 12, ...ticks(12) } },
          tooltip: tooltipStyle(true),
        },
        scales: {
          x: { grid: grid(), ticks: ticks(12) },
          y: { beginAtZero: true, grid: grid(), ticks: { ...ticks(12), precision: 0 } },
        },
      },
    };
  });

  protected readonly revenueConfig = computed<ChartConfiguration>(() => {
    const rows = this.stats()?.monthly ?? [];
    return {
      type: 'bar',
      data: {
        labels: rows.map((d) => formatMonthLabel(d.month)),
        datasets: [
          {
            label: 'UZS',
            data: rows.map((d) => Math.floor(d.revenue_tiyin / 100)),
            backgroundColor: CHARGED,
            borderRadius: { topLeft: 6, topRight: 6, bottomRight: 0, bottomLeft: 0 },
            borderSkipped: false,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        layout: { padding: { top: 10, right: 16, left: 0, bottom: 0 } },
        plugins: {
          legend: { display: false },
          tooltip: {
            ...tooltipStyle(false),
            callbacks: {
              label: (item: TooltipItem<ChartType>) => formatUzs(Number(item.parsed.y)),
            },
          },
        },
        scales: {
          x: { grid: grid(), ticks: ticks(12) },
          y: {
            beginAtZero: true,
            grid: grid(),
            ticks: { ...ticks(12), callback: (value) => abbreviate(Number(value)) },
          },
        },
      },
    };
  });

  /**
   * Stacked sideways: a bar is what the code's paid orders listed at, split into what was
   * charged and what the code took off, so "revenue per code" and "money saved per code" are
   * read off one bar. The 2px card-coloured edge on the first segment keeps the two apart, and
   * `borderSkipped` is left at its default so the bars stay square where they meet the axis.
   */
  protected readonly topCodesConfig = computed<ChartConfiguration>(() => {
    const rows = this.moneyRows();
    const surface = token('--card', '#ffffff');
    return {
      type: 'bar',
      data: {
        labels: rows.map((t) => t.code),
        datasets: [
          {
            label: 'Charged',
            data: rows.map((t) => Math.floor(t.revenue_tiyin / 100)),
            backgroundColor: CHARGED,
            borderColor: surface,
            borderWidth: { top: 0, right: 2, bottom: 0, left: 0 },
            borderRadius: 4,
            stack: 'money',
          },
          {
            label: 'Discount given',
            data: rows.map((t) => Math.floor(t.discount_tiyin / 100)),
            backgroundColor: GIVEN,
            borderRadius: 4,
            stack: 'money',
          },
        ],
      },
      options: {
        indexAxis: 'y',
        responsive: true,
        maintainAspectRatio: false,
        layout: { padding: { top: 10, right: 30, left: 10, bottom: 0 } },
        // `axis: 'y'`: on a horizontal chart "the same index" means the same row, not column.
        interaction: { mode: 'index', axis: 'y', intersect: false },
        plugins: {
          legend: { display: true, position: 'bottom', labels: { boxWidth: 12, ...ticks(12) } },
          tooltip: {
            ...tooltipStyle(true),
            callbacks: {
              label: (item: TooltipItem<ChartType>) =>
                (item.dataset.label ?? '') + ': ' + formatUzs(Number(item.parsed.x)),
            },
          },
        },
        scales: {
          x: {
            stacked: true,
            beginAtZero: true,
            grid: grid(),
            ticks: { ...ticks(12), callback: (value) => abbreviate(Number(value)) },
          },
          y: {
            stacked: true,
            grid: { display: false },
            ticks: { ...ticks(12), font: { size: 12, family: 'ui-monospace, monospace' } },
          },
        },
      },
    };
  });

  /** A funnel, drawn sideways because the labels are sentences rather than months. */
  protected readonly retentionConfig = computed<ChartConfiguration>(() => {
    const r = this.stats()?.retention;
    return {
      type: 'bar',
      data: {
        labels: ['Redeemed a code', 'Paid again at all', 'Renewed after it ended', 'Paying today'],
        datasets: [
          {
            label: 'Students',
            data: [
              r?.redeemed_users ?? 0,
              r?.paid_again ?? 0,
              r?.paid_again_after_expiry ?? 0,
              r?.still_paying ?? 0,
            ],
            backgroundColor: ['#94a3b8', '#8b5cf6', '#10b981', '#3b82f6'],
            borderRadius: { topLeft: 0, topRight: 6, bottomRight: 6, bottomLeft: 0 },
            borderSkipped: false,
          },
        ],
      },
      options: {
        indexAxis: 'y',
        responsive: true,
        maintainAspectRatio: false,
        layout: { padding: { top: 10, right: 30, left: 10, bottom: 0 } },
        plugins: {
          legend: { display: false },
          tooltip: {
            ...tooltipStyle(false),
            callbacks: {
              label: (item: TooltipItem<ChartType>) => `${item.formattedValue} students`,
            },
          },
        },
        scales: {
          x: { beginAtZero: true, grid: grid(), ticks: { ...ticks(12), precision: 0 } },
          y: { grid: { display: false }, ticks: ticks(12) },
        },
      },
    };
  });

  /**
   * Pupils only, never codes. A trial code is minted per mock sitting and nothing stops a pupil
   * activating a second one from a later sitting, so `activated` (codes) runs ahead of
   * `activated_users` (pupils) while `paid_after` is a pupil count — putting them in one chart
   * would read as a worse conversion rate than the truth. The code stock is printed above the
   * chart instead, where the unit is stated in words.
   */
  protected readonly trialConfig = computed<ChartConfiguration>(() => {
    const t = this.stats()?.trial;
    return {
      type: 'bar',
      data: {
        labels: [
          'Activated a free week',
          'Paid afterwards',
          'Renewed after it ended',
          'Still running',
        ],
        datasets: [
          {
            label: 'Students',
            data: [
              t?.activated_users ?? 0,
              t?.paid_after ?? 0,
              t?.paid_after_it_ended ?? 0,
              t?.still_running ?? 0,
            ],
            backgroundColor: ['#8b5cf6', '#f59e0b', '#10b981', '#3b82f6'],
            borderRadius: { topLeft: 0, topRight: 6, bottomRight: 6, bottomLeft: 0 },
            borderSkipped: false,
          },
        ],
      },
      options: {
        indexAxis: 'y',
        responsive: true,
        maintainAspectRatio: false,
        layout: { padding: { top: 10, right: 30, left: 10, bottom: 0 } },
        plugins: {
          legend: { display: false },
          tooltip: {
            ...tooltipStyle(false),
            callbacks: {
              label: (item: TooltipItem<ChartType>) => `${item.formattedValue} students`,
            },
          },
        },
        scales: {
          x: { beginAtZero: true, grid: grid(), ticks: { ...ticks(12), precision: 0 } },
          y: { grid: { display: false }, ticks: ticks(11) },
        },
      },
    };
  });

  protected money(tiyin: number): string {
    return formatTiyin(tiyin);
  }

  /** The day only: the roster answers "when", and the hour would only widen the column. */
  protected day(iso: string | null): string {
    return formatTashkent(iso, { time: false });
  }

  /**
   * What the code took off. A fixed code stores 0%, so it is named by what its order was
   * actually discounted instead — and says nothing when there is no paid order to ask.
   */
  protected discountLabel(r: PromoRedemption): string {
    if (r.discount_percent > 0) return '−' + r.discount_percent + '%';
    if (r.discount_tiyin) return '−' + formatTiyin(r.discount_tiyin);
    return '';
  }

  /** "30 days · Pro" — what the discounted order actually bought. */
  protected boughtLabel(r: PromoRedemption): string {
    if (r.days === null) return '—';
    // TIER_LABELS rather than a local map: the pupil was sold "Standard"/"Pro", and an admin
    // reading this table should see the same word the checkout used.
    const plan = r.plan ? TIER_LABELS[r.plan as SubscriptionTier] : null;
    return plan ? `${r.days} days · ${plan}` : `${r.days} days`;
  }

  protected returnLabel(r: PromoRedemption): string {
    if (r.renewed_after_expiry) return 'Renewed';
    if (r.paid_again) return 'Topped up early';
    return 'Not yet';
  }

  protected returnClass(r: PromoRedemption): string {
    const base = 'rounded-full px-2 py-0.5 text-xs';
    if (r.renewed_after_expiry) {
      return `${base} bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400`;
    }
    if (r.paid_again) {
      return `${base} bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400`;
    }
    return `${base} bg-muted text-muted-foreground`;
  }
}

import {
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  inject,
  input,
  model,
  output,
  signal,
  viewChild,
  type OnInit,
} from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { forkJoin, type Subscription } from 'rxjs';
import {
  ArrowDownRight,
  ArrowUpRight,
  ChevronDown,
  CircleAlert,
  Download,
  FileImage,
  FileText,
  Info,
  LoaderCircle,
  Minimize2,
  Minus,
  Presentation,
  RefreshCw,
  Table2,
  type IconNode,
} from 'lucide';
import { Icon, ToastService } from '@ui';
import { apiErrorMessage } from '@core/api/api-error';
import { countUp } from '@lib/count-up';
import { TASHKENT_OFFSET, formatTashkent, todayTashkentDate } from '@lib/tashkent-time';
import { cn } from '@lib/utils';
import { InvestorChartComponent, type InvestorChartDataset } from './investor-chart.component';
import { exportInvestorReport } from './investor-export';
import { InvestorService } from './investor.service';
import {
  DEFAULT_INVESTOR_PERIOD,
  INVESTOR_PERIODS,
  INVESTOR_PERIOD_LABELS,
  INVESTOR_PERIOD_SHORT,
  type InvestorCohortsResponse,
  type InvestorDashboardResponse,
  type InvestorGranularity,
  type InvestorMethodSplit,
  type InvestorPeriod,
  type InvestorScoreBin,
} from './investor.types';

/**
 * The investor dashboard, behind both of its doors: `/admin/investor`, where an admin reads it
 * with their own session, and `/investor`, where an investor reads it with a share link's token
 * and nothing else.
 *
 * Overview and cohorts are fetched together and land together, so the page never shows one
 * period's KPIs above another period's heatmap. A period change keeps the old figures on screen,
 * dimmed, until the new ones arrive; then the counters count and the charts move to their new
 * values. Only the very first load shows a skeleton.
 *
 * "Investor report" photographs `#report`, so everything an investor should see - the header and
 * its window, the KPIs, the charts, the cohorts, the definitions and the footer - lives inside it,
 * and every control carries `data-export-hide`. Pitch mode puts the host alone on the screen for
 * a projector.
 */

const INK = '#0B1F33';
const NAVY = '#00356B';
/** Navy's lighter step: the score bins where students went backwards. */
const NAVY_LIGHT = '#7390AE';
const BLUE = '#2563EB';
const AMBER = '#F59E0B';
/** A real minus sign, U+2212: a hyphen is shorter than a plus and reads as a dash beside one. */
const MINUS = '−';

/** Long enough for the count-up (600 ms) and the charts (450 ms) to land before a photograph. */
const SETTLE_MS = 650;

/**
 * The share from which a heatmap cell's text turns white. Halfway is the obvious cut, but navy at
 * half strength over white is a mid-tone: white text on it is 2.9:1 while ink is 5.7:1. The two
 * cross at 63%, so the text there and above is white, and no cell falls below 4:1.
 */
const HEAT_WHITE_FROM = 63;

// Copied rather than imported: pages never import from one another (the traffic page's day label,
// the promo chart's month label, manual sales' so'm formatting).
const WHOLE = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const ONE_DECIMAL = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });
const COMPACT = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
// The API's days and months are calendar dates, so they are read and written in UTC: the browser's
// own zone must not move "2026-10-01" to the 30th.
const DAY = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const MONTH = new Intl.DateTimeFormat('en-US', { month: 'short', timeZone: 'UTC' });

function whole(n: number): string {
  return WHOLE.format(n);
}

function oneDecimal(n: number): string {
  return ONE_DECIMAL.format(n);
}

/** 12,400,000 -> "12.4M"; the unit is set beside it in smaller type. */
function compact(n: number): string {
  return COMPACT.format(n);
}

function compactSom(n: number): string {
  return COMPACT.format(n) + ' UZS';
}

/** The exact amount, for a `title` and the tables. */
function exactSom(n: number | null): string {
  return n === null ? '—' : WHOLE.format(n) + ' UZS';
}

/** "+4.2", "−3", "0" - rounded before the sign is chosen, so -0.04 never shows as "−0". */
function signed(n: number): string {
  const rounded = Math.round(n * 10) / 10;
  if (rounded > 0) return '+' + ONE_DECIMAL.format(rounded);
  if (rounded < 0) return MINUS + ONE_DECIMAL.format(-rounded);
  return '0';
}

function plural(n: number, word: string): string {
  return n === 1 ? word : word + 's';
}

/** `2026-10-02` -> "Oct 2". */
function dayLabel(ymd: string): string {
  const ms = Date.parse(ymd.slice(0, 10) + 'T00:00:00Z');
  return Number.isNaN(ms) ? ymd : DAY.format(ms);
}

/** `2026-10` (or a date in that month) -> "Oct '26". */
function monthLabel(ym: string): string {
  const ms = Date.parse(ym.slice(0, 7) + '-01T00:00:00Z');
  return Number.isNaN(ms) ? ym : MONTH.format(ms) + " '" + ym.slice(2, 4);
}

function bucketLabel(date: string, granularity: InvestorGranularity): string {
  return granularity === 'month' ? monthLabel(date) : dayLabel(date);
}

/** A Tashkent calendar date as "1 Nov 2025"; noon keeps it on its own day in any formatter. */
function dateText(ymd: string): string {
  return formatTashkent(ymd + 'T12:00:00' + TASHKENT_OFFSET, { time: false });
}

/** `by_method`, in the fixed categorical order: a method keeps its colour in every period. */
const METHODS: readonly { key: keyof InvestorMethodSplit; label: string; color: string }[] = [
  { key: 'payme', label: 'Payme', color: '#2563EB' },
  { key: 'cash', label: 'Cash', color: '#F59E0B' },
  { key: 'card', label: 'Card', color: '#0D9488' },
  { key: 'bank', label: 'Bank transfer', color: '#8B5CF6' },
  { key: 'other', label: 'Other', color: '#DB2777' },
];

const GRANULARITY_TEXT: Record<InvestorGranularity, string> = {
  day: 'Daily',
  week: 'Weekly, from Monday',
  month: 'Monthly',
};

const BUCKET_NOUN: Record<InvestorGranularity, string> = {
  day: 'day',
  week: 'week',
  month: 'month',
};
const BUCKET_HEADING: Record<InvestorGranularity, string> = {
  day: 'Day',
  week: 'Week of',
  month: 'Month',
};

const MONTH_OFFSETS = Array.from({ length: 12 }, (_, k) => k);

/** The words behind every figure, in the contract's terms and plain English. */
const DEFINITIONS: readonly { term: string; text: string }[] = [
  {
    term: 'Students',
    text:
      'Student accounts as of today, whatever the period. Staff, test accounts and school seats ' +
      'nobody has signed into yet are left out; deactivated accounts stay in.',
  },
  {
    term: 'School seats issued, not yet used',
    text: 'Accounts generated for schools that nobody has signed into yet. They are not counted as students.',
  },
  {
    term: 'Subscribers and paying share',
    text:
      'Students with paid access live today: through Payme, or a recorded sale whose term has not ' +
      'ended. The free week and access an admin granted without a recorded sale never count. ' +
      'Paying share is subscribers divided by students.',
  },
  {
    term: 'MRR and ARR',
    text:
      'Every live paid access at its price, spread evenly over the months it covers. ARR is MRR ' +
      'times 12. The change compares with the same moment a month earlier; the chart rebuilds ' +
      'earlier months from payment records.',
  },
  {
    term: 'Gross revenue',
    text: 'Money received in the period from every source, counted when it was paid (cash basis).',
  },
  {
    term: 'Revenue per paying user',
    text: "A month's revenue divided by the people who paid that month, not by every student.",
  },
  {
    term: 'Active students, DAU and stickiness',
    text:
      'A student is active on a day they sign in, visit the site, finish a test, or complete a ' +
      'drill, lesson, homework or vocabulary quiz. DAU is the average number active per day and the ' +
      '30-day figure counts distinct students; both always cover the last 30 days, whatever the ' +
      'period. Stickiness is DAU divided by the 30-day figure.',
  },
  {
    term: 'Average score uplift',
    text:
      'Students with two or more full-length tests whose latest test falls in the period: latest ' +
      "score minus first. The median is the middle student's gain.",
  },
  {
    term: 'Funnel',
    text:
      'Starts from the students who registered in the period; each later step counts how many of ' +
      'them have ever taken a full mock or proctored test, started the free week, or paid at least ' +
      'once by any route. Visitor-days count one per browser per day, bots excluded, so they are ' +
      'not unique people.',
  },
  {
    term: 'Cohort retention',
    text:
      "The share of a signup month's students who were active in each later month. M0 is the " +
      'signup month itself; blank cells are months that have not happened yet.',
  },
  {
    term: 'Average full-exam time',
    text:
      'Minutes spent in the modules of a finished full-length test, averaged over the period: the ' +
      'closest honest measure of how long a session lasts.',
  },
  {
    term: 'Practice sessions',
    text: 'Drills, book lessons, homework and vocabulary quizzes completed in the period.',
  },
];

const CONTROL =
  'inline-flex h-9 items-center gap-2 whitespace-nowrap rounded-lg border border-[#E3E8F0] bg-white px-3 ' +
  'text-sm font-medium text-[#0B1F33] shadow-sm transition-colors hover:bg-[#F6F8FB] ' +
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#00356B] focus-visible:ring-offset-2 ' +
  'disabled:pointer-events-none disabled:opacity-50 motion-reduce:transition-none';
const MENU_ITEM =
  'flex w-full items-start gap-3 rounded-lg px-3 py-2 text-left text-sm hover:bg-[#F6F8FB] ' +
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#00356B]';
const BADGE = 'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium';
const TH = 'px-3 py-2 text-left text-xs font-medium uppercase tracking-wider text-[#64748B]';
const TH_NUM = 'px-3 py-2 text-right text-xs font-medium uppercase tracking-wider text-[#64748B]';
const TD_HEAD = 'whitespace-nowrap px-3 py-2 text-left font-medium text-[#0B1F33]';
const TD_NUM = 'whitespace-nowrap px-3 py-2 text-right text-[#334155]';
const TD_TOTAL = 'whitespace-nowrap px-3 py-2 text-right font-medium text-[#0B1F33]';

let nextCardId = 0;
let nextMenuId = 0;

interface FunnelRow {
  stage: string;
  count: number;
  /** Share of the period's registrants; null for visitor-days, which are not a subset of them. */
  pct: number | null;
  /** Whether the chart's label carries the share: every step after registration. */
  labelled: boolean;
}

/**
 * One chart's frame: title, a one-line subtitle, the "Show table" toggle and the empty state. The
 * dashboard projects the chart, or the table that stands in for it, into the body.
 */
@Component({
  selector: 'app-investor-chart-card',
  imports: [Icon],
  host: { class: 'block min-w-0' },
  template: `
    <section [attr.aria-labelledby]="headingId" [class]="cardClass()">
      <div class="flex items-start justify-between gap-3">
        <div class="min-w-0">
          <h2 [id]="headingId" [class]="headingClass()">{{ heading() }}</h2>
          <p [class]="subtitleClass()">{{ subtitle() }}</p>
        </div>
        @if (toggleable() && !empty()) {
          <button
            type="button"
            data-export-hide
            [attr.aria-pressed]="showTable()"
            [class]="toggleClass()"
            (click)="showTable.set(!showTable())"
          >
            <svg [appIcon]="Table2" class="h-3.5 w-3.5"></svg>
            Show table
          </button>
        }
      </div>
      <div class="mt-4 flex min-w-0 flex-1 flex-col">
        @if (empty()) {
          <div
            class="flex min-h-[12rem] flex-1 items-center justify-center rounded-lg border border-dashed border-[#E3E8F0] px-4 text-center text-sm text-[#64748B]"
          >
            {{ emptyText() }}
          </div>
        }
        <ng-content />
      </div>
    </section>
  `,
})
export class InvestorChartCardComponent {
  readonly heading = input.required<string>();
  readonly subtitle = input.required<string>();
  readonly empty = input(false);
  readonly emptyText = input('Nothing to show for this period yet.');
  readonly toggleable = input(true);
  readonly large = input(false);
  readonly showTable = model(false);

  protected readonly Table2 = Table2;
  protected readonly headingId = 'investor-chart-card-' + ++nextCardId;

  protected readonly cardClass = computed(() =>
    cn(
      'flex h-full flex-col rounded-xl border border-[#E3E8F0] bg-white',
      this.large() ? 'p-6 sm:p-8' : 'p-5 sm:p-6',
    ),
  );
  protected readonly headingClass = computed(() =>
    cn('font-semibold text-[#0B1F33]', this.large() ? 'text-xl' : 'text-base'),
  );
  protected readonly subtitleClass = computed(() =>
    cn('mt-1 text-[#64748B]', this.large() ? 'text-base' : 'text-sm'),
  );
  protected readonly toggleClass = computed(() =>
    cn(
      'inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border px-2.5 text-xs font-medium ' +
        'transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#00356B] ' +
        'focus-visible:ring-offset-2 motion-reduce:transition-none',
      this.showTable()
        ? 'border-[#00356B] bg-[#00356B]/5 text-[#00356B]'
        : 'border-[#E3E8F0] bg-white text-[#334155] hover:bg-[#F6F8FB]',
    ),
  );
}

@Component({
  selector: 'app-investor-dashboard',
  imports: [Icon, InvestorChartComponent, InvestorChartCardComponent],
  host: { '[class]': 'hostClass()' },
  template: `
    <p role="status" class="sr-only">{{ status() }}</p>

    @if (!stopped()) {
      <div #report [class]="reportClass()">
        <header class="flex flex-col gap-4 xl:flex-row xl:items-end xl:justify-between">
          <div class="min-w-0">
            <p class="text-xs font-medium uppercase tracking-wider text-[#64748B]">
              SAT Ecosystem · Confidential
            </p>
            <h1 [class]="titleClass()">Investor overview</h1>
            @if (windowText(); as text) {
              <p [class]="windowClass()">{{ text }}</p>
            }
          </div>

          <div
            data-export-hide
            class="flex w-full flex-wrap items-center gap-2 xl:w-auto xl:justify-end"
          >
            <div
              role="group"
              aria-label="Period"
              class="flex w-full rounded-lg border border-[#E3E8F0] bg-white p-0.5 shadow-sm sm:w-auto"
            >
              @for (p of periods; track p) {
                <button
                  type="button"
                  [class]="periodClass(p)"
                  [attr.aria-pressed]="period() === p"
                  [title]="periodLabels[p]"
                  [disabled]="exporting() !== null"
                  (click)="setPeriod(p)"
                >
                  <span aria-hidden="true">{{ periodShort[p] }}</span>
                  <span class="sr-only">{{ periodLabels[p] }}</span>
                </button>
              }
            </div>

            @if (!pitching()) {
              <div #menuRoot class="relative grow sm:grow-0">
                <button
                  #exportTrigger
                  type="button"
                  [class]="exportTriggerClass"
                  [attr.aria-expanded]="menuOpen()"
                  [attr.aria-controls]="menuOpen() ? menuId : null"
                  [attr.aria-disabled]="exporting() !== null ? 'true' : null"
                  [disabled]="!canExport()"
                  (click)="toggleMenu()"
                >
                  @if (exporting()) {
                    <svg
                      [appIcon]="LoaderCircle"
                      class="h-4 w-4 animate-spin motion-reduce:animate-none"
                    ></svg>
                    Preparing…
                  } @else {
                    <svg [appIcon]="Download" class="h-4 w-4"></svg>
                    Investor report
                    <svg [appIcon]="ChevronDown" class="h-4 w-4 text-[#64748B]"></svg>
                  }
                </button>
                @if (menuOpen()) {
                  <div
                    [id]="menuId"
                    class="absolute left-0 top-full z-20 mt-2 w-60 rounded-xl border border-[#E3E8F0] bg-white p-1 shadow-lg sm:left-auto sm:right-0"
                  >
                    <button type="button" [class]="menuItemClass" (click)="exportReport('pdf')">
                      <svg
                        [appIcon]="FileText"
                        class="mt-0.5 h-4 w-4 shrink-0 text-[#64748B]"
                      ></svg>
                      <span class="min-w-0">
                        <span class="block font-medium text-[#0B1F33]">PDF document</span>
                        <span class="block text-xs text-[#64748B]">A4 pages, ready to email</span>
                      </span>
                    </button>
                    <button type="button" [class]="menuItemClass" (click)="exportReport('png')">
                      <svg
                        [appIcon]="FileImage"
                        class="mt-0.5 h-4 w-4 shrink-0 text-[#64748B]"
                      ></svg>
                      <span class="min-w-0">
                        <span class="block font-medium text-[#0B1F33]">PNG image</span>
                        <span class="block text-xs text-[#64748B]">One long image, for slides</span>
                      </span>
                    </button>
                  </div>
                }
              </div>
            }

            <button
              type="button"
              [class]="pitchButtonClass"
              [disabled]="exporting() !== null"
              (click)="togglePitch()"
            >
              @if (pitching()) {
                <svg [appIcon]="Minimize2" class="h-4 w-4"></svg>
                Exit pitch mode
              } @else {
                <svg [appIcon]="Presentation" class="h-4 w-4"></svg>
                Pitch mode
              }
            </button>
          </div>
        </header>

        @if (error(); as message) {
          <div
            role="alert"
            class="mt-6 flex flex-col items-start gap-4 rounded-xl border border-[#E3E8F0] bg-white p-5 sm:flex-row sm:items-center sm:p-6"
          >
            <svg [appIcon]="CircleAlert" class="h-5 w-5 shrink-0 text-[#B91C1C]"></svg>
            <p class="min-w-0 flex-1 text-sm text-[#0B1F33]">{{ message }}</p>
            <button type="button" [class]="controlClass" (click)="retry()">
              <svg [appIcon]="RefreshCw" class="h-4 w-4"></svg>
              Try again
            </button>
          </div>
        } @else if (overview(); as o) {
          <div [class]="contentClass()" [attr.aria-busy]="loading() ? 'true' : null">
            <div class="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:gap-6 xl:grid-cols-4">
              <div [class]="kpiCardClass()">
                <p [class]="kpiLabelClass()">MRR</p>
                <p [class]="kpiValueClass()" [title]="exactSom(o.summary.mrr)">
                  {{ compact(mrrShown()) }}<span [class]="unitClass()">UZS</span>
                </p>
                <p
                  class="mt-1 text-sm tabular-nums text-[#334155]"
                  [title]="exactSom(o.summary.arr)"
                >
                  ARR {{ compactSom(o.summary.arr) }}
                </p>
                <div class="mt-3">
                  @if (momBadge(); as badge) {
                    <span [class]="badge.cls">
                      <svg [appIcon]="badge.icon" class="h-3.5 w-3.5"></svg>
                      {{ badge.text }}
                    </span>
                  } @else {
                    <span class="text-xs text-[#64748B]">No prior month</span>
                  }
                </div>
              </div>

              <div [class]="kpiCardClass()">
                <p [class]="kpiLabelClass()">Students</p>
                <p [class]="kpiValueClass()">{{ whole(studentsShown()) }}</p>
                <p class="mt-1 text-sm tabular-nums text-[#334155]">{{ studentsLine() }}</p>
                @if (seatsLine(); as seats) {
                  <p class="mt-2 text-xs tabular-nums text-[#64748B]">{{ seats }}</p>
                }
              </div>

              <div [class]="kpiCardClass()">
                <p [class]="kpiLabelClass()">Active students (30 days)</p>
                <p [class]="kpiValueClass()">{{ whole(mauShown()) }}</p>
                <p class="mt-1 text-sm tabular-nums text-[#334155]">{{ activeLine() }}</p>
              </div>

              <div [class]="kpiCardClass()">
                <p [class]="kpiLabelClass()">Average score uplift</p>
                <p [class]="kpiValueClass()">
                  @if (upliftShown(); as uplift) {
                    {{ uplift }}<span [class]="unitClass()">pts</span>
                  } @else {
                    —
                  }
                </p>
                <p class="mt-1 text-sm tabular-nums text-[#334155]">{{ upliftLine() }}</p>
              </div>
            </div>

            <div class="grid grid-cols-2 gap-4 lg:grid-cols-4 lg:gap-6">
              <div [class]="tileClass()">
                <p [class]="kpiLabelClass()">Gross revenue</p>
                <p [class]="tileValueClass()" [title]="exactSom(o.summary.gross_revenue)">
                  {{ compact(o.summary.gross_revenue) }}<span [class]="tileUnitClass()">UZS</span>
                </p>
                <p class="mt-1 text-xs text-[#64748B]">Received in the period, every source</p>
              </div>
              <div [class]="tileClass()">
                <p [class]="kpiLabelClass()">Exams completed</p>
                <p [class]="tileValueClass()">{{ whole(o.engagement.completed_exams) }}</p>
                <p class="mt-1 text-xs tabular-nums text-[#64748B]">
                  {{ whole(o.engagement.completed_full_exams) }} full-length
                </p>
              </div>
              <div [class]="tileClass()">
                <p [class]="kpiLabelClass()">Avg full-exam time</p>
                <p [class]="tileValueClass()">
                  @if (examMinutes(); as minutes) {
                    {{ minutes }}<span [class]="tileUnitClass()">min</span>
                  } @else {
                    —
                  }
                </p>
                <p class="mt-1 text-xs text-[#64748B]">Per finished full-length test</p>
              </div>
              <div [class]="tileClass()">
                <p [class]="kpiLabelClass()">Practice sessions</p>
                <p [class]="tileValueClass()">{{ whole(practiceSessions()) }}</p>
                <p class="mt-1 text-xs text-[#64748B]">
                  Drills, book lessons, homework and vocabulary
                </p>
              </div>
            </div>

            <div class="grid grid-cols-1 gap-4 lg:grid-cols-2 lg:gap-6">
              <app-investor-chart-card
                heading="New students"
                [subtitle]="newUsersSubtitle()"
                [empty]="newUsersEmpty()"
                emptyText="No new students in this period."
                [toggleable]="!pitching()"
                [large]="pitching()"
                [(showTable)]="newUsersTable"
              >
                @if (!newUsersEmpty()) {
                  @if (newUsersTable() && !pitching()) {
                    <div
                      [class]="tableWrapClass()"
                      tabindex="0"
                      role="region"
                      aria-label="New students table"
                    >
                      <table class="w-full text-sm tabular-nums">
                        <caption class="sr-only">
                          <span>New students per {{ bucketNoun() }}</span>
                        </caption>
                        <thead class="sticky top-0 bg-white">
                          <tr>
                            <th scope="col" [class]="th">{{ bucketHeading() }}</th>
                            <th scope="col" [class]="thNum">New students</th>
                          </tr>
                        </thead>
                        <tbody>
                          @for (row of growthRows(); track row.date) {
                            <tr class="border-t border-[#E3E8F0]">
                              <th scope="row" [class]="tdHead">{{ row.label }}</th>
                              <td [class]="tdNum">{{ whole(row.newUsers) }}</td>
                            </tr>
                          }
                        </tbody>
                      </table>
                    </div>
                  } @else {
                    <app-investor-chart
                      type="bar"
                      [labels]="growthLabels()"
                      [datasets]="newUsersSets()"
                      [ariaLabel]="newUsersAria()"
                      [height]="chartHeight()"
                    />
                  }
                }
              </app-investor-chart-card>

              <app-investor-chart-card
                heading="Daily &amp; monthly active students"
                subtitle="Students active on an average day, and over the 30 days up to each point"
                [empty]="activeEmpty()"
                emptyText="No student activity in this period."
                [toggleable]="!pitching()"
                [large]="pitching()"
                [(showTable)]="activeTable"
              >
                @if (!activeEmpty()) {
                  @if (activeTable() && !pitching()) {
                    <div
                      [class]="tableWrapClass()"
                      tabindex="0"
                      role="region"
                      aria-label="Active students table"
                    >
                      <table class="w-full text-sm tabular-nums">
                        <caption class="sr-only">
                          <span>Daily and monthly active students per {{ bucketNoun() }}</span>
                        </caption>
                        <thead class="sticky top-0 bg-white">
                          <tr>
                            <th scope="col" [class]="th">{{ bucketHeading() }}</th>
                            <th scope="col" [class]="thNum">Daily active (average)</th>
                            <th scope="col" [class]="thNum">Monthly active</th>
                          </tr>
                        </thead>
                        <tbody>
                          @for (row of growthRows(); track row.date) {
                            <tr class="border-t border-[#E3E8F0]">
                              <th scope="row" [class]="tdHead">{{ row.label }}</th>
                              <td [class]="tdNum">{{ oneDecimal(row.dau) }}</td>
                              <td [class]="tdNum">{{ whole(row.mau) }}</td>
                            </tr>
                          }
                        </tbody>
                      </table>
                    </div>
                  } @else {
                    <app-investor-chart
                      type="line"
                      [labels]="growthLabels()"
                      [datasets]="activeSets()"
                      [ariaLabel]="activeAria()"
                      [height]="chartHeight()"
                    />
                  }
                }
              </app-investor-chart-card>

              <app-investor-chart-card
                heading="Revenue by payment method"
                subtitle="Money received each month, by how it was paid"
                [empty]="revenueEmpty()"
                emptyText="No revenue recorded in this period."
                [toggleable]="!pitching()"
                [large]="pitching()"
                [(showTable)]="revenueTable"
              >
                @if (!revenueEmpty()) {
                  @if (revenueTable() && !pitching()) {
                    <div
                      [class]="tableWrapClass()"
                      tabindex="0"
                      role="region"
                      aria-label="Revenue table"
                    >
                      <table class="w-full min-w-[40rem] text-sm tabular-nums">
                        <caption class="sr-only">
                          Revenue per month by payment method, in UZS
                        </caption>
                        <thead class="sticky top-0 bg-white">
                          <tr>
                            <th scope="col" [class]="th">Month</th>
                            @for (m of methods; track m.key) {
                              <th scope="col" [class]="thNum">{{ m.label }}</th>
                            }
                            <th scope="col" [class]="thNum">Total</th>
                            <th scope="col" [class]="thNum">Paying users</th>
                            <th scope="col" [class]="thNum">Per paying user</th>
                          </tr>
                        </thead>
                        <tbody>
                          @for (r of o.revenue_series; track r.month) {
                            <tr class="border-t border-[#E3E8F0]">
                              <th scope="row" [class]="tdHead">{{ monthLabel(r.month) }}</th>
                              @for (m of methods; track m.key) {
                                <td [class]="tdNum">{{ whole(r.by_method[m.key]) }}</td>
                              }
                              <td [class]="tdTotal">{{ whole(r.revenue) }}</td>
                              <td [class]="tdNum">{{ whole(r.paying_users) }}</td>
                              <td [class]="tdNum">{{ r.arpu === null ? '—' : whole(r.arpu) }}</td>
                            </tr>
                          }
                        </tbody>
                      </table>
                    </div>
                  } @else {
                    <app-investor-chart
                      type="bar"
                      [labels]="revenueLabels()"
                      [datasets]="revenueSets()"
                      [stacked]="true"
                      yFormat="som"
                      [ariaLabel]="revenueAria()"
                      [height]="chartHeight()"
                    />
                  }
                }
              </app-investor-chart-card>

              <app-investor-chart-card
                heading="Monthly recurring revenue"
                subtitle="Recurring revenue at each month's end, and today's for this month"
                [empty]="mrrEmpty()"
                emptyText="No recurring revenue in this period."
                [toggleable]="!pitching()"
                [large]="pitching()"
                [(showTable)]="mrrTable"
              >
                @if (!mrrEmpty()) {
                  @if (mrrTable() && !pitching()) {
                    <div
                      [class]="tableWrapClass()"
                      tabindex="0"
                      role="region"
                      aria-label="MRR table"
                    >
                      <table class="w-full text-sm tabular-nums">
                        <caption class="sr-only">
                          Monthly recurring revenue per month, in UZS
                        </caption>
                        <thead class="sticky top-0 bg-white">
                          <tr>
                            <th scope="col" [class]="th">Month</th>
                            <th scope="col" [class]="thNum">MRR (UZS)</th>
                          </tr>
                        </thead>
                        <tbody>
                          @for (p of o.mrr_series; track p.month) {
                            <tr class="border-t border-[#E3E8F0]">
                              <th scope="row" [class]="tdHead">{{ monthLabel(p.month) }}</th>
                              <td [class]="tdNum">{{ whole(p.mrr) }}</td>
                            </tr>
                          }
                        </tbody>
                      </table>
                    </div>
                  } @else {
                    <app-investor-chart
                      type="line"
                      [labels]="mrrLabels()"
                      [datasets]="mrrSets()"
                      yFormat="som"
                      [ariaLabel]="mrrAria()"
                      [height]="chartHeight()"
                    />
                  }
                }
              </app-investor-chart-card>

              <app-investor-chart-card
                heading="Funnel"
                subtitle="Students who registered in the period, and the steps they have taken since"
                [empty]="funnelEmpty()"
                emptyText="No one registered in this period."
                [toggleable]="!pitching()"
                [large]="pitching()"
                [(showTable)]="funnelTable"
              >
                @if (!funnelEmpty()) {
                  @if (funnelTable() && !pitching()) {
                    <div
                      [class]="tableWrapClass()"
                      tabindex="0"
                      role="region"
                      aria-label="Funnel table"
                    >
                      <table class="w-full text-sm tabular-nums">
                        <caption class="sr-only">
                          Funnel steps with counts and shares of registered students
                        </caption>
                        <thead class="sticky top-0 bg-white">
                          <tr>
                            <th scope="col" [class]="th">Step</th>
                            <th scope="col" [class]="thNum">Count</th>
                            <th scope="col" [class]="thNum">% of registered</th>
                          </tr>
                        </thead>
                        <tbody>
                          @for (row of funnelRows(); track row.stage) {
                            <tr class="border-t border-[#E3E8F0]">
                              <th scope="row" [class]="tdHead">{{ row.stage }}</th>
                              <td [class]="tdNum">{{ whole(row.count) }}</td>
                              <td [class]="tdNum">
                                {{ row.pct === null ? '—' : oneDecimal(row.pct) + '%' }}
                              </td>
                            </tr>
                          }
                        </tbody>
                      </table>
                    </div>
                  } @else {
                    <app-investor-chart
                      type="bar"
                      [labels]="funnelLabels()"
                      [datasets]="funnelSets()"
                      [horizontal]="true"
                      [ariaLabel]="funnelAria()"
                      [height]="chartHeight()"
                    />
                  }
                  <p class="mt-3 text-xs text-[#64748B]">{{ funnelNote() }}</p>
                }
              </app-investor-chart-card>

              <app-investor-chart-card
                heading="Score improvement"
                [subtitle]="scoreSubtitle()"
                [empty]="scoreEmpty()"
                emptyText="Not enough repeat test-takers in this period yet."
                [toggleable]="!pitching()"
                [large]="pitching()"
                [(showTable)]="scoreTable"
              >
                @if (!scoreEmpty()) {
                  @if (scoreTable() && !pitching()) {
                    <div
                      [class]="tableWrapClass()"
                      tabindex="0"
                      role="region"
                      aria-label="Score improvement table"
                    >
                      <table class="w-full text-sm tabular-nums">
                        <caption class="sr-only">
                          Students by points gained from first to latest full-length test
                        </caption>
                        <thead class="sticky top-0 bg-white">
                          <tr>
                            <th scope="col" [class]="th">Change in points</th>
                            <th scope="col" [class]="thNum">Students</th>
                          </tr>
                        </thead>
                        <tbody>
                          @for (bin of scoreBins(); track $index) {
                            <tr class="border-t border-[#E3E8F0]">
                              <th scope="row" [class]="tdHead">{{ scoreLabels()[$index] }}</th>
                              <td [class]="tdNum">{{ whole(bin.count) }}</td>
                            </tr>
                          }
                        </tbody>
                      </table>
                    </div>
                  } @else {
                    <app-investor-chart
                      type="bar"
                      [labels]="scoreLabels()"
                      [datasets]="scoreSets()"
                      [stacked]="true"
                      [ariaLabel]="scoreAria()"
                      [height]="chartHeight()"
                    />
                  }
                }
              </app-investor-chart-card>

              <app-investor-chart-card
                class="lg:col-span-2"
                heading="Cohort retention"
                subtitle="Share of each signup month's students active in the months that followed"
                [empty]="cohortsEmpty()"
                emptyText="No signups in this period yet."
                [toggleable]="false"
                [large]="pitching()"
              >
                @if (!cohortsEmpty()) {
                  <div
                    class="overflow-x-auto rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#00356B]"
                    tabindex="0"
                    role="region"
                    aria-label="Cohort retention table"
                  >
                    <table
                      class="w-full min-w-[44rem] border-separate border-spacing-0.5 text-xs tabular-nums"
                    >
                      <caption class="sr-only">
                        Share of each signup month's students active in each later month. M0 is the
                        signup month.
                      </caption>
                      <thead>
                        <tr>
                          <th scope="col" class="px-2 py-1.5 text-left font-medium text-[#64748B]">
                            Signup month
                          </th>
                          <th scope="col" class="px-2 py-1.5 text-right font-medium text-[#64748B]">
                            Students
                          </th>
                          @for (k of monthOffsets; track k) {
                            <th
                              scope="col"
                              class="px-1 py-1.5 text-center font-medium text-[#64748B]"
                            >
                              <span aria-hidden="true">M{{ k }}</span>
                              <span class="sr-only">Month {{ k }}</span>
                            </th>
                          }
                        </tr>
                      </thead>
                      <tbody>
                        @for (row of cohortRows(); track row.month) {
                          <tr>
                            <th
                              scope="row"
                              class="whitespace-nowrap px-2 py-1.5 text-left font-medium text-[#0B1F33]"
                            >
                              {{ monthLabel(row.month) }}
                            </th>
                            <td class="px-2 py-1.5 text-right text-[#334155]">
                              {{ whole(row.size) }}
                            </td>
                            @for (value of row.retention; track $index) {
                              @if (value !== null) {
                                <td
                                  class="h-8 min-w-[2.75rem] rounded px-1 text-center font-medium"
                                  [style.background-color]="heatBackground(value)"
                                  [style.color]="heatInk(value)"
                                  [title]="heatTitle(row.month, $index, value)"
                                >
                                  {{ heatText(value) }}
                                </td>
                              } @else {
                                <td class="h-8 min-w-[2.75rem]">
                                  <span class="sr-only">Not reached yet</span>
                                </td>
                              }
                            }
                          </tr>
                        }
                      </tbody>
                    </table>
                  </div>
                  <div
                    class="mt-3 flex items-center gap-2 text-xs text-[#64748B]"
                    aria-hidden="true"
                  >
                    <span>0%</span>
                    <span
                      class="h-2 w-32 rounded-full border border-[#E3E8F0]"
                      style="background-image: linear-gradient(to right, rgba(0, 53, 107, 0), rgb(0, 53, 107))"
                    ></span>
                    <span>100% of the cohort active</span>
                  </div>
                }
              </app-investor-chart-card>
            </div>

            @if (!pitching()) {
              <details
                class="group rounded-xl border border-[#E3E8F0] bg-white"
                [open]="definitionsOpen() || exporting() !== null"
                (toggle)="onDefinitionsToggle($event)"
              >
                <summary
                  class="flex cursor-pointer list-none items-center gap-2 rounded-xl px-5 py-4 text-sm font-semibold text-[#0B1F33] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#00356B] [&::-webkit-details-marker]:hidden"
                >
                  <svg [appIcon]="Info" class="h-4 w-4 text-[#64748B]"></svg>
                  Definitions and disclosures
                  <!-- The export filter only drops HTML elements, so the chevron hides inside a span. -->
                  <span
                    data-export-hide
                    class="ml-auto inline-flex text-[#64748B] transition-transform group-open:rotate-180 motion-reduce:transition-none"
                  >
                    <svg [appIcon]="ChevronDown" class="h-4 w-4"></svg>
                  </span>
                </summary>
                <div class="border-t border-[#E3E8F0] px-5 pb-6 pt-4">
                  <dl class="grid gap-x-8 gap-y-4 md:grid-cols-2">
                    @for (item of definitions; track item.term) {
                      <div>
                        <dt class="text-sm font-medium text-[#0B1F33]">{{ item.term }}</dt>
                        <dd class="mt-1 text-sm leading-relaxed text-[#334155]">{{ item.text }}</dd>
                      </div>
                    }
                  </dl>
                  <h3 class="mt-6 text-sm font-semibold text-[#0B1F33]">Disclosures</h3>
                  <ul
                    class="mt-2 list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-[#334155]"
                  >
                    @for (line of disclosureLines(); track $index) {
                      <li>{{ line }}</li>
                    }
                  </ul>
                </div>
              </details>
            }

            <p class="pt-2 text-center text-xs text-[#64748B]">
              Generated {{ generatedText() }} Tashkent time · cached up to 15 minutes · amounts in
              UZS
            </p>
          </div>
        } @else {
          <div class="mt-6 space-y-4 lg:space-y-6" aria-hidden="true">
            <div class="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:gap-6 xl:grid-cols-4">
              @for (i of placeholders; track i) {
                <div
                  class="h-36 animate-pulse rounded-xl border border-[#E3E8F0] bg-white motion-reduce:animate-none"
                ></div>
              }
            </div>
            <div class="grid grid-cols-1 gap-4 lg:grid-cols-2 lg:gap-6">
              @for (i of placeholders; track i) {
                <div
                  class="h-80 animate-pulse rounded-xl border border-[#E3E8F0] bg-white motion-reduce:animate-none"
                ></div>
              }
            </div>
          </div>
        }
      </div>
    }
  `,
})
export class InvestorDashboardComponent implements OnInit {
  readonly mode = input<'admin' | 'public'>('admin');
  readonly token = input<string | null>(null);
  readonly denied = output<void>();

  readonly period = signal<InvestorPeriod>(DEFAULT_INVESTOR_PERIOD);
  readonly overview = signal<InvestorDashboardResponse | null>(null);
  readonly cohorts = signal<InvestorCohortsResponse | null>(null);
  readonly loading = signal(false);
  readonly error = signal<string | null>(null);

  private readonly investor = inject(InvestorService);
  private readonly toast = inject(ToastService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly hostRef = inject<ElementRef<HTMLElement>>(ElementRef);

  private readonly report = viewChild<ElementRef<HTMLElement>>('report');
  private readonly menuRoot = viewChild<ElementRef<HTMLElement>>('menuRoot');
  private readonly exportTrigger = viewChild<ElementRef<HTMLButtonElement>>('exportTrigger');

  /** Bumped by every load; a response that is not the latest one's is dropped. */
  private requestSeq = 0;
  private inFlight: Subscription | null = null;
  /** When the figures on screen arrived, so an export can wait for them to stop moving. */
  private dataAt = 0;
  private pitchPending = false;

  /** A public link was refused: the page around us says so, and this shows nothing more. */
  protected readonly stopped = signal(false);
  protected readonly menuOpen = signal(false);
  protected readonly exporting = signal<'pdf' | 'png' | null>(null);
  protected readonly pitch = signal<'off' | 'fullscreen' | 'overlay'>('off');
  protected readonly pitching = computed(() => this.pitch() !== 'off');
  protected readonly definitionsOpen = signal(false);

  protected readonly newUsersTable = signal(false);
  protected readonly activeTable = signal(false);
  protected readonly revenueTable = signal(false);
  protected readonly mrrTable = signal(false);
  protected readonly funnelTable = signal(false);
  protected readonly scoreTable = signal(false);

  protected readonly menuId = 'investor-report-menu-' + ++nextMenuId;

  protected readonly ChevronDown = ChevronDown;
  protected readonly CircleAlert = CircleAlert;
  protected readonly Download = Download;
  protected readonly FileImage = FileImage;
  protected readonly FileText = FileText;
  protected readonly Info = Info;
  protected readonly LoaderCircle = LoaderCircle;
  protected readonly Minimize2 = Minimize2;
  protected readonly Presentation = Presentation;
  protected readonly RefreshCw = RefreshCw;

  protected readonly periods = INVESTOR_PERIODS;
  protected readonly periodLabels = INVESTOR_PERIOD_LABELS;
  protected readonly periodShort = INVESTOR_PERIOD_SHORT;
  protected readonly methods = METHODS;
  protected readonly monthOffsets = MONTH_OFFSETS;
  protected readonly placeholders = [0, 1, 2, 3];
  protected readonly definitions = DEFINITIONS;

  protected readonly whole = whole;
  protected readonly oneDecimal = oneDecimal;
  protected readonly compact = compact;
  protected readonly compactSom = compactSom;
  protected readonly exactSom = exactSom;
  protected readonly monthLabel = monthLabel;

  protected readonly controlClass = CONTROL;
  protected readonly menuItemClass = MENU_ITEM;
  protected readonly exportTriggerClass = cn(CONTROL, 'w-full justify-center sm:w-auto');
  protected readonly pitchButtonClass = cn(CONTROL, 'grow justify-center sm:grow-0');
  protected readonly th = TH;
  protected readonly thNum = TH_NUM;
  protected readonly tdHead = TD_HEAD;
  protected readonly tdNum = TD_NUM;
  protected readonly tdTotal = TD_TOTAL;

  // The four headline numbers count to their values; reduced motion jumps straight there.
  protected readonly mrrShown = countUp(() => this.overview()?.summary.mrr ?? 0);
  protected readonly studentsShown = countUp(() => this.overview()?.summary.total_users ?? 0);
  protected readonly mauShown = countUp(() => this.overview()?.summary.mau ?? 0);
  // countUp tweens whole numbers, so the uplift counts in tenths of a point.
  protected readonly upliftTenths = countUp(() =>
    Math.round((this.overview()?.summary.avg_score_improvement ?? 0) * 10),
  );

  protected readonly canExport = computed(
    () => !!this.overview() && !this.loading() && !this.error() && !this.stopped(),
  );

  protected readonly status = computed(() => {
    const label = INVESTOR_PERIOD_LABELS[this.period()];
    const exporting = this.exporting();
    if (exporting) return 'Preparing the ' + exporting.toUpperCase() + ' report…';
    if (this.loading()) return 'Loading ' + label + '…';
    if (this.error() || !this.overview()) return '';
    return label + ' loaded';
  });

  protected readonly windowText = computed(() => {
    const o = this.overview();
    if (!o || this.error()) return '';
    return (
      INVESTOR_PERIOD_LABELS[o.period] +
      ' · ' +
      dateText(o.from) +
      ' – ' +
      dateText(o.to) +
      ' · ' +
      GRANULARITY_TEXT[o.granularity]
    );
  });

  protected readonly generatedText = computed(() => formatTashkent(this.overview()?.generated_at));

  // --- KPIs ---------------------------------------------------------------------------------

  protected readonly momBadge = computed(
    (): { icon: IconNode; cls: string; text: string } | null => {
      const pct = this.overview()?.summary.mrr_mom_pct ?? null;
      if (pct === null) return null;
      const text = signed(pct);
      if (text.startsWith('+')) {
        return {
          icon: ArrowUpRight,
          cls: cn(BADGE, 'bg-[#ECFDF5] text-[#047857]'),
          text: text + '% vs last month',
        };
      }
      if (text.startsWith(MINUS)) {
        return {
          icon: ArrowDownRight,
          cls: cn(BADGE, 'bg-[#FEF2F2] text-[#B91C1C]'),
          text: text + '% vs last month',
        };
      }
      return {
        icon: Minus,
        cls: cn(BADGE, 'bg-[#F1F5F9] text-[#334155]'),
        text: 'No change vs last month',
      };
    },
  );

  protected readonly studentsLine = computed(() => {
    const s = this.overview()?.summary;
    if (!s) return '';
    const subscribers =
      whole(s.active_subscribers) + ' ' + plural(s.active_subscribers, 'subscriber');
    return s.paying_user_pct === null
      ? subscribers
      : oneDecimal(s.paying_user_pct) + '% paying · ' + subscribers;
  });

  protected readonly seatsLine = computed(() => {
    const n = this.overview()?.summary.seats_unused ?? 0;
    return n > 0 ? whole(n) + ' school ' + plural(n, 'seat') + ' issued, not yet used' : '';
  });

  protected readonly activeLine = computed(() => {
    const s = this.overview()?.summary;
    if (!s) return '';
    const dau = 'DAU ' + oneDecimal(s.dau);
    return s.stickiness_pct === null
      ? dau
      : dau + ' · stickiness ' + oneDecimal(s.stickiness_pct) + '%';
  });

  protected readonly upliftShown = computed(() => {
    const avg = this.overview()?.summary.avg_score_improvement ?? null;
    return avg === null ? null : signed(this.upliftTenths() / 10);
  });

  protected readonly upliftLine = computed(() => {
    const s = this.overview()?.summary;
    if (!s || s.avg_score_improvement === null) return 'Not enough repeat test-takers yet';
    const median =
      s.median_score_improvement === null
        ? ''
        : 'median ' + signed(s.median_score_improvement) + ' · ';
    return median + whole(s.score_sample) + ' ' + plural(s.score_sample, 'student');
  });

  protected readonly examMinutes = computed(() => {
    const minutes = this.overview()?.engagement.avg_full_exam_minutes ?? null;
    return minutes === null ? null : oneDecimal(minutes);
  });

  protected readonly practiceSessions = computed(() => {
    const e = this.overview()?.engagement;
    return e ? e.drills + e.book_lessons + e.homework + e.vocab : 0;
  });

  // --- Growth -------------------------------------------------------------------------------

  protected readonly growthRows = computed(() => {
    const o = this.overview();
    if (!o) return [];
    return o.growth_series.map((p) => ({
      date: p.date,
      label: bucketLabel(p.date, o.granularity),
      newUsers: p.new_users,
      dau: p.dau,
      mau: p.mau,
    }));
  });
  protected readonly growthLabels = computed(() => this.growthRows().map((r) => r.label));
  protected readonly bucketNoun = computed(
    () => BUCKET_NOUN[this.overview()?.granularity ?? 'month'],
  );
  protected readonly bucketHeading = computed(
    () => BUCKET_HEADING[this.overview()?.granularity ?? 'month'],
  );

  private readonly newUsersTotal = computed(() =>
    this.growthRows().reduce((sum, r) => sum + r.newUsers, 0),
  );
  protected readonly newUsersEmpty = computed(() =>
    this.growthRows().every((r) => r.newUsers === 0),
  );
  protected readonly newUsersSubtitle = computed(
    () =>
      'Students who signed up each ' +
      this.bucketNoun() +
      ' · ' +
      whole(this.newUsersTotal()) +
      ' in the period',
  );
  protected readonly newUsersSets = computed((): InvestorChartDataset[] => [
    { label: 'New students', data: this.growthRows().map((r) => r.newUsers), color: NAVY },
  ]);
  protected readonly newUsersAria = computed(
    () =>
      'Bar chart of new students per ' +
      this.bucketNoun() +
      ', ' +
      whole(this.newUsersTotal()) +
      ' in the period.',
  );

  protected readonly activeEmpty = computed(() =>
    this.growthRows().every((r) => r.dau === 0 && r.mau === 0),
  );
  protected readonly activeSets = computed((): InvestorChartDataset[] => {
    const rows = this.growthRows();
    return [
      { label: 'Daily active (average)', data: rows.map((r) => r.dau), color: BLUE },
      { label: 'Monthly active', data: rows.map((r) => r.mau), color: AMBER },
    ];
  });
  protected readonly activeAria = computed(
    () =>
      'Line chart of students active on an average day and over 30 days, per ' +
      this.bucketNoun() +
      '.',
  );

  // --- Money --------------------------------------------------------------------------------

  protected readonly revenueEmpty = computed(() =>
    (this.overview()?.revenue_series ?? []).every((r) => r.revenue === 0),
  );
  protected readonly revenueLabels = computed(() =>
    (this.overview()?.revenue_series ?? []).map((r) => monthLabel(r.month)),
  );
  protected readonly revenueSets = computed((): InvestorChartDataset[] => {
    const series = this.overview()?.revenue_series ?? [];
    return METHODS.map((m) => ({
      label: m.label,
      data: series.map((r) => r.by_method[m.key]),
      color: m.color,
    }));
  });
  protected readonly revenueAria = computed(() => {
    const total = (this.overview()?.revenue_series ?? []).reduce((sum, r) => sum + r.revenue, 0);
    return (
      'Stacked bar chart of revenue per month by payment method, ' + exactSom(total) + ' in total.'
    );
  });

  protected readonly mrrEmpty = computed(() =>
    (this.overview()?.mrr_series ?? []).every((p) => p.mrr === 0),
  );
  protected readonly mrrLabels = computed(() =>
    (this.overview()?.mrr_series ?? []).map((p) => monthLabel(p.month)),
  );
  protected readonly mrrSets = computed((): InvestorChartDataset[] => [
    {
      label: 'MRR',
      data: (this.overview()?.mrr_series ?? []).map((p) => p.mrr),
      color: NAVY,
      fill: true,
    },
  ]);
  protected readonly mrrAria = computed(
    () =>
      'Line chart of monthly recurring revenue per month, ' +
      exactSom(this.overview()?.summary.mrr ?? 0) +
      ' now.',
  );

  // --- Funnel -------------------------------------------------------------------------------

  protected readonly funnelRows = computed((): FunnelRow[] => {
    const f = this.overview()?.funnel;
    if (!f) return [];
    const share = (n: number): number | null =>
      f.registered > 0 ? Math.round((n / f.registered) * 1000) / 10 : null;
    const rows: FunnelRow[] = [];
    if (f.visitors !== null)
      rows.push({ stage: 'Visitor-days', count: f.visitors, pct: null, labelled: false });
    rows.push(
      { stage: 'Registered', count: f.registered, pct: share(f.registered), labelled: false },
      {
        stage: 'Took a full mock',
        count: f.attempted_mock,
        pct: share(f.attempted_mock),
        labelled: true,
      },
      {
        stage: 'Started free week',
        count: f.activated_trial,
        pct: share(f.activated_trial),
        labelled: true,
      },
      { stage: 'Paid', count: f.paid_customer, pct: f.conversion_rate, labelled: true },
    );
    return rows;
  });
  protected readonly funnelEmpty = computed(() => this.funnelRows().every((r) => r.count === 0));
  // The share rides in the step's name: that is what the tooltip titles itself with, so the count
  // and the percentage are read together.
  protected readonly funnelLabels = computed(() =>
    this.funnelRows().map((r) =>
      r.labelled && r.pct !== null ? r.stage + ' · ' + oneDecimal(r.pct) + '%' : r.stage,
    ),
  );
  protected readonly funnelSets = computed((): InvestorChartDataset[] => [
    { label: 'Count', data: this.funnelRows().map((r) => r.count), color: NAVY },
  ]);
  protected readonly funnelAria = computed(
    () =>
      'Bar chart of the funnel: ' +
      this.funnelRows()
        .map((r) => r.stage + ' ' + whole(r.count))
        .join(', ') +
      '.',
  );
  protected readonly funnelNote = computed(() =>
    this.overview()?.funnel.visitors === null
      ? 'Site visits were not counted in this period, so the funnel starts at registration. ' +
        'Percentages are shares of registered students.'
      : 'Visitor-days count each browser once a day, bots excluded, so they are not unique people. ' +
        'Percentages are shares of registered students.',
  );

  // --- Scores -------------------------------------------------------------------------------

  protected readonly scoreBins = computed(
    (): InvestorScoreBin[] => this.overview()?.academic_impact.score_growth_distribution ?? [],
  );
  protected readonly scoreLabels = computed(() =>
    this.scoreBins().map((b) => b.label.replace(/-(?=\d)/g, MINUS)),
  );
  protected readonly scoreEmpty = computed(() => this.scoreBins().every((b) => b.count === 0));
  // Two series that never share a bin, stacked so each bar keeps the full width: the legend then
  // names the lighter navy instead of leaving it to colour alone.
  protected readonly scoreSets = computed((): InvestorChartDataset[] => {
    const bins = this.scoreBins();
    const fell = (b: InvestorScoreBin) => b.to !== null && b.to <= 0;
    return [
      { label: 'Score fell', data: bins.map((b) => (fell(b) ? b.count : null)), color: NAVY_LIGHT },
      {
        label: 'Score held or rose',
        data: bins.map((b) => (fell(b) ? null : b.count)),
        color: NAVY,
      },
    ];
  });
  protected readonly scoreSubtitle = computed(() => {
    const n = this.overview()?.academic_impact.students ?? 0;
    return (
      'Points gained from first to latest full-length test · ' +
      whole(n) +
      ' ' +
      plural(n, 'student')
    );
  });
  protected readonly scoreAria = computed(() => {
    const n = this.overview()?.academic_impact.students ?? 0;
    return (
      'Bar chart of students by points gained between their first and latest full-length test, ' +
      whole(n) +
      ' ' +
      plural(n, 'student') +
      '.'
    );
  });

  // --- Cohorts ------------------------------------------------------------------------------

  protected readonly cohortRows = computed(() => this.cohorts()?.cohorts ?? []);
  protected readonly cohortsEmpty = computed(() => this.cohortRows().every((c) => c.size === 0));

  // --- Disclosures --------------------------------------------------------------------------

  protected readonly disclosureLines = computed(() => {
    const d = this.overview()?.disclosures;
    if (!d) return [];
    return [
      d.undated_revenue.count > 0
        ? 'Imported sheet sales with no date: ' +
          whole(d.undated_revenue.count) +
          ' (' +
          exactSom(d.undated_revenue.sum) +
          '). They are in all-time revenue but in no month and no shorter period.'
        : 'Every imported sheet sale has a date.',
      d.unwindowed_ledger.count > 0
        ? 'Live ledger sales with no start date: ' +
          whole(d.unwindowed_ledger.count) +
          ' (' +
          exactSom(d.unwindowed_ledger.sum) +
          '). The months they cover, and so their share of MRR, are ' +
          "estimated from the plan's monthly price."
        : 'Every live ledger sale has a start date, so no length is estimated.',
      d.free_grants > 0
        ? 'Live access granted by an admin without a recorded sale: ' +
          whole(d.free_grants) +
          '. Not counted as paying and not in MRR.'
        : 'No live access was granted by an admin without a recorded sale.',
      d.visits_counting_since
        ? 'Site visits counted since ' + dateText(d.visits_counting_since) + '.'
        : 'Site visits are not counted yet.',
      "Days and months are Tashkent time (UTC+5); amounts are whole so'm (UZS).",
    ];
  });

  // --- Classes ------------------------------------------------------------------------------

  protected readonly hostClass = computed(() => {
    switch (this.pitch()) {
      // The fallback when the browser will not go full screen (iPhone Safari has no element full
      // screen at all): cover the app instead.
      case 'overlay':
        return 'fixed inset-0 z-[60] block overflow-auto overscroll-contain bg-[#F6F8FB] text-[#334155]';
      // Full screen makes the host fill the display; it scrolls itself, on its own ground.
      case 'fullscreen':
        return 'block overflow-auto bg-[#F6F8FB] text-[#334155]';
      default:
        return 'block rounded-xl bg-[#F6F8FB] text-[#334155]';
    }
  });
  protected readonly reportClass = computed(() =>
    cn('mx-auto w-full max-w-[1400px]', this.pitching() ? 'p-6 sm:p-10' : 'p-3 sm:p-6'),
  );
  protected readonly contentClass = computed(() =>
    cn(
      'mt-6 space-y-4 transition-opacity duration-300 motion-reduce:transition-none lg:space-y-6',
      this.loading() && 'opacity-60',
    ),
  );
  protected readonly titleClass = computed(() =>
    cn(
      'mt-1 font-semibold tracking-tight text-[#0B1F33]',
      this.pitching() ? 'text-3xl sm:text-4xl' : 'text-2xl sm:text-3xl',
    ),
  );
  protected readonly windowClass = computed(() =>
    cn(
      'mt-1 text-[#334155] transition-opacity duration-300 motion-reduce:transition-none',
      this.pitching() ? 'text-base' : 'text-sm',
      this.loading() && 'opacity-60',
    ),
  );
  protected readonly kpiCardClass = computed(() =>
    cn(
      'min-w-0 rounded-xl border border-[#E3E8F0] bg-white',
      this.pitching() ? 'p-6 sm:p-8' : 'p-5 sm:p-6',
    ),
  );
  protected readonly kpiLabelClass = computed(() =>
    cn(
      'font-medium uppercase tracking-wider text-[#64748B]',
      this.pitching() ? 'text-sm' : 'text-xs',
    ),
  );
  protected readonly kpiValueClass = computed(() =>
    cn(
      'mt-2 font-semibold tracking-tight text-[#0B1F33] tabular-nums',
      this.pitching() ? 'text-4xl xl:text-5xl' : 'text-3xl xl:text-4xl',
    ),
  );
  protected readonly unitClass = computed(() =>
    cn(
      'ml-1.5 font-medium tracking-normal text-[#64748B]',
      this.pitching() ? 'text-xl' : 'text-base',
    ),
  );
  protected readonly tileClass = computed(() =>
    cn(
      'min-w-0 rounded-xl border border-[#E3E8F0] bg-white',
      this.pitching() ? 'p-5 sm:p-6' : 'p-4 sm:p-5',
    ),
  );
  protected readonly tileValueClass = computed(() =>
    cn(
      'mt-1.5 font-semibold tracking-tight text-[#0B1F33] tabular-nums',
      this.pitching() ? 'text-2xl sm:text-3xl' : 'text-lg sm:text-xl',
    ),
  );
  protected readonly tileUnitClass = computed(() =>
    cn('ml-1 font-medium text-[#64748B]', this.pitching() ? 'text-base' : 'text-sm'),
  );
  // A table shown during an export is photographed whole, not as the first screenful.
  protected readonly tableWrapClass = computed(() =>
    cn(
      'overflow-x-auto rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#00356B]',
      this.exporting() === null && 'max-h-80 overflow-y-auto',
    ),
  );
  protected readonly chartHeight = computed(() => (this.pitching() ? 340 : 256));

  constructor() {
    // The repo's document-listener idiom: added here, removed with the view. Nothing in these
    // reads an input.
    const onKeydown = (event: KeyboardEvent) => this.onKeydown(event);
    const onClick = (event: MouseEvent) => this.onDocumentClick(event);
    const onFullscreenChange = () => this.onFullscreenChange();
    document.addEventListener('keydown', onKeydown);
    document.addEventListener('click', onClick);
    // Escape (and F11) end full screen without passing through our button.
    document.addEventListener('fullscreenchange', onFullscreenChange);

    this.destroyRef.onDestroy(() => {
      document.removeEventListener('keydown', onKeydown);
      document.removeEventListener('click', onClick);
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      this.inFlight?.unsubscribe();
      if (document.fullscreenElement === this.hostRef.nativeElement) {
        document.exitFullscreen().catch(() => undefined);
      }
    });
  }

  ngOnInit(): void {
    this.load();
  }

  protected setPeriod(period: InvestorPeriod): void {
    if (period === this.period() || this.exporting() !== null) return;
    this.period.set(period);
    this.load();
  }

  protected retry(): void {
    this.load();
  }

  private load(): void {
    const isPublic = this.mode() === 'public';
    const token = isPublic ? this.token() : null;
    // A public page without a token has nothing to ask with; the API never hears about it.
    if (isPublic && !token) {
      this.deny();
      return;
    }

    const seq = ++this.requestSeq;
    this.inFlight?.unsubscribe();
    this.loading.set(true);
    this.error.set(null);
    this.menuOpen.set(false);

    const period = this.period();
    this.inFlight = forkJoin({
      overview: this.investor.overview(period, token),
      cohorts: this.investor.cohorts(period, token),
    })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: ({ overview, cohorts }) => {
          if (seq !== this.requestSeq) return;
          this.overview.set(overview);
          this.cohorts.set(cohorts);
          this.loading.set(false);
          this.dataAt = performance.now();
        },
        error: (err: unknown) => {
          if (seq !== this.requestSeq) return;
          this.loading.set(false);
          // Unknown, expired, revoked and malformed links all answer 403 alike.
          if (isPublic && err instanceof HttpErrorResponse && err.status === 403) {
            this.deny();
            return;
          }
          this.error.set(apiErrorMessage(err, 'Could not load the investor dashboard.'));
        },
      });
  }

  private deny(): void {
    this.inFlight?.unsubscribe();
    this.inFlight = null;
    this.loading.set(false);
    if (this.pitching()) this.exitPitch();
    this.stopped.set(true);
    this.denied.emit();
  }

  // --- Export -------------------------------------------------------------------------------

  protected toggleMenu(): void {
    if (this.exporting() !== null || !this.canExport()) return;
    this.menuOpen.update((open) => !open);
  }

  private closeMenu(refocus: boolean): void {
    if (!this.menuOpen()) return;
    this.menuOpen.set(false);
    if (refocus) this.exportTrigger()?.nativeElement.focus();
  }

  protected async exportReport(format: 'pdf' | 'png'): Promise<void> {
    const o = this.overview();
    const report = this.report()?.nativeElement;
    if (!o || !report || !this.canExport() || this.exporting() !== null) return;
    this.closeMenu(true);
    this.exporting.set(format);
    try {
      // A report photographed mid-animation would show numbers nobody reported.
      const wait = this.dataAt + SETTLE_MS - performance.now();
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      // The export layout - definitions open, tables at full height - has to reach the DOM first.
      await this.nextRender();
      await exportInvestorReport(report, format, o.period, todayTashkentDate());
    } catch (err) {
      console.error(err);
      this.toast.toast({
        variant: 'destructive',
        title: 'Export failed',
        description: 'The report could not be created. Please try again.',
      });
    } finally {
      this.exporting.set(null);
    }
  }

  private nextRender(): Promise<void> {
    return new Promise((resolve) => afterNextRender(() => resolve(), { injector: this.injector }));
  }

  protected onDefinitionsToggle(event: Event): void {
    // An export opens the panel for the photograph; that is not the reader changing their mind.
    if (this.exporting() !== null) return;
    this.definitionsOpen.set((event.target as HTMLDetailsElement).open);
  }

  // --- Pitch mode ---------------------------------------------------------------------------

  protected async togglePitch(): Promise<void> {
    if (this.pitchPending) return;
    if (this.pitching()) {
      this.exitPitch();
      return;
    }
    this.closeMenu(false);
    const host = this.hostRef.nativeElement;
    if (document.fullscreenEnabled && typeof host.requestFullscreen === 'function') {
      this.pitchPending = true;
      try {
        await host.requestFullscreen();
        if (document.fullscreenElement === host) this.pitch.set('fullscreen');
        return;
      } catch {
        // Refused - a frame without allow="fullscreen", a browser setting - so the overlay it is.
      } finally {
        this.pitchPending = false;
      }
    }
    this.pitch.set('overlay');
  }

  protected exitPitch(): void {
    const host = this.hostRef.nativeElement;
    this.pitch.set('off');
    if (document.fullscreenElement === host) document.exitFullscreen().catch(() => undefined);
  }

  private onFullscreenChange(): void {
    const mine = document.fullscreenElement === this.hostRef.nativeElement;
    if (mine && this.pitch() !== 'fullscreen') this.pitch.set('fullscreen');
    else if (!mine && this.pitch() === 'fullscreen') this.pitch.set('off');
  }

  private onKeydown(event: KeyboardEvent): void {
    if (event.key !== 'Escape') return;
    if (this.menuOpen()) {
      this.closeMenu(true);
      return;
    }
    // Full screen handles its own Escape; the overlay is ours to close.
    if (this.pitch() === 'overlay') this.exitPitch();
  }

  private onDocumentClick(event: MouseEvent): void {
    if (!this.menuOpen()) return;
    const root = this.menuRoot()?.nativeElement;
    if (root && event.target instanceof Node && root.contains(event.target)) return;
    this.closeMenu(false);
  }

  // --- Template helpers ---------------------------------------------------------------------

  protected periodClass(p: InvestorPeriod): string {
    return cn(
      'h-8 flex-1 rounded-md px-2 text-sm font-medium transition-colors focus-visible:outline-none ' +
        'focus-visible:ring-2 focus-visible:ring-[#00356B] focus-visible:ring-offset-1 disabled:pointer-events-none ' +
        'disabled:opacity-50 motion-reduce:transition-none sm:min-w-[2.75rem] sm:flex-none sm:px-3',
      this.period() === p
        ? 'bg-[#00356B] text-white shadow-sm'
        : 'text-[#334155] hover:bg-[#F6F8FB]',
    );
  }

  /** Navy at the cell's share: 0% is the card's white, 100% the full brand navy. */
  protected heatBackground(value: number): string {
    const alpha = Math.min(1, Math.max(0, value / 100));
    return 'rgba(0, 53, 107, ' + alpha.toFixed(3) + ')';
  }

  protected heatInk(value: number): string {
    return value >= HEAT_WHITE_FROM ? '#FFFFFF' : INK;
  }

  protected heatText(value: number): string {
    return Math.round(value) + '%';
  }

  protected heatTitle(month: string, k: number, value: number): string {
    return monthLabel(month) + ' signups, month ' + k + ': ' + oneDecimal(value) + '% active';
  }
}

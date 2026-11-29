import {
  Component,
  DestroyRef,
  ElementRef,
  computed,
  effect,
  inject,
  input,
  signal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  BarController,
  BarElement,
  CategoryScale,
  Chart,
  LinearScale,
  Tooltip,
  type ChartConfiguration,
  type ChartType,
  type TooltipItem,
} from 'chart.js';
import { DollarSign, Receipt, TrendingUp, Users } from 'lucide';
import { Button, CARD, Icon, TABLE } from '@ui';
import { ApiClient } from '@core/api/api-client';

/**
 * `/admin/subscription-stats` — who pays, and how much, across every place a sale is recorded.
 *
 * Three sources feed it: Payme checkouts (`payment_orders`), sales an admin enters on the
 * «Qo'lda sotuvlar» page, and the rows imported from the sales sheet (both in `manual_sales`).
 * The server (`api/src/modules/analytics/subscriptionStats.ts`) does the counting: it collapses
 * one person's rows across sources by email and phone, keeps the free week out of the payer
 * counts, and buckets months in Tashkent time. This page only lays it out.
 *
 * The charts are declared here rather than taken from `@ui/charts`: the stacked source bars,
 * the so'm tooltip and the K/M revenue axis are specific to this page.
 *
 * The three source colours were checked with the dataviz palette validator against the white
 * card: every pair stays apart under colour-vision deficiency and each clears 3:1 contrast.
 * Colour is never the only channel — every chart has an HTML legend and a table of its numbers.
 * Every visible string is Uzbek.
 */

Chart.register(BarController, BarElement, CategoryScale, LinearScale, Tooltip);

interface SourceSplit {
  payme: number;
  admin_panel: number;
  sheet: number;
}
type SourceKey = keyof SourceSplit;

interface SubStats {
  currently_paid: number;
  new_paid_this_month: number;
  total_revenue_sum: number;
  avg_sub_days: number;
  monthly_new_paid: ({ month: string; count: number } & SourceSplit)[];
  monthly_revenue: ({ month: string; revenue_sum: number } & SourceSplit)[];
  plan_distribution: Record<string, number>;
  duration_buckets: { label: string; count: number }[];
  revenue: SourceSplit;
  sales: SourceSplit & { total: number };
  undated: { count: number; revenue_sum: number };
  this_month: { sales: number; revenue_sum: number; trials_started: number };
  active: {
    total: number;
    subscriptions: number;
    sheet_only: number;
    trials: number;
    by_source: SourceSplit & { admin_grant: number; other: number };
  };
}

interface SourceRow {
  key: string;
  label: string;
  /** `null` for access that is not a sale: a hollow marker, and no colour on any chart. */
  color: string | null;
  sales: string;
  revenue: string;
  active: string;
}

/** Fixed order and colours: a source keeps its colour on every chart and in every table. */
const SOURCES: { key: SourceKey; label: string; color: string }[] = [
  { key: 'payme', label: 'Payme', color: '#0891b2' },
  { key: 'admin_panel', label: 'Admin panel', color: '#7c3aed' },
  { key: 'sheet', label: 'Jadval', color: '#ea580c' },
];

/**
 * Enum values map to the marketed tier names: basic → Standard, premium → Pro. The sheet's
 * intensives are neither, and the server reports them as `other`.
 */
const PLAN_LABELS: Record<string, string> = {
  free: 'Free',
  basic: 'Standard',
  premium: 'Pro',
  other: 'Intensiv / boshqa',
};
/** The tiers in the order they are sold; a key the server adds later follows them. */
const PLAN_ORDER = ['basic', 'premium', 'other'];

/** The page is in Uzbek, so its month axis is too. */
const MONTH_LABELS = ['Yan', 'Fev', 'Mar', 'Apr', 'May', 'Iyun', 'Iyul', 'Avg', 'Sen', 'Okt', 'Noy', 'Dek'];

/** `2025-08` → `Avg '25`. */
function formatMonthLabel(m: string): string {
  const [year, month] = m.split('-');
  return (MONTH_LABELS[parseInt(month) - 1] ?? month) + " '" + year.slice(2);
}

/**
 * The manual-sales page shows the import day where a sheet row has no date of its own, and
 * a manager comparing the two pages would otherwise read it as the sale date.
 */
const UNDATED_IMPORT_NOTE =
  " Bular asosan jadval qatorlari: «Qo'lda sotuvlar» sahifasi ularning «Kiritilgan» ustunida " +
  "import kunini ko'rsatadi — bu sotuv sanasi emas.";

/** Every amount arrives in tiyin (the server converts the ledger's so'm) and shows as whole so'm. */
function formatRevenue(tiyin: number): string {
  const som = Math.floor(tiyin / 100);
  return som.toLocaleString('ru-RU') + " so'm";
}

function formatCount(n: number): string {
  return n.toLocaleString('ru-RU');
}

/**
 * Under a month the second half only ever read "/ 0 oy", which says nothing; past it the
 * months are the number worth reading, so they follow the days rather than replacing them.
 */
function formatDays(days: number): string {
  const rounded = Math.round(days);
  if (rounded < 30) return rounded + ' kun';
  return rounded + ' kun (' + Math.floor(days / 30) + ' oy)';
}

/**
 * Recharts read `hsl(var(--border))` straight out of the stylesheet because its tooltip was a
 * DOM node. Chart.js paints on canvas, so the tokens are resolved once per configuration.
 */
function token(name: string, fallback: string, alpha?: number): string {
  if (typeof document === 'undefined') return fallback;
  const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  if (!raw) return fallback;
  return alpha === undefined ? `hsl(${raw})` : `hsl(${raw} / ${alpha})`;
}

/** React's TOOLTIP_STYLE, as Chart.js tooltip options. */
function tooltipStyle(bold: boolean) {
  return {
    backgroundColor: token('--card', '#ffffff'),
    titleColor: token('--foreground', '#111827'),
    bodyColor: token('--foreground', '#111827'),
    borderColor: token('--border', '#e5e7eb'),
    borderWidth: 1,
    cornerRadius: 8,
    padding: 10,
    titleFont: bold ? { weight: 600 as const } : undefined,
  };
}

/** A 1px solid, recessive gridline, drawn on the value axis only. */
function grid() {
  return { color: token('--foreground', '#111827', 0.1) };
}

/** `tick={{ fontSize: n }}` — Recharts left the axis line itself at its default grey. */
function ticks(size: number) {
  return { color: token('--muted-foreground', '#6b7280'), font: { size } };
}

/**
 * Months as bars stacked by source, in the fixed source order. A numeric borderRadius rounds
 * only the top of each stack and the default borderSkipped keeps the baseline square; the 2px
 * top border in the card's colour is the gap between two segments.
 */
function sourceBars(
  labels: string[],
  rows: SourceSplit[],
  unit: (v: number) => string,
  axis: (v: number) => string,
): ChartConfiguration {
  const surface = token('--card', '#ffffff');
  return {
    type: 'bar',
    data: {
      labels,
      datasets: SOURCES.map((s) => ({
        label: s.label,
        data: rows.map((r) => r[s.key]),
        backgroundColor: s.color,
        hoverBackgroundColor: s.color,
        borderColor: surface,
        hoverBorderColor: surface,
        borderWidth: { top: 2, right: 0, bottom: 0, left: 0 },
        borderRadius: 4,
        stack: 'sources',
        maxBarThickness: 24,
      })),
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      layout: { padding: { top: 10, right: 16, left: 0, bottom: 0 } },
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { display: false },
        tooltip: {
          ...tooltipStyle(true),
          // Chart.js paints the footer white by default, which vanishes on the white card.
          footerColor: token('--foreground', '#111827'),
          filter: (item: TooltipItem<ChartType>) => Number(item.parsed.y) !== 0,
          callbacks: {
            label: (item: TooltipItem<ChartType>) =>
              (item.dataset.label ?? '') + ': ' + unit(Number(item.parsed.y)),
            footer: (items: TooltipItem<ChartType>[]) =>
              'Jami: ' + unit(items.reduce((sum, i) => sum + Number(i.parsed.y), 0)),
          },
        },
      },
      scales: {
        x: { stacked: true, grid: { display: false }, ticks: ticks(12) },
        y: {
          stacked: true,
          beginAtZero: true,
          grid: grid(),
          ticks: { ...ticks(12), precision: 0, callback: (value) => axis(Number(value)) },
        },
      },
    },
  };
}

/**
 * One canvas, one Chart, rebuilt whenever the configuration changes — the same shape as
 * `ChartBase` in `@ui/charts`, kept local because the configurations are page-specific.
 */
// `relative` is load-bearing — see the note on CANVAS_TEMPLATE in `ui/charts.ts`.
@Component({
  selector: 'app-sub-stats-chart',
  template: `
    <div class="relative w-full min-w-0" [style.height.px]="height()">
      <canvas #canvas></canvas>
    </div>
  `,
  host: { class: 'contents' },
})
export class SubStatsChart {
  readonly height = input(280);
  readonly config = input.required<ChartConfiguration>();

  private readonly canvas = viewChild<ElementRef<HTMLCanvasElement>>('canvas');

  constructor() {
    effect((onCleanup) => {
      const element = this.canvas()?.nativeElement;
      const config = this.config();
      if (!element) return;
      const chart = new Chart(element, config);
      onCleanup(() => chart.destroy());
    });
  }
}

@Component({
  selector: 'app-admin-subscription-stats-page',
  imports: [Button, Icon, SubStatsChart, ...CARD, ...TABLE],
  host: { class: 'block space-y-6' },
  template: `
    @if (loading()) {
      <div class="flex h-64 items-center justify-center text-muted-foreground">Yuklanmoqda...</div>
    } @else if (!stats()) {
      <div class="flex h-64 flex-col items-center justify-center gap-3">
        <p class="text-destructive">Ma'lumotlarni yuklashda xatolik yuz berdi.</p>
        <button appButton variant="outline" size="sm" (click)="reload()">Qayta urinish</button>
      </div>
    } @else {
      <div>
        <h1 class="text-2xl font-bold">Obuna statistikasi</h1>
        <p class="mt-1 text-sm text-muted-foreground">
          Obunachilar va sotuvlar tahlili — Payme, admin panel va jadvaldagi sotuvlar birga
        </p>
      </div>

      <!-- KPI tiles -->
      <div class="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <div appCard>
          <div appCardHeader class="flex flex-row items-center justify-between pb-2">
            <h3 appCardTitle class="text-sm font-medium text-muted-foreground">Faol obunachilar</h3>
            <div class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/10">
              <svg [appIcon]="Users" class="h-5 w-5 text-primary"></svg>
            </div>
          </div>
          <div appCardContent>
            <p class="text-3xl font-bold tabular-nums">{{ activeTotal() }}</p>
            <p class="mt-1 text-xs text-muted-foreground">
              Obunasi yoki to'langan muddati hali tugamagan odamlar
            </p>
            <p class="mt-1 text-xs text-muted-foreground">{{ activeSplit() }}</p>
            @if (trialsNote()) {
              <p class="mt-1 text-xs text-muted-foreground">{{ trialsNote() }}</p>
            }
          </div>
        </div>

        <div appCard>
          <div appCardHeader class="flex flex-row items-center justify-between pb-2">
            <h3 appCardTitle class="text-sm font-medium text-muted-foreground">Bu oy sotuvlar</h3>
            <div class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/10">
              <svg [appIcon]="TrendingUp" class="h-5 w-5 text-primary"></svg>
            </div>
          </div>
          <div appCardContent>
            <p class="text-3xl font-bold tabular-nums">{{ monthSales() }}</p>
            <p class="mt-1 text-xs text-muted-foreground">{{ monthRevenueLine() }}</p>
            <p class="mt-1 text-xs text-muted-foreground">{{ trialsStartedLine() }}</p>
          </div>
        </div>

        <div appCard>
          <div appCardHeader class="flex flex-row items-center justify-between pb-2">
            <h3 appCardTitle class="text-sm font-medium text-muted-foreground">Jami daromad</h3>
            <div class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/10">
              <svg [appIcon]="DollarSign" class="h-5 w-5 text-primary"></svg>
            </div>
          </div>
          <div appCardContent>
            <p class="text-xl font-bold leading-tight tabular-nums">{{ totalRevenue() }}</p>
            <p class="mt-1 text-xs text-muted-foreground">{{ revenueSplit().payme }}</p>
            <p class="mt-1 text-xs text-muted-foreground">{{ revenueSplit().manual }}</p>
          </div>
        </div>

        <div appCard>
          <div appCardHeader class="flex flex-row items-center justify-between pb-2">
            <h3 appCardTitle class="text-sm font-medium text-muted-foreground">Jami sotuvlar</h3>
            <div class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/10">
              <svg [appIcon]="Receipt" class="h-5 w-5 text-primary"></svg>
            </div>
          </div>
          <div appCardContent>
            <p class="text-3xl font-bold tabular-nums">{{ salesTotal() }}</p>
            <p class="mt-1 text-xs text-muted-foreground">{{ salesSplit() }}</p>
          </div>
        </div>
      </div>

      <!-- By source -->
      <div appCard>
        <div appCardHeader>
          <h3 appCardTitle class="text-base">Manbalar bo'yicha</h3>
          <p appCardDescription>
            Har bir manbadan jami sotuvlar, daromad va hozir faol obunachilar (admin berganlar ham)
          </p>
        </div>
        <div appCardContent>
          <div appTableWrapper>
            <table appTable>
              <thead appTableHeader>
                <tr appTableRow>
                  <th appTableHead>Manba</th>
                  <th appTableHead class="text-right">Sotuvlar</th>
                  <th appTableHead class="text-right">Daromad</th>
                  <th appTableHead class="text-right">Hozir faol</th>
                </tr>
              </thead>
              <tbody appTableBody>
                @for (row of sourceRows(); track row.key) {
                  <tr appTableRow>
                    <td appTableCell class="font-medium">
                      <span class="flex items-center gap-2">
                        @if (row.color) {
                          <span class="h-2 w-2 shrink-0 rounded-full" [style.background]="row.color"></span>
                        } @else {
                          <span class="h-2 w-2 shrink-0 rounded-full border border-muted-foreground"></span>
                        }
                        {{ row.label }}
                      </span>
                    </td>
                    <td appTableCell class="text-right tabular-nums">{{ row.sales }}</td>
                    <td appTableCell class="whitespace-nowrap text-right tabular-nums">{{ row.revenue }}</td>
                    <td appTableCell class="text-right tabular-nums">{{ row.active }}</td>
                  </tr>
                }
              </tbody>
              <tfoot appTableFooter>
                <tr appTableRow>
                  <td appTableCell>Jami</td>
                  <td appTableCell class="text-right tabular-nums">{{ sourceTotals().sales }}</td>
                  <td appTableCell class="whitespace-nowrap text-right tabular-nums">
                    {{ sourceTotals().revenue }}
                  </td>
                  <td appTableCell class="text-right tabular-nums">{{ sourceTotals().active }}</td>
                </tr>
              </tfoot>
            </table>
          </div>
          <div class="mt-3 space-y-1 text-xs text-muted-foreground">
            @if (trialsNote()) {
              <p>{{ trialsNote() }}.</p>
            }
            <p>Admin panel va Jadval qatorlari birga «Qo'lda sotuvlar» sahifasidagi jami bilan bir xil.</p>
          </div>
        </div>
      </div>

      <!-- Sales per month -->
      <div appCard>
        <div
          appCardHeader
          class="flex flex-col gap-2 pb-2 sm:flex-row sm:items-center sm:justify-between"
        >
          <h3 appCardTitle class="text-base">Har oyda sotuvlar soni (so'nggi 12 oy)</h3>
          <div class="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
            @for (s of sources; track s.key) {
              <span class="flex items-center gap-1.5">
                <span class="h-2 w-2 shrink-0 rounded-full" [style.background]="s.color"></span>
                {{ s.label }}
              </span>
            }
          </div>
        </div>
        <div appCardContent>
          <app-sub-stats-chart [height]="280" [config]="salesConfig()" />
          @if (undatedSalesNote()) {
            <p class="mt-3 text-xs text-muted-foreground">{{ undatedSalesNote() }}</p>
          }
          <details class="mt-4">
            <summary class="cursor-pointer text-sm font-medium text-muted-foreground hover:text-foreground">
              Oylar bo'yicha raqamlar
            </summary>
            <div appTableWrapper class="mt-2">
              <table appTable>
                <thead appTableHeader>
                  <tr appTableRow>
                    <th appTableHead>Oy</th>
                    @for (s of sources; track s.key) {
                      <th appTableHead class="text-right">{{ s.label }}</th>
                    }
                    <th appTableHead class="text-right">Jami</th>
                  </tr>
                </thead>
                <tbody appTableBody>
                  @for (row of salesMonthRows(); track row.key) {
                    <tr appTableRow>
                      <td appTableCell class="whitespace-nowrap font-medium">{{ row.month }}</td>
                      @for (value of row.values; track $index) {
                        <td appTableCell class="text-right tabular-nums">{{ value }}</td>
                      }
                      <td appTableCell class="text-right font-medium tabular-nums">{{ row.total }}</td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
          </details>
        </div>
      </div>

      <!-- Revenue per month -->
      <div appCard>
        <div
          appCardHeader
          class="flex flex-col gap-2 pb-2 sm:flex-row sm:items-center sm:justify-between"
        >
          <h3 appCardTitle class="text-base">Oylik daromad (so'm, so'nggi 12 oy)</h3>
          <div class="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
            @for (s of sources; track s.key) {
              <span class="flex items-center gap-1.5">
                <span class="h-2 w-2 shrink-0 rounded-full" [style.background]="s.color"></span>
                {{ s.label }}
              </span>
            }
          </div>
        </div>
        <div appCardContent>
          <app-sub-stats-chart [height]="280" [config]="revenueConfig()" />
          @if (undatedRevenueNote()) {
            <p class="mt-3 text-xs text-muted-foreground">{{ undatedRevenueNote() }}</p>
          }
          <details class="mt-4">
            <summary class="cursor-pointer text-sm font-medium text-muted-foreground hover:text-foreground">
              Oylar bo'yicha raqamlar
            </summary>
            <div appTableWrapper class="mt-2">
              <table appTable>
                <thead appTableHeader>
                  <tr appTableRow>
                    <th appTableHead>Oy</th>
                    @for (s of sources; track s.key) {
                      <th appTableHead class="text-right">{{ s.label }}</th>
                    }
                    <th appTableHead class="text-right">Jami</th>
                  </tr>
                </thead>
                <tbody appTableBody>
                  @for (row of revenueMonthRows(); track row.key) {
                    <tr appTableRow>
                      <td appTableCell class="whitespace-nowrap font-medium">{{ row.month }}</td>
                      @for (value of row.values; track $index) {
                        <td appTableCell class="whitespace-nowrap text-right tabular-nums">{{ value }}</td>
                      }
                      <td appTableCell class="whitespace-nowrap text-right font-medium tabular-nums">
                        {{ row.total }}
                      </td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
          </details>
        </div>
      </div>

      <!-- Plans and time remaining -->
      <div class="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div appCard>
          <div appCardHeader class="pb-2">
            <h3 appCardTitle class="text-base">Obuna rejalari taqsimoti</h3>
            <p appCardDescription>Faol obunachilar, tarif bo'yicha</p>
          </div>
          <div appCardContent>
            @if (planEmpty()) {
              <p class="py-10 text-center text-sm text-muted-foreground">Ma'lumot yo'q</p>
            } @else {
              <app-sub-stats-chart [height]="240" [config]="planConfig()" />
              <details class="mt-4">
                <summary class="cursor-pointer text-sm font-medium text-muted-foreground hover:text-foreground">
                  Raqamlar
                </summary>
                <div appTableWrapper class="mt-2">
                  <table appTable>
                    <thead appTableHeader>
                      <tr appTableRow>
                        <th appTableHead>Tarif</th>
                        <th appTableHead class="text-right">Obunachilar</th>
                      </tr>
                    </thead>
                    <tbody appTableBody>
                      @for (row of planRows(); track row.key) {
                        <tr appTableRow>
                          <td appTableCell class="font-medium">{{ row.name }}</td>
                          <td appTableCell class="text-right tabular-nums">{{ row.value }}</td>
                        </tr>
                      }
                    </tbody>
                  </table>
                </div>
              </details>
            }
          </div>
        </div>

        <div appCard>
          <div appCardHeader class="pb-2">
            <h3 appCardTitle class="text-base">Qolgan muddat</h3>
            <p appCardDescription>Faol obunachilarning kirishi yana qancha davom etadi</p>
          </div>
          <div appCardContent>
            @if (durationEmpty()) {
              <p class="py-10 text-center text-sm text-muted-foreground">Ma'lumot yo'q</p>
            } @else {
              <app-sub-stats-chart [height]="240" [config]="durationConfig()" />
              <details class="mt-4">
                <summary class="cursor-pointer text-sm font-medium text-muted-foreground hover:text-foreground">
                  Raqamlar
                </summary>
                <div appTableWrapper class="mt-2">
                  <table appTable>
                    <thead appTableHeader>
                      <tr appTableRow>
                        <th appTableHead>Qolgan muddat</th>
                        <th appTableHead class="text-right">Obunachilar</th>
                      </tr>
                    </thead>
                    <tbody appTableBody>
                      @for (row of durationRows(); track row.label) {
                        <tr appTableRow>
                          <td appTableCell class="font-medium">{{ row.label }}</td>
                          <td appTableCell class="text-right tabular-nums">{{ row.value }}</td>
                        </tr>
                      }
                    </tbody>
                  </table>
                </div>
              </details>
            }
            @if (avgNote()) {
              <p class="mt-3 text-xs text-muted-foreground">{{ avgNote() }}</p>
            }
          </div>
        </div>
      </div>

      <!-- What the numbers mean -->
      <div appCard class="border-dashed">
        <div appCardHeader class="pb-2">
          <h3 appCardTitle class="text-base">Bu raqamlar nimani anglatadi</h3>
        </div>
        <div appCardContent class="space-y-3 text-sm leading-relaxed text-muted-foreground">
          <p>
            <span class="font-medium text-foreground">Faol obunachilar — odamlar, sotuvlar emas.</span>
            Bir kishi bir necha marta sotib olgan bo'lsa ham bir marta sanaladi: Payme, admin panel va
            jadvaldagi yozuvlar email va telefon bo'yicha birlashtiriladi. «Faqat jadvalda» — jadvaldagi
            to'langan muddati hali tugamagan (oldindan to'laganlar ham), lekin platformada faol obunasi
            yo'q odamlar. Tugash sanasi yozilmagan jadval qatorlari faol hisoblanmaydi (odamning
            platformada obunasi bo'lsa, o'sha obuna bo'yicha sanaladi).
          </p>
          <p>
            <span class="font-medium text-foreground">Nega «Qo'lda sotuvlar» sahifasidagi son kattaroq.</span>
            U sahifa barcha vaqtdagi sotuvlarni sanaydi, muddati tugaganlarini ham. «Faol obunachilar» esa
            obunasi yoki to'langan muddati hali tugamagan odamlar. Admin panel va Jadval qatorlari birga
            o'sha sahifaning jami soni va summasiga teng.
          </p>
          <p>
            <span class="font-medium text-foreground">Bepul sinov haftasi to'lov emas.</span>
            Sinovdagilar «Faol obunachilar» soniga kirmaydi (eski sahifa ularni ham sanardi); soni alohida
            ko'rsatilgan.
          </p>
          <p>
            <span class="font-medium text-foreground">«Give Premium» — sotuv emas.</span>
            Admin bergan kirish daromad va sotuvlarga qo'shilmaydi, lekin «Faol obunachilar» soniga, tarif
            va «Qolgan muddat» grafiklariga kiradi; «Manbalar bo'yicha» bo'limida alohida «Admin bergan»
            qatorida ko'rsatiladi. O'sha odam admin panel yoki jadval orqali sotib olgan va muddati
            tugamagan bo'lsa, o'sha qatorda sanaladi.
          </p>
          <p>
            <span class="font-medium text-foreground">Sanasi yo'q sotuvlar.</span>
            Jami raqamlarga kiradi, oylik grafiklarda ko'rinmaydi. Bular asosan jadval qatorlari: «Qo'lda
            sotuvlar» sahifasi ularning «Kiritilgan» ustunida import kunini ko'rsatadi — bu sotuv sanasi
            emas. Oylik grafiklar so'nggi 12 oyni ko'rsatadi; undan eski sotuvlar faqat jami raqamlarda.
          </p>
          <p>
            <span class="font-medium text-foreground">Oylar Toshkent vaqti bilan.</span>
            Payme to'lovi pul o'tgan kun bo'yicha; qo'lda sotuv yozuvdagi sotuv sanasi bo'yicha (admin
            panelda — sotuv kiritilgan kun, jadvalda — jadvalning o'z sanasi).
          </p>
          <p>
            <span class="font-medium text-foreground">Qolgan muddat.</span>
            Faol obunachining kirishi yana necha oy davom etishi: o'rtacha kalendar oyida (30,4 kun), 3
            kungacha ortig'i hisobga olinmaydi, shuning uchun 1, 3, 6 va 12 oylik sotuv o'z ustuniga
            tushadi; cheksiz kirish «12+ oy»da. Eski sahifa bu yerda obuna boshlanganidan beri qancha vaqt
            o'tganini ko'rsatardi.
          </p>
          <p>
            <span class="font-medium text-foreground">O'chirilgan akkauntlar.</span>
            Payme to'lovlari o'chadi va daromaddan tushadi. Qo'lda sotuv yozuvi qoladi (shaxsiy
            ma'lumotlarsiz), lekin faol hisoblanmaydi.
          </p>
        </div>
      </div>
    }
  `,
})
export class AdminSubscriptionStatsPage {
  private readonly api = inject(ApiClient);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly DollarSign = DollarSign;
  protected readonly Receipt = Receipt;
  protected readonly TrendingUp = TrendingUp;
  protected readonly Users = Users;

  protected readonly sources = SOURCES;

  protected readonly stats = signal<SubStats | null>(null);
  protected readonly loading = signal(true);

  protected readonly activeTotal = computed(() => formatCount(this.stats()?.active.total ?? 0));
  protected readonly activeSplit = computed(() => {
    const a = this.stats()?.active;
    if (!a) return '';
    return (
      'Platformada obuna: ' +
      formatCount(a.subscriptions) +
      ' · Faqat jadvalda: ' +
      formatCount(a.sheet_only)
    );
  });
  /** The free week is not a payment, so it is named beside the payer count rather than in it. */
  protected readonly trialsNote = computed(() => {
    const n = this.stats()?.active.trials ?? 0;
    return n > 0 ? 'Sinov haftasidagi ' + formatCount(n) + ' kishi hisobga olinmagan' : '';
  });

  protected readonly monthSales = computed(() => formatCount(this.stats()?.this_month.sales ?? 0));
  protected readonly monthRevenueLine = computed(
    () => 'Daromad: ' + formatRevenue(this.stats()?.this_month.revenue_sum ?? 0),
  );
  protected readonly trialsStartedLine = computed(
    () =>
      'Bepul sinov haftasini boshlaganlar: ' +
      formatCount(this.stats()?.this_month.trials_started ?? 0),
  );

  protected readonly totalRevenue = computed(() =>
    formatRevenue(this.stats()?.total_revenue_sum ?? 0),
  );
  protected readonly revenueSplit = computed(() => {
    const r = this.stats()?.revenue ?? { payme: 0, admin_panel: 0, sheet: 0 };
    return {
      payme: 'Payme: ' + formatRevenue(r.payme),
      manual: "Qo'lda: " + formatRevenue(r.admin_panel + r.sheet),
    };
  });

  protected readonly salesTotal = computed(() => formatCount(this.stats()?.sales.total ?? 0));
  protected readonly salesSplit = computed(() => {
    const s = this.stats()?.sales;
    if (!s) return '';
    return 'Payme: ' + formatCount(s.payme) + " · Qo'lda: " + formatCount(s.admin_panel + s.sheet);
  });

  /**
   * One row per sale source, then the access that is not a sale: an admin's «Give Premium»
   * grant, and (only when there is any) a legacy subscription whose origin nobody recorded.
   */
  protected readonly sourceRows = computed<SourceRow[]>(() => {
    const data = this.stats();
    if (!data) return [];
    const by = data.active.by_source;
    const rows: SourceRow[] = SOURCES.map((s) => ({
      key: s.key,
      label: s.label,
      color: s.color,
      sales: formatCount(data.sales[s.key]),
      revenue: formatRevenue(data.revenue[s.key]),
      active: formatCount(by[s.key]),
    }));
    rows.push({
      key: 'admin_grant',
      label: 'Admin bergan («Give Premium»)',
      color: null,
      sales: '—',
      revenue: '—',
      active: formatCount(by.admin_grant),
    });
    if (by.other > 0) {
      rows.push({
        key: 'other',
        label: 'Boshqa (manbasi yozilmagan)',
        color: null,
        sales: '—',
        revenue: '—',
        active: formatCount(by.other),
      });
    }
    return rows;
  });

  protected readonly sourceTotals = computed(() => {
    const data = this.stats();
    return {
      sales: formatCount(data?.sales.total ?? 0),
      revenue: formatRevenue(data?.total_revenue_sum ?? 0),
      active: formatCount(data?.active.total ?? 0),
    };
  });

  protected readonly salesMonthRows = computed(() =>
    (this.stats()?.monthly_new_paid ?? []).map((r) => ({
      key: r.month,
      month: formatMonthLabel(r.month),
      values: SOURCES.map((s) => formatCount(r[s.key])),
      total: formatCount(r.count),
    })),
  );
  protected readonly revenueMonthRows = computed(() =>
    (this.stats()?.monthly_revenue ?? []).map((r) => ({
      key: r.month,
      month: formatMonthLabel(r.month),
      values: SOURCES.map((s) => formatRevenue(r[s.key])),
      total: formatRevenue(r.revenue_sum),
    })),
  );

  /** Almost every sheet row has no sale date: it is in the totals, and no month can show it. */
  protected readonly undatedSalesNote = computed(() => {
    const n = this.stats()?.undated.count ?? 0;
    return n > 0
      ? "Sanasi yo'q " +
          formatCount(n) +
          " ta sotuv bu grafikda ko'rinmaydi, lekin jami raqamlarga kirgan." +
          UNDATED_IMPORT_NOTE
      : '';
  });
  protected readonly undatedRevenueNote = computed(() => {
    const u = this.stats()?.undated;
    if (!u || u.count === 0) return '';
    return (
      "Sanasi yo'q " +
      formatCount(u.count) +
      ' ta sotuv (' +
      formatRevenue(u.revenue_sum) +
      ") bu grafikda ko'rinmaydi, lekin jami daromadga kirgan." +
      UNDATED_IMPORT_NOTE
    );
  });

  protected readonly salesConfig = computed<ChartConfiguration>(() => {
    const rows = this.stats()?.monthly_new_paid ?? [];
    return sourceBars(
      rows.map((r) => formatMonthLabel(r.month)),
      rows,
      formatCount,
      formatCount,
    );
  });

  /** The same stacks in whole so'm; the axis abbreviates (1.5M, 12K), the tooltip does not. */
  protected readonly revenueConfig = computed<ChartConfiguration>(() => {
    const rows = (this.stats()?.monthly_revenue ?? []).map((r) => ({
      month: r.month,
      payme: Math.floor(r.payme / 100),
      admin_panel: Math.floor(r.admin_panel / 100),
      sheet: Math.floor(r.sheet / 100),
    }));
    return sourceBars(
      rows.map((r) => formatMonthLabel(r.month)),
      rows,
      (v) => v.toLocaleString('ru-RU') + " so'm",
      abbreviate,
    );
  });

  protected readonly planRows = computed(() => {
    const dist = this.stats()?.plan_distribution ?? {};
    const keys = [
      ...PLAN_ORDER.filter((k) => k in dist),
      ...Object.keys(dist).filter((k) => !PLAN_ORDER.includes(k)),
    ];
    return keys.map((k) => ({
      key: k,
      name: PLAN_LABELS[k] ?? k.charAt(0).toUpperCase() + k.slice(1),
      count: dist[k] ?? 0,
      value: formatCount(dist[k] ?? 0),
    }));
  });
  protected readonly planEmpty = computed(() => this.planRows().every((r) => r.count === 0));

  protected readonly durationRows = computed(() =>
    (this.stats()?.duration_buckets ?? []).map((b) => ({ ...b, value: formatCount(b.count) })),
  );
  protected readonly durationEmpty = computed(() =>
    this.durationRows().every((r) => r.count === 0),
  );

  protected readonly avgNote = computed(() => {
    const avg = this.stats()?.avg_sub_days ?? 0;
    // The server's average reads platform subscriptions only; the sheet's rows never enter it.
    return avg > 0
      ? "Platformadagi obunalarning o'rtacha uzunligi (Payme, admin panel va «Give Premium»; " +
          'jadval sotuvlari kirmaydi) — ' +
          formatDays(avg) +
          '. Faqat sinov haftasidagilar hisobga olinmagan.'
      : '';
  });

  /** A single series, so navy and no legend: the card title names it. */
  protected readonly planConfig = computed<ChartConfiguration>(() => {
    const rows = this.planRows();
    const navy = token('--primary', '#00356B');
    return {
      type: 'bar',
      data: {
        labels: rows.map((r) => r.name),
        datasets: [
          {
            label: 'Obunachilar',
            data: rows.map((r) => r.count),
            backgroundColor: navy,
            hoverBackgroundColor: navy,
            borderRadius: 4,
            maxBarThickness: 24,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        layout: { padding: { top: 10, right: 10, left: 0, bottom: 0 } },
        plugins: {
          legend: { display: false },
          tooltip: {
            ...tooltipStyle(false),
            callbacks: {
              label: (item: TooltipItem<ChartType>) => 'Obunachilar: ' + item.formattedValue,
            },
          },
        },
        scales: {
          x: { grid: { display: false }, ticks: ticks(13) },
          y: { beginAtZero: true, grid: grid(), ticks: { ...ticks(12), precision: 0 } },
        },
      },
    };
  });

  /** Horizontal bars, square at the baseline; only the vertical gridlines are drawn. */
  protected readonly durationConfig = computed<ChartConfiguration>(() => {
    const rows = this.durationRows();
    const navy = token('--primary', '#00356B');
    return {
      type: 'bar',
      data: {
        labels: rows.map((r) => r.label),
        datasets: [
          {
            label: 'Obunachilar',
            data: rows.map((r) => r.count),
            backgroundColor: navy,
            hoverBackgroundColor: navy,
            borderRadius: 4,
            maxBarThickness: 24,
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
              label: (item: TooltipItem<ChartType>) => 'Obunachilar: ' + item.formattedValue,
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

  constructor() {
    this.load();
  }

  /** The error branch had no way back other than a page reload. */
  protected reload(): void {
    this.loading.set(true);
    this.load();
  }

  private load(): void {
    this.api
      .get<SubStats>('/analytics/admin/subscription-stats')
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (data) => {
          this.stats.set(data);
          this.loading.set(false);
        },
        error: () => this.loading.set(false),
      });
  }
}

/** The revenue axis' tickFormatter: 1_500_000 → "1.5M", 12_000 → "12K". */
function abbreviate(v: number): string {
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(0)}K`;
  return String(v);
}

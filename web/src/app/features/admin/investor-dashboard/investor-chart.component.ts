import {
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  untracked,
  viewChild,
} from '@angular/core';
import {
  BarController,
  BarElement,
  CategoryScale,
  Chart,
  Filler,
  Legend,
  LineController,
  LineElement,
  LinearScale,
  PointElement,
  Tooltip,
  type ChartConfiguration,
  type ChartDataset,
  type TooltipItem,
} from 'chart.js';

/**
 * The investor dashboard's one chart: bars or lines on a single value axis, drawn in the
 * dashboard's own quiet style rather than the admin pages' token colours.
 *
 * Local rather than `@ui/charts` or the promo-codes chart, like every chart this app draws per
 * page: the shared wrappers bake in their own formatters, and importing another page's file would
 * pull its chunk into this route for a few small functions.
 *
 * The chart is built once and then *moved*: a new period swaps the numbers inside the existing
 * datasets and calls `chart.update()`, so the bars and lines travel to their new values instead of
 * the canvas blanking and redrawing from zero. Only a change of kind (bar to line, stacked,
 * horizontal, unit, number of series) builds a new chart.
 */

Chart.register(
  LineController,
  BarController,
  LineElement,
  BarElement,
  PointElement,
  CategoryScale,
  LinearScale,
  Tooltip,
  Legend,
  Filler,
);

export interface InvestorChartDataset {
  label: string;
  data: (number | null)[];
  color: string;
  fill?: boolean;
}

type ChartFormat = 'number' | 'som' | 'percent';

const INK = '#0B1F33';
const BODY = '#334155';
const MUTED = '#64748B';
const HAIRLINE = '#E3E8F0';
const SURFACE = '#FFFFFF';

const WHOLE = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const ONE_DECIMAL = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });
const COMPACT = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });

/** A tooltip is where a reader checks a figure, so it gets the exact number with its unit. */
function exact(value: number, format: ChartFormat): string {
  if (format === 'som') return WHOLE.format(value) + ' UZS';
  if (format === 'percent') return ONE_DECIMAL.format(value) + '%';
  return ONE_DECIMAL.format(value);
}

/** An axis tick only has to place the plot: 12,400,000 so'm reads "12.4M". */
function tick(value: number, format: ChartFormat): string {
  if (format === 'percent') return ONE_DECIMAL.format(value) + '%';
  return COMPACT.format(value);
}

function withAlpha(hex: string, alpha: number): string {
  const value = hex.replace('#', '');
  const r = parseInt(value.slice(0, 2), 16);
  const g = parseInt(value.slice(2, 4), 16);
  const b = parseInt(value.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/** The number a tooltip row stands for; null for a gap, which is not the same thing as zero. */
function valueOf(item: TooltipItem<'bar' | 'line'>): number | null {
  const raw = item.raw;
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
}

function reducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false)
  );
}

/**
 * `relative` on the wrapper is load-bearing. In responsive mode Chart.js measures the canvas's
 * parent and writes an inline pixel width onto the canvas; with a statically positioned parent
 * that canvas feeds its own width back into the layout, so the grid column around it can grow but
 * never narrow again. `min-w-0` keeps what growth does escape from widening flex ancestors.
 */
@Component({
  selector: 'app-investor-chart',
  template: `
    <div
      class="relative w-full min-w-0"
      role="img"
      [attr.aria-label]="ariaLabel()"
      [style.height.px]="height()"
    >
      <canvas #canvas></canvas>
    </div>
  `,
  host: { class: 'block min-w-0' },
})
export class InvestorChartComponent {
  readonly type = input.required<'bar' | 'line'>();
  readonly labels = input.required<string[]>();
  readonly datasets = input.required<InvestorChartDataset[]>();
  readonly stacked = input(false);
  readonly horizontal = input(false);
  readonly yFormat = input<'number' | 'som' | 'percent'>('number');
  readonly ariaLabel = input.required<string>();
  readonly height = input(256);

  private readonly canvas = viewChild.required<ElementRef<HTMLCanvasElement>>('canvas');
  private chart: Chart<'bar' | 'line', (number | null)[], string> | null = null;

  /** Everything that decides how the chart is built, as opposed to what it shows. */
  private readonly shape = computed(() =>
    [this.type(), this.stacked(), this.horizontal(), this.yFormat(), this.datasets().length].join(
      '|',
    ),
  );
  /** The shape the live chart was built with. */
  private builtShape = '';

  constructor() {
    // The canvas has no size until it is in the DOM, so the first draw waits for the render.
    afterNextRender(() => this.create());

    // Read every input up front so the effect tracks them all, then touch the chart untracked.
    // Before the first render there is no chart yet and this does nothing: `create` will read
    // whatever the inputs say by then.
    effect(() => {
      const labels = this.labels();
      const datasets = this.datasets();
      const shape = this.shape();
      untracked(() => this.sync(labels, datasets, shape));
    });

    inject(DestroyRef).onDestroy(() => {
      this.chart?.destroy();
      this.chart = null;
    });
  }

  private create(): void {
    this.chart?.destroy();
    this.chart = new Chart(this.canvas().nativeElement, this.config());
    this.builtShape = this.shape();
  }

  private sync(labels: string[], datasets: InvestorChartDataset[], shape: string): void {
    const chart = this.chart;
    if (!chart) return;
    if (shape !== this.builtShape) {
      this.create();
      return;
    }
    // New values into the same dataset objects: Chart.js keeps the elements and animates them
    // from where they stand to where the new period puts them.
    chart.data.labels = [...labels];
    datasets.forEach((set, i) => {
      const target = chart.data.datasets[i];
      if (target) Object.assign(target, this.dataset(set, labels.length));
    });
    chart.update(reducedMotion() ? 'none' : undefined);
  }

  private dataset(
    set: InvestorChartDataset,
    points: number,
  ): ChartDataset<'bar' | 'line', (number | null)[]> {
    if (this.type() === 'line') {
      return {
        label: set.label,
        data: [...set.data],
        borderColor: set.color,
        backgroundColor: set.fill ? withAlpha(set.color, 0.1) : set.color,
        fill: set.fill ? 'origin' : false,
        borderWidth: 2,
        // Monotone rather than a plain tension: smooth, but it never invents a peak or a dip
        // between two points that the data does not have.
        cubicInterpolationMode: 'monotone',
        // A lone point would be invisible as a line, so it gets a dot.
        pointRadius: points === 1 ? 3 : 0,
        pointHoverRadius: 4,
        pointHitRadius: 8,
        pointBackgroundColor: set.color,
        pointBorderColor: set.color,
        pointHoverBackgroundColor: set.color,
        pointHoverBorderColor: SURFACE,
        pointHoverBorderWidth: 2,
        spanGaps: false,
      };
    }
    const stacked = this.stacked();
    const gap = this.horizontal()
      ? { top: 0, right: 2, bottom: 0, left: 0 }
      : { top: 2, right: 0, bottom: 0, left: 0 };
    return {
      label: set.label,
      data: [...set.data],
      backgroundColor: set.color,
      hoverBackgroundColor: set.color,
      // A numeric radius on a stack rounds only its outer end; `start` keeps the baseline square.
      borderRadius: 4,
      borderSkipped: 'start',
      maxBarThickness: 28,
      // Stacked segments are parted by a 2px line of the card's own white, so neighbouring
      // colours never touch.
      borderColor: SURFACE,
      hoverBorderColor: SURFACE,
      borderWidth: stacked ? gap : 0,
    };
  }

  private config(): ChartConfiguration<'bar' | 'line', (number | null)[], string> {
    const format = this.yFormat();
    const stacked = this.stacked();
    const horizontal = this.horizontal();
    const labels = this.labels();
    const datasets = this.datasets();

    const valueAxis = {
      stacked,
      beginAtZero: true,
      border: { display: false },
      grid: { color: HAIRLINE, drawTicks: false },
      ticks: {
        color: MUTED,
        font: { size: 11 },
        padding: 8,
        maxTicksLimit: 6,
        // Counts and so'm are whole; a "0.5 students" gridline would be a lie.
        precision: format === 'percent' ? undefined : 0,
        callback: (value: string | number) => tick(Number(value), format),
      },
    };
    const categoryAxis = {
      stacked,
      border: { color: HAIRLINE },
      grid: { display: false },
      ticks: {
        color: MUTED,
        font: { size: 11 },
        maxRotation: 0,
        // A funnel's few stages must all be named; a long day-by-day axis may thin its labels.
        autoSkip: !horizontal,
        autoSkipPadding: 16,
      },
    };

    return {
      type: this.type(),
      data: {
        labels: [...labels],
        datasets: datasets.map((set) => this.dataset(set, labels.length)),
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        indexAxis: horizontal ? 'y' : 'x',
        animation: reducedMotion() ? false : { duration: 450, easing: 'easeOutCubic' },
        layout: { padding: { top: 4, right: 8, bottom: 0, left: 0 } },
        interaction: { mode: 'index', intersect: false, axis: horizontal ? 'y' : 'x' },
        // One value axis, always: two measures of different scale get two charts, never two axes.
        scales: horizontal ? { x: valueAxis, y: categoryAxis } : { x: categoryAxis, y: valueAxis },
        plugins: {
          // A single series is named by its card's title; a legend box would only repeat it.
          legend: {
            display: datasets.length >= 2,
            position: 'top',
            align: 'start',
            labels: {
              color: BODY,
              font: { size: 12 },
              usePointStyle: true,
              pointStyle: 'rectRounded',
              boxWidth: 10,
              boxHeight: 10,
              padding: 16,
            },
          },
          tooltip: {
            backgroundColor: SURFACE,
            titleColor: INK,
            bodyColor: BODY,
            // Chart.js paints the footer white by default, which vanishes on a white tooltip.
            footerColor: INK,
            borderColor: HAIRLINE,
            borderWidth: 1,
            cornerRadius: 8,
            padding: 10,
            boxPadding: 4,
            usePointStyle: true,
            titleFont: { weight: 600 },
            footerFont: { weight: 600 },
            // Gaps never show as rows. In a stack, empty segments drop out too, unless the whole
            // column is empty - then its first row stays, so the tooltip still says "0".
            filter: (
              item: TooltipItem<'bar' | 'line'>,
              index: number,
              items: TooltipItem<'bar' | 'line'>[],
            ) => {
              const value = valueOf(item);
              if (value === null) return false;
              if (!stacked || value !== 0) return true;
              return (
                items.every((other) => !valueOf(other)) &&
                items.findIndex((other) => valueOf(other) !== null) === index
              );
            },
            callbacks: {
              label: (item: TooltipItem<'bar' | 'line'>) =>
                `${item.dataset.label ?? ''}: ${exact(valueOf(item) ?? 0, format)}`,
              labelColor: (item: TooltipItem<'bar' | 'line'>) => {
                const color = this.datasets()[item.datasetIndex]?.color ?? INK;
                return {
                  borderColor: color,
                  backgroundColor: color,
                  borderWidth: 0,
                  borderRadius: 2,
                };
              },
              labelPointStyle: () => ({ pointStyle: 'rectRounded' as const, rotation: 0 }),
              footer: (items: TooltipItem<'bar' | 'line'>[]) => {
                if (!stacked || items.length < 2) return '';
                const total = items.reduce((sum, item) => sum + (valueOf(item) ?? 0), 0);
                return `Total: ${exact(total, format)}`;
              },
            },
          },
        },
      },
    };
  }
}

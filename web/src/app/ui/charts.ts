import {
  Component,
  Directive,
  ElementRef,
  computed,
  effect,
  inject,
  input,
  viewChild,
} from '@angular/core';
import {
  BarController,
  BarElement,
  CategoryScale,
  Chart,
  Filler,
  LineController,
  LineElement,
  LinearScale,
  PointElement,
  Tooltip,
  type ChartConfiguration,
  type ChartDataset,
  type TooltipItem,
} from 'chart.js';
import { ThemeStore } from '@core/theme';

/**
 * Port of frontend/src/components/ui/charts/index.tsx.
 *
 * **Deviation: Recharts → Chart.js.** Recharts is a React renderer — its chart *is* a React
 * tree — so there is nothing to hand-port, only to re-specify. Chart.js draws to a canvas and
 * knows nothing about any framework, which makes ChartBase below the whole of the Angular
 * side. The plan named ng2-charts; that package is only this wrapper, so it is not worth a
 * dependency whose Angular-version support we would then have to track.
 *
 * The look is re-specified option for option. Two things cannot carry across: Recharts drew
 * its tooltip as a DOM node with a CSS box-shadow, while Chart.js paints the tooltip on the
 * canvas (same white fill, hairline border and 8px radius, no shadow); and Recharts' fixed
 * 80px label gutter on the domain chart becomes Chart.js' own label measurement.
 */
Chart.register(
  LineController,
  BarController,
  LineElement,
  PointElement,
  BarElement,
  CategoryScale,
  LinearScale,
  Tooltip,
  Filler,
);

export interface ChartSeries {
  name: string;
  data: number[];
}

export interface DomainPerformanceRow {
  domain: string;
  correct: number;
  total: number;
  percentage: number;
}

const DEFAULT_HEIGHT = 300;
const LINE_COLORS = ['#3b82f6', '#10b981', '#f59e0b'];
const AREA_COLORS = ['#3b82f6'];
/**
 * Everything the chart draws that is not data. Light is Recharts' look, re-specified: its
 * <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />, grey ticks, and the white tooltip
 * card it drew as a DOM node and Chart.js paints on the canvas. Dark is the same chart on the
 * student area's dark ground (styles.css `.dark`): grid on --border, ticks on
 * --muted-foreground, the tooltip on --popover.
 */
interface Ink {
  grid: string;
  tick: string;
  tipBg: string;
  tipTitle: string;
  tipBody: string;
  tipBorder: string;
}

const LIGHT_INK: Ink = {
  grid: '#e5e7eb',
  tick: '#6b7280',
  tipBg: '#ffffff',
  tipTitle: '#111827',
  tipBody: '#374151',
  tipBorder: '#e5e7eb',
};

const DARK_INK: Ink = {
  grid: '#172a42',
  tick: '#93a6bf',
  tipBg: '#0d1d31',
  tipTitle: '#eef3fa',
  tipBody: '#c2cfe0',
  tipBorder: '#22395a',
};

function chrome(ink: Ink) {
  const grid = { color: ink.grid, borderDash: [3, 3] };
  return {
    grid,
    /** Same grid, plus Recharts' tickLine={false} — Chart.js draws tick marks unless told not to. */
    gridNoTicks: { ...grid, tickLength: 0 },
    axisLine: { color: ink.grid },
    ticks: (size: number) => ({ color: ink.tick, font: { size } }),
    tooltipStyle: {
      backgroundColor: ink.tipBg,
      titleColor: ink.tipTitle,
      bodyColor: ink.tipBody,
      borderColor: ink.tipBorder,
      borderWidth: 1,
      cornerRadius: 8,
      padding: 10,
    } as const,
  };
}

/**
 * Base for the four charts: owns the canvas, builds the Chart once the inputs have data, and
 * throws it away on destroy or on any input change. Rebuilding rather than patching keeps the
 * whole configuration in one place, and at these sizes costs nothing — a theme flip included.
 */
@Directive()
abstract class ChartBase {
  readonly height = input(DEFAULT_HEIGHT);

  protected readonly canvas = viewChild<ElementRef<HTMLCanvasElement>>('canvas');

  private readonly theme = inject(ThemeStore);
  /** Read inside config(), so flipping the theme rebuilds the chart in the new ink. */
  protected readonly chrome = computed(() => chrome(this.theme.dark() ? DARK_INK : LIGHT_INK));

  /** Null while there is nothing to draw, which is also when the empty state is showing. */
  protected abstract config(): ChartConfiguration | null;

  constructor() {
    effect((onCleanup) => {
      const element = this.canvas()?.nativeElement;
      const config = this.config();
      if (!element || !config) return;
      const chart = new Chart(element, config);
      onCleanup(() => chart.destroy());
    });
  }
}

/** The placeholder each chart falls back to, sized like the chart it stands in for. */
const EMPTY_TEMPLATE = `
    <div
      class="flex items-center justify-center bg-muted/20 rounded-lg"
      [style.height.px]="height()"
      [style.min-height.px]="height()"
    >
      <span class="text-muted-foreground text-sm">{{ emptyText }}</span>
    </div>
  `;

/**
 * `relative` is Chart.js' own requirement, not decoration: in responsive mode it measures the
 * PARENT and then writes an inline pixel width onto the canvas. Statically positioned, that
 * canvas is an in-flow replaced element with a definite width, so it feeds its own size back
 * into the layout that produced it — the container can only grow. `min-w-0` stops what growth
 * does escape from widening the flex ancestors.
 */
const CANVAS_TEMPLATE = `
    <div class="relative w-full min-w-0" [style.height.px]="height()">
      <canvas #canvas></canvas>
    </div>
  `;

@Component({
  selector: 'app-line-chart',
  template: `@if (isEmpty()) {
      ${EMPTY_TEMPLATE}
    } @else {
      ${CANVAS_TEMPLATE}
    }`,
  host: { class: 'contents' },
})
export class LineChart extends ChartBase {
  readonly series = input<ChartSeries[]>([]);
  readonly categories = input<string[]>([]);
  readonly colors = input<string[]>(LINE_COLORS);

  protected readonly emptyText = 'No data available';
  protected readonly isEmpty = computed(() => {
    const series = this.series();
    return series.length === 0 || !series[0].data || series[0].data.length === 0;
  });

  protected config(): ChartConfiguration | null {
    if (this.isEmpty()) return null;
    const { gridNoTicks, axisLine, ticks, tooltipStyle } = this.chrome();
    const colors = this.colors();
    const categories = this.categories();

    const datasets: ChartDataset<'line'>[] = this.series().map((series, i) => {
      const color = colors[i % colors.length];
      return {
        label: series.name,
        data: categories.map((_, index) => series.data[index] ?? 0),
        borderColor: color,
        backgroundColor: color,
        borderWidth: 3,
        // Recharts' type="monotone", by the same name in Chart.js.
        cubicInterpolationMode: 'monotone',
        pointRadius: 4,
        pointBorderWidth: 2,
        pointBackgroundColor: color,
        pointBorderColor: color,
        pointHoverRadius: 6,
      };
    });

    return {
      type: 'line',
      data: { labels: categories, datasets },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        layout: { padding: { top: 5, right: 20, left: 0, bottom: 5 } },
        interaction: { mode: 'index', intersect: false },
        plugins: { legend: { display: false }, tooltip: tooltipStyle },
        scales: {
          x: { grid: gridNoTicks, border: axisLine, ticks: ticks(12) },
          y: { beginAtZero: true, grid: gridNoTicks, border: axisLine, ticks: ticks(12) },
        },
      },
    };
  }
}

@Component({
  selector: 'app-area-chart',
  template: `@if (isEmpty()) {
      ${EMPTY_TEMPLATE}
    } @else {
      ${CANVAS_TEMPLATE}
    }`,
  host: { class: 'contents' },
})
export class AreaChart extends ChartBase {
  readonly series = input<ChartSeries[]>([]);
  readonly categories = input<string[]>([]);
  readonly colors = input<string[]>(AREA_COLORS);

  protected readonly emptyText = 'No data available';
  protected readonly isEmpty = computed(() => {
    const series = this.series();
    return series.length === 0 || !series[0].data || series[0].data.length === 0;
  });

  protected config(): ChartConfiguration | null {
    if (this.isEmpty()) return null;
    const { grid, axisLine, ticks, tooltipStyle } = this.chrome();
    const colors = this.colors();
    const categories = this.categories();

    const datasets: ChartDataset<'line'>[] = this.series().map((series, i) => {
      const color = colors[i % colors.length];
      return {
        label: series.name,
        data: categories.map((_, index) => series.data[index] ?? 0),
        borderColor: color,
        cubicInterpolationMode: 'monotone',
        pointRadius: 0,
        pointHoverRadius: 4,
        fill: 'origin',
        // The <linearGradient> Recharts declared in <defs>, painted on the canvas instead:
        // the series colour at 0.3 alpha on top, fading to nothing at the baseline.
        backgroundColor: (context) => {
          const { ctx, chartArea } = context.chart;
          if (!chartArea) return 'transparent';
          const fade = ctx.createLinearGradient(0, chartArea.top, 0, chartArea.bottom);
          fade.addColorStop(0.05, withAlpha(color, 0.3));
          fade.addColorStop(0.95, withAlpha(color, 0));
          return fade;
        },
      };
    });

    return {
      type: 'line',
      data: { labels: categories, datasets },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        layout: { padding: { top: 5, right: 20, left: 0, bottom: 5 } },
        interaction: { mode: 'index', intersect: false },
        plugins: { legend: { display: false }, tooltip: tooltipStyle },
        scales: {
          x: { grid, border: axisLine, ticks: ticks(12) },
          y: { beginAtZero: true, grid, border: axisLine, ticks: ticks(12) },
        },
      },
    };
  }
}

@Component({
  selector: 'app-domain-performance',
  template: `@if (isEmpty()) {
      ${EMPTY_TEMPLATE}
    } @else {
      ${CANVAS_TEMPLATE}
    }`,
  host: { class: 'contents' },
})
export class DomainPerformance extends ChartBase {
  readonly domains = input<DomainPerformanceRow[]>([]);

  protected readonly emptyText = 'No domain data available';
  protected readonly isEmpty = computed(() => this.domains().length === 0);

  protected config(): ChartConfiguration | null {
    if (this.isEmpty()) return null;
    const { grid, axisLine, ticks, tooltipStyle } = this.chrome();
    const rows = this.domains();

    return {
      type: 'bar',
      data: {
        labels: rows.map((row) => formatDomain(row.domain)),
        datasets: [
          {
            label: 'Accuracy',
            data: rows.map((row) => row.percentage),
            backgroundColor: rows.map((row) => accuracyColor(row.percentage)),
            // Recharts' radius={[0, 4, 4, 0]} on a left-to-right bar.
            borderRadius: { topLeft: 0, topRight: 4, bottomRight: 4, bottomLeft: 0 },
            borderSkipped: false,
          },
        ],
      },
      options: {
        indexAxis: 'y',
        responsive: true,
        maintainAspectRatio: false,
        layout: { padding: { top: 5, right: 30, left: 0, bottom: 5 } },
        plugins: {
          legend: { display: false },
          tooltip: {
            ...tooltipStyle,
            displayColors: false,
            callbacks: {
              label: (item: TooltipItem<'bar'>) => {
                const row = rows[item.dataIndex];
                return `Accuracy: ${row.percentage.toFixed(1)}% (${row.correct}/${row.total})`;
              },
            },
          },
        },
        scales: {
          // Recharts had horizontal={true} vertical={false}: with one bar per row, the lines
          // that run across the plot belong to the category axis, so the value axis keeps none.
          x: {
            min: 0,
            max: 100,
            grid: { display: false },
            border: axisLine,
            ticks: { ...ticks(12), callback: (value) => `${value}%` },
          },
          y: { grid, border: axisLine, ticks: ticks(11) },
        },
      },
    };
  }
}

@Component({
  selector: 'app-score-distribution',
  template: `@if (isEmpty()) {
      ${EMPTY_TEMPLATE}
    } @else {
      ${CANVAS_TEMPLATE}
    }`,
  host: { class: 'contents' },
})
export class ScoreDistribution extends ChartBase {
  readonly distribution = input<Record<string, number>>({});

  protected readonly emptyText = 'No distribution data';
  protected readonly rows = computed(() => Object.entries(this.distribution()));
  protected readonly isEmpty = computed(() => this.rows().length === 0);

  protected config(): ChartConfiguration | null {
    if (this.isEmpty()) return null;
    const { grid, axisLine, ticks, tooltipStyle } = this.chrome();
    const rows = this.rows();

    return {
      type: 'bar',
      data: {
        labels: rows.map(([range]) => range),
        datasets: [
          {
            label: 'Count',
            data: rows.map(([, count]) => count),
            backgroundColor: '#3b82f6',
            borderRadius: { topLeft: 4, topRight: 4, bottomRight: 0, bottomLeft: 0 },
            borderSkipped: false,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        layout: { padding: { top: 5, right: 20, left: 0, bottom: 5 } },
        plugins: {
          legend: { display: false },
          tooltip: {
            ...tooltipStyle,
            displayColors: false,
            callbacks: {
              label: (item: TooltipItem<'bar'>) => `Count: ${item.formattedValue} students`,
            },
          },
        },
        scales: {
          x: { grid, border: axisLine, ticks: ticks(11) },
          y: { beginAtZero: true, grid, border: axisLine, ticks: ticks(12) },
        },
      },
    };
  }
}

/** `information_and_ideas` → `Information And Ideas`, as the React helper did. */
function formatDomain(domain: string): string {
  return domain.replace(/_/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function accuracyColor(accuracy: number): string {
  if (accuracy >= 80) return '#10b981';
  if (accuracy >= 60) return '#3b82f6';
  if (accuracy >= 40) return '#f59e0b';
  return '#ef4444';
}

/** #rrggbb → rgba(), for the area gradient's two stops. */
function withAlpha(hex: string, alpha: number): string {
  const value = hex.replace('#', '');
  const r = parseInt(value.slice(0, 2), 16);
  const g = parseInt(value.slice(2, 4), 16);
  const b = parseInt(value.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

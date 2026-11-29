import { Component, ElementRef, effect, input, viewChild } from '@angular/core';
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
} from 'chart.js';

/**
 * The promo-codes screen's charts: one canvas wrapper and the handful of helpers its
 * configurations are built from, carried over from the old single-file page.
 *
 * Deliberately local rather than `@ui/charts` or the subscription-stats page's helpers. The
 * shared wrappers bake in their own tick formatters, and importing from another admin page
 * would drag its chunk into this lazy route for a few twenty-line functions.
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
  Legend,
  Filler,
);

/** `2026-03` → `Mar '26`. */
export function formatMonthLabel(m: string): string {
  const [year = '', month = ''] = m.split('-');
  const date = new Date(parseInt(year, 10), parseInt(month, 10) - 1);
  return date.toLocaleString('en-US', { month: 'short' }) + " '" + year.slice(2);
}

/** Chart.js paints on canvas, so the CSS tokens have to be resolved once per configuration. */
export function token(name: string, fallback: string, alpha?: number): string {
  if (typeof document === 'undefined') return fallback;
  const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  if (!raw) return fallback;
  return alpha === undefined ? `hsl(${raw})` : `hsl(${raw} / ${alpha})`;
}

export function tooltipStyle(bold: boolean) {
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

export function grid() {
  return { color: token('--foreground', '#111827', 0.1), borderDash: [3, 3] };
}

export function ticks(size: number) {
  return { color: token('--muted-foreground', '#6b7280'), font: { size } };
}

export function withAlpha(hex: string, alpha: number): string {
  const value = hex.replace('#', '');
  const r = parseInt(value.slice(0, 2), 16);
  const g = parseInt(value.slice(2, 4), 16);
  const b = parseInt(value.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/** A fill that fades out towards the axis, the same gradient the subscription charts use. */
export function gradient(hex: string) {
  return (context: { chart: Chart }): CanvasGradient | string => {
    const { ctx, chartArea } = context.chart;
    if (!chartArea) return 'transparent';
    const fade = ctx.createLinearGradient(0, chartArea.top, 0, chartArea.bottom);
    fade.addColorStop(0.05, withAlpha(hex, 0.3));
    fade.addColorStop(0.95, withAlpha(hex, 0));
    return fade;
  };
}

/** 1_500_000 → "1.5M", 12_000 → "12K". Revenue in so'm outgrows an axis label fast. */
export function abbreviate(v: number): string {
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(0)}K`;
  return String(v);
}

/**
 * One canvas, one Chart, rebuilt when the configuration changes.
 *
 * `relative` on the wrapper is load-bearing. In responsive mode Chart.js measures the canvas's
 * parent and writes an inline pixel width onto the canvas; with a statically positioned parent
 * that canvas feeds its own width back into the layout, so the grid column around it can grow
 * but never narrow again. `min-w-0` keeps what growth does escape from widening flex ancestors.
 */
@Component({
  selector: 'app-promo-chart',
  template: `
    <div class="relative w-full min-w-0" [style.height.px]="height()">
      <canvas #canvas></canvas>
    </div>
  `,
  host: { class: 'contents' },
})
export class PromoChart {
  readonly height = input(280);
  readonly config = input.required<ChartConfiguration>();

  private readonly canvas = viewChild<ElementRef<HTMLCanvasElement>>('canvas');

  constructor() {
    // Read inside the effect, never in the constructor body: `config` is a required input.
    effect((onCleanup) => {
      const element = this.canvas()?.nativeElement;
      const config = this.config();
      if (!element) return;
      const chart = new Chart(element, config);
      onCleanup(() => chart.destroy());
    });
  }
}

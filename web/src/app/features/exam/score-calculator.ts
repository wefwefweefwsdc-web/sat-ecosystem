import { Component, computed, input, model, signal } from '@angular/core';
import { BookOpen, Calculator, TrendingUp } from 'lucide';
import { Icon, Switch } from '@ui';
import { cn } from '../../lib/utils';

/**
 * Port of frontend/src/components/features/exam/ScoreCalculator.tsx — the "what would I have
 * scored?" widget on the dashboard. Nothing here talks to the API; the curve below is the
 * same approximation the React version used, not the real scoring service.
 */

/** Approximate SAT scaled score from raw scores. */
function calcRWScaled(m1: number, m2: number, adaptive: boolean): number {
  const raw = m1 + m2;
  let scaled = Math.round((200 + (raw / 54) * 600) / 10) * 10;
  if (adaptive && m1 < 17) scaled = Math.min(scaled, 630);
  return Math.min(800, Math.max(200, scaled));
}

function calcMathScaled(m1: number, m2: number, adaptive: boolean): number {
  const raw = m1 + m2;
  let scaled = Math.round((200 + (raw / 44) * 600) / 10) * 10;
  if (adaptive && m1 < 12) scaled = Math.min(scaled, 640);
  return Math.min(800, Math.max(200, scaled));
}

function getPercentile(total: number): string {
  if (total >= 1570) return '~99%';
  if (total >= 1530) return '~98%';
  if (total >= 1490) return '~97%';
  if (total >= 1450) return '~96%';
  if (total >= 1400) return '~94%';
  if (total >= 1350) return '~91%';
  if (total >= 1300) return '~86%';
  if (total >= 1250) return '~81%';
  if (total >= 1200) return '~74%';
  if (total >= 1150) return '~67%';
  if (total >= 1100) return '~60%';
  if (total >= 1050) return '~52%';
  if (total >= 1000) return '~45%';
  if (total >= 950) return '~37%';
  if (total >= 900) return '~30%';
  if (total >= 800) return '~18%';
  if (total >= 700) return '~8%';
  return '~3%';
}

/**
 * One module's raw score: a number box and a transparent range input laid over a coloured
 * bar, so the bar is the visible track. React's `onChange` prop is a two-way `value` here.
 */
@Component({
  selector: 'app-module-slider',
  template: `
    <div class="space-y-2">
      <div class="flex items-center justify-between">
        <span class="text-sm font-medium text-slate-700">{{ label() }}</span>
        <div class="flex items-center gap-2">
          <input
            type="number"
            [min]="0"
            [max]="max()"
            [value]="value()"
            (input)="setFromBox($event)"
            class="w-14 text-center border border-slate-200 rounded-lg py-1 text-sm font-bold focus:outline-none focus:ring-2 focus:ring-indigo-400"
          />
          <span class="text-sm text-slate-400 font-medium">/{{ max() }}</span>
        </div>
      </div>
      <div class="relative h-2 bg-slate-100 rounded-full">
        <div [class]="barClasses()" [style.width.%]="(value() / max()) * 100"></div>
        <input
          type="range"
          [min]="0"
          [max]="max()"
          [value]="value()"
          (input)="setFromRange($event)"
          class="absolute inset-0 w-full opacity-0 cursor-pointer h-full"
        />
      </div>
    </div>
  `,
  host: { class: 'contents' },
})
export class ModuleSlider {
  readonly label = input.required<string>();
  readonly value = model.required<number>();
  readonly max = input.required<number>();
  readonly color = input.required<string>();

  protected readonly barClasses = computed(() =>
    cn('absolute left-0 top-0 h-full rounded-full transition-all', this.color()),
  );

  protected setFromBox(event: Event): void {
    const raw = Number((event.target as HTMLInputElement).value);
    this.value.set(Math.min(this.max(), Math.max(0, raw)));
  }

  protected setFromRange(event: Event): void {
    this.value.set(Number((event.target as HTMLInputElement).value));
  }
}

@Component({
  selector: 'app-score-calculator',
  imports: [Icon, Switch, ModuleSlider],
  template: `
    <div class="grid lg:grid-cols-5 gap-6">
      <!-- Left: inputs -->
      <div class="lg:col-span-3 bg-white rounded-2xl border p-6 space-y-6">
        <!-- Instructions -->
        <div class="bg-slate-50 rounded-xl p-4 text-sm text-slate-600 space-y-1">
          <p class="font-semibold text-slate-700 flex items-center gap-2">
            <span>📋</span> Instructions
          </p>
          <p>
            Enter the number of correct answers for each module using the sliders or input fields.
          </p>
          @if (adaptive()) {
            <div class="mt-2 pt-2 border-t border-slate-200 space-y-0.5 text-xs">
              <p class="font-semibold text-slate-600">Adaptive Scoring Rules:</p>
              <p>
                • <strong>R&W:</strong> Module 1 &lt;17 correct → Easier Module 2 route (capped at
                ~630)
              </p>
              <p>
                • <strong>Math:</strong> Module 1 &lt;12 correct → Easier Module 2 route (capped at
                ~640)
              </p>
            </div>
          }
        </div>

        <!-- Adaptive toggle -->
        <div class="flex items-center gap-3">
          <app-switch [(checked)]="adaptive" />
          <span class="text-sm font-semibold text-slate-700">Adaptive Scoring</span>
        </div>

        <!-- RW Modules -->
        <div class="space-y-4">
          <h4
            class="text-xs font-bold text-blue-600 uppercase tracking-wider flex items-center gap-2"
          >
            <svg [appIcon]="BookOpen" class="w-3.5 h-3.5"></svg>
            Reading & Writing
          </h4>
          <app-module-slider label="Module 1" [(value)]="rwM1" [max]="27" color="bg-blue-500" />
          <app-module-slider label="Module 2" [(value)]="rwM2" [max]="27" color="bg-blue-400" />
        </div>

        <!-- Math Modules -->
        <div class="space-y-4">
          <h4
            class="text-xs font-bold text-amber-600 uppercase tracking-wider flex items-center gap-2"
          >
            <svg [appIcon]="Calculator" class="w-3.5 h-3.5"></svg>
            Math
          </h4>
          <app-module-slider label="Module 1" [(value)]="mathM1" [max]="22" color="bg-amber-500" />
          <app-module-slider label="Module 2" [(value)]="mathM2" [max]="22" color="bg-amber-400" />
        </div>
      </div>

      <!-- Right: score display -->
      <div class="lg:col-span-2 space-y-4">
        <!-- Total score -->
        <div class="bg-slate-900 text-white rounded-2xl p-6 text-center">
          <p class="text-xs font-bold uppercase tracking-widest text-slate-400 mb-1">Total Score</p>
          <p class="text-7xl font-black tracking-tighter">{{ total() }}</p>
          <p class="text-slate-500 text-sm mt-1">400 – 1600</p>
          <div class="mt-4 h-2 bg-slate-700 rounded-full overflow-hidden">
            <div
              class="h-full bg-gradient-to-r from-indigo-500 to-purple-500 rounded-full transition-all duration-500"
              [style.width.%]="pct()"
            ></div>
          </div>
          <p class="text-slate-400 text-sm mt-2 flex items-center justify-center gap-1">
            <svg [appIcon]="TrendingUp" class="w-3.5 h-3.5"></svg>
            Percentile: {{ percentile() }}
          </p>
        </div>

        <!-- Section scores -->
        <div class="bg-white rounded-2xl border p-6 space-y-5">
          <p class="text-xs font-bold uppercase tracking-widest text-slate-400">Section Scores</p>

          <div class="space-y-2">
            <div class="flex items-center justify-between">
              <span class="text-sm font-semibold text-slate-600 flex items-center gap-2">
                <svg [appIcon]="BookOpen" class="w-4 h-4 text-blue-500"></svg>
                Reading & Writing
              </span>
              <span class="text-xs text-slate-400">200–800</span>
            </div>
            <p class="text-4xl font-black text-slate-900">{{ rwScore() }}</p>
            <div class="h-2 bg-slate-100 rounded-full overflow-hidden">
              <div
                class="h-full bg-blue-500 rounded-full transition-all duration-500"
                [style.width.%]="((rwScore() - 200) / 600) * 100"
              ></div>
            </div>
          </div>

          <div class="space-y-2 pt-4 border-t">
            <div class="flex items-center justify-between">
              <span class="text-sm font-semibold text-slate-600 flex items-center gap-2">
                <svg [appIcon]="Calculator" class="w-4 h-4 text-amber-500"></svg>
                Math
              </span>
              <span class="text-xs text-slate-400">200–800</span>
            </div>
            <p class="text-4xl font-black text-slate-900">{{ mathScore() }}</p>
            <div class="h-2 bg-slate-100 rounded-full overflow-hidden">
              <div
                class="h-full bg-amber-500 rounded-full transition-all duration-500"
                [style.width.%]="((mathScore() - 200) / 600) * 100"
              ></div>
            </div>
          </div>
        </div>
      </div>
    </div>
  `,
  host: { class: 'contents' },
})
export class ScoreCalculator {
  protected readonly adaptive = signal(true);
  protected readonly rwM1 = signal(27);
  protected readonly rwM2 = signal(27);
  protected readonly mathM1 = signal(22);
  protected readonly mathM2 = signal(22);

  protected readonly rwScore = computed(() =>
    calcRWScaled(this.rwM1(), this.rwM2(), this.adaptive()),
  );
  protected readonly mathScore = computed(() =>
    calcMathScaled(this.mathM1(), this.mathM2(), this.adaptive()),
  );
  protected readonly total = computed(() => this.rwScore() + this.mathScore());
  protected readonly percentile = computed(() => getPercentile(this.total()));
  protected readonly pct = computed(() => Math.round(((this.total() - 400) / 1200) * 100));

  protected readonly BookOpen = BookOpen;
  protected readonly Calculator = Calculator;
  protected readonly TrendingUp = TrendingUp;
}

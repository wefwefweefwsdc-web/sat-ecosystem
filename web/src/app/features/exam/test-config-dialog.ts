import { Component, computed, input, model, output, signal } from '@angular/core';
import {
  Accessibility,
  BookOpen,
  Calculator,
  Clock,
  Layers,
  Play,
  Target,
  Timer,
  Zap,
  type IconNode,
} from 'lucide';
import { Badge, Button, DIALOG, Icon, Label, RADIO_GROUP } from '@ui';
import type { Test } from '@core/exam';
import { cn } from '../../lib/utils';

export type TimeMultiplier = 0.5 | 0.75 | 1 | 1.5 | 2;
export type TestScope = 'full' | 'rw_only' | 'math_only' | 'single_module';

export interface TestConfig {
  timeMultiplier: TimeMultiplier;
  scope: TestScope;
  selectedModuleId?: number;
}

interface TimeOption {
  value: TimeMultiplier;
  /** The same value as a string — a RadioGroup's value is always a string. */
  key: string;
  label: string;
  desc: string;
  icon: IconNode;
}

interface ScopeOption {
  value: TestScope;
  label: string;
  desc: string;
  icon: IconNode;
  duration: string;
  available: boolean;
}

const TIME_OPTIONS: TimeOption[] = [
  { value: 0.5, key: '0.5', label: '0.5× Time', desc: 'Half time', icon: Zap },
  { value: 0.75, key: '0.75', label: '0.75× Time', desc: '75% of standard', icon: Timer },
  { value: 1, key: '1', label: 'Standard', desc: 'Official SAT timing', icon: Timer },
  { value: 1.5, key: '1.5', label: '1.5× Time', desc: '50% extended', icon: Accessibility },
  { value: 2, key: '2', label: 'Double Time', desc: '100% extended', icon: Clock },
];

const SCOPE_OPTIONS: ScopeOption[] = [
  {
    value: 'full',
    label: 'Full Test',
    desc: 'All modules (RW + Math)',
    icon: Target,
    duration: '2h 14min',
    available: true,
  },
  {
    value: 'rw_only',
    label: 'Reading & Writing Only',
    desc: 'Both RW modules',
    icon: BookOpen,
    duration: '64 min',
    available: true,
  },
  {
    value: 'math_only',
    label: 'Math Only',
    desc: 'Both Math modules',
    icon: Calculator,
    duration: '70 min',
    available: true,
  },
  {
    value: 'single_module',
    label: 'Single Module',
    desc: 'Practice one module',
    icon: Zap,
    duration: '~32 min',
    available: true,
  },
];

/** Minutes a scope takes at standard timing, before the multiplier. */
const SCOPE_MINUTES: Record<TestScope, number> = {
  full: 134,
  rw_only: 64,
  math_only: 70,
  single_module: 35,
};

/**
 * Port of frontend/src/components/features/exam/TestConfigDialog.tsx — timing accommodation
 * and which part of the test to sit, asked before a practice attempt is created.
 *
 * React held one `config` object in state; here the three fields are separate signals with a
 * `config` computed over them, which is the same data and makes "changing the scope clears
 * the chosen module" a plain method instead of a spread.
 */
@Component({
  selector: 'app-test-config-dialog',
  imports: [Icon, Button, Label, Badge, ...DIALOG, ...RADIO_GROUP],
  template: `
    <app-dialog [(open)]="open" class="sm:max-w-[600px] max-h-[90vh] overflow-y-auto">
      <div appDialogHeader>
        <h2 appDialogTitle class="flex items-center gap-2 text-xl">
          <svg [appIcon]="Play" class="w-5 h-5 text-primary"></svg>
          Start Practice Test
        </h2>
        <p appDialogDescription>
          Configure your test settings before starting. You can adjust timing and select which
          sections to practice.
        </p>
      </div>

      <div class="space-y-6 py-4">
        <!-- Test Info -->
        @if (test(); as test) {
          <div class="p-4 bg-muted/30 rounded-lg border">
            <h3 class="font-semibold text-lg">{{ test.title }}</h3>
            <div class="flex items-center gap-4 mt-2 text-sm text-muted-foreground">
              <span class="flex items-center gap-1">
                <svg [appIcon]="Layers" class="w-4 h-4"></svg>
                {{ test.module_count }} modules
              </span>
              <span class="flex items-center gap-1">
                <svg [appIcon]="BookOpen" class="w-4 h-4"></svg>
                {{ test.total_questions }} questions
              </span>
            </div>
          </div>
        }

        <!-- Time Accommodation -->
        <div class="space-y-3">
          <label appLabel class="text-sm font-semibold">Time Accommodation</label>
          <app-radio-group
            [value]="timeValue()"
            (valueChange)="setTimeMultiplier($event)"
            class="grid grid-cols-5 gap-2"
          >
            @for (option of timeOptions; track option.value) {
              <label
                [class]="
                  timeMultiplier() === option.value
                    ? 'flex flex-col items-center p-4 rounded-xl border-2 cursor-pointer transition-all border-primary bg-primary/5'
                    : 'flex flex-col items-center p-4 rounded-xl border-2 cursor-pointer transition-all border-border hover:border-primary/30'
                "
              >
                <button appRadioItem [value]="option.key" class="sr-only"></button>
                <svg
                  [appIcon]="option.icon"
                  class="w-6 h-6 mb-2"
                  [class.text-primary]="timeMultiplier() === option.value"
                  [class.text-muted-foreground]="timeMultiplier() !== option.value"
                ></svg>
                <span class="font-medium text-sm">{{ option.label }}</span>
                <span class="text-xs text-muted-foreground mt-1">{{ option.desc }}</span>
              </label>
            }
          </app-radio-group>
        </div>

        <!-- Test Scope -->
        <div class="space-y-3">
          <label appLabel class="text-sm font-semibold">What to Practice</label>
          <app-radio-group
            [value]="scope()"
            (valueChange)="setScope($event)"
            class="grid grid-cols-2 gap-3"
          >
            @for (option of scopeOptions; track option.value) {
              <label [class]="scopeLabelClasses(option)">
                <button
                  appRadioItem
                  [value]="option.value"
                  class="mt-1"
                  [disabled]="!option.available"
                ></button>
                <div class="flex-1">
                  <div class="flex items-center gap-2">
                    <svg
                      [appIcon]="option.icon"
                      class="w-4 h-4"
                      [class.text-primary]="scope() === option.value"
                      [class.text-muted-foreground]="scope() !== option.value"
                    ></svg>
                    <span class="font-medium text-sm">{{ option.label }}</span>
                  </div>
                  <p class="text-xs text-muted-foreground mt-1">{{ option.desc }}</p>
                  <span appBadge variant="secondary" class="mt-2 text-xs">
                    {{ option.duration }}
                  </span>
                </div>
              </label>
            }
          </app-radio-group>
        </div>

        <!-- Single Module Selection -->
        @if (scope() === 'single_module') {
          <div class="space-y-3 animate-in slide-in-from-top-2">
            <label appLabel class="text-sm font-semibold">Select Module</label>
            <div class="grid grid-cols-2 gap-3">
              <!-- RW Modules -->
              <div class="space-y-2">
                <span class="text-xs font-medium text-blue-600 flex items-center gap-1">
                  <svg [appIcon]="BookOpen" class="w-3 h-3"></svg>
                  Reading & Writing
                </span>
                @for (mod of rwModules(); track mod.id) {
                  <button
                    type="button"
                    (click)="selectedModuleId.set(mod.id)"
                    [class]="
                      selectedModuleId() === mod.id
                        ? 'w-full p-3 rounded-lg border text-left transition-all border-blue-500 bg-blue-50'
                        : 'w-full p-3 rounded-lg border text-left transition-all border-border hover:border-blue-300'
                    "
                  >
                    <span class="font-medium text-sm">
                      Module {{ mod.module === 'module_1' ? '1' : '2' }}
                    </span>
                    <span class="text-xs text-muted-foreground block">
                      {{ mod.time_limit_minutes }} min • {{ mod.questions.length }} questions
                    </span>
                  </button>
                } @empty {
                  <div class="text-xs text-muted-foreground p-3 border border-dashed rounded-lg">
                    No RW modules available
                  </div>
                }
              </div>

              <!-- Math Modules -->
              <div class="space-y-2">
                <span class="text-xs font-medium text-amber-600 flex items-center gap-1">
                  <svg [appIcon]="Calculator" class="w-3 h-3"></svg>
                  Math
                </span>
                @for (mod of mathModules(); track mod.id) {
                  <button
                    type="button"
                    (click)="selectedModuleId.set(mod.id)"
                    [class]="
                      selectedModuleId() === mod.id
                        ? 'w-full p-3 rounded-lg border text-left transition-all border-amber-500 bg-amber-50'
                        : 'w-full p-3 rounded-lg border text-left transition-all border-border hover:border-amber-300'
                    "
                  >
                    <span class="font-medium text-sm">
                      Module {{ mod.module === 'module_1' ? '1' : '2' }}
                    </span>
                    <span class="text-xs text-muted-foreground block">
                      {{ mod.time_limit_minutes }} min • {{ mod.questions.length }} questions
                    </span>
                  </button>
                } @empty {
                  <div class="text-xs text-muted-foreground p-3 border border-dashed rounded-lg">
                    No Math modules available
                  </div>
                }
              </div>
            </div>
          </div>
        }

        <!-- Summary -->
        <div class="p-4 bg-gradient-to-r from-primary/5 to-secondary/5 rounded-xl border">
          <div class="flex items-center justify-between">
            <div>
              <span class="text-sm text-muted-foreground">Estimated Duration</span>
              <div class="text-2xl font-bold text-primary">{{ estimatedTime() }}</div>
            </div>
            <div class="text-right">
              <span class="text-sm text-muted-foreground">Time Setting</span>
              <div class="font-medium">{{ timeMultiplier() }}x</div>
            </div>
          </div>
        </div>
      </div>

      <div appDialogFooter class="gap-2">
        <button appButton variant="outline" appDialogClose type="button">Cancel</button>
        <button
          appButton
          type="button"
          (click)="start.emit(config())"
          [disabled]="isLoading() || (scope() === 'single_module' && !selectedModuleId())"
          class="btn-premium min-w-[140px]"
        >
          @if (isLoading()) {
            Starting...
          } @else {
            <svg [appIcon]="Play" class="w-4 h-4 mr-2"></svg>
            Start Test
          }
        </button>
      </div>
    </app-dialog>
  `,
  host: { class: 'contents' },
})
export class TestConfigDialog {
  readonly test = input<Test | null>(null);
  readonly open = model(false);
  readonly isLoading = input(false);
  readonly start = output<TestConfig>();

  protected readonly timeMultiplier = signal<TimeMultiplier>(1);
  protected readonly scope = signal<TestScope>('full');
  protected readonly selectedModuleId = signal<number | undefined>(undefined);

  protected readonly config = computed<TestConfig>(() => ({
    timeMultiplier: this.timeMultiplier(),
    scope: this.scope(),
    selectedModuleId: this.selectedModuleId(),
  }));

  /** RadioGroup speaks strings; the multiplier is a number. */
  protected readonly timeValue = computed(() => String(this.timeMultiplier()));

  protected readonly rwModules = computed(
    () => this.test()?.modules?.filter((m) => m.section === 'reading_writing') ?? [],
  );
  protected readonly mathModules = computed(
    () => this.test()?.modules?.filter((m) => m.section === 'math') ?? [],
  );

  protected readonly estimatedTime = computed(() => {
    const adjusted = SCOPE_MINUTES[this.scope()] * this.timeMultiplier();
    const hours = Math.floor(adjusted / 60);
    const mins = Math.round(adjusted % 60);
    return hours > 0 ? `${hours}h ${mins}min` : `${mins} min`;
  });

  protected readonly timeOptions = TIME_OPTIONS;
  protected readonly scopeOptions = SCOPE_OPTIONS;
  protected readonly Play = Play;
  protected readonly Layers = Layers;
  protected readonly BookOpen = BookOpen;
  protected readonly Calculator = Calculator;

  protected setTimeMultiplier(value: string | null): void {
    if (value === null) return;
    this.timeMultiplier.set(Number(value) as TimeMultiplier);
  }

  /** Changing what to practise throws away a module picked under the previous scope. */
  protected setScope(value: string | null): void {
    if (value === null) return;
    this.scope.set(value as TestScope);
    this.selectedModuleId.set(undefined);
  }

  protected scopeLabelClasses(option: ScopeOption): string {
    return cn(
      'flex items-start gap-3 p-4 rounded-xl border-2 cursor-pointer transition-all',
      this.scope() === option.value
        ? 'border-primary bg-primary/5'
        : 'border-border hover:border-primary/30',
      !option.available && 'opacity-50 cursor-not-allowed',
    );
  }
}

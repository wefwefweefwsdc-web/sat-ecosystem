import { Component, computed, effect, input, model, output, signal, untracked } from '@angular/core';
import { BookOpen, Calculator, Info, Loader2 } from 'lucide';
import type { ModuleDifficulty, SATModule, SATSection } from '@core/exam/exam.types';
import { cn } from '@lib/utils';
import { Button, DIALOG, FORM, Icon, Input, Label } from '@ui';

/**
 * Port of frontend/src/components/admin/CreateModuleDialog.tsx.
 *
 * React ran this through react-hook-form + zod, but every field except the time limit is a
 * button group, so the only rule zod actually enforced was "at least 1 minute". Signals hold
 * the four values and that one rule is checked on submit, which keeps the same messages
 * without a form library.
 */

export interface CreateModuleFormData {
  section: SATSection;
  module: SATModule;
  difficulty: ModuleDifficulty;
  time_limit_minutes: number;
}

interface SectionConfig {
  value: SATSection;
  label: string;
  color: 'blue' | 'amber';
  defaultTime: number;
  questionCount: number;
  description: string;
}

const SECTION_CONFIG: SectionConfig[] = [
  {
    value: 'reading_writing',
    label: 'Reading & Writing',
    color: 'blue',
    defaultTime: 32,
    questionCount: 27,
    description: 'Comprehension, vocabulary, and grammar questions',
  },
  {
    value: 'math',
    label: 'Math',
    color: 'amber',
    defaultTime: 35,
    questionCount: 22,
    description: 'Algebra, geometry, and data analysis',
  },
];

interface DifficultyConfig {
  value: ModuleDifficulty;
  label: string;
  description: string;
}

const DIFFICULTY_CONFIG: DifficultyConfig[] = [
  { value: 'standard', label: 'Standard', description: 'Default difficulty for Module 1' },
  { value: 'easier', label: 'Easier', description: 'Lower difficulty adaptive path' },
  { value: 'harder', label: 'Harder', description: 'Higher difficulty adaptive path' },
];

@Component({
  selector: 'app-create-module-dialog',
  imports: [Button, Icon, Input, Label, ...DIALOG, ...FORM],
  host: { class: 'contents' },
  template: `
    <app-dialog [(open)]="open" class="sm:max-w-[520px]">
      <div appDialogHeader>
        <h2 appDialogTitle class="text-xl">Add New Module</h2>
        <p appDialogDescription>
          Configure the section, module number, and timing for this test module.
        </p>
      </div>

      <form class="space-y-6" (submit)="handleSubmit($event)">
        <!-- Section Selection - Visual Cards -->
        <div appFormItem class="space-y-3">
          <label appLabel class="text-sm font-semibold">Section Type</label>
          <div class="grid grid-cols-2 gap-3">
            @for (config of sectionConfigs; track config.value) {
              <button type="button" [class]="sectionCardClass(config)" (click)="setSection(config)">
                <div [class]="sectionIconClass(config)">
                  @if (config.color === 'blue') {
                    <svg [appIcon]="BookOpen" class="w-5 h-5"></svg>
                  } @else {
                    <svg [appIcon]="Calculator" class="w-5 h-5"></svg>
                  }
                </div>
                <span class="font-semibold">{{ config.label }}</span>
                <span class="text-xs text-muted-foreground mt-1">
                  {{ config.questionCount }} questions • {{ config.defaultTime }} min
                </span>
              </button>
            }
          </div>
        </div>

        <!-- Module Number Selection -->
        <div appFormItem class="space-y-3">
          <label appLabel class="text-sm font-semibold">Module Number</label>
          <div class="grid grid-cols-2 gap-3">
            @for (mod of modules; track mod) {
              <button type="button" [class]="moduleCardClass(mod)" (click)="setModule(mod)">
                <span class="text-2xl font-bold">{{ mod === 'module_1' ? '1' : '2' }}</span>
                <span class="text-xs text-muted-foreground mt-1">
                  {{ mod === 'module_1' ? 'Standard Start' : 'Adaptive' }}
                </span>
              </button>
            }
          </div>
          <p appFormDescription class="flex items-start gap-2 text-xs">
            <svg [appIcon]="Info" class="w-4 h-4 shrink-0 mt-0.5"></svg>
            Module 1 is always standard difficulty. Module 2 adapts based on Module 1
            performance.
          </p>
        </div>

        <!-- Difficulty Selection (Only for Module 2) -->
        @if (module() === 'module_2') {
          <div appFormItem class="space-y-3">
            <label appLabel class="text-sm font-semibold">Difficulty Level</label>
            <div class="grid grid-cols-3 gap-2">
              @for (config of difficultyConfigs; track config.value) {
                <button
                  type="button"
                  [class]="difficultyCardClass(config)"
                  [disabled]="config.value === 'standard'"
                  (click)="difficulty.set(config.value)"
                >
                  <span class="font-medium text-sm">{{ config.label }}</span>
                </button>
              }
            </div>
          </div>
        }

        <!-- Time Limit -->
        <div appFormItem>
          <label appLabel class="text-sm font-semibold">Time Limit (minutes)</label>
          <input
            appInput
            type="number"
            class="max-w-[120px]"
            [value]="timeLimit()"
            (input)="setTimeLimit($any($event.target).value)"
          />
          <p appFormDescription class="text-xs">
            Official SAT timing: {{ section() === 'reading_writing' ? '32' : '35' }} minutes
          </p>
          @if (timeError()) {
            <p appFormMessage>{{ timeError() }}</p>
          }
        </div>

        <!-- Summary Preview -->
        <div [class]="summaryClass()">
          <div class="flex items-center gap-3">
            <div [class]="summaryIconClass()">
              @if (sectionConfig().color === 'blue') {
                <svg [appIcon]="BookOpen" class="w-6 h-6"></svg>
              } @else {
                <svg [appIcon]="Calculator" class="w-6 h-6"></svg>
              }
            </div>
            <div>
              <p class="font-semibold">
                {{ sectionConfig().label }} • Module {{ module() === 'module_1' ? '1' : '2' }}
              </p>
              <p class="text-sm text-muted-foreground">
                {{ timeLimit() }} minutes • {{ sectionConfig().questionCount }} questions
                @if (module() === 'module_2' && difficulty() !== 'standard') {
                  <span class="ml-1">• {{ difficultyLabel() }}</span>
                }
              </p>
            </div>
          </div>
        </div>

        <div appDialogFooter>
          <button appButton type="button" variant="outline" (click)="open.set(false)">Cancel</button>
          <button appButton type="submit" class="min-w-[120px]" [disabled]="isSubmitting()">
            @if (isSubmitting()) {
              <svg [appIcon]="Loader2" class="mr-2 h-4 w-4 animate-spin"></svg>
            }
            Create Module
          </button>
        </div>
      </form>
    </app-dialog>
  `,
})
export class CreateModuleDialog {
  readonly open = model(false);
  /** Flipped back to false by the parent once the create request has finished. */
  readonly submitting = input(false);
  readonly moduleSubmit = output<CreateModuleFormData>();

  protected readonly BookOpen = BookOpen;
  protected readonly Calculator = Calculator;
  protected readonly Info = Info;
  protected readonly Loader2 = Loader2;

  protected readonly sectionConfigs = SECTION_CONFIG;
  protected readonly difficultyConfigs = DIFFICULTY_CONFIG;
  protected readonly modules: SATModule[] = ['module_1', 'module_2'];

  protected readonly section = signal<SATSection>('reading_writing');
  protected readonly module = signal<SATModule>('module_1');
  protected readonly difficulty = signal<ModuleDifficulty>('standard');
  protected readonly timeLimit = signal(32);
  protected readonly timeError = signal<string | null>(null);

  protected readonly isSubmitting = computed(() => this.submitting());
  protected readonly sectionConfig = computed(
    () => SECTION_CONFIG.find((c) => c.value === this.section()) ?? SECTION_CONFIG[0]!,
  );
  protected readonly difficultyLabel = computed(
    () => DIFFICULTY_CONFIG.find((c) => c.value === this.difficulty())?.label ?? '',
  );

  constructor() {
    // Module 1 is always standard difficulty — React enforced this with an effect too.
    effect(() => {
      if (this.module() === 'module_1') {
        untracked(() => this.difficulty.set('standard'));
      }
    });
  }

  protected setSection(config: SectionConfig): void {
    this.section.set(config.value);
    // Changing section resets the time limit to that section's official timing.
    this.timeLimit.set(config.defaultTime);
  }

  protected setModule(mod: SATModule): void {
    this.module.set(mod);
  }

  protected setTimeLimit(value: string): void {
    this.timeLimit.set(parseInt(value, 10) || 0);
    if (this.timeError()) this.timeError.set(null);
  }

  protected handleSubmit(event: Event): void {
    event.preventDefault();
    if (this.timeLimit() < 1) {
      this.timeError.set('Time limit must be at least 1 minute');
      return;
    }
    this.timeError.set(null);
    this.moduleSubmit.emit({
      section: this.section(),
      module: this.module(),
      difficulty: this.difficulty(),
      time_limit_minutes: this.timeLimit(),
    });
  }

  /** Called by the parent after a successful create, mirroring React's `form.reset()`. */
  reset(): void {
    this.section.set('reading_writing');
    this.module.set('module_1');
    this.difficulty.set('standard');
    this.timeLimit.set(32);
    this.timeError.set(null);
  }

  protected sectionCardClass(config: SectionConfig): string {
    const selected = this.section() === config.value;
    return cn(
      'relative flex flex-col items-start p-4 rounded-xl border-2 text-left transition-all',
      selected
        ? config.color === 'blue'
          ? 'border-blue-500 bg-blue-50'
          : 'border-amber-500 bg-amber-50'
        : 'border-border hover:border-muted-foreground/30',
    );
  }

  protected sectionIconClass(config: SectionConfig): string {
    return cn(
      'w-10 h-10 rounded-lg flex items-center justify-center mb-3',
      config.color === 'blue' ? 'bg-blue-100 text-blue-600' : 'bg-amber-100 text-amber-600',
    );
  }

  protected moduleCardClass(mod: SATModule): string {
    return cn(
      'flex flex-col items-center p-4 rounded-xl border-2 transition-all',
      this.module() === mod
        ? 'border-primary bg-primary/5'
        : 'border-border hover:border-muted-foreground/30',
    );
  }

  protected difficultyCardClass(config: DifficultyConfig): string {
    const isStandard = config.value === 'standard';
    return cn(
      'flex flex-col items-center p-3 rounded-lg border transition-all',
      this.difficulty() === config.value
        ? 'border-primary bg-primary/5 text-primary'
        : 'border-border hover:border-muted-foreground/30',
      isStandard && 'opacity-50 cursor-not-allowed',
    );
  }

  protected summaryClass(): string {
    return cn(
      'p-4 rounded-xl border',
      this.sectionConfig().color === 'blue'
        ? 'bg-blue-50/50 border-blue-200'
        : 'bg-amber-50/50 border-amber-200',
    );
  }

  protected summaryIconClass(): string {
    return cn(
      'w-12 h-12 rounded-xl flex items-center justify-center',
      this.sectionConfig().color === 'blue'
        ? 'bg-blue-100 text-blue-600'
        : 'bg-amber-100 text-amber-600',
    );
  }
}

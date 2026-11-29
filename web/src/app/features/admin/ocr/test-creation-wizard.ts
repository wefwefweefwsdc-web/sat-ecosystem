import { Component, computed, input, output, signal } from '@angular/core';
import { ChevronLeft, ChevronRight, Loader2, Plus, Trash2 } from 'lucide';
import { Button, CARD, Icon, Input, Label, ScrollArea, Select, Switch, type SelectOption } from '@ui';
import type { ModuleConfig, TestConfig } from '@core/ocr';

/**
 * The digital SAT is a fixed shape: two sections, two modules each, and a fixed clock per
 * module. These two tables are that shape, and they are what lets the wizard propose a whole
 * test from nothing but "full test" and a question count.
 */
const SAT_TIME_LIMITS = {
  reading_writing: { module_1: 32, module_2: 32 },
  math: { module_1: 35, module_2: 35 },
} as const;

const SAT_QUESTION_COUNTS = {
  reading_writing: { module_1: 27, module_2: 27 },
  math: { module_1: 22, module_2: 22 },
} as const;

type Step = 'type' | 'modules' | 'review';
type Section = 'reading_writing' | 'math';

const STEPS: readonly Step[] = ['type', 'modules', 'review'];

const TEST_TYPE_OPTIONS: SelectOption[] = [
  { value: 'full_test', label: 'Full SAT (4 modules)' },
  { value: 'full_test_adaptive', label: 'Full SAT with Adaptive Paths (6 modules)' },
  { value: 'section_test', label: 'Section Test (2 modules)' },
  { value: 'module_test', label: 'Single Module Practice' },
];

const SECTION_OPTIONS: SelectOption[] = [
  { value: 'reading_writing', label: 'Reading & Writing' },
  { value: 'math', label: 'Math' },
];

const MODULE_OPTIONS: SelectOption[] = [
  { value: 'module_1', label: 'Module 1' },
  { value: 'module_2', label: 'Module 2' },
];

const DIFFICULTY_OPTIONS: SelectOption[] = [
  { value: 'standard', label: 'Standard' },
  { value: 'easier', label: 'Easier' },
  { value: 'harder', label: 'Harder' },
];

function formatSection(section: string): string {
  return section === 'reading_writing' ? 'Reading & Writing' : 'Math';
}

function formatModule(module: string): string {
  return module === 'module_1' ? 'Module 1' : 'Module 2';
}

/**
 * Port of frontend/src/components/features/ocr/TestCreationWizard.tsx.
 *
 * Three steps between a pile of approved OCR questions and a playable test: name and kind,
 * then the module ranges, then a last look. The module step is pre-filled from the SAT's own
 * shape, so the usual path is to accept what it proposes; the fields are there for the imports
 * that don't line up — a scanned booklet missing a page, two sections in one PDF.
 *
 * The adaptive variant creates *six* modules rather than four: Module 2 exists twice per
 * section, once easier and once harder, because the engine picks one of them at run time from
 * how the student did in Module 1. The question ranges do not overlap — the two variants are
 * different questions, not two labels on the same ones.
 */
@Component({
  selector: 'app-ocr-test-creation-wizard',
  imports: [Button, CARD, Icon, Input, Label, ScrollArea, Select, Switch],
  template: `
    <div appCard class="mx-auto flex max-h-[80vh] w-full max-w-2xl flex-col">
      <div appCardHeader class="flex-shrink-0">
        <h3 appCardTitle>Create Test from OCR Import</h3>
        <p appCardDescription>
          Configure how to organize {{ totalQuestions() }} questions into a test
        </p>
      </div>

      <div appCardContent class="flex min-h-0 flex-1 flex-col space-y-6 overflow-hidden">
        <!-- Step indicator -->
        <div class="mb-6 flex flex-shrink-0 items-center justify-center gap-2">
          @for (s of steps; track s; let i = $index) {
            <div class="flex items-center">
              <div [class]="stepDotClass(s, i)">{{ i + 1 }}</div>
              @if (i < 2) {
                <svg [appIcon]="ChevronRight" class="mx-2 h-4 w-4 text-muted-foreground"></svg>
              }
            </div>
          }
        </div>

        <!-- Step 1: test type -->
        @if (step() === 'type') {
          <div class="space-y-4">
            <div>
              <label appLabel for="test_title">Test Title</label>
              <input
                appInput
                id="test_title"
                class="mt-1"
                placeholder="e.g., Practice Test 1"
                [value]="testTitle()"
                (input)="testTitle.set($any($event.target).value)"
              />
            </div>

            <div>
              <label appLabel>Test Type</label>
              <app-select
                class="mt-1"
                [options]="testTypeOptions"
                [value]="testType()"
                (valueChange)="onTestTypeChange($event)"
              />
            </div>

            @if (testType() === 'section_test' || testType() === 'module_test') {
              <div>
                <label appLabel>Section</label>
                <app-select
                  class="mt-1"
                  placeholder="Select section"
                  [options]="sectionOptions"
                  [value]="section()"
                  (valueChange)="onSectionChange($event)"
                />
              </div>
            }

            <div class="flex items-center justify-between pt-4">
              <div class="flex items-center gap-4">
                <div class="flex items-center gap-2">
                  <app-switch [(checked)]="isPublished" />
                  <label appLabel>Publish immediately</label>
                </div>
                <div class="flex items-center gap-2">
                  <app-switch [(checked)]="isPremium" />
                  <label appLabel>Premium content</label>
                </div>
              </div>
            </div>
          </div>
        }

        <!-- Step 2: module configuration -->
        @if (step() === 'modules') {
          <div class="flex min-h-0 flex-1 flex-col space-y-4">
            <div class="flex-shrink-0 text-sm text-muted-foreground">
              Configure question ranges for each module. Total questions: {{ totalQuestions() }}
            </div>

            <div appScrollArea class="min-h-0 flex-1" style="max-height: calc(80vh - 320px)">
              <div class="space-y-4">
                @for (mod of modules(); track $index; let index = $index) {
                  <div appCard class="p-4">
                    <div class="mb-3 flex items-start justify-between">
                      <div class="font-medium">
                        {{ sectionLabel(mod.section) }} - {{ moduleLabel(mod.module) }}
                      </div>
                      @if (modules().length > 1) {
                        <button appButton variant="ghost" size="sm" (click)="removeModule(index)">
                          <svg [appIcon]="Trash2" class="h-4 w-4"></svg>
                        </button>
                      }
                    </div>

                    <div class="grid grid-cols-2 gap-4">
                      <div>
                        <label appLabel class="text-xs">Section</label>
                        <app-select
                          class="mt-1 h-9"
                          [options]="sectionOptions"
                          [value]="mod.section"
                          (valueChange)="updateModule(index, { section: $any($event) })"
                        />
                      </div>

                      <div>
                        <label appLabel class="text-xs">Module</label>
                        <app-select
                          class="mt-1 h-9"
                          [options]="moduleOptions"
                          [value]="mod.module"
                          (valueChange)="updateModule(index, { module: $any($event) })"
                        />
                      </div>

                      <div>
                        <label appLabel class="text-xs">Difficulty (for Module 2)</label>
                        <app-select
                          class="mt-1 h-9"
                          [options]="difficultyOptions"
                          [value]="mod.difficulty"
                          (valueChange)="updateModule(index, { difficulty: $any($event) })"
                        />
                      </div>

                      <div>
                        <label appLabel class="text-xs">Time Limit (minutes)</label>
                        <input
                          appInput
                          type="number"
                          class="mt-1 h-9"
                          [value]="mod.time_limit_minutes"
                          (input)="
                            updateModule(index, {
                              time_limit_minutes: toInt($any($event.target).value, 32),
                            })
                          "
                        />
                      </div>

                      <div>
                        <label appLabel class="text-xs">Question Start</label>
                        <input
                          appInput
                          type="number"
                          class="mt-1 h-9"
                          [min]="1"
                          [max]="totalQuestions()"
                          [value]="mod.question_start"
                          (input)="
                            updateModule(index, {
                              question_start: toInt($any($event.target).value, 1),
                            })
                          "
                        />
                      </div>

                      <div>
                        <label appLabel class="text-xs">Question End</label>
                        <input
                          appInput
                          type="number"
                          class="mt-1 h-9"
                          [min]="1"
                          [max]="totalQuestions()"
                          [value]="mod.question_end"
                          (input)="
                            updateModule(index, {
                              question_end: toInt($any($event.target).value, totalQuestions()),
                            })
                          "
                        />
                      </div>
                    </div>

                    <div class="mt-2 text-xs text-muted-foreground">
                      Questions {{ mod.question_start }}-{{ mod.question_end }} ({{
                        mod.question_end - mod.question_start + 1
                      }}
                      questions)
                    </div>
                  </div>
                }
              </div>
            </div>

            <button appButton variant="outline" class="w-full flex-shrink-0" (click)="addModule()">
              <svg [appIcon]="Plus" class="mr-2 h-4 w-4"></svg>
              Add Module
            </button>
          </div>
        }

        <!-- Step 3: review -->
        @if (step() === 'review') {
          <div class="min-h-0 flex-1 space-y-4 overflow-y-auto">
            <div class="space-y-3 rounded-lg border p-4">
              <div class="flex justify-between">
                <span class="text-muted-foreground">Title:</span>
                <span class="font-medium">{{ testTitle() }}</span>
              </div>
              <div class="flex justify-between">
                <span class="text-muted-foreground">Type:</span>
                <span class="font-medium capitalize">{{ testTypeLabel() }}</span>
              </div>
              <div class="flex justify-between">
                <span class="text-muted-foreground">Modules:</span>
                <span class="font-medium">{{ modules().length }}</span>
              </div>
              <div class="flex justify-between">
                <span class="text-muted-foreground">Published:</span>
                <span class="font-medium">{{ isPublished() ? 'Yes' : 'No' }}</span>
              </div>
            </div>

            <div class="space-y-2">
              <label appLabel>Module Summary</label>
              @for (mod of modules(); track $index) {
                <div class="rounded bg-muted p-2 text-sm">
                  {{ sectionLabel(mod.section) }} {{ moduleLabel(mod.module)
                  }}{{ mod.difficulty !== 'standard' ? ' (' + mod.difficulty + ')' : '' }}:
                  Questions {{ mod.question_start }}-{{ mod.question_end }} ({{
                    mod.time_limit_minutes
                  }}
                  min)
                </div>
              }
            </div>

            <div class="rounded border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
              This will create a new test and import {{ totalInModules() }} questions across
              {{ modules().length }} module(s).
            </div>
          </div>
        }

        <!-- Navigation -->
        <div class="flex flex-shrink-0 justify-between border-t pt-4">
          <button appButton variant="outline" (click)="goBack()">
            <svg [appIcon]="ChevronLeft" class="mr-2 h-4 w-4"></svg>
            {{ step() === 'type' ? 'Cancel' : 'Back' }}
          </button>

          @if (step() === 'review') {
            <button appButton [disabled]="isLoading()" (click)="submit()">
              @if (isLoading()) {
                <svg [appIcon]="Loader2" class="mr-2 h-4 w-4 animate-spin"></svg>
                Creating...
              } @else {
                Create Test &amp; Import
              }
            </button>
          } @else {
            <button appButton [disabled]="!canAdvance()" (click)="goNext()">
              Next
              <svg [appIcon]="ChevronRight" class="ml-2 h-4 w-4"></svg>
            </button>
          }
        </div>
      </div>
    </div>
  `,
})
export class OcrTestCreationWizard {
  readonly totalQuestions = input.required<number>();
  readonly isLoading = input(false);

  readonly submitConfig = output<TestConfig>();
  readonly cancel = output<void>();

  protected readonly ChevronLeft = ChevronLeft;
  protected readonly ChevronRight = ChevronRight;
  protected readonly Loader2 = Loader2;
  protected readonly Plus = Plus;
  protected readonly Trash2 = Trash2;

  protected readonly steps = STEPS;
  protected readonly testTypeOptions = TEST_TYPE_OPTIONS;
  protected readonly sectionOptions = SECTION_OPTIONS;
  protected readonly moduleOptions = MODULE_OPTIONS;
  protected readonly difficultyOptions = DIFFICULTY_OPTIONS;

  protected readonly step = signal<Step>('type');
  protected readonly testTitle = signal('');
  protected readonly testType = signal<TestConfig['test_type']>('full_test');
  protected readonly section = signal<Section | null>(null);
  protected readonly modules = signal<ModuleConfig[]>([]);
  protected readonly isPublished = signal(false);
  protected readonly isPremium = signal(false);

  protected readonly totalInModules = computed(() =>
    this.modules().reduce((sum, m) => sum + (m.question_end - m.question_start + 1), 0),
  );

  protected readonly testTypeLabel = computed(() => this.testType().replace('_', ' '));

  /** Step 1 needs a title, step 2 needs at least one module — same two rules as React. */
  protected readonly canAdvance = computed(() =>
    this.step() === 'type' ? this.testTitle().trim().length > 0 : this.modules().length > 0,
  );

  protected sectionLabel = formatSection;
  protected moduleLabel = formatModule;

  protected stepDotClass(s: Step, i: number): string {
    const current = this.step();
    const base = 'w-8 h-8 rounded-full flex items-center justify-center text-sm font-medium';
    if (current === s) return `${base} bg-primary text-primary-foreground`;
    if (i < STEPS.indexOf(current)) return `${base} bg-primary/20 text-primary`;
    return `${base} bg-muted text-muted-foreground`;
  }

  /** `parseInt(x) || fallback` in React — an empty box or a stray letter falls back, not NaN. */
  protected toInt(raw: string, fallback: number): number {
    const n = parseInt(raw, 10);
    return isNaN(n) || n === 0 ? fallback : n;
  }

  protected onTestTypeChange(value: string | null): void {
    if (!value) return;
    const testType = value as TestConfig['test_type'];
    this.testType.set(testType);
    this.modules.set(this.initializeModules(testType, this.section() ?? undefined));
  }

  protected onSectionChange(value: string | null): void {
    if (!value) return;
    const section = value as Section;
    this.section.set(section);
    this.modules.set(this.initializeModules(this.testType(), section));
  }

  protected updateModule(index: number, updates: Partial<ModuleConfig>): void {
    this.modules.update((mods) =>
      mods.map((mod, i) => (i === index ? { ...mod, ...updates } : mod)),
    );
  }

  protected addModule(): void {
    const mods = this.modules();
    const last = mods[mods.length - 1];
    const newStart = last ? last.question_end + 1 : 1;
    this.modules.set([
      ...mods,
      {
        section: this.section() ?? 'math',
        module: 'module_1',
        difficulty: 'standard',
        question_start: newStart,
        question_end: Math.min(newStart + 21, this.totalQuestions()),
        time_limit_minutes: 35,
      },
    ]);
  }

  protected removeModule(index: number): void {
    this.modules.update((mods) => mods.filter((_, i) => i !== index));
  }

  protected goBack(): void {
    const step = this.step();
    if (step === 'type') {
      this.cancel.emit();
      return;
    }
    this.step.set(step === 'review' ? 'modules' : 'type');
  }

  protected goNext(): void {
    this.step.set(this.step() === 'type' ? 'modules' : 'review');
  }

  protected submit(): void {
    this.submitConfig.emit({
      test_title: this.testTitle(),
      test_type: this.testType(),
      section: this.section(),
      modules: this.modules(),
      is_published: this.isPublished(),
      is_premium: this.isPremium(),
    });
  }

  /**
   * Lay out the modules a test type implies, numbering them back to back: Module 1 of Reading &
   * Writing takes questions 1-27, Module 2 takes 28-54, and so on down the PDF. `section_test`
   * and `module_test` restart at 1 because they are a section on their own.
   */
  private initializeModules(testType: string, section?: Section): ModuleConfig[] {
    const modules: ModuleConfig[] = [];
    let questionStart = 1;

    const push = (
      sec: Section,
      module: ModuleConfig['module'],
      difficulty: ModuleConfig['difficulty'],
    ) => {
      const count = SAT_QUESTION_COUNTS[sec][module];
      modules.push({
        section: sec,
        module,
        difficulty,
        question_start: questionStart,
        question_end: questionStart + count - 1,
        time_limit_minutes: SAT_TIME_LIMITS[sec][module],
      });
      questionStart += count;
    };

    if (testType === 'full_test') {
      push('reading_writing', 'module_1', 'standard');
      push('reading_writing', 'module_2', 'standard');
      push('math', 'module_1', 'standard');
      push('math', 'module_2', 'standard');
    } else if (testType === 'full_test_adaptive') {
      push('reading_writing', 'module_1', 'standard');
      push('reading_writing', 'module_2', 'easier');
      push('reading_writing', 'module_2', 'harder');
      push('math', 'module_1', 'standard');
      push('math', 'module_2', 'easier');
      push('math', 'module_2', 'harder');
    } else if (testType === 'section_test' && section) {
      modules.push({
        section,
        module: 'module_1',
        difficulty: 'standard',
        question_start: 1,
        question_end: SAT_QUESTION_COUNTS[section].module_1,
        time_limit_minutes: SAT_TIME_LIMITS[section].module_1,
      });
      modules.push({
        section,
        module: 'module_2',
        difficulty: 'standard',
        question_start: SAT_QUESTION_COUNTS[section].module_1 + 1,
        question_end:
          SAT_QUESTION_COUNTS[section].module_1 + SAT_QUESTION_COUNTS[section].module_2,
        time_limit_minutes: SAT_TIME_LIMITS[section].module_2,
      });
    } else if (testType === 'module_test' && section) {
      modules.push({
        section,
        module: 'module_1',
        difficulty: 'standard',
        question_start: 1,
        question_end: this.totalQuestions(),
        time_limit_minutes: SAT_TIME_LIMITS[section].module_1,
      });
    }

    return modules;
  }
}

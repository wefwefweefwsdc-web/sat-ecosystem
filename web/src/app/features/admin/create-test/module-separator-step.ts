import { Component, computed, input, output, signal } from '@angular/core';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronUp,
  GripHorizontal,
  HelpCircle,
  RotateCcw,
} from 'lucide';
import { cn } from '@lib/utils';
import { Badge, Button, Icon, ScrollArea, Tooltip } from '@ui';
import {
  SAT_MODULES,
  validateQuestion,
  type ModuleDefinition,
  type ParsedQuestion,
} from './test-creation.types';

/**
 * Port of frontend/src/components/features/admin/TestCreation/ModuleSeparatorStep.tsx.
 *
 * The separator drag is React's own hand-rolled mouse state machine — mousedown on the handle
 * arms it, mouseenter on a question row moves it, mouseup/mouseleave disarms it — not a
 * drag-and-drop library, so CDK DragDrop is deliberately not used here.
 */

interface QuestionRow {
  question: ParsedQuestion;
  localIndex: number;
  globalIndex: number;
  missingAnswer: boolean;
  mayNeedImage: boolean;
  valid: boolean;
}

interface ModuleView {
  module: ModuleDefinition;
  moduleIndex: number;
  start: number;
  end: number;
  count: number;
  needsAnswer: number;
  needsImage: number;
  rows: QuestionRow[];
  separatorAfter: number;
  nextModule: ModuleDefinition | null;
}

@Component({
  selector: 'app-create-test-separator',
  imports: [Icon],
  host: {
    '[class]': 'classes()',
    '(mousedown)': 'dragStart.emit()',
    '(mouseup)': 'dragEnd.emit()',
    '(mouseleave)': 'dragEnd.emit()',
  },
  template: `
    <!-- Separator line -->
    <div [class]="lineClass()"></div>

    <!-- Drag handle -->
    <div [class]="handleClass()">
      <svg [appIcon]="GripHorizontal" class="w-4 h-4 text-muted-foreground"></svg>
      <span class="text-xs font-medium text-muted-foreground">
        After Q{{ afterQuestion() + 1 }}
      </span>
      <span class="text-xs text-muted-foreground">→</span>
      <span [class]="nextLabelClass()">{{ nextModule().shortLabel }}</span>
    </div>
  `,
})
export class CreateTestSeparator {
  readonly afterQuestion = input.required<number>();
  readonly nextModule = input.required<ModuleDefinition>();
  readonly isDragging = input.required<boolean>();

  readonly dragStart = output<void>();
  readonly dragEnd = output<void>();

  protected readonly GripHorizontal = GripHorizontal;

  protected readonly classes = computed(() =>
    cn(
      'relative my-2 py-3 flex items-center justify-center group cursor-grab active:cursor-grabbing',
      this.isDragging() && 'z-20',
    ),
  );

  protected readonly lineClass = computed(() =>
    cn(
      'absolute inset-x-0 h-1 rounded-full transition-all',
      this.isDragging()
        ? 'bg-primary shadow-lg shadow-primary/30'
        : 'bg-border group-hover:bg-primary/50',
    ),
  );

  protected readonly handleClass = computed(() =>
    cn(
      'relative z-10 flex items-center gap-2 px-4 py-1.5 rounded-full border-2 bg-background transition-all',
      this.isDragging()
        ? 'border-primary shadow-lg scale-105'
        : 'border-border group-hover:border-primary/50',
    ),
  );

  protected readonly nextLabelClass = computed(() =>
    cn('text-xs font-semibold', this.nextModule().color),
  );
}

@Component({
  selector: 'app-create-test-module-separator-step',
  imports: [Badge, Button, Icon, ScrollArea, Tooltip, CreateTestSeparator],
  host: { class: 'h-full flex flex-col' },
  template: `
    <!-- Header -->
    <div class="px-6 py-4 border-b bg-card shrink-0">
      <div class="flex items-center justify-between">
        <div>
          <h1 class="text-2xl font-bold tracking-tight">Separate Modules</h1>
          <p class="text-sm text-muted-foreground mt-1">
            Drag the separators to define where each module starts and ends
          </p>
        </div>
        <div class="flex items-center gap-3">
          <button appButton variant="outline" size="sm" class="gap-2" (click)="resetSeparators.emit()">
            <svg [appIcon]="RotateCcw" class="w-4 h-4"></svg>
            Reset to Default
          </button>
          <span appBadge variant="secondary" class="text-sm px-3 py-1">
            {{ questions().length }} Questions Total
          </span>
        </div>
      </div>

      <!-- Module overview -->
      <div class="flex gap-2 mt-4 flex-wrap">
        @for (view of moduleViews(); track view.module.id) {
          <div [class]="chipClass(view)">
            <span [class]="boldColor(view)">{{ view.module.shortLabel }}</span>
            <span class="text-muted-foreground">
              {{ view.count }} Q
              @if (view.needsAnswer > 0) {
                <span class="text-red-500 ml-1">({{ view.needsAnswer }} missing)</span>
              }
            </span>
          </div>
        }
      </div>
    </div>

    <!-- Main content -->
    <div class="flex-1 flex overflow-hidden">
      <!-- Question list with separators -->
      <div appScrollArea class="flex-1">
        <div class="p-6 space-y-0">
          @for (view of moduleViews(); track view.module.id) {
            <div class="relative">
              <!-- Module Header -->
              <div [class]="moduleHeaderClass(view)" (click)="toggleModuleCollapse(view.moduleIndex)">
                <div class="flex items-center gap-3">
                  <div [class]="dotClass(view)"></div>
                  <h3 [class]="boldColor(view)">{{ view.module.label }}</h3>
                  <span appBadge variant="outline" class="text-xs">{{ view.count }} questions</span>
                  @if (view.needsAnswer > 0) {
                    <span appBadge variant="destructive" class="text-xs">
                      {{ view.needsAnswer }} need answer
                    </span>
                  }
                </div>
                <button appButton variant="ghost" size="icon" class="h-8 w-8">
                  @if (isCollapsed(view.moduleIndex)) {
                    <svg [appIcon]="ChevronDown" class="w-4 h-4"></svg>
                  } @else {
                    <svg [appIcon]="ChevronUp" class="w-4 h-4"></svg>
                  }
                </button>
              </div>

              <!-- Questions -->
              @if (!isCollapsed(view.moduleIndex)) {
                <div [class]="moduleBodyClass(view)">
                  <div class="divide-y divide-border/50">
                    @for (row of view.rows; track row.question.id) {
                      <div
                        [class]="rowClass()"
                        (mouseenter)="handleDragOver(row.globalIndex)"
                      >
                        <!-- Question number -->
                        <div [class]="numberTileClass(view)">Q{{ row.localIndex + 1 }}</div>

                        <!-- Question preview -->
                        <div class="flex-1 min-w-0">
                          <p class="text-sm truncate">
                            {{ row.question.question_text.slice(0, 80)
                            }}@if (row.question.question_text.length > 80) {
                              ...
                            }
                          </p>
                          <div class="flex items-center gap-2 mt-0.5">
                            @if (row.question.domain; as domain) {
                              <span class="text-xs text-muted-foreground capitalize">
                                {{ prettyDomain(domain) }}
                              </span>
                            }
                            @if (row.question.question_type === 'student_produced_response') {
                              <span appBadge variant="outline" class="text-xs py-0">Grid-in</span>
                            }
                          </div>
                        </div>

                        <!-- Status indicators -->
                        <div class="flex items-center gap-1.5 shrink-0">
                          @if (row.missingAnswer) {
                            <span appTooltip="Missing answer" class="inline-flex">
                              <svg [appIcon]="HelpCircle" class="w-4 h-4 text-red-500"></svg>
                            </span>
                          }
                          @if (row.mayNeedImage) {
                            <span appTooltip="May need image" class="inline-flex">
                              <svg [appIcon]="AlertTriangle" class="w-4 h-4 text-amber-500"></svg>
                            </span>
                          }
                          @if (row.valid) {
                            <svg [appIcon]="Check" class="w-4 h-4 text-green-500"></svg>
                          }
                        </div>
                      </div>
                    }
                  </div>
                </div>
              }

              <!-- Separator (draggable divider between modules) -->
              @if (view.nextModule; as nextModule) {
                <app-create-test-separator
                  [afterQuestion]="view.separatorAfter"
                  [nextModule]="nextModule"
                  [isDragging]="draggedSeparator() === view.moduleIndex"
                  (dragStart)="handleDragStart(view.moduleIndex)"
                  (dragEnd)="handleDragEnd()"
                />
              }
            </div>
          }
        </div>
      </div>

      <!-- Side panel - Module summary -->
      <div class="w-72 border-l bg-card p-4 shrink-0 hidden lg:block">
        <h3 class="font-semibold mb-4">Module Summary</h3>
        <div class="space-y-3">
          @for (view of moduleViews(); track view.module.id) {
            <div [class]="summaryCardClass(view)">
              <div class="flex items-center justify-between mb-2">
                <span [class]="summaryLabelClass(view)">{{ view.module.shortLabel }}</span>
                <span [class]="summaryCountClass(view)">
                  {{ view.count }}/{{ view.module.defaultQuestionCount }}
                </span>
              </div>
              <div class="text-xs text-muted-foreground space-y-1">
                <div class="flex justify-between">
                  <span>Time limit:</span>
                  <span>{{ view.module.timeLimit }} min</span>
                </div>
                @if (view.needsAnswer > 0) {
                  <div class="flex justify-between text-red-500">
                    <span>Missing answers:</span>
                    <span>{{ view.needsAnswer }}</span>
                  </div>
                }
              </div>
            </div>
          }
        </div>

        <!-- Tips -->
        <div class="mt-6 p-3 rounded-lg bg-muted/50 text-sm">
          <h4 class="font-medium mb-2">Tips</h4>
          <ul class="text-xs text-muted-foreground space-y-1">
            <li>• Standard SAT: 27 RW + 22 Math per module</li>
            <li>• Drag separators to adjust boundaries</li>
            <li>• Click module headers to collapse/expand</li>
          </ul>
        </div>
      </div>
    </div>

    <!-- Footer navigation -->
    <div class="px-6 py-4 border-t bg-card shrink-0 flex justify-between">
      <button appButton variant="outline" size="lg" class="gap-2" (click)="prev.emit()">
        <svg [appIcon]="ArrowLeft" class="w-5 h-5"></svg>
        Back
      </button>

      <button appButton size="lg" class="gap-2 px-8" (click)="next.emit()">
        Review Questions
        <svg [appIcon]="ArrowRight" class="w-5 h-5"></svg>
      </button>
    </div>
  `,
})
export class CreateTestModuleSeparatorStep {
  readonly questions = input.required<ParsedQuestion[]>();
  readonly separators = input.required<number[]>();

  readonly separatorChange = output<{ moduleIndex: number; afterQuestionIndex: number }>();
  readonly resetSeparators = output<void>();
  readonly next = output<void>();
  readonly prev = output<void>();

  protected readonly AlertTriangle = AlertTriangle;
  protected readonly ArrowLeft = ArrowLeft;
  protected readonly ArrowRight = ArrowRight;
  protected readonly Check = Check;
  protected readonly ChevronDown = ChevronDown;
  protected readonly ChevronUp = ChevronUp;
  protected readonly HelpCircle = HelpCircle;
  protected readonly RotateCcw = RotateCcw;

  protected readonly draggedSeparator = signal<number | null>(null);
  private readonly collapsedModules = signal<ReadonlySet<number>>(new Set<number>());

  protected readonly moduleViews = computed<ModuleView[]>(() => {
    const questions = this.questions();
    const separators = this.separators();

    return SAT_MODULES.map((module, moduleIndex) => {
      const start = moduleIndex === 0 ? 0 : separators[moduleIndex - 1]! + 1;
      const end = moduleIndex < separators.length ? separators[moduleIndex]! : questions.length - 1;
      const slice = questions.slice(start, end + 1);

      let needsAnswer = 0;
      let needsImage = 0;
      const rows: QuestionRow[] = slice.map((question, localIndex) => {
        const issues = validateQuestion(question).issues;
        const missingAnswer = issues.includes('Missing correct answer');
        const mayNeedImage = issues.includes('May need an image');
        if (mayNeedImage) needsImage++;
        return {
          question,
          localIndex,
          globalIndex: start + localIndex,
          missingAnswer,
          mayNeedImage,
          valid: issues.length === 0,
        };
      });

      // The chip/header counter uses React's own looser rule, not validateQuestion's.
      needsAnswer = slice.filter(
        (q) =>
          !q.correct_answer ||
          q.correct_answer.length === 0 ||
          q.correct_answer[0]?.includes('NEED_ANSWER'),
      ).length;

      return {
        module,
        moduleIndex,
        start,
        end,
        count: end - start + 1,
        needsAnswer,
        needsImage,
        rows,
        separatorAfter: separators[moduleIndex] ?? 0,
        nextModule: moduleIndex < SAT_MODULES.length - 1 ? SAT_MODULES[moduleIndex + 1]! : null,
      };
    });
  });

  protected isCollapsed(moduleIndex: number): boolean {
    return this.collapsedModules().has(moduleIndex);
  }

  protected toggleModuleCollapse(moduleIndex: number): void {
    this.collapsedModules.update((prev) => {
      const next = new Set(prev);
      if (next.has(moduleIndex)) {
        next.delete(moduleIndex);
      } else {
        next.add(moduleIndex);
      }
      return next;
    });
  }

  protected handleDragStart(separatorIndex: number): void {
    this.draggedSeparator.set(separatorIndex);
  }

  protected handleDragEnd(): void {
    this.draggedSeparator.set(null);
  }

  protected handleDragOver(questionIndex: number): void {
    const dragged = this.draggedSeparator();
    if (dragged === null) return;

    const separators = this.separators();
    // Ensure separators stay in order
    const prevSep = dragged > 0 ? separators[dragged - 1]! : -1;
    const nextSep =
      dragged < separators.length - 1 ? separators[dragged + 1]! : this.questions().length;

    if (questionIndex > prevSep && questionIndex < nextSep) {
      this.separatorChange.emit({ moduleIndex: dragged, afterQuestionIndex: questionIndex });
    }
  }

  protected prettyDomain(domain: string): string {
    return domain.replace(/_/g, ' ');
  }

  protected chipClass(view: ModuleView): string {
    return cn(
      'flex items-center gap-2 px-3 py-1.5 rounded-lg border text-sm',
      view.module.bgColor,
      view.module.borderColor,
    );
  }

  protected boldColor(view: ModuleView): string {
    return cn('font-semibold', view.module.color);
  }

  protected dotClass(view: ModuleView): string {
    return cn('w-2 h-2 rounded-full', view.module.color.replace('text-', 'bg-'));
  }

  protected moduleHeaderClass(view: ModuleView): string {
    return cn(
      'sticky top-0 z-10 flex items-center justify-between px-4 py-3 rounded-t-xl border-x border-t cursor-pointer',
      view.module.bgColor,
      view.module.borderColor,
      view.moduleIndex > 0 && 'mt-1',
    );
  }

  protected moduleBodyClass(view: ModuleView): string {
    return cn('border-x border-b rounded-b-xl overflow-hidden', view.module.borderColor);
  }

  protected rowClass(): string {
    return cn(
      'flex items-center gap-3 px-4 py-2.5 hover:bg-muted/30 transition-colors',
      this.draggedSeparator() !== null && 'cursor-pointer',
    );
  }

  protected numberTileClass(view: ModuleView): string {
    return cn(
      'w-10 h-8 rounded-lg flex items-center justify-center text-sm font-bold shrink-0',
      view.module.bgColor,
      view.module.color,
    );
  }

  protected summaryCardClass(view: ModuleView): string {
    return cn('p-3 rounded-xl border', view.module.bgColor, view.module.borderColor);
  }

  protected summaryLabelClass(view: ModuleView): string {
    return cn('font-semibold text-sm', view.module.color);
  }

  protected summaryCountClass(view: ModuleView): string {
    const isValid =
      view.count >= view.module.defaultQuestionCount - 2 &&
      view.count <= view.module.defaultQuestionCount + 2;
    return cn('text-sm font-mono', isValid ? 'text-green-600' : 'text-amber-600');
  }
}

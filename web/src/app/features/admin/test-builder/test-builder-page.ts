import { Component, computed, effect, inject, input, output, signal, untracked, viewChild } from '@angular/core';
import { Router } from '@angular/router';
import { CdkDrag, CdkDragHandle, CdkDropList, moveItemInArray, type CdkDragDrop } from '@angular/cdk/drag-drop';
import { firstValueFrom } from 'rxjs';
import {
  ArrowLeft,
  BookOpen,
  Braces,
  Calculator,
  ChevronDown,
  Clock,
  Copy,
  GripVertical,
  LayoutTemplate,
  Link as LinkIcon,
  MoreVertical,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Settings,
  Sparkles,
  Target,
  Trash2,
  Zap,
  type IconNode,
} from 'lucide';
import type {
  ModuleDifficulty,
  SATModule,
  SATSection,
  Test,
  TestModule,
  TestType,
} from '@core/exam/exam.types';
import { TestService } from '@core/tests';
import { CourseService } from '@core/courses';
import { apiErrorMessage } from '@core/api/api-error';
import { cn } from '@lib/utils';
import {
  Badge,
  Button,
  CARD,
  COLLAPSIBLE,
  DROPDOWN_MENU,
  Icon,
  Input,
  Select,
  type SelectOption,
  Switch,
  Textarea,
  ToastService,
} from '@ui';
import { CreateModuleDialog, type CreateModuleFormData } from './create-module-dialog';
import { MockSessionsPanel } from './mock-sessions-panel';
import { ModuleEditor } from './module-editor';
import { TestJsonDialog } from '../test-json-dialog';

/**
 * Port of frontend/src/pages/admin/TestBuilderPage.tsx — the `/admin/tests/new` and
 * `/admin/tests/:id` screens, which are the same component in both stacks.
 *
 * With no id the page is the template chooser; with an id it is the module list plus the
 * settings column. `id` and `questionId` arrive as router inputs
 * (`withComponentInputBinding()`), which is what replaces `useParams` and `useSearchParams`.
 */

interface TemplateDefinition {
  id: string;
  name: string;
  description: string;
  icon: IconNode;
  color: string;
  modules: number;
}

const TEMPLATE_CARDS: TemplateDefinition[] = [
  {
    id: 'adaptive',
    name: 'Adaptive SAT',
    description:
      'Full exam with 6 modules: Standard path + Easy/Hard adaptive paths for both sections.',
    icon: Target,
    color: 'from-indigo-500 to-violet-600',
    modules: 6,
  },
  {
    id: 'linear',
    name: 'Linear Practice',
    description: 'Standard practice test with 4 modules (2 R&W + 2 Math). Non-adaptive.',
    icon: LayoutTemplate,
    color: 'from-blue-500 to-cyan-500',
    modules: 4,
  },
  {
    id: 'rw',
    name: 'R&W Section',
    description: 'Focused Reading & Writing practice. 3 modules (Adaptive).',
    icon: BookOpen,
    color: 'from-amber-500 to-orange-600',
    modules: 3,
  },
  {
    id: 'math',
    name: 'Math Section',
    description: 'Focused Math practice. 3 modules (Adaptive).',
    icon: Calculator,
    color: 'from-emerald-500 to-green-600',
    modules: 3,
  },
];

interface TemplateModule {
  section: SATSection;
  module: SATModule;
  difficulty: ModuleDifficulty;
  time_limit_minutes: number;
  order_index: number;
}

const TEMPLATES: Record<string, TemplateModule[]> = {
  adaptive: [
    { section: 'reading_writing', module: 'module_1', difficulty: 'standard', time_limit_minutes: 32, order_index: 0 },
    { section: 'reading_writing', module: 'module_2', difficulty: 'easier', time_limit_minutes: 32, order_index: 1 },
    { section: 'reading_writing', module: 'module_2', difficulty: 'harder', time_limit_minutes: 32, order_index: 2 },
    { section: 'math', module: 'module_1', difficulty: 'standard', time_limit_minutes: 35, order_index: 3 },
    { section: 'math', module: 'module_2', difficulty: 'easier', time_limit_minutes: 35, order_index: 4 },
    { section: 'math', module: 'module_2', difficulty: 'harder', time_limit_minutes: 35, order_index: 5 },
  ],
  linear: [
    { section: 'reading_writing', module: 'module_1', difficulty: 'standard', time_limit_minutes: 32, order_index: 0 },
    { section: 'reading_writing', module: 'module_2', difficulty: 'standard', time_limit_minutes: 32, order_index: 1 },
    { section: 'math', module: 'module_1', difficulty: 'standard', time_limit_minutes: 35, order_index: 2 },
    { section: 'math', module: 'module_2', difficulty: 'standard', time_limit_minutes: 35, order_index: 3 },
  ],
  rw: [
    { section: 'reading_writing', module: 'module_1', difficulty: 'standard', time_limit_minutes: 32, order_index: 0 },
    { section: 'reading_writing', module: 'module_2', difficulty: 'easier', time_limit_minutes: 32, order_index: 1 },
    { section: 'reading_writing', module: 'module_2', difficulty: 'harder', time_limit_minutes: 32, order_index: 2 },
  ],
  math: [
    { section: 'math', module: 'module_1', difficulty: 'standard', time_limit_minutes: 35, order_index: 0 },
    { section: 'math', module: 'module_2', difficulty: 'easier', time_limit_minutes: 35, order_index: 1 },
    { section: 'math', module: 'module_2', difficulty: 'harder', time_limit_minutes: 35, order_index: 2 },
  ],
};

const MOCK_STATUS_OPTIONS: SelectOption[] = [
  { value: 'draft', label: 'Draft' },
  { value: 'active', label: 'Active' },
  { value: 'expired', label: 'Expired' },
];

/** One row in the module list. The whole card is the click target; the grip drags it. */
@Component({
  selector: 'app-test-builder-module-card',
  imports: [Badge, Button, Icon, CdkDragHandle, ...DROPDOWN_MENU],
  host: {
    '[class]': 'classes()',
    '(click)': 'open.emit()',
  },
  template: `
    <div class="flex items-start gap-4">
      <!-- Drag Handle -->
      <div
        cdkDragHandle
        class="mt-2 text-muted-foreground/30 cursor-grab active:cursor-grabbing opacity-0 group-hover:opacity-100 transition-opacity p-1 hover:bg-muted rounded"
      >
        <svg [appIcon]="GripVertical" class="h-5 w-5"></svg>
      </div>

      <!-- Difficulty Stripe -->
      <div [class]="stripeClass()"></div>

      <!-- Icon -->
      <div [class]="iconClass()">
        @if (isRW()) {
          <svg [appIcon]="BookOpen" class="w-5 h-5"></svg>
        } @else {
          <svg [appIcon]="Calculator" class="w-5 h-5"></svg>
        }
      </div>

      <!-- Info -->
      <div class="flex-1 min-w-0">
        <div class="flex items-center gap-2 mb-1.5">
          <h3 class="font-serif font-semibold text-lg text-foreground tracking-tight">
            {{ isRW() ? 'Reading & Writing' : 'Math' }}
          </h3>
          <span class="text-muted-foreground">•</span>
          <span class="text-sm font-medium text-muted-foreground">
            {{ module().module === 'module_1' ? 'Module 1' : 'Module 2' }}
          </span>
          @if (module().difficulty !== 'standard') {
            <span appBadge variant="outline" [class]="difficultyBadgeClass()">
              {{ module().difficulty }} Path
            </span>
          }
        </div>

        <div class="flex items-center gap-4 text-xs text-muted-foreground font-medium">
          <span class="flex items-center gap-1.5 bg-muted/50 px-2 py-1 rounded-md">
            <svg [appIcon]="Clock" class="h-3.5 w-3.5"></svg>
            {{ module().time_limit_minutes }} min
          </span>
          <span [class]="countClass()">
            <div [class]="dotClass()"></div>
            {{ questionCount() }} / {{ targetCount() }} Questions
          </span>
        </div>
      </div>

      <!-- Actions -->
      <div class="flex items-center gap-1">
        <button
          appButton
          variant="ghost"
          size="icon"
          class="opacity-0 group-hover:opacity-100 transition-all text-muted-foreground hover:text-foreground"
          (click)="openFromButton($event)"
        >
          <svg [appIcon]="Pencil" class="h-4 w-4"></svg>
        </button>
        <app-dropdown-menu align="end" contentClass="w-48" (click)="stop($event)">
          <button
            appDropdownTrigger
            appButton
            variant="ghost"
            size="icon"
            class="opacity-0 group-hover:opacity-100 transition-all"
          >
            <svg [appIcon]="MoreVertical" class="h-4 w-4"></svg>
          </button>
          <button type="button" appDropdownMenuItem class="w-full" (click)="open.emit()">
            <svg [appIcon]="Settings" class="w-4 h-4 mr-2"></svg> Edit Details
          </button>
          <button type="button" appDropdownMenuItem class="w-full" (click)="duplicate.emit()">
            <svg [appIcon]="Copy" class="w-4 h-4 mr-2"></svg> Duplicate
          </button>
          <app-dropdown-menu-separator />
          <button type="button" appDropdownMenuItem class="w-full text-red-600" (click)="remove.emit()">
            <svg [appIcon]="Trash2" class="w-4 h-4 mr-2"></svg> Delete
          </button>
        </app-dropdown-menu>
      </div>
    </div>
  `,
})
export class TestBuilderModuleCard {
  readonly module = input.required<TestModule>();
  readonly open = output<void>();
  readonly remove = output<void>();
  readonly duplicate = output<void>();

  protected readonly GripVertical = GripVertical;
  protected readonly BookOpen = BookOpen;
  protected readonly Calculator = Calculator;
  protected readonly Clock = Clock;
  protected readonly Pencil = Pencil;
  protected readonly MoreVertical = MoreVertical;
  protected readonly Settings = Settings;
  protected readonly Copy = Copy;
  protected readonly Trash2 = Trash2;

  protected readonly isRW = computed(() => this.module().section === 'reading_writing');
  protected readonly questionCount = computed(() => this.module().questions?.length || 0);
  protected readonly targetCount = computed(() => (this.isRW() ? 27 : 22));
  protected readonly onTarget = computed(() => this.questionCount() === this.targetCount());

  protected readonly classes = computed(() =>
    cn(
      'group relative bg-card border rounded-xl p-5 shadow-sm hover:shadow-md transition-all duration-200 cursor-pointer select-none block',
      this.isRW() ? 'hover:border-blue-200' : 'hover:border-amber-200',
    ),
  );
  protected readonly stripeClass = computed(() => {
    const difficulty = this.module().difficulty;
    const color =
      difficulty === 'easier' ? 'bg-green-400' : difficulty === 'harder' ? 'bg-red-400' : 'bg-primary/20';
    return cn('absolute left-0 top-4 bottom-4 w-1 rounded-r-full', color);
  });
  protected readonly difficultyBadgeClass = computed(() => {
    const difficulty = this.module().difficulty;
    const color =
      difficulty === 'easier'
        ? 'bg-green-100 text-green-700'
        : difficulty === 'harder'
          ? 'bg-red-100 text-red-700'
          : '';
    return cn('ml-2 capitalize border-0 font-medium', color);
  });
  protected readonly iconClass = computed(() =>
    cn(
      'w-12 h-12 rounded-xl flex items-center justify-center shrink-0 shadow-sm border',
      this.isRW()
        ? 'bg-blue-50 text-blue-600 border-blue-100'
        : 'bg-amber-50 text-amber-600 border-amber-100',
    ),
  );
  protected readonly countClass = computed(() =>
    cn(
      'flex items-center gap-1.5 px-2 py-1 rounded-md transition-colors',
      this.onTarget() ? 'bg-green-50 text-green-700' : 'bg-muted/50',
    ),
  );
  protected readonly dotClass = computed(() =>
    cn('w-1.5 h-1.5 rounded-full', this.onTarget() ? 'bg-green-600' : 'bg-amber-500'),
  );

  protected openFromButton(event: Event): void {
    event.stopPropagation();
    this.open.emit();
  }

  /** The menu lives in an overlay; this only keeps the trigger click off the card. */
  protected stop(event: Event): void {
    event.stopPropagation();
  }
}

/** One of the four starting structures offered on `/admin/tests/new`. */
@Component({
  selector: 'app-test-builder-template-card',
  imports: [Icon],
  host: { class: 'contents' },
  template: `
    <button
      type="button"
      class="relative flex flex-col items-start p-6 rounded-xl border bg-card hover:border-primary/50 hover:shadow-md transition-all group text-left h-full"
      (click)="choose.emit()"
    >
      <div [class]="iconClass()">
        <svg [appIcon]="template().icon" class="w-6 h-6"></svg>
      </div>
      <h3 class="font-serif font-bold text-lg mb-2 group-hover:text-primary transition-colors">
        {{ template().name }}
      </h3>
      <p class="text-sm text-muted-foreground leading-relaxed mb-4">{{ template().description }}</p>

      <div
        class="mt-auto flex items-center gap-2 text-xs font-medium text-muted-foreground bg-muted/50 px-2 py-1 rounded-md"
      >
        <svg [appIcon]="LayoutTemplate" class="w-3 h-3"></svg>
        {{ template().modules }} Modules
      </div>

      <div class="absolute top-4 right-4 opacity-0 group-hover:opacity-100 transition-opacity">
        <svg [appIcon]="Sparkles" class="w-5 h-5 text-primary"></svg>
      </div>
    </button>
  `,
})
export class TestBuilderTemplateCard {
  readonly template = input.required<TemplateDefinition>();
  readonly choose = output<void>();

  protected readonly LayoutTemplate = LayoutTemplate;
  protected readonly Sparkles = Sparkles;

  protected readonly iconClass = computed(() =>
    cn(
      'w-12 h-12 rounded-xl flex items-center justify-center mb-4 text-white bg-gradient-to-br shadow-sm',
      this.template().color,
    ),
  );
}

@Component({
  selector: 'app-admin-test-builder-page',
  imports: [
    Badge,
    Button,
    CreateModuleDialog,
    Icon,
    Input,
    MockSessionsPanel,
    ModuleEditor,
    Select,
    Switch,
    TestBuilderModuleCard,
    TestBuilderTemplateCard,
    TestJsonDialog,
    Textarea,
    CdkDrag,
    CdkDropList,
    ...CARD,
    ...COLLAPSIBLE,
  ],
  host: { class: 'block min-h-screen bg-background pb-20' },
  template: `
    @if (isLoading()) {
      <div class="h-screen flex items-center justify-center">
        <div class="w-8 h-8 border-4 border-primary border-t-transparent rounded-full animate-spin"></div>
      </div>
    } @else {
      <!-- Header -->
      <header class="sticky top-0 z-30 bg-background/80 backdrop-blur-md border-b">
        <div class="max-w-6xl mx-auto px-4 h-16 flex items-center justify-between">
          <div class="flex items-center gap-4">
            <button appButton variant="ghost" size="sm" (click)="back()">
              <svg [appIcon]="ArrowLeft" class="w-4 h-4 mr-2"></svg> Back
            </button>
            <div class="h-6 w-px bg-border"></div>
            <span class="font-semibold text-sm">Test Builder</span>
            @if (isPublished()) {
              <span appBadge class="bg-green-100 text-green-700 hover:bg-green-100 border-0">
                Published
              </span>
            }
          </div>

          <div class="flex items-center gap-3">
            @if (!isNew()) {
              <div class="flex items-center gap-2 mr-4">
                <span class="text-sm font-medium text-muted-foreground">Draft</span>
                <app-switch [checked]="isPublished()" (checkedChange)="setPublished($event)" />
                <span class="text-sm font-medium">Publish</span>
              </div>
            }
            @if (savedTestId()) {
              <button appButton variant="outline" title="Get this test as JSON" (click)="isJsonOpen.set(true)">
                <svg [appIcon]="Braces" class="w-4 h-4 mr-2"></svg> JSON
              </button>
            }
            <button
              appButton
              class="btn-premium min-w-[100px]"
              [disabled]="saving() || isNew()"
              (click)="saveDetails()"
            >
              @if (saving()) {
                Saving...
              } @else {
                <svg [appIcon]="Save" class="w-4 h-4 mr-2"></svg> Save
              }
            </button>
          </div>
        </div>
      </header>

      <main class="max-w-6xl mx-auto px-4 py-8">
        <!-- Title Section -->
        <div class="mb-10 space-y-4">
          <input
            appInput
            placeholder="Untitled Test"
            class="text-4xl font-serif font-bold bg-transparent border-0 px-0 shadow-none focus-visible:ring-0 placeholder:text-muted-foreground/30 h-auto"
            [value]="title()"
            (input)="title.set($any($event.target).value)"
          />
          <textarea
            appTextarea
            placeholder="Add a description..."
            class="resize-none bg-transparent border-0 px-0 shadow-none focus-visible:ring-0 text-muted-foreground h-auto min-h-[60px]"
            [value]="description()"
            (input)="description.set($any($event.target).value)"
          ></textarea>
        </div>

        @if (isNew()) {
          <!-- Create Mode: Templates -->
          <div class="animate-fade-in">
            <div class="flex items-center gap-2 mb-6 text-xl font-semibold">
              <svg [appIcon]="Sparkles" class="w-5 h-5 text-primary"></svg>
              <h2>Choose a Structure</h2>
            </div>
            <div class="grid md:grid-cols-2 lg:grid-cols-4 gap-6">
              @for (template of templates; track template.id) {
                <app-test-builder-template-card
                  [template]="template"
                  (choose)="selectTemplate(template.id)"
                />
              }
            </div>
          </div>
        } @else {
          <!-- Edit Mode: Module List -->
          <div class="grid lg:grid-cols-3 gap-8 animate-fade-in">
            <!-- Left Col: Modules -->
            <div class="lg:col-span-2 space-y-6">
              <div class="flex items-center justify-between">
                <h2 class="text-xl font-semibold">Modules</h2>
                <button appButton variant="outline" size="sm" (click)="isCreateModuleOpen.set(true)">
                  <svg [appIcon]="Plus" class="w-4 h-4 mr-2"></svg> Add Module
                </button>
              </div>

              @if (!test()?.modules?.length) {
                <div
                  class="border-2 border-dashed rounded-xl p-12 text-center hover:bg-muted/30 hover:border-primary/50 cursor-pointer transition-all"
                  (click)="isCreateModuleOpen.set(true)"
                >
                  <div class="w-16 h-16 rounded-full bg-muted flex items-center justify-center mx-auto mb-4">
                    <svg [appIcon]="Plus" class="w-6 h-6 text-muted-foreground"></svg>
                  </div>
                  <h3 class="font-semibold text-lg">No modules yet</h3>
                  <p class="text-muted-foreground text-sm">Click to add your first module</p>
                </div>
              } @else {
                <div class="space-y-4" cdkDropList (cdkDropListDropped)="dropModule($event)">
                  @for (module of localModules(); track module.id ?? $index) {
                    <app-test-builder-module-card
                      cdkDrag
                      [module]="module"
                      (open)="openModule(module)"
                      (remove)="deleteModule(module)"
                      (duplicate)="duplicateModule(module)"
                    />
                  }
                </div>
              }
            </div>

            <!-- Right Col: Settings -->
            <div class="space-y-6">
              <div appCard>
                <div appCardHeader>
                  <h3 appCardTitle class="text-base">Settings</h3>
                </div>
                <div appCardContent class="space-y-4">
                  <div class="flex items-center justify-between">
                    <div class="space-y-0.5">
                      <div class="text-sm font-medium">Premium Only</div>
                      <div class="text-xs text-muted-foreground">Require subscription</div>
                    </div>
                    <app-switch [checked]="isPremium()" (checkedChange)="setPremium($event)" />
                  </div>
                  <div class="flex items-center justify-between">
                    <div class="space-y-0.5">
                      <div class="text-sm font-medium">Mock Course Folder</div>
                      <div class="text-xs text-muted-foreground">Show in Mock Exams section</div>
                    </div>
                    <app-switch [checked]="inMockCourse()" (checkedChange)="setInMockCourse($event)" />
                  </div>
                  @if (inMockCourse() && mockFolders().length > 1) {
                    <div class="space-y-1.5">
                      <label class="text-sm font-medium" for="mock-folder">Folder</label>
                      <select
                        id="mock-folder"
                        class="h-9 w-full rounded-md border bg-background px-2 text-sm"
                        [disabled]="isNew() || saving()"
                        (change)="setMockFolder($any($event.target).value)"
                      >
                        @for (f of mockFolders(); track f.id) {
                          <option [value]="'' + f.id" [selected]="'' + f.id === mockFolderValue()">
                            {{ f.title }}
                          </option>
                        }
                      </select>
                      <div class="text-xs text-muted-foreground">
                        Students see this test only inside the folder picked here.
                      </div>
                    </div>
                  }
                  <div class="pt-4 border-t">
                    <div class="text-xs font-semibold text-muted-foreground uppercase mb-3">
                      Quick Actions
                    </div>
                    <button
                      appButton
                      variant="outline"
                      class="w-full justify-start text-muted-foreground hover:text-foreground mb-2"
                    >
                      <svg [appIcon]="Zap" class="w-4 h-4 mr-2"></svg> Bulk Import Questions
                    </button>
                    <button
                      appButton
                      variant="outline"
                      class="w-full justify-start text-muted-foreground hover:text-foreground"
                    >
                      <svg [appIcon]="Copy" class="w-4 h-4 mr-2"></svg> Duplicate Test
                    </button>
                  </div>
                </div>
              </div>

              <!-- Mock Test Settings -->
              <div appCard [class]="mockCardClass()">
                <div appCardHeader>
                  <h3 appCardTitle class="text-base flex items-center gap-2">
                    <svg [appIcon]="LinkIcon" class="w-4 h-4 text-indigo-600"></svg>
                    Mock Test
                  </h3>
                </div>
                <div appCardContent class="space-y-4">
                  <div class="flex items-center justify-between">
                    <div class="space-y-0.5">
                      <div class="text-sm font-medium">Enable Mock Mode</div>
                      <div class="text-xs text-muted-foreground">Access via code only</div>
                    </div>
                    <app-switch [checked]="isMock()" (checkedChange)="setMock($event)" />
                  </div>

                  @if (isMock()) {
                    <!--
                      Sittings first: one test is sat by many schools on many days, and each
                      sitting is the thing an admin actually hands out and later prints.
                    -->
                    @if (savedTestId(); as savedId) {
                      <app-mock-sessions-panel [testId]="savedId" />
                    } @else {
                      <p class="text-xs text-muted-foreground">
                        Save the test first, then you can create sittings for it.
                      </p>
                    }

                    <!--
                      The single code this test had before sittings existed. It still works and
                      is still regenerable — codes printed and posted to schools have to keep
                      resolving — but it is no longer the thing you reach for first.
                    -->
                    <app-collapsible [(open)]="isLegacyCodeOpen" class="pt-3 border-t">
                      <button
                        appCollapsibleTrigger
                        type="button"
                        class="flex w-full items-center justify-between text-xs font-semibold text-muted-foreground uppercase hover:text-foreground"
                      >
                        Legacy single code
                        <svg [appIcon]="ChevronDown" [class]="legacyChevronClass()"></svg>
                      </button>
                      <app-collapsible-content class="space-y-4 pt-3">
                        <div class="space-y-1.5">
                          <div class="text-xs font-semibold text-muted-foreground uppercase">Status</div>
                          <app-select
                            class="h-9"
                            [options]="mockStatusOptions"
                            [value]="mockStatus()"
                            (valueChange)="changeMockStatus($event)"
                          />
                        </div>

                        <div class="space-y-1.5">
                          <div class="text-xs font-semibold text-muted-foreground uppercase">
                            Access Code
                          </div>
                          @if (mockCode(); as code) {
                            <div class="flex items-center gap-2">
                              <div
                                class="flex-1 font-mono text-lg font-bold tracking-widest bg-white border rounded-lg px-3 py-2 text-indigo-700 text-center"
                              >
                                {{ code }}
                              </div>
                              <button
                                appButton
                                variant="outline"
                                size="icon"
                                class="h-10 w-10 shrink-0"
                                (click)="copyCode(code)"
                              >
                                <svg [appIcon]="Copy" class="w-4 h-4"></svg>
                              </button>
                            </div>
                          } @else {
                            <p class="text-xs text-muted-foreground">No code generated yet</p>
                          }
                          <button
                            appButton
                            variant="outline"
                            size="sm"
                            class="w-full gap-2 mt-1"
                            [disabled]="isGeneratingCode()"
                            (click)="generateCode()"
                          >
                            <svg [appIcon]="RefreshCw" [class]="refreshClass()"></svg>
                            {{ mockCode() ? 'Regenerate Code' : 'Generate Code' }}
                          </button>
                        </div>
                      </app-collapsible-content>
                    </app-collapsible>
                  }
                </div>
              </div>
            </div>
          </div>
        }
      </main>

      <!-- Dialogs -->
      <app-create-module-dialog
        [(open)]="isCreateModuleOpen"
        [submitting]="creatingModule()"
        (moduleSubmit)="createModule($event)"
      />

      @if (isModuleEditorOpen() && selectedModuleId()) {
        @if (selectedModule(); as selected) {
          <app-module-editor
            [module]="selected"
            [(open)]="isModuleEditorOpen"
            [initialQuestionId]="deepLinkQuestionId()"
            (changed)="load()"
          />
        }
      }
    }
    <app-test-json-dialog [(open)]="isJsonOpen" [testId]="savedTestId()" [testTitle]="test()?.title ?? title()" />
  `,
})
export class AdminTestBuilderPage {
  /** Route params, bound by `withComponentInputBinding()`. */
  readonly id = input<string | undefined>(undefined);
  readonly questionId = input<string | undefined>(undefined);

  private readonly tests = inject(TestService);
  private readonly courses = inject(CourseService);
  private readonly toast = inject(ToastService);
  private readonly router = inject(Router);
  private readonly createDialog = viewChild(CreateModuleDialog);

  protected readonly ArrowLeft = ArrowLeft;
  protected readonly Braces = Braces;
  protected readonly Save = Save;
  protected readonly Plus = Plus;
  protected readonly Sparkles = Sparkles;
  protected readonly Zap = Zap;
  protected readonly Copy = Copy;
  protected readonly LinkIcon = LinkIcon;
  protected readonly RefreshCw = RefreshCw;
  protected readonly ChevronDown = ChevronDown;

  protected readonly templates = TEMPLATE_CARDS;
  protected readonly mockStatusOptions = MOCK_STATUS_OPTIONS;

  protected readonly isNew = computed(() => !this.id());
  protected readonly deepLinkQuestionId = computed(() => {
    const raw = this.questionId();
    return raw ? parseInt(raw, 10) : null;
  });

  protected readonly test = signal<Test | null>(null);
  protected readonly isLoading = signal(false);

  protected readonly title = signal('');
  protected readonly description = signal('');
  protected readonly testType = signal<TestType>('full_test');
  protected readonly localModules = signal<TestModule[]>([]);
  protected readonly isPublished = signal(false);
  protected readonly isPremium = signal(false);
  protected readonly isMock = signal(false);
  protected readonly inMockCourse = signal(false);
  /** Every mock course, oldest first: the oldest is the main folder unfiled tests sit in. */
  protected readonly mockFolders = signal<{ id: number; title: string }[]>([]);
  protected readonly mockFolderId = signal<number | null>(null);
  /** The folder the test is shown in, as the select's string value. */
  protected readonly mockFolderValue = computed(() => {
    const folders = this.mockFolders();
    const id = this.mockFolderId();
    const shown = folders.some((f) => f.id === id) ? id : (folders[0]?.id ?? null);
    return shown === null ? '' : String(shown);
  });
  protected readonly mockStatus = signal<string>('draft');
  protected readonly mockCode = signal<string | null>(null);
  protected readonly isGeneratingCode = signal(false);
  protected readonly saving = signal(false);
  protected readonly creatingModule = signal(false);

  protected readonly isCreateModuleOpen = signal(false);
  protected readonly selectedModuleId = signal<number | null>(null);
  protected readonly isModuleEditorOpen = signal(false);
  protected readonly isLegacyCodeOpen = signal(false);
  protected readonly isJsonOpen = signal(false);

  /**
   * The id the sittings panel needs, or null while this is still an unsaved test.
   *
   * Sittings are rows against a test row, so there is nothing to attach them to until the
   * test exists. `id` arrives from the router as a string and is `undefined` on /admin/tests/new.
   */
  protected readonly savedTestId = computed(() => {
    const raw = this.id();
    if (!raw) return null;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : null;
  });

  protected readonly selectedModule = computed(() =>
    this.test()?.modules?.find((m) => m.id === this.selectedModuleId()),
  );
  protected readonly mockCardClass = computed(() =>
    cn(this.isMock() && 'border-indigo-200 bg-indigo-50/30'),
  );
  protected readonly refreshClass = computed(() =>
    cn('w-3.5 h-3.5', this.isGeneratingCode() && 'animate-spin'),
  );
  protected readonly legacyChevronClass = computed(() =>
    cn('w-3.5 h-3.5 transition-transform', this.isLegacyCodeOpen() && 'rotate-180'),
  );

  constructor() {
    effect(() => {
      // Re-reads whenever the route id changes (new → saved, for instance).
      this.id();
      untracked(() => this.load());
    });
    this.courses.listMyCourses().subscribe({
      next: (rows) =>
        this.mockFolders.set(
          rows
            .filter((c) => c.is_mock_course)
            .sort((a, b) => a.id - b.id)
            .map((c) => ({ id: c.id, title: c.title })),
        ),
    });
  }

  protected load(): void {
    const raw = this.id();
    if (!raw) {
      this.test.set(null);
      this.isLoading.set(false);
      return;
    }
    this.isLoading.set(true);
    this.tests.getTestAdmin(Number(raw)).subscribe({
      next: (test) => {
        this.isLoading.set(false);
        this.applyTest(test);
      },
      error: () => this.isLoading.set(false),
    });
  }

  /** React did this in an effect on the query result; same fields, same order. */
  private applyTest(test: Test): void {
    this.test.set(test);
    this.title.set(test.title);
    this.description.set(test.description || '');
    this.testType.set(test.test_type);
    this.isPublished.set(test.is_published);
    this.isPremium.set(test.is_premium);
    this.isMock.set(test.is_mock ?? false);
    this.inMockCourse.set(test.in_mock_course ?? false);
    this.mockFolderId.set(test.mock_course_id ?? null);
    this.mockStatus.set(test.mock_status ?? 'draft');
    this.mockCode.set(test.mock_code ?? null);
    if (test.modules) {
      this.localModules.set(
        [...test.modules].sort((a, b) => (a.order_index || 0) - (b.order_index || 0)),
      );
    }

    // Deep link from the admin dashboard: open the module that holds ?questionId=.
    const questionId = this.deepLinkQuestionId();
    if (questionId && test.modules) {
      const target = test.modules.find((m) => m.questions?.some((q) => q.id === questionId));
      if (target?.id) {
        this.selectedModuleId.set(target.id);
        this.isModuleEditorOpen.set(true);
      }
    }
  }

  protected back(): void {
    void this.router.navigate(['/admin/tests']);
  }

  protected dropModule(event: CdkDragDrop<unknown>): void {
    if (event.previousIndex === event.currentIndex) return;
    const reordered = [...this.localModules()];
    moveItemInArray(reordered, event.previousIndex, event.currentIndex);
    reordered.forEach((module, index) => {
      if (module.id) {
        this.tests
          .updateModule(module.id, { order_index: index })
          .subscribe({ error: (error) => console.error(error) });
      }
    });
    this.toast.toast({ title: 'Order updated', description: 'Module order saved.' });
    this.localModules.set(reordered.map((module, index) => ({ ...module, order_index: index })));
  }

  protected saveDetails(): void {
    this.save({
      title: this.title(),
      description: this.description(),
      test_type: this.testType(),
      is_premium: this.isPremium(),
    });
  }

  protected setPublished(value: boolean): void {
    this.isPublished.set(value);
    this.save({ is_published: value });
  }

  protected setPremium(value: boolean): void {
    this.isPremium.set(value);
    this.save({ is_premium: value });
  }

  protected setInMockCourse(value: boolean): void {
    this.inMockCourse.set(value);
    this.save({ in_mock_course: value });
  }

  protected setMockFolder(raw: string): void {
    const id = Number(raw);
    if (!id || id === this.mockFolderId()) return;
    this.mockFolderId.set(id);
    this.save({ mock_course_id: id });
  }

  protected setMock(value: boolean): void {
    this.isMock.set(value);
    this.save({ is_mock: value });
  }

  private save(data: Partial<Test>): void {
    this.saving.set(true);
    const request = this.isNew()
      ? this.tests.createTest(data)
      : this.tests.updateTest(Number(this.id()), data);
    request.subscribe({
      next: (saved) => {
        this.saving.set(false);
        this.toast.toast({ title: 'Test saved', description: 'Changes saved successfully.' });
        if (this.isNew()) void this.router.navigate(['/admin/tests', saved.id], { replaceUrl: true });
        else this.load();
      },
      error: (error) => {
        this.saving.set(false);
        this.toast.toast({
          title: 'Error',
          description: apiErrorMessage(error, 'Failed to save'),
          variant: 'destructive',
        });
      },
    });
  }

  protected openModule(module: TestModule): void {
    if (!module.id) return;
    this.selectedModuleId.set(module.id);
    this.isModuleEditorOpen.set(true);
  }

  protected createModule(data: CreateModuleFormData): void {
    this.runCreateModule(data, () => this.createDialog()?.reset());
  }

  protected duplicateModule(module: TestModule): void {
    const data = { ...module, order_index: this.localModules().length } as Record<string, unknown>;
    delete data['id'];
    this.runCreateModule(data as Partial<TestModule>, undefined, () =>
      this.toast.toast({ title: 'Module duplicated' }),
      () => this.toast.toast({ title: 'Error duplicating module', variant: 'destructive' }),
    );
  }

  private runCreateModule(
    data: Partial<TestModule>,
    onReset?: () => void,
    onDone?: () => void,
    onFail?: () => void,
  ): void {
    const testId = this.id();
    if (!testId) return;
    this.creatingModule.set(true);
    this.tests.createModule(Number(testId), data).subscribe({
      next: () => {
        this.creatingModule.set(false);
        this.toast.toast({ title: 'Module added' });
        this.load();
        onReset?.();
        this.isCreateModuleOpen.set(false);
        onDone?.();
      },
      error: (error) => {
        console.error(error);
        this.creatingModule.set(false);
        onFail?.();
      },
    });
  }

  protected deleteModule(module: TestModule): void {
    if (!module.id) return;
    if (!confirm('Are you sure you want to delete this module?')) return;
    this.tests.deleteModule(module.id).subscribe({
      next: () => {
        this.toast.toast({ title: 'Module deleted' });
        this.load();
      },
      error: (error) => console.error(error),
    });
  }

  protected generateCode(): void {
    const testId = this.id();
    if (!testId) return;
    this.isGeneratingCode.set(true);
    this.tests.generateMockCode(Number(testId)).subscribe({
      next: (updated) => {
        this.isGeneratingCode.set(false);
        this.mockCode.set(updated.mock_code ?? null);
        this.mockStatus.set(updated.mock_status ?? 'active');
        this.toast.toast({
          title: 'Code generated',
          description: 'Mock code: ' + (updated.mock_code ?? ''),
        });
      },
      error: () => {
        this.isGeneratingCode.set(false);
        this.toast.toast({
          title: 'Error',
          description: 'Failed to generate code',
          variant: 'destructive',
        });
      },
    });
  }

  protected changeMockStatus(status: string | null): void {
    const testId = this.id();
    if (!testId || !status) return;
    this.mockStatus.set(status);
    this.tests.updateMockStatus(Number(testId), status).subscribe({
      error: () =>
        this.toast.toast({
          title: 'Error',
          description: 'Failed to update status',
          variant: 'destructive',
        }),
    });
  }

  protected copyCode(code: string): void {
    void navigator.clipboard.writeText(code);
    this.toast.toast({ title: 'Copied!', description: 'Code copied to clipboard' });
  }

  protected async selectTemplate(templateId: string): Promise<void> {
    this.toast.toast({ title: 'Creating test...', description: 'Setting up modules structure.' });
    try {
      const newTest = await firstValueFrom(
        this.tests.createTest({
          title: 'New Practice Test',
          description: 'Created from template',
          test_type: 'full_test',
          is_published: false,
        }),
      );
      const modules = TEMPLATES[templateId];
      if (modules) {
        for (const moduleData of modules) {
          await firstValueFrom(this.tests.createModule(newTest.id, moduleData));
        }
      }
      await this.router.navigate(['/admin/tests', newTest.id], { replaceUrl: true });
      this.toast.toast({ title: 'Success', description: 'Test created from template!' });
    } catch (error) {
      console.error(error);
      this.toast.toast({
        title: 'Error',
        description: 'Failed to create from template',
        variant: 'destructive',
      });
    }
  }
}

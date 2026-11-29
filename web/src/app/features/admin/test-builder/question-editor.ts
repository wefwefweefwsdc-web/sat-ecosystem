import { Component, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import {
  AlertCircle,
  BookOpen,
  Calculator,
  ChartSpline,
  ChevronDown,
  ChevronUp,
  Eye,
  Hash,
  ImagePlus,
  ListChecks,
  PencilRuler,
  Plus,
  Save,
  Trash2,
  X,
} from 'lucide';
import { OPTION_FIGURE_WIDTH } from '@figures';
import { AdminService } from '@core/admin';
import type {
  Difficulty,
  Question,
  QuestionDomain,
  QuestionOption,
  QuestionType,
} from '@core/exam/exam.types';
import {
  SAT_MATH_DOMAINS,
  SAT_MATH_SKILLS,
  SAT_RW_DOMAINS,
  SAT_RW_SKILLS,
} from '@lib/sat-topics';
import { cn, getFullImageUrl } from '@lib/utils';
import {
  Button,
  COLLAPSIBLE,
  DIALOG,
  Icon,
  Input,
  Label,
  MathRenderer,
  SafeImage,
  ToastService,
} from '@ui';
import { FigureDialog, isFigureSrc, type FigureDialogResult } from './figure-dialog';
import { LivePreview } from './live-preview';
import { RichTextEditor } from './rich-text-editor';

/**
 * Port of frontend/src/components/features/admin/TestBuilder/QuestionEditor/index.tsx.
 *
 * One signal holds the whole in-progress question and every edit replaces it immutably, the
 * way the React `useState` object did — which is what lets the live preview and the option
 * rows read a single source of truth. The passage is edited here but saved separately by the
 * module editor: this component only hands the passage fields back with the question.
 */

export interface PassageData {
  title?: string;
  content: string;
  source?: string;
  author?: string;
}

/**
 * React wrote the per-option image width through `(option as any).image_width`; typing it
 * here keeps the same field on the wire without the cast.
 */
export interface EditorOption extends QuestionOption {
  image_width?: string;
}

export type ExtendedQuestion = Omit<Partial<Question>, 'passage' | 'options' | 'skill_tags'> & {
  passage?: PassageData;
  options?: EditorOption[];
  /** React cleared the tags with an explicit null so the PATCH actually unsets them. */
  skill_tags?: string[] | null;
};

interface DomainChoice {
  value: QuestionDomain;
  label: string;
}

/** Domain definitions with short labels. */
const RW_DOMAINS: DomainChoice[] = [
  { value: 'craft_and_structure', label: 'Craft & Structure' },
  { value: 'information_and_ideas', label: 'Info & Ideas' },
  { value: 'standard_english_conventions', label: 'Conventions' },
  { value: 'expression_of_ideas', label: 'Expression' },
];

const MATH_DOMAINS: DomainChoice[] = [
  { value: 'algebra', label: 'Algebra' },
  { value: 'advanced_math', label: 'Advanced Math' },
  { value: 'problem_solving_data_analysis', label: 'Data Analysis' },
  { value: 'geometry_trigonometry', label: 'Geometry' },
];

const IMAGE_WIDTHS = ['10%', '25%', '50%', '75%', '100%'];
const DIFFICULTIES: Difficulty[] = ['easy', 'medium', 'hard'];

function defaultQuestion(): ExtendedQuestion {
  return {
    question_type: 'multiple_choice',
    options: [
      { id: 'A', text: '' },
      { id: 'B', text: '' },
      { id: 'C', text: '' },
      { id: 'D', text: '' },
    ],
    correct_answer: [],
    difficulty: 'medium',
  };
}

@Component({
  selector: 'app-question-editor',
  imports: [
    Button,
    FigureDialog,
    Icon,
    Input,
    Label,
    LivePreview,
    MathRenderer,
    RichTextEditor,
    SafeImage,
    ...COLLAPSIBLE,
    ...DIALOG,
  ],
  host: { class: 'block' },
  template: `
    <div class="flex flex-col">
      <!-- Compact Header -->
      <div class="flex items-center justify-between pb-3 border-b mb-4 shrink-0">
        <div class="flex items-center gap-4">
          <!-- Type Toggle -->
          <div class="flex p-0.5 bg-muted rounded-lg">
            <button type="button" [class]="typeTabClass(isChoice())" (click)="setType('multiple_choice')">
              <svg [appIcon]="ListChecks" class="h-3.5 w-3.5"></svg>
              MCQ
            </button>
            <button
              type="button"
              [class]="typeTabClass(question().question_type === 'student_produced_response')"
              (click)="setType('student_produced_response')"
            >
              <svg [appIcon]="Hash" class="h-3.5 w-3.5"></svg>
              Grid-in
            </button>
          </div>

          <!-- Difficulty -->
          <div class="flex p-0.5 bg-muted rounded-lg">
            @for (diff of difficulties; track diff) {
              <button
                type="button"
                [class]="difficultyTabClass(diff)"
                (click)="updateField('difficulty', diff)"
              >
                {{ diff }}
              </button>
            }
          </div>
        </div>

        <div class="flex items-center gap-2">
          <button appButton variant="outline" size="sm" class="h-8" (click)="showPreview.set(true)">
            <svg [appIcon]="Eye" class="h-3.5 w-3.5 mr-1.5"></svg>
            Preview
          </button>
          <button appButton size="sm" class="h-8" (click)="handleSave()">
            <svg [appIcon]="Save" class="h-3.5 w-3.5 mr-1.5"></svg>
            Save
          </button>
        </div>
      </div>

      @if (validationError()) {
        <div
          class="mb-3 p-2 bg-destructive/10 border border-destructive/20 rounded-md flex items-center gap-2 text-destructive text-xs font-medium shrink-0"
        >
          <svg [appIcon]="AlertCircle" class="h-3.5 w-3.5"></svg>
          {{ validationError() }}
        </div>
      }

      <!-- Split Pane Layout -->
      <div class="grid grid-cols-2 gap-6">
        <!-- LEFT: Question Content -->
        <div class="flex flex-col gap-4 pr-2">
          <!-- Domain Selection - Buttons -->
          <div class="space-y-2">
            <label appLabel class="text-xs text-muted-foreground font-medium">Domain</label>
            <div class="space-y-2">
              <div class="flex items-center gap-1">
                <svg [appIcon]="BookOpen" class="h-3.5 w-3.5 text-blue-600 mr-1"></svg>
                <div class="flex flex-wrap gap-1">
                  @for (d of rwDomains; track d.value) {
                    <button
                      type="button"
                      [class]="domainButtonClass(d.value, 'blue')"
                      (click)="updateField('domain', d.value)"
                    >
                      {{ d.label }}
                    </button>
                  }
                </div>
              </div>
              <div class="flex items-center gap-1">
                <svg [appIcon]="Calculator" class="h-3.5 w-3.5 text-amber-600 mr-1"></svg>
                <div class="flex flex-wrap gap-1">
                  @for (d of mathDomains; track d.value) {
                    <button
                      type="button"
                      [class]="domainButtonClass(d.value, 'amber')"
                      (click)="updateField('domain', d.value)"
                    >
                      {{ d.label }}
                    </button>
                  }
                </div>
              </div>
            </div>
          </div>

          <!-- Skill Tags -->
          <div class="space-y-2">
            <label appLabel class="text-xs text-muted-foreground font-medium">
              Skill Topic
              @if (currentTags().length > 0) {
                <span class="text-primary">({{ currentTags().length }})</span>
              }
            </label>
            <div class="flex flex-wrap gap-1">
              @for (tag of skillOptions(); track tag) {
                <button type="button" [class]="tagClass(tag)" (click)="toggleTag(tag)">
                  {{ tag }}
                </button>
              }
            </div>
          </div>

          <!-- Passage (Collapsible) -->
          <app-collapsible [(open)]="isPassageOpen">
            <button
              appCollapsibleTrigger
              type="button"
              class="flex items-center justify-between w-full p-2 rounded-lg border bg-muted/20 hover:bg-muted/40 transition-colors text-sm"
            >
              <div class="flex items-center gap-2">
                <svg [appIcon]="BookOpen" class="h-4 w-4 text-blue-600"></svg>
                <span class="font-medium">Passage</span>
                @if (hasPassage()) {
                  <span class="text-green-600 text-xs">(Added)</span>
                }
              </div>
              @if (isPassageOpen()) {
                <svg [appIcon]="ChevronUp" class="h-4 w-4"></svg>
              } @else {
                <svg [appIcon]="ChevronDown" class="h-4 w-4"></svg>
              }
            </button>
            <app-collapsible-content class="pt-3 space-y-3">
              <div class="grid grid-cols-2 gap-2">
                <input
                  appInput
                  class="h-8 text-sm"
                  placeholder="Title (optional)"
                  [value]="question().passage?.title || ''"
                  (input)="updatePassage('title', $any($event.target).value)"
                />
                <input
                  appInput
                  class="h-8 text-sm"
                  placeholder="Source (optional)"
                  [value]="question().passage?.source || ''"
                  (input)="updatePassage('source', $any($event.target).value)"
                />
              </div>
              <div class="border rounded-lg overflow-hidden">
                <app-rich-text-editor
                  [content]="question().passage?.content || ''"
                  minHeight="120px"
                  (contentChange)="updatePassage('content', $event)"
                />
              </div>
            </app-collapsible-content>
          </app-collapsible>

          <!-- Question Text -->
          <div class="flex-1 flex flex-col min-h-0">
            <label appLabel class="text-xs text-muted-foreground font-medium mb-2">Question</label>
            <div class="flex-1 border rounded-lg overflow-hidden">
              <app-rich-text-editor
                [content]="question().question_text || ''"
                minHeight="200px"
                (contentChange)="updateField('question_text', $event)"
              />
            </div>
          </div>
        </div>

        <!-- RIGHT: Options & Explanation -->
        <div class="flex flex-col gap-4 pl-2 border-l">
          <!-- Options / Answer -->
          <div class="space-y-3">
            <label appLabel class="text-xs text-muted-foreground font-medium">
              {{ isChoice() ? 'Options (click letter to set correct)' : 'Answer' }}
            </label>

            @if (isChoice()) {
              <div class="space-y-2">
                @for (option of options(); track $index; let i = $index) {
                  <div [class]="optionRowClass(option.id)">
                    <button
                      type="button"
                      [class]="optionLetterClass(option.id)"
                      (click)="updateField('correct_answer', [option.id])"
                    >
                      {{ option.id }}
                    </button>

                    <div class="flex-1 space-y-2">
                      <input
                        appInput
                        class="h-8 text-sm"
                        [placeholder]="'Option ' + option.id + ' (Ctrl+V to paste image)'"
                        [value]="option.text"
                        (input)="updateOption(i, 'text', $any($event.target).value)"
                        (paste)="handleOptionPaste(i, $event)"
                      />
                      <!-- Math preview - shows rendered fractions and math -->
                      @if (showsMath(option.text)) {
                        <div class="text-xs text-muted-foreground bg-muted/30 px-2 py-1 rounded">
                          Preview: <app-math [text]="option.text" />
                        </div>
                      }

                      @if (option.image_url) {
                        <div class="space-y-1.5">
                          <div class="relative inline-block">
                            <app-safe-image
                              [src]="fullUrl(option.image_url)"
                              alt=""
                              [style]="imageStyle(option)"
                              class="rounded border block"
                              fallbackClass="w-full h-32"
                            />
                            <button
                              type="button"
                              class="absolute -top-1 -right-1 p-0.5 bg-destructive text-white rounded-full"
                              (click)="removeOptionImage(i)"
                            >
                              <svg [appIcon]="X" class="h-3 w-3"></svg>
                            </button>
                          </div>
                          <!-- Size controls -->
                          <div class="flex items-center gap-1 flex-wrap">
                            <span class="text-xs text-muted-foreground">Size:</span>
                            @for (w of imageWidths; track w) {
                              <button
                                type="button"
                                [class]="widthButtonClass(option, w)"
                                (click)="setOptionImageWidth(i, w)"
                              >
                                {{ w }}
                              </button>
                            }
                            @if (optionFigures()[i]) {
                              <button
                                type="button"
                                title="Change this figure's JSON"
                                class="ml-1 px-1.5 py-0.5 text-xs rounded border hover:bg-muted transition-colors flex items-center gap-1"
                                (click)="openOptionFigure(i)"
                              >
                                <svg [appIcon]="PencilRuler" class="h-3 w-3"></svg>
                                Edit figure
                              </button>
                            }
                          </div>
                        </div>
                      } @else {
                        <div class="flex items-center gap-3">
                          <input
                            #optionImage
                            type="file"
                            accept="image/*"
                            class="hidden"
                            (change)="handleOptionImageUpload(i, $event)"
                          />
                          <button
                            type="button"
                            class="text-xs text-muted-foreground hover:text-foreground flex items-center gap-1"
                            (click)="optionImage.click()"
                          >
                            <svg [appIcon]="ImagePlus" class="h-3 w-3"></svg>
                            Add image
                          </button>
                          <button
                            type="button"
                            title="Draw a graph, chart or diagram"
                            class="text-xs text-muted-foreground hover:text-foreground flex items-center gap-1"
                            (click)="openOptionFigure(i)"
                          >
                            <svg [appIcon]="ChartSpline" class="h-3 w-3"></svg>
                            Add figure
                          </button>
                        </div>
                      }
                    </div>

                    <button
                      appButton
                      variant="ghost"
                      size="icon"
                      class="h-8 w-8 text-muted-foreground hover:text-destructive shrink-0"
                      [disabled]="options().length <= 2"
                      (click)="removeOption(i)"
                    >
                      <svg [appIcon]="Trash2" class="h-3.5 w-3.5"></svg>
                    </button>
                  </div>
                }

                <button
                  appButton
                  variant="outline"
                  size="sm"
                  class="w-full h-8 border-dashed text-xs"
                  [disabled]="options().length >= 6"
                  (click)="addOption()"
                >
                  <svg [appIcon]="Plus" class="h-3.5 w-3.5 mr-1"></svg>
                  Add Option
                </button>
              </div>
            } @else {
              <div class="p-3 bg-muted/30 rounded-lg border border-dashed">
                <input
                  appInput
                  class="font-mono"
                  placeholder="Enter numeric answer"
                  [value]="gridAnswer()"
                  (input)="updateField('correct_answer', [$any($event.target).value])"
                />
                <p class="text-xs text-muted-foreground mt-2">
                  Integers, decimals, fractions. Separate multiple with commas.
                </p>
              </div>
            }
          </div>

          <!-- Explanation -->
          <div class="flex-1 flex flex-col min-h-[200px]">
            <label appLabel class="text-xs text-muted-foreground font-medium mb-2">
              Explanation (optional)
            </label>
            <div class="flex-1 border rounded-lg overflow-hidden">
              <app-rich-text-editor
                [content]="question().explanation || ''"
                minHeight="150px"
                (contentChange)="updateField('explanation', $event)"
              />
            </div>
          </div>

          <div class="space-y-2 mt-4">
            <label appLabel class="text-xs text-muted-foreground font-medium">
              Video Explanation (YouTube URL — or leave blank to use module video)
            </label>
            <input
              appInput
              type="url"
              placeholder="https://www.youtube.com/watch?v=..."
              [value]="question().explanation_video_url || ''"
              (input)="updateField('explanation_video_url', $any($event.target).value)"
            />
          </div>
          <div class="space-y-2 mt-3">
            <label appLabel class="text-xs text-muted-foreground font-medium">
              Video Start (seconds) — timecode into the module video for this question
            </label>
            <input
              appInput
              type="number"
              min="0"
              placeholder="e.g. 90 (= 1:30 into the video)"
              [value]="videoStart()"
              (input)="setVideoStart($any($event.target).value)"
            />
          </div>
        </div>
      </div>
    </div>

    <!-- Preview Dialog -->
    <app-dialog [(open)]="showPreview" class="max-w-4xl h-[80vh] flex flex-col">
      <div appDialogHeader>
        <h2 appDialogTitle>Question Preview</h2>
      </div>
      <div class="flex-1 overflow-hidden border rounded-md">
        <app-live-preview [question]="question()" />
      </div>
    </app-dialog>

    <!-- One figure dialog for every answer choice; figureIndex says whose it is -->
    <app-figure-dialog
      [(open)]="figureOpen"
      mode="option"
      [choiceId]="figureChoiceId()"
      [initialSrc]="figureSrc()"
      [defaultWidth]="optionFigureWidth"
      (figureSubmit)="saveOptionFigure($event)"
    />
  `,
})
export class QuestionEditor {
  private readonly admin = inject(AdminService);
  private readonly toastService = inject(ToastService);

  readonly initialQuestion = input<Partial<Question> | undefined>(undefined);
  readonly save = output<ExtendedQuestion>();

  protected readonly AlertCircle = AlertCircle;
  protected readonly BookOpen = BookOpen;
  protected readonly Calculator = Calculator;
  protected readonly ChartSpline = ChartSpline;
  protected readonly ChevronDown = ChevronDown;
  protected readonly ChevronUp = ChevronUp;
  protected readonly Eye = Eye;
  protected readonly Hash = Hash;
  protected readonly ImagePlus = ImagePlus;
  protected readonly ListChecks = ListChecks;
  protected readonly PencilRuler = PencilRuler;
  protected readonly Plus = Plus;
  protected readonly Save = Save;
  protected readonly Trash2 = Trash2;
  protected readonly X = X;

  protected readonly rwDomains = RW_DOMAINS;
  protected readonly mathDomains = MATH_DOMAINS;
  protected readonly imageWidths = IMAGE_WIDTHS;
  protected readonly difficulties = DIFFICULTIES;
  protected readonly optionFigureWidth = OPTION_FIGURE_WIDTH;

  protected readonly showPreview = signal(false);
  /** The figure dialog, the option it is drawing for, and the figure it opened on (null: a new one). */
  protected readonly figureOpen = signal(false);
  private readonly figureIndex = signal<number | null>(null);
  protected readonly figureSrc = signal<string | null>(null);
  protected readonly validationError = signal<string | null>(null);
  protected readonly isPassageOpen = signal(false);
  protected readonly question = signal<ExtendedQuestion>(defaultQuestion());

  protected readonly isChoice = computed(() => {
    const type = this.question().question_type;
    return type === 'multiple_choice' || type === 'multiple_choice_math';
  });
  protected readonly options = computed<EditorOption[]>(() => this.question().options ?? []);
  /** Per option: whether its image is a drawn figure the figure dialog can reopen. */
  protected readonly optionFigures = computed(() => this.options().map((o) => isFigureSrc(o.image_url)));
  protected readonly figureChoiceId = computed(() => {
    const index = this.figureIndex();
    return index === null ? null : (this.options()[index]?.id ?? null);
  });
  protected readonly hasPassage = computed(() => {
    const content = this.question().passage?.content;
    return !!content && content.trim() !== '';
  });
  protected readonly currentTags = computed(() => this.question().skill_tags ?? []);
  protected readonly skillOptions = computed(() => {
    const domain = this.question().domain;
    if (domain && SAT_MATH_DOMAINS.includes(domain)) return SAT_MATH_SKILLS;
    if (domain && SAT_RW_DOMAINS.includes(domain)) return SAT_RW_SKILLS;
    return [...SAT_RW_SKILLS, ...SAT_MATH_SKILLS];
  });
  protected readonly gridAnswer = computed(() => {
    const answers = this.question().correct_answer;
    return answers && answers.length > 0 ? answers.join(', ') : '';
  });
  protected readonly videoStart = computed(() => {
    const seconds = this.question().explanation_video_start_seconds;
    return seconds === null || seconds === undefined ? '' : String(seconds);
  });

  constructor() {
    // React seeded useState from the prop; a signal input cannot be read in the constructor,
    // so a self-destroying effect does the same job on the first binding.
    //
    // destroy() belongs INSIDE the guard. Outside it the one shot was spent on the effect's very
    // first run - and for an editor projected into a dialog nobody has opened yet, that run
    // happens before the parent has chosen a question. `initial` was undefined, the seed was lost
    // for good, and the dialog opened blank over a question plainly visible in the list behind it.
    // Wait for a question, seed from it, then stop listening.
    const seed = effect(() => {
      const initial = this.initialQuestion();
      if (!initial) return;
      untracked(() => {
        this.question.set({ ...initial } as ExtendedQuestion);
        this.isPassageOpen.set(!!initial.passage);
      });
      seed.destroy();
    });
  }

  protected handleSave(): void {
    this.validationError.set(null);
    const question = this.question();
    const errors: string[] = [];

    const text = question.question_text;
    if (!text || text === '<p><br></p>' || !text.trim()) {
      errors.push('Question text is required');
    }

    if (this.isChoice()) {
      if (!question.correct_answer || question.correct_answer.length === 0) {
        errors.push('Please select a correct answer');
      }
      if (question.options?.some((opt) => !opt.text.trim() && !opt.image_url)) {
        errors.push('All options must have text or an image');
      }
    } else {
      if (
        !question.correct_answer ||
        question.correct_answer.length === 0 ||
        !question.correct_answer[0]
      ) {
        errors.push('Correct answer is required');
      }
    }

    const first = errors[0];
    if (first) {
      this.validationError.set(first);
      this.toastService.toast({
        title: 'Validation Error',
        description: first,
        variant: 'destructive',
      });
      return;
    }

    // For Grid-In: "4, 4.0" is held in correct_answer[0] while typing and split on save.
    if (question.question_type === 'student_produced_response') {
      const rawInput = (question.correct_answer ?? []).join(', ');
      const splitAnswers = rawInput
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s !== '');
      this.save.emit({ ...question, correct_answer: splitAnswers });
    } else {
      this.save.emit(question);
    }
  }

  protected setType(type: QuestionType): void {
    this.updateField('question_type', type);
  }

  protected updateField<K extends keyof ExtendedQuestion>(
    field: K,
    value: ExtendedQuestion[K],
  ): void {
    this.question.update((prev) => ({ ...prev, [field]: value }) as ExtendedQuestion);
    if (this.validationError()) this.validationError.set(null);
  }

  protected updateOption(index: number, field: 'text' | 'image_url', value: string): void {
    const newOptions = [...this.options()];
    const current = newOptions[index];
    if (!current) return;
    newOptions[index] = { ...current, [field]: value } as EditorOption;
    this.updateField('options', newOptions);
  }

  protected setOptionImageWidth(index: number, width: string): void {
    const newOptions = [...this.options()];
    const current = newOptions[index];
    if (!current) return;
    newOptions[index] = { ...current, image_width: width };
    this.updateField('options', newOptions);
  }

  protected removeOptionImage(index: number): void {
    const newOptions = [...this.options()];
    const current = newOptions[index];
    if (!current) return;
    newOptions[index] = { ...current, image_url: undefined, image_alt: undefined };
    this.updateField('options', newOptions);
  }

  /** Opens the figure dialog for one option: on its figure if it has one, empty if not. */
  protected openOptionFigure(index: number): void {
    const current = this.options()[index];
    if (!current) return;
    this.figureIndex.set(index);
    this.figureSrc.set(isFigureSrc(current.image_url) ? current.image_url : null);
    this.figureOpen.set(true);
  }

  protected saveOptionFigure(figure: FigureDialogResult): void {
    const index = this.figureIndex();
    if (index === null) return;
    const newOptions = [...this.options()];
    const current = newOptions[index];
    if (!current) return;
    newOptions[index] = { ...current, image_url: figure.src, image_alt: figure.alt };
    this.updateField('options', newOptions);
  }

  protected addOption(): void {
    const currentOptions = this.options();
    const nextId = String.fromCharCode(65 + currentOptions.length);
    this.updateField('options', [...currentOptions, { id: nextId, text: '' }]);
  }

  /**
   * The letters close up after a removal, so the key has to move with them: with C correct,
   * removing B makes the old C the new B. Relabelling the options and leaving the key alone
   * pointed it at a different option's text - or, if the key was the last letter, at nothing.
   */
  protected removeOption(index: number): void {
    const renamed = new Map<string, string>();
    const reindexed = this.options()
      .filter((_, i) => i !== index)
      .map((opt, i) => {
        const id = String.fromCharCode(65 + i);
        renamed.set(opt.id, id);
        return { ...opt, id };
      });
    this.question.update(
      (prev) =>
        ({
          ...prev,
          options: reindexed,
          correct_answer: (prev.correct_answer ?? []).flatMap((key) => {
            const moved = renamed.get(key);
            return moved ? [moved] : [];
          }),
        }) as ExtendedQuestion,
    );
    if (this.validationError()) this.validationError.set(null);
  }

  protected handleOptionImageUpload(index: number, event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    this.uploadOptionImage(index, file);
  }

  protected handleOptionPaste(index: number, event: ClipboardEvent): void {
    const items = event.clipboardData?.items;
    if (!items) return;

    for (const item of Array.from(items)) {
      if (item.type.startsWith('image/')) {
        event.preventDefault();
        const file = item.getAsFile();
        if (file) this.uploadOptionImage(index, file);
        break;
      }
    }
  }

  private uploadOptionImage(index: number, file: File): void {
    this.admin.uploadImage(file).subscribe({
      next: (res) => this.updateOption(index, 'image_url', res.url),
      error: () =>
        this.toastService.toast({
          title: 'Upload failed',
          description: 'Could not upload image.',
          variant: 'destructive',
        }),
    });
  }

  protected updatePassage(field: keyof PassageData, value: string): void {
    this.question.update((prev) => ({
      ...prev,
      passage: {
        ...prev.passage,
        content: prev.passage?.content ?? '',
        [field]: value,
      } as PassageData,
    }));
  }

  protected toggleTag(tag: string): void {
    const tags = this.currentTags();
    const next = tags.includes(tag) ? tags.filter((t) => t !== tag) : [...tags, tag];
    this.updateField('skill_tags', next.length > 0 ? next : null);
  }

  protected setVideoStart(value: string): void {
    this.updateField(
      'explanation_video_start_seconds',
      value === '' ? null : parseInt(value, 10),
    );
  }

  protected showsMath(text: string): boolean {
    return !!text && (text.includes('$') || /\d+\/\d+/.test(text));
  }

  protected fullUrl(url: string | null | undefined): string {
    return getFullImageUrl(url) || '';
  }

  protected imageStyle(option: EditorOption): Record<string, string> {
    return { width: option.image_width || '100%', 'max-width': '100%', height: 'auto' };
  }

  protected typeTabClass(active: boolean): string {
    return cn(
      'px-3 py-1.5 text-xs font-medium rounded-md transition-all flex items-center gap-1.5',
      active ? 'bg-white text-primary shadow-sm' : 'text-muted-foreground hover:text-foreground',
    );
  }

  protected difficultyTabClass(diff: Difficulty): string {
    return cn(
      'px-3 py-1.5 text-xs font-medium rounded-md transition-all capitalize',
      this.question().difficulty === diff
        ? 'bg-white text-primary shadow-sm'
        : 'text-muted-foreground hover:text-foreground',
    );
  }

  protected domainButtonClass(domain: QuestionDomain, tone: 'blue' | 'amber'): string {
    const selected = this.question().domain === domain;
    return cn(
      'px-2 py-1 text-xs rounded-md border transition-all',
      selected
        ? tone === 'blue'
          ? 'bg-blue-600 text-white border-blue-600'
          : 'bg-amber-600 text-white border-amber-600'
        : tone === 'blue'
          ? 'bg-white text-muted-foreground border-border hover:border-blue-300'
          : 'bg-white text-muted-foreground border-border hover:border-amber-300',
    );
  }

  protected tagClass(tag: string): string {
    return cn(
      'px-2 py-0.5 text-xs rounded-full border transition-all',
      this.currentTags().includes(tag)
        ? 'bg-primary text-primary-foreground border-primary'
        : 'bg-white text-muted-foreground border-border hover:border-primary/50',
    );
  }

  protected optionRowClass(optionId: string): string {
    return cn(
      'flex items-start gap-2 p-2 rounded-lg border transition-all',
      this.question().correct_answer?.includes(optionId)
        ? 'border-green-500 bg-green-50/50'
        : 'border-border hover:border-muted-foreground/30',
    );
  }

  protected optionLetterClass(optionId: string): string {
    return cn(
      'w-8 h-8 flex items-center justify-center font-bold text-sm rounded-md shrink-0 transition-colors',
      this.question().correct_answer?.includes(optionId)
        ? 'bg-green-500 text-white'
        : 'bg-muted text-muted-foreground hover:bg-primary/10',
    );
  }

  protected widthButtonClass(option: EditorOption, width: string): string {
    return cn(
      'px-1.5 py-0.5 text-xs rounded border font-mono transition-colors',
      option.image_width === width
        ? 'bg-primary text-primary-foreground border-primary'
        : 'hover:bg-muted',
    );
  }
}

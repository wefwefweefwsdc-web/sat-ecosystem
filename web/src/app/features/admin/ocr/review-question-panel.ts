import {
  Component,
  ElementRef,
  computed,
  effect,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { Image as ImageIcon, Plus, RefreshCw, Scissors, X } from 'lucide';
import { Badge, Button, Icon, Input, RichContent, Select, Textarea, type SelectOption } from '@ui';
import { getFullImageUrl } from '@lib/utils';
import type {
  ExtractedQuestion,
  QuestionDifficulty,
  QuestionDomain,
  QuestionOption,
  QuestionUpdateData,
} from '@core/ocr';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/**
 * Shorter than `OcrService.formatDomain`'s labels on purpose: these sit in a 120px-wide select
 * inside a tag row, where "Geometry & Trigonometry" would wrap. The React component kept its
 * own table for the same reason, and this is a copy of that one.
 */
const DOMAIN_LABELS: Record<string, string> = {
  algebra: 'Algebra',
  advanced_math: 'Advanced Math',
  geometry_trigonometry: 'Geometry & Trig',
  problem_solving_data_analysis: 'Problem Solving',
  craft_and_structure: 'Craft & Structure',
  information_and_ideas: 'Information & Ideas',
  expression_of_ideas: 'Expression of Ideas',
  standard_english_conventions: 'Standard English',
};

const DOMAIN_OPTIONS: SelectOption[] = Object.entries(DOMAIN_LABELS).map(([value, label]) => ({
  value,
  label,
}));

const DIFFICULTY_OPTIONS: SelectOption[] = [
  { value: 'easy', label: 'Easy' },
  { value: 'medium', label: 'Medium' },
  { value: 'hard', label: 'Hard' },
];

const RW_DOMAINS: ReadonlySet<string> = new Set([
  'craft_and_structure',
  'information_and_ideas',
  'expression_of_ideas',
  'standard_english_conventions',
]);

/** The fields that are edited locally and saved in one go when edit mode ends. */
interface EditDraft {
  question_text?: string;
  passage_text?: string;
  explanation?: string;
  options?: QuestionOption[];
}

export interface QuestionEdit {
  id: number;
  edits: QuestionUpdateData;
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

/**
 * Port of frontend/src/components/features/ocr/ReviewQuestionPanel.tsx — the right half of the
 * review workstation, and the only place a question is actually changed.
 *
 * Two kinds of edit live here, and the difference matters:
 *
 *  - The *typed* fields (question text, passage, explanation, option text) are batched into a
 *    `draft` and only sent when the reviewer presses Done or approves. A PUT per keystroke would
 *    be a request per keystroke, and the draft is thrown away on Cancel.
 *  - The *picked* fields (domain, difficulty, correct answer, skill tags) save immediately. They
 *    are single clicks, there is nothing to undo, and the grid's colour depends on them.
 *
 * One branch of the React original is not ported: `cropped_figure_data`. The column exists on
 * `extracted_questions` (backend/app/models/ocr.py:288, LargeBinary) but no schema serialises it,
 * so the API has never sent it and the branch has never rendered.
 */
@Component({
  selector: 'app-ocr-review-question-panel',
  imports: [Badge, Button, Icon, Input, RichContent, Select, Textarea],
  host: { class: 'flex flex-col h-full overflow-y-auto' },
  template: `
    <!-- Header -->
    <div class="sticky top-0 z-10 border-b bg-white px-4 py-3 dark:bg-gray-800">
      <div class="flex items-center justify-between">
        <h3 class="text-lg font-semibold">
          Question #{{ questionIndex() + 1 }}
          <span class="ml-2 text-sm text-muted-foreground">of {{ totalQuestions() }}</span>
        </h3>
        <span appBadge [class]="statusBadgeClass()">{{ q().review_status }}</span>
      </div>
    </div>

    <!-- Scrollable body -->
    <div class="flex-1 space-y-4 overflow-y-auto p-4">
      <!-- 1. Tags row -->
      <div class="flex flex-wrap items-center gap-2">
        <span appBadge variant="outline" class="text-xs">
          {{ q().question_type === 'student_produced_response' ? 'SPR' : 'MCQ' }}
        </span>

        <app-select
          placeholder="Domain"
          [options]="domainOptions"
          [value]="q().domain"
          (valueChange)="saveDomain($event)"
          class="h-7 w-auto min-w-[120px] border-blue-200 bg-blue-50 text-xs text-blue-700 dark:bg-blue-900/30 dark:text-blue-300"
        />

        <app-select
          placeholder="Difficulty"
          [options]="difficultyOptions"
          [value]="q().difficulty"
          (valueChange)="saveDifficulty($event)"
          [class]="difficultyTriggerClass()"
        />

        @if (q().pdf_question_number != null) {
          <span appBadge variant="secondary" class="text-xs text-muted-foreground">
            pdf #{{ q().pdf_question_number }}
          </span>
        }

        @if (q().source_page_number != null) {
          <span appBadge variant="secondary" class="cursor-pointer text-xs text-muted-foreground">
            page {{ q().source_page_number }}
          </span>
        }

        @if (q().review_status === 'approved') {
          <span appBadge class="bg-green-100 text-xs text-green-700 hover:bg-green-100">
            &#10003; auto-approved
          </span>
        }
      </div>

      <!-- 2. Skill tags -->
      <div class="flex flex-wrap items-center gap-1.5">
        @for (tag of skillTags(); track tag) {
          <span appBadge variant="secondary" class="gap-1 py-0.5 pl-2 pr-1 text-xs">
            {{ tag }}
            <button
              type="button"
              class="ml-0.5 rounded-full p-0.5 hover:bg-gray-300 dark:hover:bg-gray-600"
              [attr.aria-label]="'Remove tag ' + tag"
              (click)="removeTag(tag)"
            >
              <svg [appIcon]="X" class="h-3 w-3"></svg>
            </button>
          </span>
        }

        @if (addingTag()) {
          <div class="flex items-center gap-1">
            <input
              #tagInput
              appInput
              class="h-6 w-28 px-2 text-xs"
              placeholder="tag name"
              [value]="newTagValue()"
              (input)="newTagValue.set($any($event.target).value)"
              (keydown.enter)="addTag()"
              (keydown.escape)="cancelAddTag()"
            />
            <button appButton size="sm" variant="ghost" class="h-6 px-1" (click)="addTag()">
              <svg [appIcon]="Plus" class="h-3 w-3"></svg>
            </button>
          </div>
        } @else {
          <button
            appButton
            size="sm"
            variant="ghost"
            class="h-6 px-1.5 text-xs text-muted-foreground"
            (click)="addingTag.set(true)"
          >
            <svg [appIcon]="Plus" class="mr-0.5 h-3 w-3"></svg>
            tag
          </button>
        }
      </div>

      <!-- 3. Validation issues -->
      @if (q().validation_errors?.length) {
        <div
          class="rounded-r-lg border-l-4 border-yellow-400 bg-yellow-50 p-3 dark:bg-yellow-900/20"
        >
          <p class="mb-1 text-sm font-medium text-yellow-800 dark:text-yellow-300">
            Validation Issues
          </p>
          <ul class="space-y-1 text-xs text-yellow-700 dark:text-yellow-400">
            @for (err of q().validation_errors; track $index) {
              <li>&bull; {{ err }}</li>
            }
          </ul>
        </div>
      }

      <!-- 4. Passage -->
      @if (currentPassage(); as passage) {
        <div class="rounded-r-lg border-l-4 border-green-400 bg-green-50 p-3 dark:bg-green-900/20">
          <p class="mb-2 text-xs font-medium text-green-700 dark:text-green-400">Passage</p>
          @if (isEditing()) {
            <textarea
              appTextarea
              class="min-h-[100px] w-full text-sm"
              [value]="passage"
              (input)="editPassage($any($event.target).value)"
            ></textarea>
          } @else {
            <app-rich-content [content]="passage" class="text-sm" />
          }
        </div>
      } @else if (isRwDomain()) {
        <p class="text-xs italic text-muted-foreground">No passage extracted</p>
      }

      <!-- 5. Figure -->
      @if (q().needs_image) {
        @if (q().question_image_url) {
          <div class="overflow-hidden rounded-lg border">
            <img [src]="figureUrl()" alt="Question figure" class="max-w-full" />
          </div>
        } @else {
          <div
            class="rounded-r-lg border-l-4 border-purple-400 bg-purple-50 p-3 dark:bg-purple-900/20"
          >
            <div class="flex items-center justify-between">
              <div class="flex items-center gap-2 text-purple-700 dark:text-purple-300">
                <svg [appIcon]="ImageIcon" class="h-4 w-4"></svg>
                <span class="text-xs">This question needs a figure</span>
              </div>
              <button
                appButton
                size="sm"
                class="h-7 bg-purple-600 text-xs text-white hover:bg-purple-700"
                (click)="cropFigure.emit(q().id)"
              >
                <svg [appIcon]="Scissors" class="mr-1 h-3 w-3"></svg>
                Crop from PDF
              </button>
            </div>
          </div>
        }
      }

      <!-- 6. Question text -->
      <div>
        <div class="mb-1 flex items-center justify-between">
          <p class="text-xs font-medium text-muted-foreground">Question</p>
          @if (!isEditing()) {
            <button
              appButton
              size="sm"
              variant="ghost"
              class="h-6 text-xs text-orange-600 hover:text-orange-700"
              (click)="regenerateFromPdf.emit(q().id)"
            >
              <svg [appIcon]="RefreshCw" class="mr-1 h-3 w-3"></svg>
              Re-extract from PDF
            </button>
          }
        </div>
        @if (isEditing()) {
          <textarea
            appTextarea
            class="min-h-[80px] w-full text-sm"
            [value]="currentText()"
            (input)="editQuestionText($any($event.target).value)"
          ></textarea>
        } @else {
          <app-rich-content [content]="currentText()" class="text-base" />
        }
      </div>

      <!-- 7. Options -->
      @if (currentOptions(); as options) {
        @if (options.length > 0) {
          <div class="space-y-2">
            <p class="text-xs font-medium text-muted-foreground">Options</p>
            @for (opt of options; track opt.id) {
              <div [class]="optionRowClass(opt)">
                <!-- The letter is the control: clicking it makes that option the answer -->
                <button
                  type="button"
                  [class]="optionLetterClass(opt)"
                  [title]="'Set ' + opt.id + ' as correct answer'"
                  (click)="setCorrectAnswer(opt.id)"
                >
                  {{ opt.id }}
                </button>

                <div class="flex-1 pt-1">
                  @if (isEditing()) {
                    <input
                      appInput
                      class="text-sm"
                      [value]="opt.text"
                      (input)="editOptionText(opt.id, $any($event.target).value)"
                    />
                  } @else {
                    <app-rich-content [content]="opt.text" class="text-sm" [inline]="true" />
                  }
                </div>

                @if (isCorrect(opt)) {
                  <span class="shrink-0 pt-1.5 text-xs font-medium text-green-600">
                    &#10003; correct
                  </span>
                }
              </div>
            }
          </div>
        }
      }

      <!-- 8. Explanation -->
      <div class="rounded-r-lg border-l-4 border-blue-400 bg-blue-50 p-3 dark:bg-blue-900/20">
        <div class="mb-1 flex items-center justify-between">
          <p class="text-xs font-medium text-blue-700 dark:text-blue-400">Explanation</p>
          @if (currentExplanation()) {
            <button
              appButton
              size="sm"
              variant="ghost"
              class="h-6 text-xs text-blue-600 hover:text-blue-700"
              (click)="regenerate.emit(q().id)"
            >
              <svg [appIcon]="RefreshCw" class="mr-1 h-3 w-3"></svg>
              Regenerate
            </button>
          }
        </div>
        @if (currentExplanation(); as explanation) {
          @if (isEditing()) {
            <textarea
              appTextarea
              class="min-h-[60px] w-full text-sm"
              [value]="explanation"
              (input)="editExplanation($any($event.target).value)"
            ></textarea>
          } @else {
            <app-rich-content [content]="explanation" class="text-sm" />
          }
        } @else {
          <div class="flex items-center gap-2">
            <p class="text-xs italic text-muted-foreground">No explanation</p>
            <button
              appButton
              size="sm"
              variant="ghost"
              class="h-6 text-xs"
              (click)="regenerate.emit(q().id)"
            >
              Generate
            </button>
          </div>
        }
      </div>

      <!-- 9. Confidence -->
      <div>
        <div class="mb-1 flex items-center justify-between text-xs text-muted-foreground">
          <span>Confidence</span>
          <span>{{ confidence() }}%</span>
        </div>
        <div class="h-2 w-full rounded-full bg-gray-200 dark:bg-gray-700">
          <div [class]="confidenceBarClass()" [style.width.%]="confidence()"></div>
        </div>
      </div>
    </div>

    <!-- Sticky bottom -->
    <div class="sticky bottom-0 space-y-2 border-t bg-white px-4 py-3 dark:bg-gray-800">
      <!-- 10. Actions -->
      @if (isEditing()) {
        <div class="flex items-center gap-2">
          <button appButton class="flex-1" (click)="doneEditing()">Done</button>
          <button appButton variant="outline" class="flex-1" (click)="cancelEditing()">
            Cancel
          </button>
        </div>
      } @else {
        <div class="flex items-center gap-2">
          <button
            appButton
            class="flex-1 bg-green-600 text-white hover:bg-green-700"
            (click)="handleApprove()"
          >
            &#10003; Approve
          </button>
          <button appButton variant="destructive" class="flex-1" (click)="handleReject()">
            &#10007; Reject
          </button>
          <button appButton variant="outline" class="w-20" (click)="toggleEdit.emit()">Edit</button>
        </div>
      }

      <!-- 11. Keyboard hints -->
      <p class="text-center text-[10px] tracking-wide text-muted-foreground">
        J K nav &nbsp;|&nbsp; A approve &nbsp;|&nbsp; R reject &nbsp;|&nbsp; E edit &nbsp;|&nbsp; S
        skip
      </p>
    </div>
  `,
})
export class OcrReviewQuestionPanel {
  readonly question = input.required<ExtractedQuestion>();
  readonly questionIndex = input.required<number>();
  readonly totalQuestions = input.required<number>();
  readonly isEditing = input(false);

  readonly saveEdits = output<QuestionEdit>();
  readonly approve = output<number>();
  readonly reject = output<number>();
  readonly toggleEdit = output<void>();
  readonly cropFigure = output<number>();
  readonly regenerate = output<number>();
  readonly regenerateFromPdf = output<number>();

  protected readonly ImageIcon = ImageIcon;
  protected readonly Plus = Plus;
  protected readonly RefreshCw = RefreshCw;
  protected readonly Scissors = Scissors;
  protected readonly X = X;
  protected readonly domainOptions = DOMAIN_OPTIONS;
  protected readonly difficultyOptions = DIFFICULTY_OPTIONS;

  /** Shorthand so the template reads like the React one, where the prop was destructured to `q`. */
  protected readonly q = computed(() => this.question());

  private readonly draft = signal<EditDraft>({});
  private prevQuestionId = -1;
  protected readonly addingTag = signal(false);
  protected readonly newTagValue = signal('');
  private readonly tagInput = viewChild<ElementRef<HTMLInputElement>>('tagInput');

  protected readonly confidence = computed(() =>
    Math.round((this.q().extraction_confidence || 0) * 100),
  );
  protected readonly skillTags = computed(() => this.q().skill_tags ?? []);
  protected readonly isRwDomain = computed(() => {
    const domain = this.q().domain;
    return domain ? RW_DOMAINS.has(domain) : false;
  });
  protected readonly figureUrl = computed(() => getFullImageUrl(this.q().question_image_url));

  // The draft wins while it holds a value, so a half-typed passage survives a re-render of the
  // question from the server.
  protected readonly currentText = computed(
    () => this.draft().question_text ?? this.q().question_text,
  );
  protected readonly currentPassage = computed(
    () => this.draft().passage_text ?? this.q().passage_text,
  );
  protected readonly currentExplanation = computed(
    () => this.draft().explanation ?? this.q().explanation,
  );
  protected readonly currentOptions = computed(() => this.draft().options ?? this.q().options);

  constructor() {
    // A new question means a new draft. Guarded by the id rather than by the input identity,
    // because a refetch hands over a new object for the same question and that must not wipe
    // what is being typed.
    effect(() => {
      const id = this.q().id;
      if (this.prevQuestionId === id) return;
      this.prevQuestionId = id;
      this.draft.set({});
      this.addingTag.set(false);
      this.newTagValue.set('');
    });

    // Entering edit mode starts from what the server has, not from a draft left over from the
    // last time edit mode was open on this question.
    effect(() => {
      if (this.isEditing()) this.draft.set({});
    });

    effect(() => {
      const element = this.tagInput()?.nativeElement;
      if (this.addingTag() && element) element.focus();
    });
  }

  // ----- immediate saves --------------------------------------------------------------------

  protected saveDomain(value: string | null): void {
    if (value) this.saveEdits.emit({ id: this.q().id, edits: { domain: value as QuestionDomain } });
  }

  protected saveDifficulty(value: string | null): void {
    if (value) {
      this.saveEdits.emit({ id: this.q().id, edits: { difficulty: value as QuestionDifficulty } });
    }
  }

  protected setCorrectAnswer(optionId: string): void {
    this.saveEdits.emit({ id: this.q().id, edits: { correct_answer: [optionId] } });
  }

  protected removeTag(tag: string): void {
    this.saveEdits.emit({
      id: this.q().id,
      edits: { skill_tags: this.skillTags().filter((t) => t !== tag) },
    });
  }

  protected addTag(): void {
    const tag = this.newTagValue().trim();
    if (tag && !this.skillTags().includes(tag)) {
      this.saveEdits.emit({ id: this.q().id, edits: { skill_tags: [...this.skillTags(), tag] } });
    }
    this.newTagValue.set('');
    this.addingTag.set(false);
  }

  protected cancelAddTag(): void {
    this.addingTag.set(false);
    this.newTagValue.set('');
  }

  // ----- batched edits ----------------------------------------------------------------------

  protected editQuestionText(value: string): void {
    this.draft.update((d) => ({ ...d, question_text: value }));
  }

  protected editPassage(value: string): void {
    this.draft.update((d) => ({ ...d, passage_text: value }));
  }

  protected editExplanation(value: string): void {
    this.draft.update((d) => ({ ...d, explanation: value }));
  }

  protected editOptionText(optionId: string, value: string): void {
    const options = (this.currentOptions() ?? []).map((o) =>
      o.id === optionId ? { ...o, text: value } : o,
    );
    this.draft.update((d) => ({ ...d, options }));
  }

  /** Send whatever the draft holds, then empty it. A no-op when nothing was typed. */
  private flushDraft(): void {
    const draft = this.draft();
    if (Object.keys(draft).length > 0) {
      this.saveEdits.emit({ id: this.q().id, edits: { ...draft } });
    }
    this.draft.set({});
  }

  protected doneEditing(): void {
    this.flushDraft();
    this.toggleEdit.emit();
  }

  protected cancelEditing(): void {
    this.draft.set({});
    this.toggleEdit.emit();
  }

  /** Approving while editing saves first, so the edits are part of what is approved. */
  protected handleApprove(): void {
    if (this.isEditing()) {
      this.flushDraft();
      this.toggleEdit.emit();
    }
    this.approve.emit(this.q().id);
  }

  protected handleReject(): void {
    if (this.isEditing()) {
      this.flushDraft();
      this.toggleEdit.emit();
    }
    this.reject.emit(this.q().id);
  }

  // ----- class helpers ----------------------------------------------------------------------

  protected isCorrect(opt: QuestionOption): boolean {
    return !!this.q().correct_answer?.includes(opt.id);
  }

  protected statusBadgeClass(): string {
    const status = this.q().review_status;
    if (status === 'approved') return 'bg-green-100 text-green-700 hover:bg-green-100';
    if (status === 'rejected') return 'bg-red-100 text-red-700 hover:bg-red-100';
    return 'bg-gray-100 text-gray-600 hover:bg-gray-100';
  }

  protected difficultyTriggerClass(): string {
    const difficulty = this.q().difficulty;
    const tint =
      difficulty === 'easy'
        ? 'border-green-200 bg-green-50 text-green-700'
        : difficulty === 'hard'
          ? 'border-red-200 bg-red-50 text-red-700'
          : 'border-yellow-200 bg-yellow-50 text-yellow-700';
    return `h-7 w-auto min-w-[90px] text-xs border ${tint}`;
  }

  protected optionRowClass(opt: QuestionOption): string {
    const tint = this.isCorrect(opt)
      ? 'border-green-300 bg-green-50 dark:bg-green-900/20'
      : 'border-gray-200 dark:border-gray-700 hover:border-gray-300';
    return `flex items-start gap-3 p-2.5 rounded-lg border transition-colors ${tint}`;
  }

  protected optionLetterClass(opt: QuestionOption): string {
    const tint = this.isCorrect(opt)
      ? 'bg-green-600 text-white'
      : 'bg-gray-100 dark:bg-gray-700 text-gray-500 hover:bg-gray-200 dark:hover:bg-gray-600';
    return `w-8 h-8 rounded-full flex items-center justify-center text-sm font-semibold shrink-0 transition-colors ${tint}`;
  }

  protected confidenceBarClass(): string {
    const confidence = this.confidence();
    const tint =
      confidence > 90 ? 'bg-green-500' : confidence >= 70 ? 'bg-yellow-500' : 'bg-red-500';
    return `h-2 rounded-full transition-all ${tint}`;
  }
}

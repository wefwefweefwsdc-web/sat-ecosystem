import { Component, computed, input, output, signal } from '@angular/core';
import { Input } from '@ui';
import type { ExtractedQuestion } from '@core/ocr';

interface GridEntry {
  question: ExtractedQuestion;
  index: number;
}

interface QuestionGroup {
  label: string;
  questions: GridEntry[];
}

const RW_DOMAINS: ReadonlySet<string> = new Set([
  'craft_and_structure',
  'information_and_ideas',
  'expression_of_ideas',
  'standard_english_conventions',
]);

const LEGEND: readonly { color: string; label: string }[] = [
  { color: 'bg-green-500', label: 'Approved' },
  { color: 'bg-red-500', label: 'Rejected' },
  { color: 'bg-yellow-500', label: 'Flagged' },
  { color: 'bg-muted', label: 'Pending' },
  { color: 'bg-blue-500', label: 'Current' },
];

/**
 * The swatch colour of one question. Deliberately *not* `isFlagged` from the stats bar: this one
 * does not treat a missing passage as a flag, because a Math question has no passage and the
 * grid would be a wall of yellow. Both rules are ports of the React originals, differences and
 * all — see the note in the class comment.
 */
function statusColor(q: ExtractedQuestion): string {
  if (q.review_status === 'approved') return 'bg-green-500 text-white';
  if (q.review_status === 'rejected') return 'bg-red-500 text-white';
  if (q.needs_answer || q.needs_image || (q.validation_errors && q.validation_errors.length > 0)) {
    return 'bg-yellow-500 text-white';
  }
  return 'bg-muted text-muted-foreground';
}

function isRWDomain(domain: string | null | undefined): boolean {
  return !!domain && RW_DOMAINS.has(domain);
}

function buildGroup(items: GridEntry[]): QuestionGroup {
  const rwCount = items.filter((item) => isRWDomain(item.question.domain)).length;
  const isRW = rwCount > items.length / 2;
  const label = isRW
    ? `Reading & Writing (${items.length} questions)`
    : `Math (${items.length} questions)`;
  return { label, questions: items };
}

/**
 * Split the flat list into modules. There is no module column on an extracted question — the
 * only signal is that `pdf_question_number` counts up within a module and starts over at the
 * next one, so a number lower than the one before it is a boundary.
 */
function groupQuestions(questions: ExtractedQuestion[]): QuestionGroup[] {
  if (questions.length === 0) return [];

  const result: QuestionGroup[] = [];
  let currentGroup: GridEntry[] = [];
  let prevNum: number | null = null;

  for (let i = 0; i < questions.length; i++) {
    const q = questions[i];
    const num = q.pdf_question_number;

    if (prevNum !== null && num !== null && num < prevNum && currentGroup.length > 0) {
      result.push(buildGroup(currentGroup));
      currentGroup = [];
    }

    currentGroup.push({ question: q, index: i });
    if (num !== null) prevNum = num;
  }

  if (currentGroup.length > 0) result.push(buildGroup(currentGroup));

  return result;
}

/**
 * Port of `QuestionGridContent` from frontend/src/components/features/ocr/QuestionGrid.tsx.
 *
 * Every question in the job as a 22px swatch, grouped by module and coloured by status: the
 * whole job at a glance, and one click to any of it. The review page puts it in a left sheet.
 *
 * The file's other export, the `QuestionGrid` popover wrapper, is not ported — nothing in the
 * React app rendered it; only the barrel re-exported it.
 */
@Component({
  selector: 'app-ocr-question-grid',
  imports: [Input],
  host: { class: 'block space-y-3' },
  template: `
    <input
      appInput
      class="h-8 text-sm"
      placeholder="Type question number + Enter..."
      autofocus
      [value]="search()"
      (input)="search.set($any($event.target).value)"
      (keydown.enter)="jumpToTyped()"
    />

    <div class="max-h-[400px] space-y-3 overflow-y-auto">
      @for (group of groups(); track $index) {
        <div>
          <p class="mb-1.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
            {{ group.label }}
          </p>
          <div class="flex flex-wrap gap-1">
            @for (entry of group.questions; track entry.question.id) {
              <button
                type="button"
                [class]="swatchClass(entry)"
                [title]="
                  'Question ' +
                  (entry.question.pdf_question_number ?? entry.index + 1) +
                  ' — ' +
                  entry.question.review_status
                "
                (click)="select.emit(entry.index)"
              >
                {{ entry.question.pdf_question_number ?? '?' }}
              </button>
            }
          </div>
        </div>
      } @empty {
        <p class="py-4 text-center text-xs text-muted-foreground">No questions available.</p>
      }
    </div>

    <!-- Legend -->
    <div class="flex flex-wrap gap-x-3 gap-y-1 border-t pt-2">
      @for (item of legend; track item.label) {
        <span class="flex items-center gap-1">
          <span class="inline-block h-2.5 w-2.5 rounded-sm" [class]="item.color"></span>
          <span class="text-[9px] text-muted-foreground">{{ item.label }}</span>
        </span>
      }
    </div>
  `,
})
export class OcrQuestionGrid {
  readonly questions = input.required<ExtractedQuestion[]>();
  readonly currentIndex = input.required<number>();
  readonly select = output<number>();

  protected readonly legend = LEGEND;
  protected readonly search = signal('');
  protected readonly groups = computed(() => groupQuestions(this.questions()));

  protected swatchClass(entry: GridEntry): string {
    const colour =
      entry.index === this.currentIndex()
        ? 'bg-blue-500 text-white ring-2 ring-blue-300'
        : statusColor(entry.question);
    return `w-[22px] h-[22px] rounded text-[9px] font-medium flex items-center justify-center cursor-pointer transition-opacity hover:opacity-80 ${colour}`;
  }

  /** Enter on the search box jumps to that *printed* question number, not to that index. */
  protected jumpToTyped(): void {
    const num = parseInt(this.search(), 10);
    if (isNaN(num)) return;
    const idx = this.questions().findIndex((q) => q.pdf_question_number === num);
    if (idx === -1) return;
    this.select.emit(idx);
    this.search.set('');
  }
}

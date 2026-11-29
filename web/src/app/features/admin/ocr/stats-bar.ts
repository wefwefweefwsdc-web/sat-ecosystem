import { Component, computed, input, output } from '@angular/core';
import { ChevronLeft, ChevronRight, PackagePlus, Sparkles } from 'lucide';
import { Button, Icon } from '@ui';
import type { ExtractedQuestion } from '@core/ocr';

// ===== Types =====

export type FilterType = 'all' | 'needs_attention' | 'missing_passage' | 'needs_image';

const RW_DOMAINS: ReadonlySet<string> = new Set([
  'craft_and_structure',
  'information_and_ideas',
  'expression_of_ideas',
  'standard_english_conventions',
]);

// ===== Helpers =====

/**
 * Whether a question needs a human to look at it. Any one of these is enough:
 *  - the model could not answer it (`needs_answer`),
 *  - it refers to a figure that was not cropped out (`needs_image`),
 *  - the validator complained,
 *  - or it is a Reading & Writing question with no passage, which is a contradiction: every
 *    RW question on the digital SAT quotes one.
 */
function isFlagged(q: ExtractedQuestion): boolean {
  if (q.needs_answer) return true;
  if (q.needs_image) return true;
  if (q.validation_errors && q.validation_errors.length > 0) return true;
  if (!q.passage_text && q.domain && RW_DOMAINS.has(q.domain)) return true;
  return false;
}

export interface QuestionStats {
  approved: number;
  rejected: number;
  flagged: number;
  pending: number;
  reviewed: number;
  total: number;
}

/**
 * The four counts the top bar shows. They partition the list — a question lands in exactly one
 * bucket — which is why `flagged` is tested only after the two decided statuses: a question that
 * has been approved is no longer anybody's problem, however many flags it carries.
 */
export function computeStats(questions: ExtractedQuestion[]): QuestionStats {
  let approved = 0;
  let rejected = 0;
  let flagged = 0;
  let pending = 0;

  for (const q of questions) {
    if (q.review_status === 'approved' || q.review_status === 'imported') {
      approved++;
    } else if (q.review_status === 'rejected') {
      rejected++;
    } else if (isFlagged(q)) {
      // pending/needs_edit questions that also have flags count as flagged
      flagged++;
    } else {
      pending++;
    }
  }

  return { approved, rejected, flagged, pending, reviewed: approved + rejected, total: questions.length };
}

/**
 * The positions in `questions` that a filter admits — positions, not ids, because the review
 * page navigates by index and the grid highlights by index.
 */
export function filterQuestions(questions: ExtractedQuestion[], filter: FilterType): number[] {
  const result: number[] = [];

  for (let i = 0; i < questions.length; i++) {
    const q = questions[i];
    const open = q.review_status !== 'rejected' && q.review_status !== 'imported';
    switch (filter) {
      case 'all':
        result.push(i);
        break;
      case 'needs_attention':
        if (open && isFlagged(q)) result.push(i);
        break;
      case 'missing_passage':
        if (open && !q.passage_text && q.domain && RW_DOMAINS.has(q.domain)) result.push(i);
        break;
      case 'needs_image':
        if (open && q.needs_image) result.push(i);
        break;
    }
  }

  return result;
}

interface FilterTab {
  key: FilterType;
  label: string;
  count?: number;
}

// ===== Component =====

/**
 * Port of frontend/src/components/features/ocr/StatsBar.tsx.
 *
 * Two rows above the split pane. The first is where the job stands — four counts, a segmented
 * bar, and the two bulk actions. The second is where the reviewer stands — which question, out
 * of how many, under which filter, and what the job has cost so far.
 *
 * `currentQuestion` is an input the React component also took and also never read; it is kept
 * so the two files line up line for line, and so the template of the review page reads the same.
 */
@Component({
  selector: 'app-ocr-stats-bar',
  imports: [Button, Icon],
  host: { class: 'block border-b bg-white dark:bg-gray-900 select-none' },
  template: `
    <!-- Row 1: stats, progress, actions -->
    <div class="flex items-center gap-4 px-4 py-2">
      <div class="flex items-center gap-3">
        <button
          type="button"
          class="group flex flex-col items-center leading-tight focus:outline-none"
          title="Approved"
          (click)="filterChange.emit('all')"
        >
          <span class="text-lg font-bold text-green-600 group-hover:underline">
            {{ stats().approved }}
          </span>
          <span class="text-[10px] text-muted-foreground">approved</span>
        </button>

        <button
          type="button"
          class="group flex flex-col items-center leading-tight focus:outline-none"
          title="Rejected"
          (click)="filterChange.emit('all')"
        >
          <span class="text-lg font-bold text-red-500 group-hover:underline">
            {{ stats().rejected }}
          </span>
          <span class="text-[10px] text-muted-foreground">rejected</span>
        </button>

        <button
          type="button"
          class="group flex flex-col items-center leading-tight focus:outline-none"
          title="Flagged"
          (click)="filterChange.emit('needs_attention')"
        >
          <span class="text-lg font-bold text-yellow-500 group-hover:underline">
            {{ stats().flagged }}
          </span>
          <span class="text-[10px] text-muted-foreground">flagged</span>
        </button>

        <button
          type="button"
          class="group flex flex-col items-center leading-tight focus:outline-none"
          title="Pending"
          (click)="filterChange.emit('all')"
        >
          <span class="text-lg font-bold text-gray-400 group-hover:underline">
            {{ stats().pending }}
          </span>
          <span class="text-[10px] text-muted-foreground">pending</span>
        </button>
      </div>

      <!-- Segmented bar: approved, rejected and flagged side by side over the whole list -->
      <div class="min-w-0 flex-1">
        <div class="flex h-2 w-full overflow-hidden rounded-full bg-gray-200 dark:bg-gray-700">
          @if (approvedPct() > 0) {
            <div class="h-full bg-green-500 transition-all" [style.width.%]="approvedPct()"></div>
          }
          @if (rejectedPct() > 0) {
            <div class="h-full bg-red-500 transition-all" [style.width.%]="rejectedPct()"></div>
          }
          @if (flaggedPct() > 0) {
            <div class="h-full bg-yellow-400 transition-all" [style.width.%]="flaggedPct()"></div>
          }
        </div>
        <p class="mt-0.5 text-[11px] text-muted-foreground">
          {{ stats().reviewed }}/{{ stats().total }} reviewed
        </p>
      </div>

      <div class="flex shrink-0 items-center gap-2">
        <button appButton variant="outline" size="sm" class="gap-1.5" (click)="autoApprove.emit()">
          <svg [appIcon]="Sparkles" class="h-3.5 w-3.5"></svg>
          Auto-approve
        </button>

        @if (stats().approved > 0) {
          <button appButton size="sm" class="gap-1.5" (click)="createTest.emit()">
            <svg [appIcon]="PackagePlus" class="h-3.5 w-3.5"></svg>
            Create Test ({{ stats().approved }})
          </button>
        }
      </div>
    </div>

    <!-- Row 2: navigation, filters, cost -->
    <div
      class="flex items-center gap-2 border-t border-gray-100 px-4 py-1.5 dark:border-gray-800"
    >
      <div class="flex items-center gap-1">
        <button
          appButton
          variant="ghost"
          size="icon"
          class="h-7 w-7"
          aria-label="Previous question"
          [disabled]="isFirst()"
          (click)="navigate.emit('prev')"
        >
          <svg [appIcon]="ChevronLeft" class="h-4 w-4"></svg>
        </button>

        <button
          appButton
          variant="ghost"
          size="icon"
          class="h-7 w-7"
          aria-label="Next question"
          [disabled]="isLast()"
          (click)="navigate.emit('next')"
        >
          <svg [appIcon]="ChevronRight" class="h-4 w-4"></svg>
        </button>
      </div>

      <button
        appButton
        variant="ghost"
        size="sm"
        class="h-7 gap-1 text-sm font-medium"
        (click)="openGrid.emit()"
      >
        Q#{{ currentIndex() + 1 }} of {{ stats().total }}
        <span class="text-xs text-muted-foreground">&#9662;</span>
      </button>

      <div class="mx-1 h-5 w-px bg-gray-200 dark:bg-gray-700"></div>

      <div class="flex items-center gap-1">
        @for (tab of tabs(); track tab.key) {
          <button type="button" [class]="tabClass(tab.key)" (click)="filterChange.emit(tab.key)">
            {{ tab.label }}
            @if (tab.count !== undefined && tab.count > 0) {
              <span [class]="pillClass(tab.key)">{{ tab.count }}</span>
            }
          </button>
        }
      </div>

      <div class="flex-1"></div>

      <span class="text-xs text-muted-foreground">\${{ costDollars() }} cost</span>
    </div>
  `,
})
export class OcrStatsBar {
  readonly questions = input.required<ExtractedQuestion[]>();
  readonly currentIndex = input.required<number>();
  readonly activeFilter = input.required<FilterType>();
  readonly costCents = input(0);
  /** Taken and never read, exactly as in the React component. */
  readonly currentQuestion = input<ExtractedQuestion | null>(null);

  readonly filterChange = output<FilterType>();
  readonly navigate = output<'prev' | 'next'>();
  readonly openGrid = output<void>();
  readonly autoApprove = output<void>();
  readonly createTest = output<void>();

  protected readonly ChevronLeft = ChevronLeft;
  protected readonly ChevronRight = ChevronRight;
  protected readonly PackagePlus = PackagePlus;
  protected readonly Sparkles = Sparkles;

  protected readonly stats = computed(() => computeStats(this.questions()));

  /** The arrows walk the *filtered* list, so their disabled state comes from it too. */
  private readonly posInFilter = computed(() =>
    filterQuestions(this.questions(), this.activeFilter()).indexOf(this.currentIndex()),
  );
  private readonly filteredCount = computed(
    () => filterQuestions(this.questions(), this.activeFilter()).length,
  );
  protected readonly isFirst = computed(() => this.posInFilter() <= 0);
  protected readonly isLast = computed(() => this.posInFilter() >= this.filteredCount() - 1);

  protected readonly approvedPct = computed(() => this.pct(this.stats().approved));
  protected readonly rejectedPct = computed(() => this.pct(this.stats().rejected));
  protected readonly flaggedPct = computed(() => this.pct(this.stats().flagged));

  protected readonly costDollars = computed(() => (this.costCents() / 100).toFixed(2));

  protected readonly tabs = computed<FilterTab[]>(() => {
    const questions = this.questions();
    return [
      { key: 'all', label: 'All' },
      {
        key: 'needs_attention',
        label: 'Needs attention',
        count: filterQuestions(questions, 'needs_attention').length,
      },
      {
        key: 'missing_passage',
        label: 'Missing passage',
        count: filterQuestions(questions, 'missing_passage').length,
      },
      {
        key: 'needs_image',
        label: 'Needs image',
        count: filterQuestions(questions, 'needs_image').length,
      },
    ];
  });

  private pct(count: number): number {
    const total = this.stats().total;
    return total > 0 ? (count / total) * 100 : 0;
  }

  protected tabClass(key: FilterType): string {
    const active = this.activeFilter() === key;
    return [
      'flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium transition-colors',
      active
        ? 'bg-primary/10 text-primary'
        : 'text-muted-foreground hover:text-foreground hover:bg-gray-100 dark:hover:bg-gray-800',
    ].join(' ');
  }

  protected pillClass(key: FilterType): string {
    const active = this.activeFilter() === key;
    return [
      'rounded-full px-1.5 py-0 text-[10px] font-semibold leading-4',
      active
        ? 'bg-primary/20 text-primary'
        : 'bg-gray-200 dark:bg-gray-700 text-gray-600 dark:text-gray-300',
    ].join(' ');
  }
}

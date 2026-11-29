import { Component, DestroyRef, computed, effect, inject, input, signal } from '@angular/core';
import { Router } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ArrowLeft, Loader2 } from 'lucide';
import { Button, Icon, SHEET, ToastService, DIALOG } from '@ui';
import {
  OcrService,
  type ExtractedQuestion,
  type OCRJob,
  type QuestionUpdateData,
  type TestConfig,
} from '@core/ocr';
import { OcrImageCropDialog } from './image-crop-dialog';
import { OcrPdfPageViewer, type PageFigureBox } from './pdf-page-viewer';
import { OcrQuestionGrid } from './question-grid';
import { OcrReviewQuestionPanel, type QuestionEdit } from './review-question-panel';
import { OcrStatsBar, filterQuestions, type FilterType } from './stats-bar';
import { OcrTestCreationWizard } from './test-creation-wizard';

/** The shape `getPageMap` returns, as much of it as this page reads. */
interface PageMapEntry {
  figures?: PageFigureBox[];
}

/**
 * Port of frontend/src/pages/admin/OCRReviewPage.tsx — `/admin/ocr/:jobId/review`.
 *
 * The review workstation. An OCR job arrives as a few hundred questions a model *believes* it
 * read off a PDF; nothing is trusted until a human has looked at it. The page puts the source
 * page on the left and the extraction on the right, and gives the reviewer one key per verdict,
 * so a booklet can be worked through at speed:
 *
 *     J / ↓  next      K / ↑  previous      A  approve      R  reject      E  edit      S  skip
 *
 * Navigation follows the *filter*, not the raw list: with "Needs attention" selected, J walks
 * only the flagged questions. That is the whole point of the filters — a reviewer in a hurry
 * fixes the 30 doubtful ones and auto-approves the rest.
 */
@Component({
  selector: 'app-ocr-review-page',
  imports: [
    Button,
    Icon,
    ...SHEET,
    ...DIALOG,
    OcrImageCropDialog,
    OcrPdfPageViewer,
    OcrQuestionGrid,
    OcrReviewQuestionPanel,
    OcrStatsBar,
    OcrTestCreationWizard,
  ],
  template: `
    @if (isLoading()) {
      <div class="flex h-screen items-center justify-center">
        <svg [appIcon]="Loader2" class="h-8 w-8 animate-spin text-muted-foreground"></svg>
      </div>
    } @else if (!job()) {
      <div class="container mx-auto py-6">
        <p class="text-muted-foreground">Job not found</p>
        <button appButton variant="link" (click)="backToImport()">Back to OCR Import</button>
      </div>
    } @else if (questions().length === 0) {
      <div class="container mx-auto space-y-4 py-6">
        <button appButton variant="ghost" (click)="backToImport()">
          <svg [appIcon]="ArrowLeft" class="mr-2 h-4 w-4"></svg>
          Back
        </button>
        <div class="py-20 text-center">
          <h2 class="mb-2 text-xl font-semibold">No Questions Found</h2>
          <p class="text-muted-foreground">
            This job ({{ job()!.pdf_filename }}) has no extracted questions to review.
          </p>
        </div>
      </div>
    } @else {
      <div class="flex h-screen flex-col">
        <!-- Top: counts, filters, navigation, bulk actions -->
        <app-ocr-stats-bar
          [questions]="questions()"
          [currentIndex]="currentIndex()"
          [activeFilter]="activeFilter()"
          [costCents]="job()!.actual_cost_cents || 0"
          [currentQuestion]="currentQuestion()"
          (filterChange)="onFilterChange($event)"
          (navigate)="$event === 'prev' ? goToPrev() : goToNext()"
          (openGrid)="gridOpen.set(true)"
          (autoApprove)="autoApprove()"
          (createTest)="showWizard.set(true)"
        />

        <!-- The whole job as swatches, behind the "Q# of N" button in the stats bar -->
        <app-sheet [(open)]="gridOpen" side="left" class="w-[400px]">
          <div appSheetHeader>
            <h2 appSheetTitle>Questions</h2>
          </div>
          <app-ocr-question-grid
            class="mt-4 block"
            [questions]="questions()"
            [currentIndex]="currentIndex()"
            (select)="selectQuestion($event)"
          />
        </app-sheet>

        <!-- Split pane: the page on the left, the extraction on the right -->
        <div class="flex min-h-0 flex-1 overflow-hidden">
          <div class="min-h-0 w-1/2 overflow-hidden border-r">
            <app-ocr-pdf-page-viewer
              [imageUrl]="pageImagePath()"
              [figures]="pageFigures()"
              [activeFigure]="currentQuestion()?.id ?? null"
              [pageNumber]="currentPageNumber()"
              [totalPages]="job()!.total_pages"
              (pageChange)="onPageChange($event)"
            />
          </div>
          <div class="w-1/2 overflow-y-auto">
            @if (currentQuestion(); as question) {
              <app-ocr-review-question-panel
                [question]="question"
                [questionIndex]="currentIndex()"
                [totalQuestions]="questions().length"
                [isEditing]="isEditing()"
                (saveEdits)="saveEdits($event)"
                (approve)="approve($event)"
                (reject)="reject($event)"
                (toggleEdit)="isEditing.set(!isEditing())"
                (cropFigure)="cropQuestionId.set($event)"
                (regenerate)="regenerate($event)"
                (regenerateFromPdf)="regenerateFromPdf($event)"
              />
            }
          </div>
        </div>

        <!-- Bottom: the shortcut legend -->
        <div
          class="flex shrink-0 items-center justify-center border-t bg-muted/50 px-4 py-1.5 text-xs text-muted-foreground"
        >
          <div class="flex items-center gap-4">
            <span>
              <kbd class="rounded border bg-background px-1.5 py-0.5 font-mono text-[10px]">J</kbd>
              <kbd class="rounded border bg-background px-1.5 py-0.5 font-mono text-[10px]">K</kbd>
              navigate
            </span>
            <span>
              <kbd class="rounded border bg-background px-1.5 py-0.5 font-mono text-[10px]">A</kbd>
              approve
            </span>
            <span>
              <kbd class="rounded border bg-background px-1.5 py-0.5 font-mono text-[10px]">R</kbd>
              reject
            </span>
            <span>
              <kbd class="rounded border bg-background px-1.5 py-0.5 font-mono text-[10px]">E</kbd>
              edit
            </span>
            <span>
              <kbd class="rounded border bg-background px-1.5 py-0.5 font-mono text-[10px]">S</kbd>
              skip
            </span>
          </div>
        </div>

        <!-- Turn the approved questions into a real test -->
        <app-dialog [(open)]="showWizard" class="max-w-2xl overflow-hidden p-0">
          <app-ocr-test-creation-wizard
            [totalQuestions]="approvedCount()"
            [isLoading]="isImporting()"
            (submitConfig)="createTest($event)"
            (cancel)="showWizard.set(false)"
          />
        </app-dialog>

        <!-- Cut a figure out of the page and attach it to the question -->
        @if (cropQuestionId() !== null) {
          <app-ocr-image-crop-dialog
            [open]="true"
            [jobId]="numericJobId()"
            [questionId]="cropQuestionId()!"
            [pageNumber]="currentPageNumber()"
            [totalPages]="job()!.total_pages"
            (openChange)="$event || cropQuestionId.set(null)"
            (imageSaved)="onImageSaved()"
          />
        }
      </div>
    }
  `,
})
export class OcrReviewPage {
  /** Bound from the `:jobId` route segment by `withComponentInputBinding()`. */
  readonly jobId = input('');

  private readonly ocr = inject(OcrService);
  private readonly router = inject(Router);
  private readonly toasts = inject(ToastService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly ArrowLeft = ArrowLeft;
  protected readonly Loader2 = Loader2;

  protected readonly numericJobId = computed(() => parseInt(this.jobId() || '0', 10));

  protected readonly job = signal<OCRJob | null>(null);
  protected readonly questions = signal<ExtractedQuestion[]>([]);
  private readonly pageMap = signal<Record<string, PageMapEntry> | null>(null);
  private readonly jobLoading = signal(true);
  private readonly questionsLoading = signal(true);
  protected readonly isLoading = computed(() => this.jobLoading() || this.questionsLoading());

  protected readonly currentIndex = signal(0);
  protected readonly isEditing = signal(false);
  protected readonly cropQuestionId = signal<number | null>(null);
  protected readonly showWizard = signal(false);
  protected readonly activeFilter = signal<FilterType>('all');
  protected readonly gridOpen = signal(false);
  protected readonly isImporting = signal(false);

  protected readonly currentQuestion = computed<ExtractedQuestion | null>(
    () => this.questions()[this.currentIndex()] ?? null,
  );
  protected readonly currentPageNumber = computed(
    () => this.currentQuestion()?.source_page_number ?? 1,
  );
  protected readonly pageImagePath = computed(() =>
    this.ocr.pageImagePath(this.numericJobId(), this.currentPageNumber()),
  );
  protected readonly approvedCount = computed(
    () => this.questions().filter((q) => q.review_status === 'approved').length,
  );

  /** The figure boxes the analyser found on the page currently on screen, if it found any. */
  protected readonly pageFigures = computed<PageFigureBox[]>(() => {
    const map = this.pageMap();
    if (!map) return [];
    return map[String(this.currentPageNumber())]?.figures ?? [];
  });

  private readonly filteredIndices = computed(() =>
    filterQuestions(this.questions(), this.activeFilter()),
  );

  constructor() {
    effect(() => {
      const jobId = this.numericJobId();
      if (jobId > 0) this.fetchAll(jobId);
    });

    // One document-level listener for the whole page. React re-bound it on every state change
    // because the handler closed over that state; a signal-reading handler never goes stale.
    const onKeyDown = (event: KeyboardEvent) => this.handleKey(event);
    document.addEventListener('keydown', onKeyDown);
    this.destroyRef.onDestroy(() => document.removeEventListener('keydown', onKeyDown));
  }

  // ===== Loading =====

  private fetchAll(jobId: number): void {
    this.jobLoading.set(true);
    this.questionsLoading.set(true);

    this.ocr
      .getJob(jobId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (job) => {
          this.job.set(job);
          this.jobLoading.set(false);
        },
        error: () => {
          this.job.set(null);
          this.jobLoading.set(false);
        },
      });

    // 500 is the page size React asked for: a job is a booklet, not a library, and the grid
    // and the filters both want the whole list in hand.
    this.ocr
      .listQuestions(jobId, { page_size: 500 })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (page) => {
          this.questions.set(page.items);
          this.questionsLoading.set(false);
        },
        error: () => {
          this.questions.set([]);
          this.questionsLoading.set(false);
        },
      });

    this.ocr
      .getPageMap(jobId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (map) => this.pageMap.set(map as Record<string, PageMapEntry>),
        // The page map is an optimisation, not a requirement — no figures is a fine outcome.
        error: () => this.pageMap.set(null),
      });
  }

  /** React's `invalidateQuestions`: pull the list and the job counters again after a write. */
  private refresh(): void {
    const jobId = this.numericJobId();
    if (jobId <= 0) return;

    this.ocr
      .listQuestions(jobId, { page_size: 500 })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({ next: (page) => this.questions.set(page.items) });

    this.ocr
      .getJob(jobId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({ next: (job) => this.job.set(job) });
  }

  // ===== Navigation =====

  protected onFilterChange(filter: FilterType): void {
    this.activeFilter.set(filter);
    if (filter === 'all') return;
    const indices = filterQuestions(this.questions(), filter);
    if (indices.length > 0 && !indices.includes(this.currentIndex())) {
      this.currentIndex.set(indices[0]);
    }
  }

  protected goToNext(): void {
    const indices = this.filteredIndices();
    const pos = indices.indexOf(this.currentIndex());
    if (pos < indices.length - 1 && pos !== -1) {
      this.currentIndex.set(indices[pos + 1]);
    } else if (pos === -1 && indices.length > 0) {
      // The question on screen is not in the filter — start at the top of what is.
      this.currentIndex.set(indices[0]);
    }
  }

  protected goToPrev(): void {
    const indices = this.filteredIndices();
    const pos = indices.indexOf(this.currentIndex());
    if (pos > 0) {
      this.currentIndex.set(indices[pos - 1]);
    } else if (pos === -1 && indices.length > 0) {
      this.currentIndex.set(indices[indices.length - 1]);
    }
  }

  protected selectQuestion(index: number): void {
    this.currentIndex.set(index);
    this.gridOpen.set(false);
  }

  /** The page arrows move the *questions*, so they land on the first question of that page. */
  protected onPageChange(page: number): void {
    const index = this.questions().findIndex((q) => q.source_page_number === page);
    if (index >= 0) this.currentIndex.set(index);
  }

  protected backToImport(): void {
    void this.router.navigate(['/admin/ocr']);
  }

  // ===== Keyboard =====

  private handleKey(event: KeyboardEvent): void {
    const target = event.target as HTMLElement | null;
    if (
      this.isEditing() ||
      this.showWizard() ||
      this.gridOpen() ||
      // Not in React, which only listed the other three — but the intent of its own comment
      // ("or when dialog is open") covers the crop dialog too, and A/R would otherwise decide
      // a question while the reviewer is busy cropping its figure.
      this.cropQuestionId() !== null ||
      target?.tagName === 'INPUT' ||
      target?.tagName === 'TEXTAREA' ||
      target?.tagName === 'SELECT' ||
      target?.isContentEditable
    ) {
      return;
    }

    const question = this.currentQuestion();
    switch (event.key.toLowerCase()) {
      case 'j':
      case 'arrowdown':
        event.preventDefault();
        this.goToNext();
        break;
      case 'k':
      case 'arrowup':
        event.preventDefault();
        this.goToPrev();
        break;
      case 'a':
        event.preventDefault();
        if (question) this.approve(question.id);
        break;
      case 'r':
        event.preventDefault();
        if (question) this.reject(question.id);
        break;
      case 'e':
        event.preventDefault();
        this.isEditing.update((prev) => !prev);
        break;
      case 's':
        event.preventDefault();
        this.goToNext();
        break;
    }
  }

  // ===== Writes =====

  protected approve(questionId: number): void {
    this.ocr
      .updateQuestion(questionId, { review_status: 'approved' })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.toasts.toast({ title: 'Question approved' });
          this.refresh();
          this.goToNext();
        },
        error: () => this.toasts.toast({ title: 'Failed to approve', variant: 'destructive' }),
      });
  }

  protected reject(questionId: number): void {
    this.ocr
      .updateQuestion(questionId, { review_status: 'rejected' })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.toasts.toast({ title: 'Question rejected' });
          this.refresh();
          this.goToNext();
        },
        error: () => this.toasts.toast({ title: 'Failed to reject', variant: 'destructive' }),
      });
  }

  protected saveEdits(edit: QuestionEdit): void {
    this.update(edit.id, edit.edits);
  }

  private update(questionId: number, data: QuestionUpdateData): void {
    this.ocr
      .updateQuestion(questionId, data)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.toasts.toast({ title: 'Changes saved' });
          this.refresh();
        },
        error: () => this.toasts.toast({ title: 'Failed to update', variant: 'destructive' }),
      });
  }

  protected regenerate(questionId: number): void {
    this.ocr
      .regenerateAnswer(questionId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.toasts.toast({ title: 'Answer regenerated' });
          this.refresh();
        },
        error: () => this.toasts.toast({ title: 'Regeneration failed', variant: 'destructive' }),
      });
  }

  protected regenerateFromPdf(questionId: number): void {
    this.ocr
      .regenerateFromPdf(questionId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.toasts.toast({ title: 'Question re-extracted from PDF' });
          this.refresh();
        },
        error: () => this.toasts.toast({ title: 'Re-extraction failed', variant: 'destructive' }),
      });
  }

  /**
   * Approve in bulk everything the pipeline is already confident about: pending, answered,
   * no validation complaints, and 95%+ extraction confidence. What is left is the work.
   */
  protected autoApprove(): void {
    const ids = this.questions()
      .filter(
        (q) =>
          q.review_status === 'pending' &&
          q.correct_answer &&
          q.correct_answer.length > 0 &&
          (!q.validation_errors || q.validation_errors.length === 0) &&
          q.extraction_confidence >= 0.95,
      )
      .map((q) => q.id);

    if (ids.length === 0) {
      this.toasts.toast({ title: 'No questions to auto-approve' });
      return;
    }

    this.ocr
      .bulkReview(ids, 'approve')
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.toasts.toast({ title: `${ids.length} questions approved` });
          this.refresh();
        },
        error: () => this.toasts.toast({ title: 'Bulk action failed', variant: 'destructive' }),
      });
  }

  protected createTest(config: TestConfig): void {
    const approvedIds = this.questions()
      .filter((q) => q.review_status === 'approved')
      .map((q) => q.id);

    this.isImporting.set(true);
    this.ocr
      .importWithTest(this.numericJobId(), { test_config: config, question_ids: approvedIds })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (data) => {
          this.toasts.toast({
            title: 'Test created successfully',
            description: `"${data.test_title}" — ${data.questions_imported} questions across ${data.modules_created} module(s)`,
          });
          this.showWizard.set(false);
          this.isImporting.set(false);
          this.refresh();
        },
        error: () => {
          this.toasts.toast({ title: 'Failed to create test', variant: 'destructive' });
          this.isImporting.set(false);
        },
      });
  }

  protected onImageSaved(): void {
    this.cropQuestionId.set(null);
    this.refresh();
    this.toasts.toast({ title: 'Figure cropped and saved' });
  }
}

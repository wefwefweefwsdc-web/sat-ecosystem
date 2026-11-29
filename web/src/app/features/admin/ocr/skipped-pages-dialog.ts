import { Component, DestroyRef, computed, effect, inject, model, output, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { AlertTriangle, Check, Eye, EyeOff, FileQuestion, Loader2, Play } from 'lucide';
import { Badge, Button, Checkbox, Icon, Label, ScrollArea, COLLAPSIBLE, DIALOG } from '@ui';
import { apiErrorMessage } from '@core/api/api-error';
import { cn } from '@lib/utils';
import { OcrService, type SkippedPageInfo } from '@core/ocr';

/**
 * The patterns that say a "blank" page probably is not blank: answer letters, a question
 * number, the two openers almost every SAT stem uses, and a LaTeX span. Copied from the React
 * component unchanged — they are a hint in a badge, not a decision, so a false positive costs
 * the reviewer one glance.
 */
const QUESTION_INDICATORS: readonly RegExp[] = [
  /\b[ABCD]\)/i,
  /\b[ABCD]\./i,
  /question\s+\d+/i,
  /what is/i,
  /which of/i,
  /\$.*\$/,
];

const hasQuestionIndicators = (text: string | null): boolean =>
  !!text && QUESTION_INDICATORS.some((pattern) => pattern.test(text));

/**
 * Port of frontend/src/components/features/ocr/SkippedPagesDialog.tsx.
 *
 * Pages the analyzer decided were not question pages. The dialog exists because that decision
 * is a heuristic: it reads a page's text, and a page of dense math or a scanned image can look
 * empty to it. Everything here is about showing enough of each page to overrule it.
 */
@Component({
  selector: 'app-ocr-skipped-pages-dialog',
  imports: [Badge, Button, Checkbox, Icon, Label, ScrollArea, ...COLLAPSIBLE, ...DIALOG],
  template: `
    <app-dialog [(open)]="open" class="flex max-h-[85vh] max-w-2xl flex-col overflow-hidden">
      <div appDialogHeader>
        <h2 appDialogTitle class="flex items-center gap-2">
          <svg [appIcon]="FileQuestion" class="h-5 w-5 text-amber-500"></svg>
          Skipped Pages
        </h2>
        <p appDialogDescription>
          These pages were not detected as question pages. Review and select pages to re-process.
        </p>
      </div>

      @if (isLoading()) {
        <div class="flex items-center justify-center py-8">
          <svg [appIcon]="Loader2" class="h-6 w-6 animate-spin text-muted-foreground"></svg>
        </div>
      } @else if (pages().length === 0) {
        <div class="py-8 text-center">
          <svg [appIcon]="Check" class="mx-auto mb-2 h-8 w-8 text-green-500"></svg>
          <p class="text-muted-foreground">No skipped pages!</p>
        </div>
      } @else {
        <!-- Select all -->
        <div class="flex items-center justify-between border-b py-2">
          <div class="flex items-center gap-2">
            <app-checkbox
              id="select-all-skipped"
              [checked]="allSelected()"
              (checkedChange)="toggleAll()"
            />
            <label appLabel for="select-all-skipped" class="cursor-pointer">
              Select All ({{ pages().length }} pages)
            </label>
          </div>
          <span appBadge variant="secondary">{{ selected().size }} selected</span>
        </div>

        <!-- The pages themselves -->
        <div appScrollArea class="min-h-0 flex-1 overflow-auto" [style.maxHeight]="'calc(85vh - 280px)'">
          <div class="space-y-2 py-2 pr-4">
            @for (page of pages(); track page.page_number) {
              <app-collapsible [open]="expanded().has(page.page_number)" (openChange)="toggleExpanded(page.page_number, $event)">
                <div [class]="cardClasses(page.page_number)">
                  <div class="p-3">
                    <div class="flex items-start gap-3">
                      <app-checkbox
                        [checked]="selected().has(page.page_number)"
                        (checkedChange)="togglePage(page.page_number)"
                      />
                      <div class="min-w-0 flex-1">
                        <div class="flex items-center justify-between">
                          <span class="font-medium">Page {{ page.page_number }}</span>
                          <div class="flex items-center gap-2">
                            @if (looksLikeQuestions(page.text_preview)) {
                              <span appBadge variant="outline" class="border-amber-300 text-xs text-amber-600">
                                May have questions
                              </span>
                            }
                            <span appBadge variant="secondary" class="text-xs">
                              {{ page.text_length }} chars
                            </span>
                            <button appButton appCollapsibleTrigger variant="ghost" size="sm" class="h-7 w-7 p-0">
                              @if (expanded().has(page.page_number)) {
                                <svg [appIcon]="EyeOff" class="h-4 w-4"></svg>
                              } @else {
                                <svg [appIcon]="Eye" class="h-4 w-4"></svg>
                              }
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>

                  <app-collapsible-content>
                    <div class="px-3 pb-3 pt-0">
                      <div
                        class="max-h-48 overflow-y-auto whitespace-pre-wrap rounded-md bg-muted/50 p-3 font-mono text-sm"
                      >
                        @if (page.text_preview) {
                          {{ page.text_preview }}
                        } @else {
                          <span class="italic text-muted-foreground">No text extracted</span>
                        }
                      </div>
                    </div>
                  </app-collapsible-content>
                </div>
              </app-collapsible>
            }
          </div>
        </div>

        <!-- Info banner -->
        <div class="rounded-md bg-muted/50 p-3 text-sm text-muted-foreground">
          <strong>Tip:</strong> Pages marked "May have questions" contain patterns like answer
          choices (A, B, C, D) or question text. These are good candidates for re-processing.
        </div>
      }

      @if (error(); as message) {
        <div
          class="flex items-center gap-2 rounded-md bg-destructive/10 p-3 text-sm text-destructive"
        >
          <svg [appIcon]="AlertTriangle" class="h-4 w-4 flex-shrink-0"></svg>
          {{ message }}
        </div>
      }

      <div appDialogFooter class="gap-2 sm:gap-0">
        <button appButton variant="outline" appDialogClose>Cancel</button>
        <button
          appButton
          [disabled]="selected().size === 0 || isProcessing() || isLoading()"
          (click)="process()"
        >
          @if (isProcessing()) {
            <svg [appIcon]="Loader2" class="mr-2 h-4 w-4 animate-spin"></svg>
            Processing...
          } @else {
            <svg [appIcon]="Play" class="mr-2 h-4 w-4"></svg>
            Process {{ selected().size }} Page{{ selected().size !== 1 ? 's' : '' }}
          }
        </button>
      </div>
    </app-dialog>
  `,
})
export class OcrSkippedPagesDialog {
  /** Two-way, so the page can close it and `appDialogClose`/Escape can too. */
  readonly open = model(false);
  /** 0 when no job is selected; the dialog only loads while it is open, so that never fires. */
  readonly jobId = model(0);
  readonly processComplete = output<void>();

  private readonly ocr = inject(OcrService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly AlertTriangle = AlertTriangle;
  protected readonly Check = Check;
  protected readonly Eye = Eye;
  protected readonly EyeOff = EyeOff;
  protected readonly FileQuestion = FileQuestion;
  protected readonly Loader2 = Loader2;
  protected readonly Play = Play;
  protected readonly looksLikeQuestions = hasQuestionIndicators;

  protected readonly pages = signal<SkippedPageInfo[]>([]);
  protected readonly selected = signal<ReadonlySet<number>>(new Set());
  protected readonly expanded = signal<ReadonlySet<number>>(new Set());
  protected readonly isLoading = signal(true);
  protected readonly isProcessing = signal(false);
  protected readonly error = signal<string | null>(null);

  protected readonly allSelected = computed(
    () => this.pages().length > 0 && this.selected().size === this.pages().length,
  );

  /**
   * A selected page is tinted. Written as one class string rather than `[class.bg-primary/5]`,
   * because a Tailwind opacity modifier is a slash and a slash is not a binding name.
   */
  protected cardClasses(pageNumber: number): string {
    return cn(
      'rounded-lg border transition-colors',
      this.selected().has(pageNumber) ? 'border-primary bg-primary/5' : 'border-border',
    );
  }

  constructor() {
    // The React component fetched on every open, not on mount — a job's skipped pages change
    // when they are re-processed, so a cached list would be wrong the second time round.
    effect(() => {
      if (!this.open()) return;
      const jobId = this.jobId();
      this.isLoading.set(true);
      this.error.set(null);
      this.ocr
        .listSkippedPages(jobId)
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe({
          next: (data) => {
            this.pages.set(data.pages);
            // Everything selected by default: the reviewer opened this to re-process, and
            // deselecting the few obvious covers is less work than ticking thirty boxes.
            this.selected.set(new Set(data.pages.map((p) => p.page_number)));
            this.isLoading.set(false);
          },
          error: () => {
            this.error.set('Failed to load skipped pages');
            this.isLoading.set(false);
          },
        });
    });
  }

  protected togglePage(pageNumber: number): void {
    this.selected.update((prev) => {
      const next = new Set(prev);
      if (!next.delete(pageNumber)) next.add(pageNumber);
      return next;
    });
  }

  protected toggleExpanded(pageNumber: number, isOpen: boolean): void {
    this.expanded.update((prev) => {
      const next = new Set(prev);
      if (isOpen) next.add(pageNumber);
      else next.delete(pageNumber);
      return next;
    });
  }

  protected toggleAll(): void {
    this.selected.set(
      this.allSelected() ? new Set() : new Set(this.pages().map((p) => p.page_number)),
    );
  }

  protected process(): void {
    if (this.selected().size === 0) return;

    this.isProcessing.set(true);
    this.error.set(null);
    this.ocr
      .processSkippedPages(this.jobId(), [...this.selected()])
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.isProcessing.set(false);
          this.open.set(false);
          this.processComplete.emit();
        },
        error: (err) => {
          this.error.set(apiErrorMessage(err, 'Failed to process pages'));
          this.isProcessing.set(false);
        },
      });
  }
}

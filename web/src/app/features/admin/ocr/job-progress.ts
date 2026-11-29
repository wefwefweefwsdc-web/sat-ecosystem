import {
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  input,
  linkedSignal,
  output,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle,
  Clock,
  FileText,
  Loader2,
  RotateCcw,
  XCircle,
} from 'lucide';
import { Badge, Button, Icon, Progress } from '@ui';
import { cn } from '@lib/utils';
import {
  OcrService,
  formatStatus,
  statusVariant,
  type JobProgressEvent,
  type OCRJob,
  type OCRJobStatus,
} from '@core/ocr';

/** The statuses the pipeline can still move away from — the ones worth watching a socket for. */
const IN_FLIGHT: readonly OCRJobStatus[] = [
  'pending',
  'processing',
  'structuring',
  'uploading',
  'analyzing',
  'extracting',
  'validating',
];

/** What the card shows: the job's own numbers until a frame arrives with fresher ones. */
interface ProgressView {
  percent: number;
  processedPages: number;
  totalPages: number;
  questionPages: number;
  skippedPages: number;
  extractedQuestions: number;
  status: OCRJobStatus;
  errorMessage: string | null;
}

const viewOf = (job: OCRJob): ProgressView => ({
  percent: job.progress_percent,
  processedPages: job.processed_pages,
  totalPages: job.total_pages,
  questionPages: job.question_pages,
  skippedPages: job.skipped_pages,
  extractedQuestions: job.extracted_questions,
  status: job.status,
  errorMessage: job.error_message,
});

/**
 * Port of frontend/src/components/features/ocr/JobProgress.tsx.
 *
 * The React version opened the socket in an effect keyed on the job id and returned the
 * unsubscribe function as cleanup. Here `OcrService.jobProgress()` is a cold Observable that
 * opens the socket on subscribe and closes it on unsubscribe, so `takeUntilDestroyed` does the
 * same job — and an effect re-subscribing on an id change is replaced by the page destroying
 * this component when it swaps jobs, which is what it already does.
 */
@Component({
  selector: 'app-ocr-job-progress',
  imports: [Badge, Button, Icon, Progress],
  template: `
    <div [class]="rootClasses()">
      <!-- Header -->
      <div class="mb-4 flex items-center justify-between">
        <div class="flex items-center gap-3">
          <svg [appIcon]="FileText" class="h-5 w-5 text-muted-foreground"></svg>
          <div>
            <p class="font-medium">{{ job().pdf_filename }}</p>
            <p class="text-sm text-muted-foreground">{{ view().totalPages }} pages</p>
          </div>
        </div>
        <div class="flex items-center gap-2">
          @if (isProcessing()) {
            <svg [appIcon]="Loader2" class="h-5 w-5 animate-spin text-primary"></svg>
          } @else if (isComplete()) {
            <svg [appIcon]="CheckCircle" class="h-5 w-5 text-green-500"></svg>
          } @else if (isFailed()) {
            <svg [appIcon]="XCircle" class="h-5 w-5 text-destructive"></svg>
          } @else {
            <svg [appIcon]="Clock" class="h-5 w-5 text-muted-foreground"></svg>
          }
          <span appBadge [variant]="statusVariant(view().status)">
            {{ formatStatus(view().status) }}
          </span>
        </div>
      </div>

      <!-- Progress bar -->
      @if (isProcessing()) {
        <div class="mb-4">
          <div class="mb-1 flex justify-between text-sm">
            <span>{{ phaseLabel() }}</span>
            <span>{{ roundedPercent() }}%</span>
          </div>
          <app-progress [value]="view().percent" class="h-2" />
        </div>
      }

      <!-- Stats -->
      <div class="grid grid-cols-2 gap-4 text-sm sm:grid-cols-4">
        <div>
          <p class="text-muted-foreground">Processed</p>
          <p class="font-medium">{{ view().processedPages }} / {{ view().totalPages }}</p>
        </div>
        <div>
          <p class="text-muted-foreground">Questions</p>
          <p class="font-medium">{{ view().extractedQuestions }}</p>
        </div>
        <div>
          <p class="text-muted-foreground">Question Pages</p>
          <p class="font-medium">{{ view().questionPages }}</p>
        </div>
        <div>
          <p class="text-muted-foreground">Skipped</p>
          <p class="font-medium">{{ view().skippedPages }}</p>
        </div>
      </div>

      <!-- Duration -->
      @if (job().started_at) {
        <div class="mt-3 text-sm text-muted-foreground">Duration: {{ duration() }}</div>
      }

      <!-- Error message -->
      @if (view().errorMessage; as message) {
        <div
          class="mt-3 flex items-start gap-2 rounded-md bg-destructive/10 p-3 text-sm text-destructive"
        >
          <svg [appIcon]="AlertCircle" class="mt-0.5 h-4 w-4 flex-shrink-0"></svg>
          <p>{{ message }}</p>
        </div>
      }

      <!-- Failed pages warning -->
      @if (failedPagesCount(); as failed) {
        <div
          class="mt-3 rounded-md border border-amber-200 bg-amber-50 p-3 dark:border-amber-800 dark:bg-amber-950/20"
        >
          <div class="flex items-center justify-between">
            <div class="flex items-center gap-2 text-amber-700 dark:text-amber-400">
              <svg [appIcon]="AlertTriangle" class="h-4 w-4"></svg>
              <span class="text-sm font-medium">
                {{ failed }} page{{ failed !== 1 ? 's' : '' }} failed to process
              </span>
            </div>
            <div class="flex items-center gap-2">
              @if (showFailedPagesAction()) {
                <button
                  appButton
                  variant="ghost"
                  size="sm"
                  class="text-amber-700 hover:text-amber-800 dark:text-amber-400"
                  (click)="showFailedPages.emit(job().id)"
                >
                  View Details
                </button>
              }
              <button
                appButton
                variant="outline"
                size="sm"
                class="border-amber-300 text-amber-700 hover:bg-amber-100 dark:border-amber-700 dark:text-amber-400"
                [disabled]="isRetrying()"
                (click)="onRetryFailed()"
              >
                @if (isRetrying()) {
                  <svg [appIcon]="Loader2" class="mr-1 h-3 w-3 animate-spin"></svg>
                } @else {
                  <svg [appIcon]="RotateCcw" class="mr-1 h-3 w-3"></svg>
                }
                Retry Failed
              </button>
            </div>
          </div>
        </div>
      }

      <!-- Actions -->
      @if (isProcessing() && cancellable()) {
        <div class="mt-4">
          <button appButton variant="outline" size="sm" (click)="cancel.emit()">Cancel</button>
        </div>
      }
    </div>
  `,
})
export class OcrJobProgress {
  readonly job = input.required<OCRJob>();
  readonly userClass = input<string>('', { alias: 'class' });
  /** Present only when the page wants a Cancel button; mirrors React's optional `onCancel`. */
  readonly cancellable = input(false);
  /** Likewise for "View Details" — React only drew it when `onShowFailedPages` was passed. */
  readonly showFailedPagesAction = input(false);
  /** When the parent owns the retry flow, the button emits instead of calling the API here. */
  readonly retryHandledByParent = input(false);

  readonly cancel = output<void>();
  readonly completed = output<void>();
  readonly retryFailed = output<number>();
  readonly showFailedPages = output<number>();

  private readonly ocr = inject(OcrService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly AlertCircle = AlertCircle;
  protected readonly AlertTriangle = AlertTriangle;
  protected readonly CheckCircle = CheckCircle;
  protected readonly Clock = Clock;
  protected readonly FileText = FileText;
  protected readonly Loader2 = Loader2;
  protected readonly RotateCcw = RotateCcw;
  protected readonly XCircle = XCircle;
  protected readonly formatStatus = formatStatus;
  protected readonly statusVariant = statusVariant;

  /**
   * Seeded from the job and then written by the socket, exactly like the React useState. The
   * source is the id alone: the page re-fetches its list on a timer-free Refresh and hands back
   * a fresh object for the same job, and resetting on that would throw away newer socket
   * numbers for older HTTP ones.
   */
  protected readonly view = linkedSignal<number, ProgressView>({
    source: () => this.job().id,
    computation: () => viewOf(this.job()),
  });

  /** null until the count is known; only non-zero counts draw the amber banner. */
  protected readonly failedPagesCount = signal<number | null>(null);
  protected readonly isRetrying = signal(false);

  /** Ticks while a job is running so the duration is not frozen at its first render. */
  private readonly now = signal(Date.now());

  protected readonly isProcessing = computed(() => IN_FLIGHT.includes(this.view().status));
  protected readonly isComplete = computed(
    () => this.view().status === 'completed' || this.view().status === 'review',
  );
  protected readonly isFailed = computed(
    () => this.view().status === 'failed' || this.view().status === 'cancelled',
  );
  protected readonly roundedPercent = computed(() => Math.round(this.view().percent));

  protected readonly rootClasses = computed(() => cn('rounded-lg border p-4', this.userClass()));

  protected readonly phaseLabel = computed(() => {
    switch (this.view().status) {
      case 'analyzing':
        return 'Analyzing pages...';
      case 'extracting':
        return 'Extracting questions...';
      case 'validating':
        return 'Validating...';
      default:
        return 'Processing';
    }
  });

  /** `m:ss` since `started_at`, running to `completed_at` or to now. */
  protected readonly duration = computed(() => {
    const job = this.job();
    if (!job.started_at) return null;
    const start = new Date(job.started_at).getTime();
    const end = job.completed_at ? new Date(job.completed_at).getTime() : this.now();
    const seconds = Math.floor((end - start) / 1000);
    const minutes = Math.floor(seconds / 60);
    return `${minutes}:${(seconds % 60).toString().padStart(2, '0')}`;
  });

  constructor() {
    // The failed-page count is only meaningful once the pipeline has stopped touching pages.
    effect(() => {
      const status = this.view().status;
      const jobId = this.job().id;
      if (status !== 'review' && status !== 'failed') return;
      this.ocr
        .listFailedPages(jobId)
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe({
          next: (data) => this.failedPagesCount.set(data.failed_count || null),
          // The sidecar may not expose this route; a missing count is not worth a message.
          error: () => {},
        });
    });

    // Only a running job gets a socket. A finished one has nothing left to say, and opening
    // one anyway would have the server poll `ocr_jobs` for a row that will never change.
    effect((onCleanup) => {
      if (!IN_FLIGHT.includes(this.job().status)) return;
      const jobId = this.job().id;
      const sub = this.ocr.jobProgress(jobId).subscribe({
        next: (event) => this.apply(event),
        error: () => {
          // A dropped socket is not a failed job — the row is still there to be re-read.
        },
      });
      onCleanup(() => sub.unsubscribe());
    });

    // One tick a second while the job runs, so "Duration" counts up.
    const timer = setInterval(() => {
      if (this.isProcessing()) this.now.set(Date.now());
    }, 1000);
    this.destroyRef.onDestroy(() => clearInterval(timer));
  }

  /** The three frame types, folded into the view the same way the React reducer did. */
  private apply(event: JobProgressEvent): void {
    const data = event.data;

    if (event.type === 'progress') {
      this.view.update((prev) => ({
        percent: data.percent ?? prev.percent,
        processedPages: data.processed_pages ?? prev.processedPages,
        totalPages: data.total_pages ?? prev.totalPages,
        questionPages: data.question_pages ?? prev.questionPages,
        skippedPages: data.skipped_pages ?? prev.skippedPages,
        extractedQuestions: data.extracted_questions ?? prev.extractedQuestions,
        status: data.status ?? prev.status,
        errorMessage: data.error_message ?? null,
      }));
      return;
    }

    if (event.type === 'complete') {
      this.view.update((prev) => ({ ...prev, status: data.status ?? 'completed' }));
      this.completed.emit();
      return;
    }

    this.view.update((prev) => ({
      ...prev,
      status: 'failed' as const,
      errorMessage: data.message ?? 'An error occurred',
    }));
  }

  protected onRetryFailed(): void {
    // A parent that wants the whole flow (a dialog, say) takes over; otherwise retry them all.
    if (this.retryHandledByParent()) {
      this.retryFailed.emit(this.job().id);
      return;
    }

    this.isRetrying.set(true);
    this.ocr
      .retryFailedPages(this.job().id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.view.update((prev) => ({ ...prev, status: 'processing' as const }));
          this.failedPagesCount.set(null);
          this.isRetrying.set(false);
        },
        error: () => this.isRetrying.set(false),
      });
  }
}

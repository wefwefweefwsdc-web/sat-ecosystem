import { Component, DestroyRef, effect, inject, signal, viewChild } from '@angular/core';
import { Router } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Clock, DollarSign, Eye, FileQuestion, FileText, Play, RefreshCw } from 'lucide';
import {
  Badge,
  Button,
  Icon,
  Select,
  ToastService,
  CARD,
  TABLE,
  type SelectOption,
} from '@ui';
import { apiErrorMessage } from '@core/api/api-error';
import {
  OcrService,
  formatStatus,
  statusVariant,
  type OCRJob,
  type OCRJobStatus,
  type OCRQuality,
} from '@core/ocr';
import { OcrJobProgress } from './job-progress';
import { OcrSkippedPagesDialog } from './skipped-pages-dialog';
import { OcrUploadZone } from './upload-zone';

/** The statuses the page treats as "still running", and so worth showing a live card for. */
const ACTIVE: readonly OCRJobStatus[] = [
  'pending',
  'processing',
  'structuring',
  'analyzing',
  'extracting',
  'validating',
];

/** The four the filter offers, plus All — the same five the React <Select> listed. */
const STATUS_OPTIONS: SelectOption[] = [
  { value: 'all', label: 'All Status' },
  { value: 'processing', label: 'Processing' },
  { value: 'review', label: 'Ready for Review' },
  { value: 'completed', label: 'Completed' },
  { value: 'failed', label: 'Failed' },
];

/**
 * Port of frontend/src/pages/admin/OCRImportPage.tsx — `/admin/ocr`.
 *
 * Upload a PDF, watch it being read, then go and review what came out. Everything on this page
 * is answered by the Python sidecar through the Hono proxy; the one exception is the live
 * progress socket inside <app-ocr-job-progress>, which Bun serves itself.
 */
@Component({
  selector: 'app-ocr-import-page',
  imports: [
    Badge,
    Button,
    Icon,
    Select,
    ...CARD,
    ...TABLE,
    OcrJobProgress,
    OcrSkippedPagesDialog,
    OcrUploadZone,
  ],
  template: `
    <div class="container mx-auto space-y-6 py-6">
      <!-- Header -->
      <div class="flex items-center justify-between">
        <div>
          <h1 class="text-2xl font-bold">AI Question Import</h1>
          <p class="text-muted-foreground">
            Upload SAT PDFs to automatically extract questions using Gemini AI
          </p>
        </div>
        <button appButton variant="outline" [disabled]="isLoading()" (click)="fetchJobs()">
          <svg [appIcon]="RefreshCw" class="mr-2 h-4 w-4" [class.animate-spin]="isLoading()"></svg>
          Refresh
        </button>
      </div>

      <!-- Upload -->
      <div appCard>
        <div appCardHeader>
          <h2 appCardTitle>Upload PDF</h2>
          <p appCardDescription>
            Upload a SAT practice test PDF to extract questions automatically
          </p>
        </div>
        <div appCardContent class="space-y-4">
          <div
            class="flex items-center gap-3 rounded-lg bg-muted/50 px-4 py-2.5 text-sm text-muted-foreground"
          >
            <span class="font-medium text-foreground">Powered by Gemini 3 Flash</span>
            <span>|</span>
            <span>3-phase pipeline: Analyze → Extract → Validate</span>
            <span>|</span>
            <span>~7¢ per 60-page PDF</span>
          </div>

          @if (activeJob(); as job) {
            <app-ocr-job-progress
              [job]="job"
              [cancellable]="true"
              class="mb-4"
              (cancel)="cancelJob(job.id)"
              (completed)="onJobComplete()"
            />
          } @else {
            <app-ocr-upload-zone
              [isUploading]="isUploading()"
              [maxSizeMB]="100"
              (upload)="upload($event)"
            />
          }
        </div>
      </div>

      <!-- History -->
      <div appCard>
        <div appCardHeader>
          <div class="flex items-center justify-between">
            <h2 appCardTitle>Processing History</h2>
            <app-select
              class="w-36"
              [options]="statusOptions"
              placeholder="Filter status"
              [value]="statusFilter()"
              (valueChange)="setFilter($event)"
            />
          </div>
        </div>
        <div appCardContent>
          @if (jobs().length === 0) {
            <div class="py-8 text-center text-muted-foreground">
              No OCR jobs found. Upload a PDF to get started.
            </div>
          } @else {
            <table appTable>
              <thead appTableHeader>
                <tr appTableRow>
                  <th appTableHead>File</th>
                  <th appTableHead>Status</th>
                  <th appTableHead>Progress</th>
                  <th appTableHead>Questions</th>
                  <th appTableHead>Cost</th>
                  <th appTableHead>Created</th>
                  <th appTableHead>Actions</th>
                </tr>
              </thead>
              <tbody appTableBody>
                @for (job of jobs(); track job.id) {
                  <tr appTableRow>
                    <td appTableCell>
                      <div class="flex items-center gap-2">
                        <svg [appIcon]="FileText" class="h-4 w-4 text-muted-foreground"></svg>
                        <div>
                          <p class="max-w-[200px] truncate font-medium">{{ job.pdf_filename }}</p>
                          <p class="text-xs text-muted-foreground">{{ job.total_pages }} pages</p>
                        </div>
                      </div>
                    </td>
                    <td appTableCell>
                      <span appBadge [variant]="statusVariant(job.status)">
                        {{ formatStatus(job.status) }}
                      </span>
                    </td>
                    <td appTableCell>
                      <div class="text-sm">
                        {{ job.processed_pages }} / {{ job.total_pages }}
                        <span class="ml-1 text-muted-foreground">
                          ({{ round(job.progress_percent) }}%)
                        </span>
                      </div>
                    </td>
                    <td appTableCell>
                      <div class="text-sm">
                        <span class="font-medium">{{ job.extracted_questions }}</span>
                        @if (job.approved_questions > 0) {
                          <span class="ml-1 text-green-600">
                            ({{ job.approved_questions }} approved)
                          </span>
                        }
                      </div>
                    </td>
                    <td appTableCell>
                      <div class="flex items-center gap-1 text-sm">
                        <svg [appIcon]="DollarSign" class="h-3 w-3 text-muted-foreground"></svg>
                        {{ formatCost(job.actual_cost_cents || job.estimated_cost_cents) }}
                      </div>
                    </td>
                    <td appTableCell>
                      <div class="flex items-center gap-1 text-sm text-muted-foreground">
                        <svg [appIcon]="Clock" class="h-3 w-3"></svg>
                        {{ formatDate(job.created_at) }}
                      </div>
                    </td>
                    <td appTableCell>
                      <div class="flex items-center gap-2">
                        @if (job.status === 'review' || job.status === 'completed') {
                          <button
                            appButton
                            variant="outline"
                            size="sm"
                            (click)="review(job.id)"
                          >
                            <svg [appIcon]="Eye" class="mr-1 h-3 w-3"></svg>
                            Review
                          </button>
                          <button
                            appButton
                            variant="ghost"
                            size="sm"
                            title="View and re-process skipped pages"
                            (click)="openSkipped(job.id)"
                          >
                            <svg [appIcon]="FileQuestion" class="mr-1 h-3 w-3"></svg>
                            Skipped
                          </button>
                        } @else if (job.status === 'pending' || job.status === 'processing') {
                          <button
                            appButton
                            variant="outline"
                            size="sm"
                            title="Resume processing from where it left off"
                            (click)="resume(job)"
                          >
                            <svg [appIcon]="Play" class="mr-1 h-3 w-3"></svg>
                            Resume
                          </button>
                          <button
                            appButton
                            variant="outline"
                            size="sm"
                            (click)="cancelJob(job.id)"
                          >
                            Cancel
                          </button>
                        }
                      </div>
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          }
        </div>
      </div>

      <app-ocr-skipped-pages-dialog
        [(open)]="skippedOpen"
        [jobId]="skippedJobId()"
        (processComplete)="fetchJobs()"
      />
    </div>
  `,
})
export class OcrImportPage {
  private readonly ocr = inject(OcrService);
  private readonly router = inject(Router);
  private readonly toasts = inject(ToastService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly Clock = Clock;
  protected readonly DollarSign = DollarSign;
  protected readonly Eye = Eye;
  protected readonly FileQuestion = FileQuestion;
  protected readonly FileText = FileText;
  protected readonly Play = Play;
  protected readonly RefreshCw = RefreshCw;
  protected readonly formatStatus = formatStatus;
  protected readonly statusVariant = statusVariant;
  protected readonly statusOptions = STATUS_OPTIONS;
  protected readonly round = Math.round;

  protected readonly jobs = signal<OCRJob[]>([]);
  protected readonly isLoading = signal(true);
  protected readonly isUploading = signal(false);
  protected readonly activeJob = signal<OCRJob | null>(null);
  protected readonly statusFilter = signal<OCRJobStatus | 'all'>('all');
  protected readonly skippedOpen = signal(false);
  protected readonly skippedJobId = signal(0);

  /** Gemini picks its own quality per page; the selector the other providers needed is gone. */
  private readonly quality: OCRQuality = 'fast';

  private readonly uploadZone = viewChild(OcrUploadZone);

  constructor() {
    // The filter is part of the query, so changing it is a refetch — same as the React effect.
    effect(() => {
      this.statusFilter();
      this.fetchJobs();
    });
  }

  /** The select speaks plain strings; the five it offers are exactly this union. */
  protected setFilter(value: string | null): void {
    this.statusFilter.set((value ?? 'all') as OCRJobStatus | 'all');
  }

  protected fetchJobs(): void {
    const status = this.statusFilter();
    this.isLoading.set(true);
    this.ocr
      .listJobs({ page_size: 50, status: status === 'all' ? undefined : status })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (response) => {
          this.jobs.set(response.items);
          this.activeJob.set(response.items.find((j) => ACTIVE.includes(j.status)) ?? null);
          this.isLoading.set(false);
        },
        error: () => {
          this.toasts.toast({
            title: 'Error',
            description: 'Failed to load OCR jobs',
            variant: 'destructive',
          });
          this.isLoading.set(false);
        },
      });
  }

  protected upload(file: File): void {
    this.isUploading.set(true);
    this.ocr
      .uploadPdf(file, undefined, this.quality)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (job) => {
          this.toasts.toast({
            title: 'Upload started',
            description: `Processing ${file.name} (${job.total_pages} pages) with Gemini AI`,
          });
          this.activeJob.set(job);
          this.isUploading.set(false);
          this.fetchJobs();
        },
        error: (err) => {
          const message = apiErrorMessage(err, 'Upload failed');
          this.toasts.toast({
            title: 'Upload failed',
            description: message,
            variant: 'destructive',
          });
          // The drop zone keeps its own error line; a rejected file belongs next to it.
          this.uploadZone()?.showError(message);
          this.isUploading.set(false);
        },
      });
  }

  protected cancelJob(jobId: number): void {
    this.ocr
      .cancelJob(jobId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.toasts.toast({ title: 'Job cancelled' });
          this.activeJob.set(null);
          // The worker notices the flag on its next page, so the row is a second or two behind.
          const timer = setTimeout(() => this.fetchJobs(), 3000);
          this.destroyRef.onDestroy(() => clearTimeout(timer));
        },
        error: () =>
          this.toasts.toast({ title: 'Failed to cancel job', variant: 'destructive' }),
      });
  }

  protected resume(job: OCRJob): void {
    this.ocr
      .resumeJob(job.id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (result) => {
          this.toasts.toast({
            title: 'Job resumed',
            description: `Continuing from page ${result.processed_pages + 1} of ${result.total_pages}`,
          });
          this.activeJob.set(job);
          this.fetchJobs();
        },
        error: (err) =>
          this.toasts.toast({
            title: 'Failed to resume job',
            description: apiErrorMessage(err, 'Failed to resume job'),
            variant: 'destructive',
          }),
      });
  }

  protected onJobComplete(): void {
    this.activeJob.set(null);
    this.fetchJobs();
  }

  protected review(jobId: number): void {
    void this.router.navigate(['/admin/ocr', jobId, 'review']);
  }

  protected openSkipped(jobId: number): void {
    this.skippedJobId.set(jobId);
    this.skippedOpen.set(true);
  }

  protected formatDate(dateStr: string | null): string {
    return dateStr ? new Date(dateStr).toLocaleString() : '-';
  }

  protected formatCost(cents: number): string {
    return `$${(cents / 100).toFixed(2)}`;
  }
}

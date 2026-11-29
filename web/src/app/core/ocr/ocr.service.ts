import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { ApiClient, type QueryParams } from '../api/api-client';
import { AuthStore } from '../auth/auth.store';
import type {
  ExtractedPassage,
  ExtractedPassageListResponse,
  ExtractedQuestion,
  ExtractedQuestionListResponse,
  FailedPagesResponse,
  ImportResult,
  ImportWithTestRequest,
  ImportWithTestResponse,
  JobProgressEvent,
  OCRJob,
  OCRJobListResponse,
  OCRJobStatus,
  OCRQuality,
  PassageUpdateData,
  ProcessSkippedResponse,
  QuestionImageUploadResponse,
  QuestionReviewStatus,
  QuestionUpdateData,
  ReextractPageResponse,
  ResumeJobResponse,
  RetryFailedRequest,
  RetryFailedResponse,
  SkippedPagesResponse,
  TestConfig,
  TestConfigResponse,
} from './ocr.types';

/**
 * Port of frontend/src/services/ocr.ts — the same paths, bodies and query strings.
 *
 * Every one of these calls is answered by Python. `/ocr/*` is the one part of the API the Bun
 * server does not implement: it forwards the whole prefix to the OCR sidecar, which still owns
 * PyMuPDF, Tesseract and the vision models. The single exception is the progress socket, which
 * Bun answers itself because it only ever reads one row of `ocr_jobs`, and both servers are
 * pointed at the same database. From here that distinction is invisible, which is the point.
 */
@Injectable({ providedIn: 'root' })
export class OcrService {
  private readonly api = inject(ApiClient);
  private readonly auth = inject(AuthStore);

  // ----- jobs ---------------------------------------------------------------------------------

  /**
   * Hand a PDF to the pipeline. `provider` is always openrouter — the other providers are still
   * wired up server-side but nothing has selected them since the vision models landed.
   */
  uploadPdf(file: File, targetModuleId?: number, quality: OCRQuality = 'fast'): Observable<OCRJob> {
    const form = new FormData();
    form.append('file', file);
    if (targetModuleId) form.append('target_module_id', String(targetModuleId));
    form.append('provider', 'openrouter');
    form.append('quality', quality);
    // No Content-Type: the browser has to set it, because only the browser knows the boundary.
    return this.api.post<OCRJob>('/ocr/upload', form);
  }

  listJobs(params?: {
    page?: number;
    page_size?: number;
    status?: OCRJobStatus;
  }): Observable<OCRJobListResponse> {
    return this.api.get<OCRJobListResponse>('/ocr/jobs', params as QueryParams);
  }

  getJob(jobId: number): Observable<OCRJob> {
    return this.api.get<OCRJob>(`/ocr/jobs/${jobId}`);
  }

  cancelJob(jobId: number): Observable<{ message: string; job_id: number }> {
    return this.api.post<{ message: string; job_id: number }>(`/ocr/jobs/${jobId}/cancel`);
  }

  /** Pick a job back up where it stopped — after a restart, say. Processed pages are skipped. */
  resumeJob(jobId: number): Observable<ResumeJobResponse> {
    return this.api.post<ResumeJobResponse>(`/ocr/jobs/${jobId}/resume`);
  }

  getPageMap(jobId: number): Observable<Record<string, unknown>> {
    return this.api.get<Record<string, unknown>>(`/ocr/jobs/${jobId}/page-map`);
  }

  // ----- questions ----------------------------------------------------------------------------

  listQuestions(
    jobId: number,
    params?: {
      page?: number;
      page_size?: number;
      status?: QuestionReviewStatus;
      needs_answer?: boolean;
      needs_image?: boolean;
    },
  ): Observable<ExtractedQuestionListResponse> {
    return this.api.get<ExtractedQuestionListResponse>(
      `/ocr/jobs/${jobId}/questions`,
      params as QueryParams,
    );
  }

  getQuestion(questionId: number): Observable<ExtractedQuestion> {
    return this.api.get<ExtractedQuestion>(`/ocr/questions/${questionId}`);
  }

  updateQuestion(questionId: number, data: QuestionUpdateData): Observable<ExtractedQuestion> {
    return this.api.put<ExtractedQuestion>(`/ocr/questions/${questionId}`, data);
  }

  bulkReview(
    questionIds: number[],
    action: 'approve' | 'reject',
  ): Observable<{ updated: number; new_status: QuestionReviewStatus }> {
    return this.api.post<{ updated: number; new_status: QuestionReviewStatus }>(
      '/ocr/questions/bulk-review',
      { question_ids: questionIds, action },
    );
  }

  bulkApproveByConfidence(jobId: number, minConfidence = 0.9): Observable<{ approved: number }> {
    return this.api.post<{ approved: number }>(`/ocr/jobs/${jobId}/bulk-approve`, undefined, {
      min_confidence: minConfidence,
    });
  }

  regenerateAnswer(questionId: number): Observable<{ status: string; question_id: number }> {
    return this.api.post<{ status: string; question_id: number }>(
      `/ocr/questions/${questionId}/regenerate-answer`,
    );
  }

  /** Read the question off its PDF page again, then answer it again. */
  regenerateFromPdf(questionId: number): Observable<{ status: string; question_id: number }> {
    return this.api.post<{ status: string; question_id: number }>(
      `/ocr/questions/${questionId}/regenerate-from-pdf`,
    );
  }

  // ----- import -------------------------------------------------------------------------------

  importQuestions(
    jobId: number,
    targetModuleId: number,
    questionIds?: number[],
  ): Observable<ImportResult> {
    return this.api.post<ImportResult>(`/ocr/jobs/${jobId}/import`, {
      target_module_id: targetModuleId,
      question_ids: questionIds,
    });
  }

  /** Save the test layout without importing, so the wizard can be left and come back to. */
  configureTest(jobId: number, config: TestConfig): Observable<TestConfigResponse> {
    return this.api.post<TestConfigResponse>(`/ocr/jobs/${jobId}/configure-test`, config);
  }

  importWithTest(
    jobId: number,
    request: ImportWithTestRequest,
  ): Observable<ImportWithTestResponse> {
    return this.api.post<ImportWithTestResponse>(`/ocr/jobs/${jobId}/import-with-test`, request);
  }

  // ----- images -------------------------------------------------------------------------------

  /**
   * The path of a rendered PDF page. It is not a public URL — the endpoint checks the bearer
   * token — so it is fetched through the API client rather than dropped into an `<img src>`.
   */
  pageImagePath(jobId: number, pageNumber: number): string {
    return `/ocr/jobs/${jobId}/page-image/${pageNumber}`;
  }

  uploadQuestionImage(
    questionId: number,
    imageBlob: Blob,
    filename = `crop_${Date.now()}.jpg`,
  ): Observable<QuestionImageUploadResponse> {
    const form = new FormData();
    form.append('file', imageBlob, filename);
    return this.api.post<QuestionImageUploadResponse>(
      `/ocr/questions/${questionId}/upload-image`,
      form,
    );
  }

  // ----- passages -----------------------------------------------------------------------------

  listPassages(
    jobId: number,
    params?: { page?: number; page_size?: number; status?: QuestionReviewStatus },
  ): Observable<ExtractedPassageListResponse> {
    return this.api.get<ExtractedPassageListResponse>(
      `/ocr/jobs/${jobId}/passages`,
      params as QueryParams,
    );
  }

  getPassage(passageId: number): Observable<ExtractedPassage> {
    return this.api.get<ExtractedPassage>(`/ocr/passages/${passageId}`);
  }

  updatePassage(passageId: number, data: PassageUpdateData): Observable<ExtractedPassage> {
    return this.api.put<ExtractedPassage>(`/ocr/passages/${passageId}`, data);
  }

  // ----- pages that went wrong ----------------------------------------------------------------

  listFailedPages(jobId: number): Observable<FailedPagesResponse> {
    return this.api.get<FailedPagesResponse>(`/ocr/jobs/${jobId}/failed-pages`);
  }

  retryFailedPages(jobId: number, request?: RetryFailedRequest): Observable<RetryFailedResponse> {
    return this.api.post<RetryFailedResponse>(`/ocr/jobs/${jobId}/retry-failed`, request ?? {});
  }

  /** Read one page again with the slower, better model. */
  reextractPage(
    jobId: number,
    pageNumber: number,
    useQualityProvider = true,
  ): Observable<ReextractPageResponse> {
    return this.api.post<ReextractPageResponse>(`/ocr/jobs/${jobId}/reextract-page`, {
      page_number: pageNumber,
      use_quality_provider: useQualityProvider,
    });
  }

  listSkippedPages(jobId: number): Observable<SkippedPagesResponse> {
    return this.api.get<SkippedPagesResponse>(`/ocr/jobs/${jobId}/skipped-pages`);
  }

  /** Run the structuring step over pages the page classifier passed over. */
  processSkippedPages(jobId: number, pageNumbers?: number[]): Observable<ProcessSkippedResponse> {
    return this.api.post<ProcessSkippedResponse>(`/ocr/jobs/${jobId}/process-skipped`, {
      page_numbers: pageNumbers,
    });
  }

  // ----- live progress ------------------------------------------------------------------------

  /**
   * Frames from `/ocr/jobs/{id}/ws` while the job runs.
   *
   * An Observable rather than the React version's callback pair: unsubscribing closes the
   * socket, so a component that uses `takeUntilDestroyed` or the `async` pipe cannot leave one
   * open. The token travels in the query string because a browser's WebSocket constructor
   * cannot set an Authorization header — the server checks it before completing the handshake,
   * and a refusal arrives as a failed handshake, not as a socket that opens and shuts.
   */
  jobProgress(jobId: number): Observable<JobProgressEvent> {
    return new Observable<JobProgressEvent>((subscriber) => {
      const socket = new WebSocket(this.progressSocketUrl(jobId));

      socket.onmessage = (event) => {
        try {
          subscriber.next(JSON.parse(String(event.data)) as JobProgressEvent);
        } catch {
          // A frame we cannot read is not worth tearing the stream down for.
        }
      };
      // A refused handshake surfaces as an error event with no detail — the browser will not say
      // which status it was, for the same origin-privacy reason it will not say it for an image.
      socket.onerror = () => subscriber.error(new Error('OCR progress socket failed'));
      socket.onclose = () => subscriber.complete();

      return () => {
        if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) {
          socket.close();
        }
      };
    });
  }

  /** `/api/v1` against the current page, with http swapped for ws, plus the access token. */
  private progressSocketUrl(jobId: number): string {
    const url = new URL(`${this.api.baseUrl}/ocr/jobs/${jobId}/ws`, window.location.href);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    const token = this.auth.token();
    if (token) url.searchParams.set('token', token);
    return url.toString();
  }
}

// ----- display helpers ------------------------------------------------------------------------
// Pure functions rather than methods: templates call them, and nothing about them needs the
// injector. Same strings as the React app so the two screens read identically during cutover.

const DOMAIN_LABELS: Record<string, string> = {
  algebra: 'Algebra',
  advanced_math: 'Advanced Math',
  geometry_trigonometry: 'Geometry & Trigonometry',
  problem_solving_data_analysis: 'Problem Solving & Data Analysis',
  craft_and_structure: 'Craft & Structure',
  information_and_ideas: 'Information & Ideas',
  expression_of_ideas: 'Expression of Ideas',
  standard_english_conventions: 'Standard English Conventions',
};

export function formatDomain(domain: string | null): string {
  if (!domain) return 'Unknown';
  return DOMAIN_LABELS[domain] ?? domain;
}

const STATUS_LABELS: Record<OCRJobStatus, string> = {
  pending: 'Pending',
  uploading: 'Uploading',
  processing: 'Processing OCR',
  analyzing: 'Analyzing Pages',
  extracting: 'Extracting Questions',
  validating: 'Validating',
  structuring: 'Structuring',
  review: 'Ready for Review',
  importing: 'Importing',
  completed: 'Completed',
  failed: 'Failed',
  cancelled: 'Cancelled',
};

export function formatStatus(status: OCRJobStatus): string {
  return STATUS_LABELS[status] ?? status;
}

export type BadgeVariant = 'default' | 'secondary' | 'destructive' | 'outline';

export function statusVariant(status: OCRJobStatus): BadgeVariant {
  switch (status) {
    case 'completed':
      return 'default';
    case 'review':
      return 'secondary';
    case 'failed':
    case 'cancelled':
      return 'destructive';
    default:
      return 'outline';
  }
}

/** Cents per page at OpenRouter's prices — the number shown before a run starts. */
export function estimateCostCents(totalPages: number, quality: OCRQuality = 'fast'): number {
  const perPage: Record<OCRQuality, number> = { fast: 0.1, quality: 0.25 };
  return Math.round(totalPages * perPage[quality]);
}

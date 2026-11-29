import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable, tap } from 'rxjs';
import { ApiClient } from '../api/api-client';
import type {
  AttemptListResponse,
  AttemptReview,
  PracticeWrongResponse,
  ShareLink,
  SubmitModuleRequest,
  SubmitModuleResponse,
  TestAttempt,
  TestAttemptDetail,
  TestConfig,
  TestModuleWithQuestions,
} from './exam.types';

/** Port of frontend/src/services/exam.ts — one method per /attempts endpoint. */
@Injectable({ providedIn: 'root' })
export class ExamService {
  private readonly api = inject(ApiClient);
  private readonly http = inject(HttpClient);

  /**
   * POST /attempts. A default run still goes through the query-parameter form, which is
   * what the API has always accepted; anything else sends the config in the body.
   */
  startAttempt(testId: number, config?: TestConfig): Observable<TestAttempt> {
    if (config && (config.scope !== 'full' || config.time_multiplier !== 1)) {
      return this.api.post<TestAttempt>('/attempts', {
        test_id: testId,
        config: {
          time_multiplier: config.time_multiplier ?? 1,
          scope: config.scope ?? 'full',
          selected_module_id: config.selected_module_id ?? null,
        },
      });
    }
    return this.api.post<TestAttempt>('/attempts', undefined, { test_id: testId });
  }

  getAttempts(pageSize = 20): Observable<AttemptListResponse> {
    return this.api.get<AttemptListResponse>('/attempts', { page_size: pageSize });
  }

  getAttemptResult(attemptId: number): Observable<TestAttemptDetail> {
    return this.api.get<TestAttemptDetail>(`/attempts/${attemptId}`);
  }

  /** Every question of a finished attempt, with the answer the student gave. */
  getAttemptReview(attemptId: number): Observable<AttemptReview> {
    return this.api.get<AttemptReview>(`/attempts/${attemptId}/review`);
  }

  getCurrentModule(attemptId: number): Observable<TestModuleWithQuestions> {
    return this.api.get<TestModuleWithQuestions>(`/attempts/${attemptId}/current-module`);
  }

  submitModule(attemptId: number, data: SubmitModuleRequest): Observable<SubmitModuleResponse> {
    return this.api.post<SubmitModuleResponse>(`/attempts/${attemptId}/submit-module`, data);
  }

  getPracticeWrongQuestions(attemptId: number): Observable<PracticeWrongResponse> {
    return this.api.post<PracticeWrongResponse>(`/attempts/${attemptId}/practice-wrong`);
  }

  /** Switch the parent's link off. The link already sent stops working immediately. */
  revokeShare(attemptId: number): Observable<ShareLink> {
    return this.api.post<ShareLink>(`/attempts/${attemptId}/share/revoke`);
  }

  /** Switch it back on. The server mints a *new* token, so the old SMS stays dead. */
  enableShare(attemptId: number): Observable<ShareLink> {
    return this.api.post<ShareLink>(`/attempts/${attemptId}/share/enable`);
  }

  deleteAttempt(attemptId: number): Observable<{ message: string }> {
    return this.api.delete<{ message: string }>(`/attempts/${attemptId}`);
  }

  emailReport(attemptId: number, email: string): Observable<{ message: string }> {
    return this.api.post<{ message: string }>(`/attempts/${attemptId}/report/email`, { email });
  }

  /** GET /attempts/{id}/report, then hand the PDF to the browser's downloader. */
  downloadReport(attemptId: number): Observable<Blob> {
    return this.http
      .get(this.api.url(`/attempts/${attemptId}/report`), {
        responseType: 'blob',
        withCredentials: true,
      })
      .pipe(tap((blob) => saveAs(blob, `sat-report-attempt-${attemptId}.pdf`)));
  }
}

function saveAs(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(new Blob([blob], { type: 'application/pdf' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

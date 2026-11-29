import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { ApiClient } from '../api/api-client';
import type { Question } from '../exam/exam.types';

/** One row of the question bank list. */
export interface QuestionBankItem {
  id: number;
  question_number: number;
  question_text: string;
  question_type: string;
  domain: string | null;
  difficulty: string | null;
  times_answered: number;
  times_correct: number;
  accuracy: number | null;
  module_id: number;
  module_section: string;
  test_id: number;
  test_title: string;
  is_official: boolean;
  /** Where a text search found the row; null without a search and for a `#123` lookup. */
  matched_in: 'text' | 'option' | 'explanation' | 'passage' | null;
  /** Each option's id and plain text, cut at 120 characters. */
  options: { id: string; text: string }[] | null;
  correct_answer: string[] | null;
}

export interface QuestionBankResponse {
  items: QuestionBankItem[];
  total: number;
  page: number;
  page_size: number;
  total_pages: number;
}

export interface HardestQuestion {
  id: number;
  text: string;
  domain: string | null;
  accuracy: number | null;
}

export interface QuestionStats {
  total: number;
  by_domain: Record<string, number>;
  by_difficulty: Record<string, number>;
  hardest_questions: HardestQuestion[];
}

/** The whole question, as `/questions/export` returns it for the printable PDF. */
export interface QuestionExportItem {
  id: number;
  question_number: number;
  question_text: string;
  question_type: string;
  options: Array<{
    id: string;
    text: string;
    image_url?: string | null;
    image_width?: string | null;
  }> | null;
  correct_answer: string[] | null;
  explanation: string | null;
  domain: string | null;
  difficulty: string | null;
  module_section: string;
  test_title: string;
  passage_text: string | null;
}

export interface QuestionListParams {
  page?: number;
  page_size?: number;
  search?: string;
  section?: string;
  domain?: string;
  difficulty?: string;
  source?: string;
  course_import_only?: boolean;
}

export interface QuestionExportParams {
  section?: string;
  domain?: string;
  difficulty?: string;
  search?: string;
  limit?: number;
}

/** One question in the `/questions/bulk` payload, as ImportQuestionsPage builds it. */
export interface BulkQuestionCreate {
  question_text: string;
  question_type: string;
  options: Array<Record<string, unknown>>;
  correct_answer: string[];
  explanation?: string;
  domain?: string | null;
  difficulty?: string | null;
  question_image_url?: string;
}

export interface BulkImportPayload {
  module_id: number;
  questions: BulkQuestionCreate[];
}

export interface BulkImportResponse {
  imported: number;
  errors: string[];
}

/**
 * One row that carries a question: the question itself, or one of its copies. A copy is a
 * separate row holding the same question (an import duplicated it); a mock, homework pool or
 * book unit that merely references a row already follows every edit to it.
 */
export interface QuestionPlace {
  id: number;
  question_number: number;
  test_id: number | null;
  test_title: string | null;
  module_id: number;
  section: string | null;
  module: string | null;
  is_official: boolean;
  /** Each correct option's text (or the grid-in answers), so a stale key is visible. */
  correct_answer_text: string;
  /** Whether this row's key names the same options as the question's, compared by content. */
  same_answer: boolean;
  usage: {
    homework_pools: number;
    book_units: number;
    answered: number;
    in_progress: number;
  };
}

export interface QuestionCopies {
  /** False for an image-only question or a short stem with no passage; `reason` says which. */
  fingerprintable: boolean;
  reason: string | null;
  primary: QuestionPlace;
  copies: QuestionPlace[];
}

export interface QuestionApplyEditBody {
  expected_version?: string;
  /** The PATCH body of /tests/questions/:id — only the fields the admin changed. */
  changes: Record<string, unknown>;
  /** Rewrites the question's passage (and its copies' passages) in place, or gives it one. */
  passage?: { title?: string | null; content: string; source?: string | null; author?: string | null } | null;
  copy_ids: number[];
}

export interface QuestionApplyEditResult {
  question: Question;
  applied: QuestionPlace[];
  skipped: { id: number; test_title: string | null; reason: string }[];
}

/** Why the Question Bank holds a question back from pupils (api/src/modules/questions/serving.ts). */
export type QuestionServingProblem = 'stem' | 'options' | 'answer_key' | 'explanation' | 'missing_picture';

export interface QuestionHeldBackItem {
  id: number;
  problems: QuestionServingProblem[];
  text: string;
  section: string;
  domain: string | null;
  question_type: string;
  test_id: number | null;
  test_title: string | null;
}

export interface QuestionHeldBackReport {
  checked: number;
  held_back: number;
  by_problem: Record<QuestionServingProblem, number>;
  /** The first 500, newest first; `held_back` counts them all. */
  items: QuestionHeldBackItem[];
}

/**
 * Port of the inline `questionService` in frontend/src/pages/admin/QuestionBankPage.tsx.
 *
 * React built the query string by hand and dropped `undefined` and `''` before serialising;
 * ApiClient already drops `undefined` and `null`, so callers pass `undefined` for a filter
 * that is off and an empty string never reaches the wire.
 */
@Injectable({ providedIn: 'root' })
export class QuestionService {
  private readonly api = inject(ApiClient);

  list(params: QuestionListParams): Observable<QuestionBankResponse> {
    return this.api.get<QuestionBankResponse>('/questions', { ...params });
  }

  getStats(): Observable<QuestionStats> {
    return this.api.get<QuestionStats>('/questions/stats');
  }

  /** The questions pupils never get in the Question Bank, and why. Scans the whole bank. */
  getHeldBack(): Observable<QuestionHeldBackReport> {
    return this.api.get<QuestionHeldBackReport>('/questions/held-back');
  }

  exportQuestions(params: QuestionExportParams): Observable<QuestionExportItem[]> {
    return this.api.get<QuestionExportItem[]>('/questions/export', { ...params });
  }

  /** Used by the AI import screen to push a whole reviewed batch into one module. */
  bulkImport(payload: BulkImportPayload): Observable<BulkImportResponse> {
    return this.api.post<BulkImportResponse>('/questions/bulk', payload);
  }

  /** The question's own place and every other row that holds the same question. */
  copies(id: number): Observable<QuestionCopies> {
    return this.api.get<QuestionCopies>(`/questions/${id}/copies`);
  }

  /** Edits the question and carries the edit to the copies named in `copy_ids`, in one go. */
  applyEdit(id: number, body: QuestionApplyEditBody): Observable<QuestionApplyEditResult> {
    return this.api.post<QuestionApplyEditResult>(`/questions/${id}/apply-edit`, body);
  }
}

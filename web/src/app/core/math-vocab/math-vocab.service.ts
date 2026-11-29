import { Injectable, inject } from '@angular/core';
import { Observable, map } from 'rxjs';
import { ApiClient } from '../api/api-client';

/** Ports frontend/src/types/mathVocab.ts and services/mathVocab.ts. */

export interface MathVocabWord {
  id: number;
  word: string;
  definition: string;
  example_sentence?: string | null;
  part_of_speech?: string | null;
}

export interface MathVocabUnit {
  id: number;
  title: string;
  order_index: number;
  word_count: number;
  best_score: number | null;
  is_unlocked: boolean;
}

export interface MathVocabUnitWithWords extends MathVocabUnit {
  words: MathVocabWord[];
}

export interface MathVocabQuizQuestion {
  word_id: number;
  word: string;
  options: string[];
}

export interface MathVocabQuizStart {
  attempt_id: number;
  questions: MathVocabQuizQuestion[];
}

export interface MathVocabSubmitResult {
  attempt_id: number;
  score_correct: number;
  score_total: number;
  percentage: number;
  passed: boolean;
}

export interface MathVocabWrongAnswer {
  word_id: number;
  word: string;
  your_answer: string | null;
  correct_answer: string;
  example_sentence?: string | null;
}

export interface MathVocabReview {
  attempt_id: number;
  score_correct: number;
  score_total: number;
  percentage: number;
  wrong_answers: MathVocabWrongAnswer[];
}

export interface AdminMathVocabUnit {
  id: number;
  title: string;
  order_index: number;
  word_count: number;
  words: MathVocabWord[];
}

export interface WordImportItem {
  word: string;
  definition: string;
  example_sentence?: string;
  part_of_speech?: string;
}

@Injectable({ providedIn: 'root' })
export class MathVocabService {
  private readonly api = inject(ApiClient);

  listUnits(): Observable<MathVocabUnit[]> {
    return this.api.get<MathVocabUnit[]>('/math-vocab/units');
  }

  getUnit(unitId: number): Observable<MathVocabUnitWithWords> {
    return this.api.get<MathVocabUnitWithWords>(`/math-vocab/units/${unitId}`);
  }

  startQuiz(unitId: number): Observable<MathVocabQuizStart> {
    return this.api.post<MathVocabQuizStart>(`/math-vocab/units/${unitId}/quiz`);
  }

  submitQuiz(
    unitId: number,
    attemptId: number,
    answers: Record<number, string>,
  ): Observable<MathVocabSubmitResult> {
    return this.api.post<MathVocabSubmitResult>(
      `/math-vocab/units/${unitId}/quiz/${attemptId}/submit`,
      { answers },
    );
  }

  getReview(unitId: number, attemptId: number): Observable<MathVocabReview> {
    return this.api.get<MathVocabReview>(`/math-vocab/units/${unitId}/quiz/${attemptId}/review`);
  }

  // ---- Admin ----

  adminListUnits(): Observable<AdminMathVocabUnit[]> {
    return this.api.get<AdminMathVocabUnit[]>('/math-vocab/admin/units');
  }

  createUnit(title: string): Observable<{ id: number; title: string; order_index: number }> {
    return this.api.post<{ id: number; title: string; order_index: number }>(
      '/math-vocab/admin/units',
      { title },
    );
  }

  updateUnit(id: number, data: { title?: string; order_index?: number }): Observable<void> {
    return this.api.patch<unknown>(`/math-vocab/admin/units/${id}`, data).pipe(map(() => undefined));
  }

  deleteUnit(id: number): Observable<void> {
    return this.api.delete<unknown>(`/math-vocab/admin/units/${id}`).pipe(map(() => undefined));
  }

  importWords(unitId: number, words: WordImportItem[]): Observable<{ count: number }> {
    return this.api.post<{ count: number }>(`/math-vocab/admin/units/${unitId}/words`, words);
  }
}

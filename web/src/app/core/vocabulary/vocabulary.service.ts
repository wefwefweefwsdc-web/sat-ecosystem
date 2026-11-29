import { Injectable, inject } from '@angular/core';
import { Observable, map } from 'rxjs';
import { ApiClient } from '../api/api-client';

/** Ports frontend/src/types/vocabulary.ts and services/vocabulary.ts. */

export interface VocabularyWord {
  id: number;
  set_id: number;
  word: string;
  definition: string;
  example_sentence: string | null;
  part_of_speech: string | null;
  order_index: number;
}

export interface VocabularySet {
  id: number;
  book_id: number;
  title: string;
  order_index: number;
  word_count: number;
  created_at: string;
}

export interface VocabularySetWithWords extends VocabularySet {
  words: VocabularyWord[];
}

export interface VocabularyBook {
  id: number;
  title: string;
  description: string | null;
  cover_color: string;
  order_index: number;
  is_published: boolean;
  set_count: number;
  created_at: string;
}

export interface VocabularyBookWithSets extends VocabularyBook {
  sets: VocabularySet[];
}

export interface WordImport {
  word: string;
  definition: string;
  example_sentence?: string;
  part_of_speech?: string;
}

export interface SetImport {
  title: string;
  words: WordImport[];
}

export interface BookImport {
  title: string;
  description?: string;
  cover_color?: string;
  sets: SetImport[];
}

/** One finished Learn-mode round; `passed` is 70% or more, which counts towards the weekly rating. */
export interface VocabQuizResult {
  id: number;
  set_id: number;
  score_correct: number;
  score_total: number;
  passed: boolean;
  completed_at: string;
}

@Injectable({ providedIn: 'root' })
export class VocabularyService {
  private readonly api = inject(ApiClient);

  getBooks(): Observable<VocabularyBook[]> {
    return this.api.get<VocabularyBook[]>('/vocabulary/books');
  }

  getBook(bookId: number): Observable<VocabularyBookWithSets> {
    return this.api.get<VocabularyBookWithSets>(`/vocabulary/books/${bookId}`);
  }

  getSet(setId: number): Observable<VocabularySetWithWords> {
    return this.api.get<VocabularySetWithWords>(`/vocabulary/sets/${setId}`);
  }

  updateProgress(setId: number, wordsMastered: Record<string, boolean>): Observable<void> {
    return this.api
      .post<unknown>(`/vocabulary/sets/${setId}/progress`, { words_mastered: wordsMastered })
      .pipe(map(() => undefined));
  }

  submitQuizResult(
    setId: number,
    body: { score_correct: number; score_total: number },
  ): Observable<VocabQuizResult> {
    return this.api.post<VocabQuizResult>(`/vocabulary/sets/${setId}/quiz-result`, body);
  }

  importBook(bookData: BookImport): Observable<{ book_id: number; sets: number }> {
    return this.api.post<{ book_id: number; sets: number }>('/vocabulary/import', bookData);
  }

  deleteBook(bookId: number): Observable<void> {
    return this.api.delete<unknown>(`/vocabulary/books/${bookId}`).pipe(map(() => undefined));
  }
}

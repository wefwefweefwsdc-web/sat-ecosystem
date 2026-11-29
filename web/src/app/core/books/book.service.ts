import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { ApiClient } from '../api/api-client';

/** Port of frontend/src/services/books.ts — types and paths copied verbatim. */

export interface BookLessonOut {
  id: number;
  unit_id: number;
  title: string;
  difficulty: 'easy' | 'medium' | 'hard';
  video_url: string | null;
  text_content: string | null;
  task_json: string | null;
  order_index: number;
  is_published: boolean;
  is_completed: boolean;
  is_locked: boolean;
}

export interface BookUnitOut {
  id: number;
  topic_id: number;
  title: string;
  description: string | null;
  order_index: number;
  lessons: BookLessonOut[];
  pool_count: number;
  completed_lessons: number;
  total_lessons: number;
}

export interface BookChapterOut {
  id: number;
  course_id: number;
  title: string;
  description: string | null;
  order_index: number;
  units: BookUnitOut[];
}

export interface BookOut {
  id: number;
  title: string;
  description: string | null;
  cover_color: string;
  cover_image_url: string | null;
  order_index: number;
  is_published: boolean;
  coming_soon: boolean;
  chapters: BookChapterOut[];
  total_units: number;
  completed_units: number;
}

export interface BookSummary {
  id: number;
  title: string;
  description: string | null;
  cover_color: string;
  cover_image_url: string | null;
  order_index: number;
  is_published: boolean;
  coming_soon: boolean;
  chapter_count: number;
}

@Injectable({ providedIn: 'root' })
export class BookService {
  private readonly api = inject(ApiClient);

  listBooks(): Observable<BookSummary[]> {
    return this.api.get<BookSummary[]>('/books');
  }

  getBook(bookId: number): Observable<BookOut> {
    return this.api.get<BookOut>(`/books/${bookId}`);
  }

  completeLesson(
    bookId: number,
    chapterId: number,
    unitId: number,
    lessonId: number,
  ): Observable<unknown> {
    return this.api.post(
      `/books/${bookId}/chapters/${chapterId}/units/${unitId}/lessons/${lessonId}/complete`,
    );
  }

  // ---- Admin CRUD ----

  createChapter(
    bookId: number,
    data: { title: string; description?: string; order_index?: number },
  ): Observable<BookChapterOut> {
    return this.api.post<BookChapterOut>(`/books/${bookId}/chapters`, data);
  }

  updateChapter(
    bookId: number,
    chapterId: number,
    data: { title?: string; description?: string; order_index?: number },
  ): Observable<BookChapterOut> {
    return this.api.patch<BookChapterOut>(`/books/${bookId}/chapters/${chapterId}`, data);
  }

  deleteChapter(bookId: number, chapterId: number): Observable<unknown> {
    return this.api.delete(`/books/${bookId}/chapters/${chapterId}`);
  }

  createUnit(
    bookId: number,
    chapterId: number,
    data: { title: string; description?: string; order_index?: number },
  ): Observable<BookUnitOut> {
    return this.api.post<BookUnitOut>(`/books/${bookId}/chapters/${chapterId}/units`, data);
  }

  updateUnit(
    bookId: number,
    chapterId: number,
    unitId: number,
    data: { title?: string; description?: string; order_index?: number },
  ): Observable<BookUnitOut> {
    return this.api.patch<BookUnitOut>(
      `/books/${bookId}/chapters/${chapterId}/units/${unitId}`,
      data,
    );
  }

  deleteUnit(bookId: number, chapterId: number, unitId: number): Observable<unknown> {
    return this.api.delete(`/books/${bookId}/chapters/${chapterId}/units/${unitId}`);
  }

  createLesson(
    bookId: number,
    chapterId: number,
    unitId: number,
    data: {
      title: string;
      difficulty: string;
      video_url?: string;
      text_content?: string;
      task_json?: string | null;
      order_index?: number;
      is_published?: boolean;
    },
  ): Observable<BookLessonOut> {
    return this.api.post<BookLessonOut>(
      `/books/${bookId}/chapters/${chapterId}/units/${unitId}/lessons`,
      data,
    );
  }

  updateLesson(
    bookId: number,
    chapterId: number,
    unitId: number,
    lessonId: number,
    data: {
      title?: string;
      difficulty?: string;
      video_url?: string | null;
      text_content?: string | null;
      task_json?: string | null;
      order_index?: number;
      is_published?: boolean;
    },
  ): Observable<BookLessonOut> {
    return this.api.patch<BookLessonOut>(
      `/books/${bookId}/chapters/${chapterId}/units/${unitId}/lessons/${lessonId}`,
      data,
    );
  }

  deleteLesson(
    bookId: number,
    chapterId: number,
    unitId: number,
    lessonId: number,
  ): Observable<unknown> {
    return this.api.delete(
      `/books/${bookId}/chapters/${chapterId}/units/${unitId}/lessons/${lessonId}`,
    );
  }
}

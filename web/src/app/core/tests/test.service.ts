import { Injectable, inject } from '@angular/core';
import { Observable, map } from 'rxjs';
import { ApiClient } from '../api/api-client';
import type { Passage, Question, Test, TestModule } from '../exam/exam.types';

/** Every list endpoint on this API answers with the same envelope. */
export interface PagedResponse<T> {
  items: T[];
  total: number;
  page: number;
  page_size: number;
  total_pages: number;
}

export type TestListResponse = PagedResponse<Test>;

/** A mock folder: a course flagged `is_mock_course`, holding the mock tests filed in it. */
export interface MockFolder {
  id: number;
  title: string;
  test_count: number;
}

/**
 * GET /tests/mock-course. Each item's `mock_course_id` is the folder it is shown in; `folders`
 * names them, the main (oldest) one first.
 */
export interface MockCourseResponse extends TestListResponse {
  folders: MockFolder[];
}
export type PassageListResponse = PagedResponse<Passage>;

/** One row of GET /tests/results/list — the admin results dashboard. */
export interface TestResultRow {
  user_id: number;
  full_name: string;
  email: string;
  phone: string;
  user_created_at: string | null;
  test_title: string;
  rw_score: number | null;
  math_score: number | null;
  total_score: number | null;
  completed_at: string | null;
  is_mock: boolean;
}

export interface CreatePassageData {
  title?: string;
  content: string;
  source?: string;
  author?: string;
  genre?: string;
  topic_tags?: string[];
}

/** Port of frontend/src/services/test.ts — /tests and /passages. */
@Injectable({ providedIn: 'root' })
export class TestService {
  private readonly api = inject(ApiClient);

  /** Students see published tests only. */
  getAllTests(): Observable<Test[]> {
    return this.api.get<TestListResponse>('/tests').pipe(map((res) => res.items));
  }

  /** Every mock folder's tests, or one folder's when `courseId` is given. */
  getMockCourseTests(courseId?: number): Observable<Test[]> {
    return this.getMockCourse(courseId).pipe(map((res) => res.items));
  }

  getMockCourse(courseId?: number): Observable<MockCourseResponse> {
    return this.api.get<MockCourseResponse>(
      '/tests/mock-course',
      courseId === undefined ? undefined : { course_id: courseId },
    );
  }

  /** Admins see drafts too. */
  getAllTestsAdmin(page = 1, pageSize = 50): Observable<TestListResponse> {
    return this.api.get<TestListResponse>('/tests/admin/all', { page, page_size: pageSize });
  }

  getTest(id: number): Observable<Test> {
    return this.api.get<Test>(`/tests/${id}`);
  }

  getTestAdmin(id: number): Observable<Test> {
    return this.api.get<Test>(`/tests/admin/${id}`);
  }

  createTest(data: Partial<Test>): Observable<Test> {
    return this.api.post<Test>('/tests', data);
  }

  updateTest(id: number, data: Partial<Test>): Observable<Test> {
    return this.api.patch<Test>(`/tests/${id}`, data);
  }

  deleteTest(id: number): Observable<void> {
    return this.api.delete<void>(`/tests/${id}`);
  }

  createModule(testId: number, data: Partial<TestModule>): Observable<TestModule> {
    return this.api.post<TestModule>(`/tests/${testId}/modules`, data);
  }

  updateModule(moduleId: number, data: Partial<TestModule>): Observable<TestModule> {
    return this.api.patch<TestModule>(`/tests/modules/${moduleId}`, data);
  }

  deleteModule(moduleId: number): Observable<void> {
    return this.api.delete<void>(`/tests/modules/${moduleId}`);
  }

  /** The test id plays no part in the path; only the module owns the question. */
  createQuestion(moduleId: number, data: Partial<Question>): Observable<Question> {
    return this.api.post<Question>(`/tests/modules/${moduleId}/questions`, data);
  }

  getQuestion(questionId: number): Observable<Question> {
    return this.api.get<Question>(`/tests/questions/${questionId}`);
  }

  updateQuestion(questionId: number, data: Partial<Question>): Observable<Question> {
    return this.api.patch<Question>(`/tests/questions/${questionId}`, data);
  }

  deleteQuestion(questionId: number): Observable<void> {
    return this.api.delete<void>(`/tests/questions/${questionId}`);
  }

  getPassages(page = 1, pageSize = 20, search?: string): Observable<PassageListResponse> {
    return this.api.get<PassageListResponse>('/passages', {
      page,
      page_size: pageSize,
      search: search || undefined,
    });
  }

  getPassage(id: number): Observable<Passage> {
    return this.api.get<Passage>(`/passages/${id}`);
  }

  createPassage(data: CreatePassageData): Observable<Passage> {
    return this.api.post<Passage>('/passages', data);
  }

  updatePassage(id: number, data: Partial<CreatePassageData>): Observable<Passage> {
    return this.api.patch<Passage>(`/passages/${id}`, data);
  }

  deletePassage(id: number): Observable<void> {
    return this.api.delete<void>(`/passages/${id}`);
  }

  /** Mock tests are entered with a code rather than picked from a list. */
  getTestByCode(code: string): Observable<Test> {
    return this.api.post<Test>('/tests/access-by-code', { code });
  }

  generateMockCode(testId: number): Observable<Test> {
    return this.api.post<Test>(`/tests/${testId}/generate-code`);
  }

  updateMockStatus(testId: number, status: string): Observable<{ status: string; mock_code: string }> {
    return this.api.patch<{ status: string; mock_code: string }>(`/tests/${testId}/mock-status`, { status });
  }

  setHeroTest(testId: number): Observable<{ test_id: number; title: string; is_hero_test: boolean }> {
    return this.api.patch<{ test_id: number; title: string; is_hero_test: boolean }>(
      `/tests/${testId}/set-hero`,
    );
  }

  unsetHeroTest(testId: number): Observable<{ test_id: number; is_hero_test: boolean }> {
    return this.api.delete<{ test_id: number; is_hero_test: boolean }>(`/tests/${testId}/set-hero`);
  }

  /** Every completed attempt, newest first — the admin Results & Users page filters client-side. */
  getResultsList(): Observable<TestResultRow[]> {
    return this.api.get<TestResultRow[]>('/tests/results/list');
  }
}

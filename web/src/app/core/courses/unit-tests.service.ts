/**
 * Course unit tests, /api/v1/courses/admin/:course_id/unit-tests (api/src/modules/courses/unitTests.ts).
 * The types are hand-copied from packages/contracts/src/unitTests.ts — web/ never imports
 * @sat/contracts, so keep the two in step.
 *
 * A unit test is an ordinary test that belongs to a course and sits after one of its lessons. It
 * is built in the Test Builder (/admin/tests/:id) or imported as JSON, and the pupil sits it in
 * the real exam UI as one module.
 */
import { Injectable, inject } from '@angular/core';
import type { Observable } from 'rxjs';
import { ApiClient } from '../api/api-client';

export type UnitTestSection = 'reading_writing' | 'math';
export type UnitTestPromptSource = 'write' | 'file';

/** One lesson of the course, in the default walk. */
export interface UnitTestLesson {
  id: number;
  title: string;
  topic_id: number;
  topic_title: string;
  /** 1-based position among the course's published lessons; null for a draft lesson. */
  number: number | null;
  is_published: boolean;
}

export interface AdminUnitTest {
  id: number;
  title: string;
  is_published: boolean;
  after_lesson_id: number | null;
  section: UnitTestSection | null;
  module_count: number;
  /** Every question in the test: the pool, when pick_count is set. */
  question_count: number;
  /** Questions each pupil gets, drawn at random from the pool; null serves them all. */
  pick_count: number | null;
  time_limit_minutes: number | null;
  /** Completed attempts, every pupil. */
  attempts: number;
  updated_at: string | null;
}

export interface AdminUnitTestsResponse {
  course_id: number;
  unit_test_every: number;
  lessons: UnitTestLesson[];
  unit_tests: AdminUnitTest[];
}

/** A unit test as the pupil sees it on the course page (GET /courses/:id `unit_tests`). */
export interface StudentUnitTest {
  id: number;
  title: string;
  section: UnitTestSection | null;
  /** Questions in one sitting: the random draw's size when the test serves part of its pool. */
  question_count: number;
  time_limit_minutes: number | null;
  after_lesson_id: number;
  after_lesson_title: string;
  topic_id: number;
  is_accessible: boolean;
  locked_reason: string | null;
  in_progress_attempt_id: number | null;
  best: { attempt_id: number; correct: number; total: number; pct: number } | null;
  attempts: number;
}

/** What POST /import/json answers — the import page's own result shape. */
export interface UnitTestImportResult {
  test_id: number;
  title: string;
  modules_created: number;
  questions_created: number;
  skipped: string[];
  status: string;
  message: string;
}

@Injectable({ providedIn: 'root' })
export class UnitTestsService {
  private readonly api = inject(ApiClient);

  private base(courseId: number): string {
    return `/courses/admin/${courseId}/unit-tests`;
  }

  list(courseId: number): Observable<AdminUnitTestsResponse> {
    return this.api.get<AdminUnitTestsResponse>(this.base(courseId));
  }

  /** An empty one-module draft, ready for the Test Builder. */
  create(
    courseId: number,
    data: { after_lesson_id: number; section: UnitTestSection; time_limit_minutes: number; title?: string | null },
  ): Observable<AdminUnitTest> {
    return this.api.post<AdminUnitTest>(this.base(courseId), data);
  }

  /**
   * A JSON Import document with exactly one module, straight into the course as a draft.
   * `pick_count` serves each pupil that many of its questions at random; the clock then follows
   * SAT pace for the questions served unless `time_limit_minutes` says otherwise.
   */
  importJson(
    courseId: number,
    afterLessonId: number,
    document: unknown,
    opts: { pick_count?: number | null; time_limit_minutes?: number } = {},
  ): Observable<UnitTestImportResult> {
    return this.api.post<UnitTestImportResult>(`${this.base(courseId)}/import`, {
      after_lesson_id: afterLessonId,
      document,
      ...opts,
    });
  }

  /** `source`: "write" has the AI write new questions; "file" has it convert every question of a file. */
  prompt(
    courseId: number,
    q: {
      after_lesson_id: number;
      section: UnitTestSection;
      questions: number;
      minutes: number;
      source?: UnitTestPromptSource;
    },
  ): Observable<{ prompt: string }> {
    return this.api.get<{ prompt: string }>(`${this.base(courseId)}/prompt`, {
      after_lesson_id: q.after_lesson_id,
      section: q.section,
      questions: q.questions,
      minutes: q.minutes,
      source: q.source ?? 'write',
    });
  }

  update(
    courseId: number,
    testId: number,
    data: { after_lesson_id?: number; title?: string; pick_count?: number | null; time_limit_minutes?: number },
  ): Observable<AdminUnitTest> {
    return this.api.patch<AdminUnitTest>(`${this.base(courseId)}/${testId}`, data);
  }

  /** Publishing goes through the Test Builder's own PATCH, which runs the quality check. */
  setPublished(testId: number, isPublished: boolean): Observable<unknown> {
    return this.api.patch<unknown>(`/tests/${testId}`, { is_published: isPublished });
  }

  remove(courseId: number, testId: number): Observable<unknown> {
    return this.api.delete<unknown>(`${this.base(courseId)}/${testId}`);
  }
}

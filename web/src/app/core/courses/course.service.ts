import { Injectable, inject } from '@angular/core';
import { Observable, map } from 'rxjs';
import { ApiClient } from '../api/api-client';
import type {
  CourseDetail,
  CourseEnrollment,
  CourseQuestionsImportResponse,
  CourseSummary,
  HomeworkAnswerInput,
  HomeworkAttemptResult,
  HomeworkQuestion,
  HomeworkReviewResponse,
  HomeworkStartResponse,
  HomeworkSubmitResponse,
  LessonResponse,
  PoolBulkImportResponse,
  PoolQuestion,
  StudentProgressResponse,
  TopicDetail,
  TopicOrder,
  TopicOrderInput,
  TopicSummary,
} from './course.types';

/** Port of frontend/src/services/courses.ts — same paths, same bodies. */
@Injectable({ providedIn: 'root' })
export class CourseService {
  private readonly api = inject(ApiClient);

  listMyCourses(): Observable<CourseSummary[]> {
    return this.api.get<CourseSummary[]>('/courses');
  }

  getCourse(courseId: number): Observable<CourseDetail> {
    return this.api.get<CourseDetail>(`/courses/${courseId}`);
  }

  getTopic(courseId: number, topicId: number): Observable<TopicDetail> {
    return this.api.get<TopicDetail>(`/courses/${courseId}/topics/${topicId}`);
  }

  startHomework(courseId: number, topicId: number): Observable<HomeworkStartResponse> {
    return this.api.post<HomeworkStartResponse>(
      `/courses/${courseId}/topics/${topicId}/homework/start`,
    );
  }

  getHomeworkQuestions(
    courseId: number,
    topicId: number,
    attemptId: number,
  ): Observable<HomeworkQuestion[]> {
    return this.api.get<HomeworkQuestion[]>(
      `/courses/${courseId}/topics/${topicId}/homework/${attemptId}/questions`,
    );
  }

  submitHomework(
    courseId: number,
    topicId: number,
    attemptId: number,
    answers: HomeworkAnswerInput[],
  ): Observable<HomeworkSubmitResponse> {
    return this.api.post<HomeworkSubmitResponse>(
      `/courses/${courseId}/topics/${topicId}/homework/${attemptId}/submit`,
      { answers },
    );
  }

  reviewHomework(
    courseId: number,
    topicId: number,
    attemptId: number,
  ): Observable<HomeworkReviewResponse> {
    return this.api.get<HomeworkReviewResponse>(
      `/courses/${courseId}/topics/${topicId}/homework/${attemptId}/review`,
    );
  }

  getHomeworkAttempts(courseId: number, topicId: number): Observable<HomeworkAttemptResult[]> {
    return this.api.get<HomeworkAttemptResult[]>(
      `/courses/${courseId}/topics/${topicId}/homework/attempts`,
    );
  }

  completeLesson(courseId: number, topicId: number, lessonId: number): Observable<unknown> {
    return this.api.post(
      `/courses/${courseId}/topics/${topicId}/lessons/${lessonId}/complete`,
    );
  }

  // ---- Admin ----

  createCourse(data: {
    title: string;
    description?: string;
    cover_color?: string;
    is_book_course?: boolean;
  }): Observable<CourseSummary> {
    return this.api.post<CourseSummary>('/courses', data);
  }

  updateCourse(
    courseId: number,
    data: Partial<{
      title: string;
      description: string;
      cover_color: string;
      is_published: boolean;
      is_mock_course: boolean;
      is_book_course: boolean;
      coming_soon: boolean;
      window_skips_gate: boolean;
      unit_test_every: number;
      show_in_app: boolean;
    }>,
  ): Observable<CourseSummary> {
    return this.api.patch<CourseSummary>(`/courses/${courseId}`, data);
  }

  deleteCourse(courseId: number): Observable<void> {
    return this.api.delete<unknown>(`/courses/${courseId}`).pipe(map(() => undefined));
  }

  listEnrollments(courseId: number): Observable<CourseEnrollment[]> {
    return this.api.get<CourseEnrollment[]>(`/courses/${courseId}/enrollments`);
  }

  listTopicOrders(courseId: number): Observable<TopicOrder[]> {
    return this.api.get<TopicOrder[]>(`/courses/${courseId}/topic-orders`);
  }

  createTopicOrder(courseId: number, data: TopicOrderInput): Observable<TopicOrder> {
    return this.api.post<TopicOrder>(`/courses/${courseId}/topic-orders`, data);
  }

  updateTopicOrder(
    courseId: number,
    orderId: number,
    data: Partial<TopicOrderInput>,
  ): Observable<TopicOrder> {
    return this.api.patch<TopicOrder>(`/courses/${courseId}/topic-orders/${orderId}`, data);
  }

  deleteTopicOrder(courseId: number, orderId: number): Observable<void> {
    return this.api
      .delete<unknown>(`/courses/${courseId}/topic-orders/${orderId}`)
      .pipe(map(() => undefined));
  }

  enrollStudent(courseId: number, userId: number): Observable<unknown> {
    return this.api.post(`/courses/${courseId}/enroll`, { user_id: userId });
  }

  unenrollStudent(courseId: number, userId: number): Observable<unknown> {
    return this.api.delete(`/courses/${courseId}/enroll/${userId}`);
  }

  createTopic(
    courseId: number,
    data: { title: string; description?: string; order_index?: number },
  ): Observable<TopicSummary> {
    return this.api.post<TopicSummary>(`/courses/${courseId}/topics`, data);
  }

  updateTopic(
    courseId: number,
    topicId: number,
    data: Partial<{ title: string; description: string; order_index: number }>,
  ): Observable<TopicSummary> {
    return this.api.patch<TopicSummary>(`/courses/${courseId}/topics/${topicId}`, data);
  }

  deleteTopic(courseId: number, topicId: number): Observable<unknown> {
    return this.api.delete(`/courses/${courseId}/topics/${topicId}`);
  }

  listPool(courseId: number, topicId: number): Observable<PoolQuestion[]> {
    return this.api.get<PoolQuestion[]>(`/courses/${courseId}/topics/${topicId}/pool`);
  }

  addToPool(courseId: number, topicId: number, questionId: number): Observable<unknown> {
    return this.api.post(`/courses/${courseId}/topics/${topicId}/pool`, {
      question_id: questionId,
    });
  }

  removeFromPool(courseId: number, topicId: number, questionId: number): Observable<unknown> {
    return this.api.delete(`/courses/${courseId}/topics/${topicId}/pool/${questionId}`);
  }

  bulkAddToPool(
    courseId: number,
    topicId: number,
    questionIds: number[],
  ): Observable<PoolBulkImportResponse> {
    return this.api.post<PoolBulkImportResponse>(
      `/courses/${courseId}/topics/${topicId}/pool/bulk`,
      { question_ids: questionIds },
    );
  }

  createLesson(
    courseId: number,
    topicId: number,
    data: {
      title: string;
      video_url?: string;
      description?: string;
      duration_minutes?: number;
      order_index?: number;
    },
  ): Observable<LessonResponse> {
    return this.api.post<LessonResponse>(`/courses/${courseId}/topics/${topicId}/lessons`, data);
  }

  updateLesson(
    courseId: number,
    topicId: number,
    lessonId: number,
    data: object,
  ): Observable<LessonResponse> {
    return this.api.patch<LessonResponse>(
      `/courses/${courseId}/topics/${topicId}/lessons/${lessonId}`,
      data,
    );
  }

  deleteLesson(courseId: number, topicId: number, lessonId: number): Observable<unknown> {
    return this.api.delete(`/courses/${courseId}/topics/${topicId}/lessons/${lessonId}`);
  }

  getCourseProgress(courseId: number): Observable<StudentProgressResponse[]> {
    return this.api.get<StudentProgressResponse[]>(`/courses/${courseId}/progress`);
  }

  importQuestionsAI(
    courseId: number,
    topicId: number,
    questions: object[],
  ): Observable<CourseQuestionsImportResponse> {
    return this.api.post<CourseQuestionsImportResponse>(
      `/courses/${courseId}/topics/${topicId}/questions/import`,
      { questions },
    );
  }

  /** FormData: the browser sets the multipart boundary, so no Content-Type is passed. */
  importPDF(
    courseId: number,
    topicId: number,
    file: File,
  ): Observable<CourseQuestionsImportResponse> {
    const form = new FormData();
    form.append('file', file);
    return this.api.post<CourseQuestionsImportResponse>(
      `/courses/${courseId}/topics/${topicId}/import-pdf`,
      form,
    );
  }
}

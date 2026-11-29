import api from '../lib/axios';
import type {
  CourseSummary,
  CourseDetail,
  TopicDetail,
  HomeworkAttemptResult,
  HomeworkStartResponse,
  HomeworkSubmitResponse,
  HomeworkReviewResponse,
  HomeworkQuestion,
  StudentProgressResponse,
} from '../types/courses';

export const coursesApi = {
  listMyCourses: () => api.get<CourseSummary[]>('/courses').then(r => r.data),
  getCourse: (id: number) => api.get<CourseDetail>(`/courses/${id}`).then(r => r.data),
  getTopic: (courseId: number, topicId: number) =>
    api.get<TopicDetail>(`/courses/${courseId}/topics/${topicId}`).then(r => r.data),
  completeLesson: (courseId: number, topicId: number, lessonId: number) =>
    api.post(`/courses/${courseId}/topics/${topicId}/lessons/${lessonId}/complete`).then(r => r.data),
  startHomework: (courseId: number, topicId: number) =>
    api.post<HomeworkStartResponse>(`/courses/${courseId}/topics/${topicId}/homework/start`).then(r => r.data),
  getHomeworkQuestions: (courseId: number, topicId: number, attemptId: number) =>
    api.get<HomeworkQuestion[]>(`/courses/${courseId}/topics/${topicId}/homework/${attemptId}/questions`).then(r => r.data),
  submitHomework: (courseId: number, topicId: number, attemptId: number, answers: { question_id: number; answer: string | null }[]) =>
    api.post<HomeworkSubmitResponse>(`/courses/${courseId}/topics/${topicId}/homework/${attemptId}/submit`, { answers }).then(r => r.data),
  reviewHomework: (courseId: number, topicId: number, attemptId: number) =>
    api.get<HomeworkReviewResponse>(`/courses/${courseId}/topics/${topicId}/homework/${attemptId}/review`).then(r => r.data),
  getHomeworkAttempts: (courseId: number, topicId: number) =>
    api.get<HomeworkAttemptResult[]>(`/courses/${courseId}/topics/${topicId}/homework/attempts`).then(r => r.data),
  enrollStudent: (courseId: number, userId: number) =>
    api.post(`/courses/${courseId}/enroll`, { user_id: userId }).then(r => r.data),
  unenrollStudent: (courseId: number, userId: number) =>
    api.delete(`/courses/${courseId}/enroll/${userId}`),
  listEnrollments: (courseId: number) =>
    api.get<{ user_id: number; enrolled_at: string }[]>(`/courses/${courseId}/enrollments`).then(r => r.data),
  getCourseProgress: (courseId: number) =>
    api.get<StudentProgressResponse[]>(`/courses/${courseId}/progress`).then(r => r.data),
};

import api from '../lib/axios';

/** One answer choice, as both the exam and the review send it. */
export interface ExamOption {
  id: string;
  text: string | null;
  image_url?: string | null;
}

export interface ExamPassage {
  id: number;
  title: string | null;
  content: string;
}

export interface ExamQuestion {
  id: number;
  question_number: number;
  question_text: string;
  question_type: string;
  question_image_url: string | null;
  options: ExamOption[] | null;
  passage: ExamPassage | null;
}

export interface ExamModule {
  id: number;
  section: string;
  module: string;
  time_limit_minutes: number;
  question_count: number;
  questions: ExamQuestion[];
}

export interface StartAttemptResponse {
  id: number;
  test_id: number;
  status: string;
  current_module_id: number | null;
}

export interface SubmitModuleResponse {
  next_module_id: number | null;
  test_completed: boolean;
  module_score: { correct: number; total: number };
}

export interface ReviewQuestion extends ExamQuestion {
  correct_answer: string[];
  explanation: string | null;
  user_answer: string | null;
  /** null: never answered. */
  is_correct: boolean | null;
}

export interface AttemptReview {
  attempt_id: number;
  test_id: number;
  test_title: string;
  status: string;
  completed_at: string | null;
  modules: { module_id: number; section: string; questions: ReviewQuestion[] }[];
  summary: { total_correct: number; total_questions: number; accuracy: number };
}

/**
 * The attempts engine, as a course unit test uses it. The server forces a unit test to one
 * module at standard time whatever config is sent, and resumes an unfinished sitting.
 */
export const testsService = {
  startAttempt: (testId: number) =>
    api.post<StartAttemptResponse>('/attempts', { test_id: testId }).then(r => r.data),
  getCurrentModule: (attemptId: number) =>
    api.get<ExamModule>(`/attempts/${attemptId}/current-module`).then(r => r.data),
  submitModule: (
    attemptId: number,
    body: { module_id: number; answers: { question_id: number; answer: string | null }[]; time_spent_seconds: number },
  ) => api.post<SubmitModuleResponse>(`/attempts/${attemptId}/submit-module`, body).then(r => r.data),
  getReview: (attemptId: number) =>
    api.get<AttemptReview>(`/attempts/${attemptId}/review`).then(r => r.data),
};

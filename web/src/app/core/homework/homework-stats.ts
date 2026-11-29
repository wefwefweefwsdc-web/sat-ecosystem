import { Injectable, inject } from '@angular/core';
import type { Observable } from 'rxjs';
import { ApiClient } from '../api/api-client';

/**
 * Per-question homework statistics — hand-copied from packages/contracts/src/courses.ts
 * (web/ never imports @sat/contracts).
 *
 * `correct + wrong + blank = answered`. Questions arrive most-missed first; pool questions
 * nobody has answered yet close the list. A multiple-choice distribution lists every option
 * in order, then answers that match no option id; a grid-in lists its top
 * SPR_DISTRIBUTION_LIMIT answers and folds the rest into `other_count`.
 */
export interface HomeworkAnswerCount {
  answer: string;
  count: number;
  is_correct: boolean;
}

export const SPR_DISTRIBUTION_LIMIT = 8;

export interface HomeworkQuestionStat {
  question_id: number;
  pool_position: number | null;
  question_text: string;
  question_image_url: string | null;
  question_type: string;
  options: unknown[] | null;
  correct_answer: string[];
  explanation: string | null;
  passage_id: number | null;
  domain: string | null;
  difficulty: string;
  skill_tags: string[];
  answered: number;
  correct: number;
  wrong: number;
  blank: number;
  correct_pct: number | null;
  distribution: HomeworkAnswerCount[];
  other_count: number;
  /** Group view only: who missed it, with what (null = left blank). Blanks come last. */
  wrong_by?: HomeworkWrongStudent[];
}

export interface HomeworkWrongStudent {
  user_id: number;
  /** Full name, else email. */
  name: string;
  answer: string | null;
  count: number;
}

export interface HomeworkStatsPassage {
  id: number;
  title: string | null;
  content: string;
}

export interface HomeworkStatsResponse {
  topic_id: number;
  topic_title: string;
  course_id: number;
  course_title: string;
  group_id: number | null;
  pool_size: number;
  attempts: number;
  students: number;
  avg_pct: number | null;
  pass_rate: number | null;
  questions: HomeworkQuestionStat[];
  passages: HomeworkStatsPassage[];
}

export interface GroupHomeworkTopic {
  course_id: number;
  course_title: string;
  topic_id: number;
  topic_title: string;
  order_index: number;
  pool_size: number;
  students_done: number;
  students_passed: number;
  avg_pct: number | null;
  last_completed_at: string | null;
}

export interface GroupHomeworkTopicsResponse {
  group_id: number;
  members: number;
  topics: GroupHomeworkTopic[];
}

@Injectable({ providedIn: 'root' })
export class HomeworkStatsService {
  private readonly api = inject(ApiClient);

  /** Teacher: every homework topic the group's courses carry, with completion counts. */
  groupTopics(groupId: number): Observable<GroupHomeworkTopicsResponse> {
    return this.api.get<GroupHomeworkTopicsResponse>(`/teacher/groups/${groupId}/homework`);
  }

  /** Teacher: one topic's per-question stats, counted over the group's members only. */
  groupTopicStats(groupId: number, topicId: number): Observable<HomeworkStatsResponse> {
    return this.api.get<HomeworkStatsResponse>(`/teacher/groups/${groupId}/homework/${topicId}/stats`);
  }

  /** Admin: one topic's per-question stats over every student, or one group's. */
  adminTopicStats(courseId: number, topicId: number, groupId?: number | null): Observable<HomeworkStatsResponse> {
    return this.api.get<HomeworkStatsResponse>(
      `/courses/${courseId}/topics/${topicId}/homework/stats`,
      groupId ? { group_id: groupId } : undefined,
    );
  }
}

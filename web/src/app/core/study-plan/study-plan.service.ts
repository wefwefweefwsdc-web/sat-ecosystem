import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { ApiClient } from '../api/api-client';

export interface StudyPlanTask {
  id: number;
  title: string;
  description: string;
  day_of_week: number;
  estimated_minutes: number;
  domain: string;
  /**
   * Official College Board topic name, e.g. "Right triangles and trigonometry". Validated
   * server side against the taxonomy, so it is either exact or absent. The book chapter map
   * keys off it.
   */
  topic?: string | null;
  question_count: number;
  is_completed: boolean;
  order_index: number;
  due_date?: string | null;
  completed_at?: string | null;
  skills?: Record<string, unknown> | string[];
}

export interface StudyPlan {
  id: number;
  title: string;
  description: string;
  target_score?: number | null;
  target_date?: string | null;
  focus_domains?: string[];
  total_tasks: number;
  completed_tasks: number;
  is_active: boolean;
  is_ai_generated: boolean;
  progress_percent?: number;
}

export interface PlanWithTasks {
  plan: StudyPlan;
  tasks: StudyPlanTask[];
}

/** Port of frontend/src/services/studyPlan.ts — /analytics/study-plans. */
@Injectable({ providedIn: 'root' })
export class StudyPlanService {
  private readonly api = inject(ApiClient);

  /** Asks the model for a plan built around the exam date and, if given, a target score. */
  generate(examDate: string, targetScore?: number): Observable<PlanWithTasks> {
    return this.api.post<PlanWithTasks>('/analytics/study-plans/generate', {
      exam_date: examDate,
      target_score: targetScore ?? null,
    });
  }

  getPlans(): Observable<{ plans: StudyPlan[] }> {
    return this.api.get<{ plans: StudyPlan[] }>('/analytics/study-plans');
  }

  getPlan(id: number): Observable<PlanWithTasks> {
    return this.api.get<PlanWithTasks>(`/analytics/study-plans/${id}`);
  }

  completeTask(
    planId: number,
    taskId: number,
  ): Observable<{ message: string; completed_tasks: number }> {
    return this.api.post<{ message: string; completed_tasks: number }>(
      `/analytics/study-plans/${planId}/tasks/${taskId}/complete`,
    );
  }

  deletePlan(id: number): Observable<{ message: string }> {
    return this.api.delete<{ message: string }>(`/analytics/study-plans/${id}`);
  }
}

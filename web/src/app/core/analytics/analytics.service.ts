import { Injectable, inject } from '@angular/core';
import { Observable, catchError, map, of } from 'rxjs';
import { ApiClient } from '../api/api-client';

/** One row per domain or skill in the analytics payload. */
export interface AccuracyBucket {
  count: number;
  correct: number;
  accuracy: number;
}

export interface StudentAnalytics {
  total_tests_taken: number;
  first_score: number | null;
  latest_score: number | null;
  highest_score: number | null;
  average_score: number | null;
  score_improvement: number | null;
  reading_writing_avg: number | null;
  math_avg: number | null;
  domain_performance: Record<string, AccuracyBucket>;
  weak_domains: string[];
  strong_domains: string[];
  skill_performance: Record<string, AccuracyBucket>;
  weak_skills: string[];
  strong_skills: string[];
  total_questions_answered: number;
  total_study_time_minutes: number;
  current_streak_days: number;
  longest_streak_days: number;
  predicted_score: number | null;
  last_activity_date: string | null;
}

export interface ScoreHistoryItem {
  date: string;
  total: number | null;
  rw: number | null;
  math: number | null;
}

export interface DashboardStats {
  analytics: StudentAnalytics | null;
  score_history: ScoreHistoryItem[];
  weekly_summary: {
    study_time_minutes: number;
    sessions_count: number;
    questions_answered: number;
    questions_correct: number;
  };
}

export interface DomainPerformance {
  domain: string;
  correct: number;
  total: number;
  percentage: number;
}

/**
 * Port of frontend/src/services/analytics.ts.
 *
 * The three read methods swallow their errors exactly as the React service did — a student
 * with no history at all makes the API 404, and the dashboard is expected to render the
 * empty state rather than an error.
 */
@Injectable({ providedIn: 'root' })
export class AnalyticsService {
  private readonly api = inject(ApiClient);

  getMyAnalytics(): Observable<StudentAnalytics | null> {
    return this.api.get<{ analytics: StudentAnalytics }>('/analytics/me').pipe(
      map((res) => res.analytics),
      catchError(() => of(null)),
    );
  }

  getScoreHistory(limit = 20): Observable<ScoreHistoryItem[]> {
    return this.api
      .get<ScoreHistoryItem[]>('/analytics/me/score-history', { limit })
      .pipe(catchError(() => of([])));
  }

  getDomainPerformance(): Observable<DomainPerformance[]> {
    return this.api
      .get<DomainPerformance[]>('/analytics/me/domain-performance')
      .pipe(catchError(() => of([])));
  }

  refreshAnalytics(): Observable<void> {
    return this.api.post<void>('/analytics/me/refresh');
  }
}

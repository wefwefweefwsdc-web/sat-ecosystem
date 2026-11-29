import { Injectable, inject } from '@angular/core';
import type { Observable } from 'rxjs';
import { ApiClient } from '../api/api-client';
import type { QueryParams } from '../api/api-client';

/**
 * The homework rating — hand-copied from packages/contracts/src/analytics.ts
 * (web/ never imports @sat/contracts). It began weekly, hence the names.
 *
 * A period is a Monday-to-Sunday week (the default), a calendar month, or any run of days, all
 * in Asia/Tashkent. For a week or month `date` is any day inside it, absent meaning the current
 * one; a range takes `from` and `to`, inclusive. Score = homeworks done × WEEKLY_HOMEWORK_POINTS
 * + vocab quizzes passed × WEEKLY_VOCAB_POINTS; ties break on the average homework score.
 */
export const WEEKLY_HOMEWORK_POINTS = 10;
export const WEEKLY_VOCAB_POINTS = 5;
export const RATING_MAX_RANGE_DAYS = 366;

export type RatingPeriod = 'week' | 'month' | 'range';

export interface RatingSpan {
  from: string;
  to: string;
}

/** What to rate. Null `date` = the current week or month. */
export interface RatingQuery {
  period: RatingPeriod;
  date?: string | null;
  from?: string | null;
  to?: string | null;
}

export interface WeeklyRatingEntry {
  /** Competition rank (1, 2, 2, 4). Null for a pupil who scored nothing in the period. */
  rank: number | null;
  previous_rank: number | null;
  /** previous_rank − rank: positive means the pupil climbed. Null unless both exist. */
  rank_change: number | null;
  student_id: number;
  full_name: string | null;
  avatar_url: string | null;
  homeworks_done: number;
  homeworks_passed: number;
  avg_homework_pct: number | null;
  math_vocab_passed: number;
  rw_vocab_passed: number;
  vocab_passed: number;
  score: number;
  /** Days in the period with a homework submitted or a vocabulary quiz taken. */
  active_days: number;
}

export interface WeeklyRatingResponse {
  period: RatingPeriod;
  /** First and last day of the period, inclusive. */
  start: string;
  end: string;
  prev: RatingSpan;
  /** Null while the next span has not started. */
  next: RatingSpan | null;
  days: number;
  /** Days of the period that have begun, today included. */
  elapsed_days: number;
  scope: { kind: 'group' | 'class' | 'all'; id: number | null; name: string | null };
  summary: {
    members: number;
    active: number;
    homeworks_done: number;
    vocab_passed: number;
    avg_homework_pct: number | null;
  };
  entries: WeeklyRatingEntry[];
  total: number;
  page: number;
  page_size: number;
  /** The pupil's own groups (student view only), for the group picker. */
  groups?: { id: number; name: string }[];
  /** The caller's own row (student view only), even when it is off the page. */
  me?: WeeklyRatingEntry | null;
}

export interface WeeklyAdminQuery extends RatingQuery {
  group_id?: number | null;
  page?: number | null;
  page_size?: number | null;
}

export interface WeeklyStudentQuery extends RatingQuery {
  group_id?: number | null;
}

/** Drops null and undefined, so an absent filter is never sent as `?date=null`. */
function params(q: object): QueryParams | undefined {
  const out: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(q)) {
    if (v !== null && v !== undefined && v !== '') out[k] = v as string | number;
  }
  return Object.keys(out).length ? out : undefined;
}

@Injectable({ providedIn: 'root' })
export class WeeklyRatingService {
  private readonly api = inject(ApiClient);

  /** Teacher (or admin): one teacher group. */
  group(groupId: number, q: RatingQuery): Observable<WeeklyRatingResponse> {
    return this.api.get<WeeklyRatingResponse>(`/teacher/groups/${groupId}/weekly`, params(q));
  }

  /** Head counselor: one class. */
  counselorClass(classId: number, q: RatingQuery): Observable<WeeklyRatingResponse> {
    return this.api.get<WeeklyRatingResponse>(`/counselor/classes/${classId}/weekly`, params(q));
  }

  /** Admin: one group, or every pupil who did anything in the period, paginated. */
  admin(q: WeeklyAdminQuery): Observable<WeeklyRatingResponse> {
    return this.api.get<WeeklyRatingResponse>('/analytics/admin/weekly', params(q));
  }

  /** Student: their own group, with `groups` and `me`. */
  student(q: WeeklyStudentQuery): Observable<WeeklyRatingResponse> {
    return this.api.get<WeeklyRatingResponse>('/analytics/weekly', params(q));
  }
}

import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { ApiClient } from '../api/api-client';

/** Port of frontend/src/services/counselor.ts — /counselor. */

export interface CounselorClass {
  id: number;
  name: string;
  description: string | null;
  join_code: string;
  is_active: boolean;
  member_count: number;
  active_member_count: number;
  /** The mean of the members' latest scores, over the members who have one. */
  avg_latest_score: number | null;
  /** Every test every member has taken, summed. */
  total_tests_taken: number;
  created_at: string;
}

/** One course a class member is enrolled on, with how far through it they are. */
export interface StudentCourseProgress {
  course_id: number;
  course_title: string;
  is_book_course: boolean;
  is_mock_course: boolean;
  lessons_completed: number;
  /** Published lessons only — a draft lesson is not something a student can finish. */
  total_lessons: number;
}

export interface ClassStudent {
  student_id: number;
  full_name: string | null;
  email: string;
  phone: string | null;
  avatar_url: string | null;
  subscription_active: boolean;
  subscription_expires_at: string | null;
  tests_taken: number;
  latest_score: number | null;
  highest_score: number | null;
  average_score: number | null;
  study_time_minutes: number;
  current_streak: number;
  last_activity: string | null;
  productivity_score: number;
  /** Completed attempts on mock-course tests; `tests_taken` above counts everything. */
  mock_tests_completed: number;
  courses: StudentCourseProgress[];
  joined_at: string;
}

export interface CounselorLeaderboardEntry {
  rank: number;
  student_id: number;
  full_name: string | null;
  avatar_url: string | null;
  tests_taken: number;
  latest_score: number | null;
  average_score: number | null;
  current_streak: number;
  study_time_minutes: number;
  productivity_score: number;
  subscription_active: boolean;
}

/** The class a student belongs to, or null when they have not joined one. */
export interface MyClass {
  class_id: number;
  class_name: string;
  description: string | null;
  join_code: string;
  counselor_name: string | null;
  counselor_email: string;
  joined_at: string;
}

export interface JoinClassResult {
  message: string;
  class_name: string;
}

@Injectable({ providedIn: 'root' })
export class CounselorService {
  private readonly api = inject(ApiClient);

  listClasses(): Observable<CounselorClass[]> {
    return this.api.get<CounselorClass[]>('/counselor/classes');
  }

  createClass(data: { name: string; description?: string }): Observable<CounselorClass> {
    return this.api.post<CounselorClass>('/counselor/classes', data);
  }

  updateClass(
    id: number,
    data: { name?: string; description?: string },
  ): Observable<CounselorClass> {
    return this.api.patch<CounselorClass>(`/counselor/classes/${id}`, data);
  }

  deleteClass(id: number): Observable<void> {
    return this.api.delete<void>(`/counselor/classes/${id}`);
  }

  getStudents(classId: number): Observable<ClassStudent[]> {
    return this.api.get<ClassStudent[]>(`/counselor/classes/${classId}/students`);
  }

  getLeaderboard(
    classId: number,
    sortBy = 'productivity',
  ): Observable<CounselorLeaderboardEntry[]> {
    return this.api.get<CounselorLeaderboardEntry[]>(`/counselor/classes/${classId}/leaderboard`, {
      sort_by: sortBy,
    });
  }

  joinClass(joinCode: string): Observable<JoinClassResult> {
    return this.api.post<JoinClassResult>('/counselor/join', { join_code: joinCode });
  }

  /** Returns null when the student has not joined a class. */
  getMyClass(): Observable<MyClass | null> {
    return this.api.get<MyClass | null>('/counselor/my-class');
  }
}

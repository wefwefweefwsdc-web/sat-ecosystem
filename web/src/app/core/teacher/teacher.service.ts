import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { ApiClient } from '../api/api-client';

/**
 * Port of frontend/src/services/teacher.ts — /groups and /teacher.
 *
 * The teacher's own group CRUD lives here alongside the one student-facing call
 * (`/groups/my`, used by MyClassesPage). The admin half of the React file
 * (`adminGroupService`, `adminTestAccessService`) lands in the admin service in Phase 5.
 */

export interface GroupLesson {
  id: number;
  name: string;
  lesson_order: number;
  scheduled_date: string | null;
  is_conducted: boolean;
  is_unlocked: boolean;
  notes: string | null;
  created_at: string;
}

export interface GroupStudent {
  id: number;
  full_name: string | null;
  email: string;
  is_active: boolean;
  enrolled_at: string;
}

/** A group as the teacher sees it — the student view plus counts and activity. */
export interface TeacherGroup {
  id: number;
  name: string;
  description: string | null;
  sat_exam_date: string | null;
  schedule_days: string[] | null;
  lessons_per_week: number;
  unlocked_lesson_count: number;
  is_active: boolean;
  /** Non-null once archived. Separate from is_active, which means "paused". */
  archived_at: string | null;
  course_id: number | null;
  course_title: string | null;
  teacher_name: string | null;
  student_count: number;
  next_lesson_date?: string | null;
  lessons: GroupLesson[];
  created_at: string;
}

/** Every lesson of the group's linked course, flattened and numbered for the unlock picker. */
export interface CourseLessonFlat {
  position: number;
  topic_id: number;
  topic_title: string;
  lesson_id: number;
  lesson_title: string;
}

export interface CreateGroupPayload {
  name: string;
  description?: string;
  course_id?: number | null;
  sat_exam_date?: string | null;
  schedule_days?: string[];
  lessons_per_week?: number;
}

export type UpdateGroupPayload = Partial<
  CreateGroupPayload & { is_active: boolean; unlocked_lesson_count: number }
>;

export interface UpdateLessonPayload {
  name?: string;
  scheduled_date?: string | null;
  is_conducted?: boolean;
  is_unlocked?: boolean;
  notes?: string | null;
}

export interface GroupCourseLinkOut {
  id: number;
  course_id: number;
  course_title: string;
  is_mock_course: boolean;
  /** Whether the count also skips the 70% homework gate here; off, it only caps lessons. */
  window_skips_gate: boolean;
  unlocked_lesson_count: number;
  /** Published lessons in the course (regular courses only). */
  total_lessons?: number;
  /** The last lesson the count opens, along the order the group's pupils walk; null if none. */
  unlocked_through?: { topic_title: string; lesson_title: string } | null;
}

/** A homework under 70% (or not done) that a teacher's "Open up to" let a pupil past. */
export interface BelowPass {
  topic_id: number;
  topic_title: string;
  /** The pupil's best, floored; null when they never handed it in. */
  best_pct: number | null;
}

/** One pupil's window in one group course. */
export interface GroupStudentUnlock {
  student_id: number;
  full_name: string | null;
  /** Opened for this pupil alone, wider than the group; null when they follow the group. */
  own_unlocked: number | null;
  /** The group's count or the pupil's own, whichever is wider. */
  effective_unlocked: number;
  unlocked_through: { topic_title: string; lesson_title: string } | null;
  below_pass: BelowPass[];
  /** Topics opened for this pupil alone, outside the window. Missing from an older server. */
  opened_topics?: { topic_id: number; topic_title: string }[];
  /** Topics the window already opens in full. */
  window_topic_ids?: number[];
}

export interface GroupCourseStudents {
  course_id: number;
  group_unlocked: number;
  total_lessons: number;
  /** Every topic of the course, for the "open one lesson" picker. Missing from an older server. */
  topics?: { topic_id: number; topic_title: string; lesson_count: number }[];
  /** Topics opened for every pupil of the group, outside the window. */
  group_opened_topics?: { topic_id: number; topic_title: string }[];
  /** Topics the group's own window opens in full. */
  group_window_topic_ids?: number[];
  students: GroupStudentUnlock[];
}

export interface StudentCourseProgress {
  course_id: number;
  course_title: string;
  is_mock_course: boolean;
  unlocked_lesson_count: number;
  total_lessons: number;
  lessons_completed: number;
  current_topic: string | null;
  last_activity: string | null;
  /** Every attempt's % averaged. Kept for old servers; `homeworks` replaces it on screen. */
  homework_avg: number | null;
  status: 'active' | 'slow' | 'inactive';
  /** Regular course: each homework the student submitted, in their walk order. */
  homeworks?: HomeworkScore[];
  /** Regular course: the homeworks under 70% the teacher's window let the student past. */
  below_pass?: BelowPass[];
  /** Mock course: each test of the folder the student finished, oldest first. */
  mock_scores?: MockScore[];
}

/** One topic's homework for one student. Percentages are 0-100. */
export interface HomeworkScore {
  topic_id: number;
  topic_title: string;
  /** The first submitted attempt, before any retake. */
  first_pct: number | null;
  best_pct: number | null;
  attempts: number;
  last_at: string | null;
}

/** One mock for one student: the first sitting's scores, plus the best over retakes. */
export interface MockScore {
  test_id: number;
  test_title: string;
  /** "full", "rw_only", "math_only" or "single_module". */
  scope: string;
  total_score: number | null;
  rw_score: number | null;
  math_score: number | null;
  best_total: number | null;
  attempts: number;
  completed_at: string | null;
}

/** Minutes the platform recorded. Lessons and vocabulary keep no time. */
export interface TimeSpent {
  homework_minutes: number;
  mock_minutes: number;
  test_minutes: number;
  total_minutes: number;
}

export interface GroupAnalyticsStudent {
  user_id: number;
  full_name: string | null;
  email: string;
  phone: string | null;
  enrolled_at: string;
  courses: StudentCourseProgress[];
  time_spent?: TimeSpent;
  /** The latest three full mocks' first sittings averaged, rounded to 10; null until two. */
  predicted_score?: number | null;
  predicted_from?: number;
}

/** One of the student's own groups, as /groups/my returns them. */
export interface MyGroup {
  id: number;
  name: string;
  description: string | null;
  sat_exam_date: string | null;
  schedule_days: string[] | null;
  lessons_per_week: number;
  unlocked_lesson_count: number;
  course_id: number | null;
  course_title: string | null;
  teacher_name: string | null;
  lessons: GroupLesson[];
}

@Injectable({ providedIn: 'root' })
export class TeacherService {
  private readonly api = inject(ApiClient);

  // ----- groups --------------------------------------------------------------------------------

  createGroup(data: CreateGroupPayload): Observable<TeacherGroup> {
    return this.api.post<TeacherGroup>('/teacher/groups', data);
  }

  /** Archived groups are left out unless asked for — the teacher list asks, so it can restore. */
  listGroups(includeArchived = false): Observable<TeacherGroup[]> {
    return this.api.get<TeacherGroup[]>(
      '/teacher/groups',
      includeArchived ? { include_archived: 'true' } : undefined,
    );
  }

  getGroup(id: number): Observable<TeacherGroup> {
    return this.api.get<TeacherGroup>(`/teacher/groups/${id}`);
  }

  updateGroup(id: number, data: UpdateGroupPayload): Observable<TeacherGroup> {
    return this.api.patch<TeacherGroup>(`/teacher/groups/${id}`, data);
  }

  deleteGroup(id: number): Observable<void> {
    return this.api.delete<void>(`/teacher/groups/${id}`);
  }

  /** Hides the group from every list. Deletes nothing; `restoreGroup` is the exact inverse. */
  archiveGroup(id: number): Observable<TeacherGroup> {
    return this.api.post<TeacherGroup>(`/teacher/groups/${id}/archive`, {});
  }

  restoreGroup(id: number): Observable<TeacherGroup> {
    return this.api.post<TeacherGroup>(`/teacher/groups/${id}/restore`, {});
  }

  // ----- lessons -------------------------------------------------------------------------------

  addLesson(
    groupId: number,
    data: { name: string; lesson_order: number; scheduled_date?: string | null; notes?: string },
  ): Observable<GroupLesson> {
    return this.api.post<GroupLesson>(`/teacher/groups/${groupId}/lessons`, data);
  }

  updateLesson(
    groupId: number,
    lessonId: number,
    data: UpdateLessonPayload,
  ): Observable<GroupLesson> {
    return this.api.patch<GroupLesson>(`/teacher/groups/${groupId}/lessons/${lessonId}`, data);
  }

  deleteLesson(groupId: number, lessonId: number): Observable<void> {
    return this.api.delete<void>(`/teacher/groups/${groupId}/lessons/${lessonId}`);
  }

  // ----- students ------------------------------------------------------------------------------

  listStudents(groupId: number): Observable<GroupStudent[]> {
    return this.api.get<GroupStudent[]>(`/teacher/groups/${groupId}/students`);
  }

  removeStudent(groupId: number, studentId: number): Observable<void> {
    return this.api.delete<void>(`/teacher/groups/${groupId}/students/${studentId}`);
  }

  // ----- linked courses ------------------------------------------------------------------------

  /** Every lesson of the linked course, numbered, so the teacher can pick an unlock ceiling. */
  getCourseLessons(groupId: number): Observable<CourseLessonFlat[]> {
    return this.api.get<CourseLessonFlat[]>(`/teacher/groups/${groupId}/course-lessons`);
  }

  /** Read-only for the teacher — only an admin links and unlinks courses. */
  listGroupCourses(groupId: number): Observable<GroupCourseLinkOut[]> {
    return this.api.get<GroupCourseLinkOut[]>(`/teacher/groups/${groupId}/courses`);
  }

  updateCourseUnlock(
    groupId: number,
    courseId: number,
    count: number,
  ): Observable<GroupCourseLinkOut> {
    return this.api.patch<GroupCourseLinkOut>(`/teacher/groups/${groupId}/courses/${courseId}`, {
      unlocked_lesson_count: count,
    });
  }

  /** Each pupil's "Open up to" window in one regular group course. */
  listCourseStudents(groupId: number, courseId: number): Observable<GroupCourseStudents> {
    return this.api.get<GroupCourseStudents>(
      `/teacher/groups/${groupId}/courses/${courseId}/students`,
    );
  }

  /** Opens a course further for one pupil; a count up to the group's makes them follow it again. */
  setStudentUnlock(
    groupId: number,
    courseId: number,
    studentId: number,
    count: number,
  ): Observable<GroupStudentUnlock> {
    return this.api.put<GroupStudentUnlock>(
      `/teacher/groups/${groupId}/courses/${courseId}/students/${studentId}`,
      { unlocked_lesson_count: count },
    );
  }

  /** Opens one topic for one pupil, or closes it again, without moving their window. */
  setStudentTopicOpen(
    groupId: number,
    courseId: number,
    studentId: number,
    topicId: number,
    open: boolean,
  ): Observable<GroupStudentUnlock> {
    const path = `/teacher/groups/${groupId}/courses/${courseId}/students/${studentId}/topics/${topicId}`;
    return open
      ? this.api.put<GroupStudentUnlock>(path)
      : this.api.delete<GroupStudentUnlock>(path);
  }

  /** Opens one topic for every pupil of the group (later joiners too), or closes it again. */
  setGroupTopicOpen(
    groupId: number,
    courseId: number,
    topicId: number,
    open: boolean,
  ): Observable<GroupCourseStudents> {
    const path = `/teacher/groups/${groupId}/courses/${courseId}/topics/${topicId}`;
    return open
      ? this.api.put<GroupCourseStudents>(path)
      : this.api.delete<GroupCourseStudents>(path);
  }

  getGroupAnalytics(groupId: number): Observable<GroupAnalyticsStudent[]> {
    return this.api.get<GroupAnalyticsStudent[]>(`/teacher/groups/${groupId}/analytics`);
  }

  // ----- student-facing ------------------------------------------------------------------------

  myGroups(): Observable<MyGroup[]> {
    return this.api.get<MyGroup[]>('/groups/my');
  }
}

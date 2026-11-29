import { Injectable, inject } from '@angular/core';
import { Observable, map } from 'rxjs';
import { ApiClient, type QueryParams } from '../api/api-client';
import type {
  GroupAnalyticsStudent,
  GroupCourseLinkOut,
  GroupStudent,
} from '../teacher/teacher.service';
// The admin's counselor section shows the counselors' own numbers, so it reads the counselors'
// own types. The API returns the identical shapes from the identical builder.
import type { ClassStudent, CounselorClass } from '../counselor/counselor.service';

/**
 * Port of frontend/src/services/admin.ts — the admin dashboard, score analytics and user
 * management calls.
 *
 * React built its query strings by hand with `URLSearchParams`, skipping every empty field.
 * `ApiClient` drops `null`/`undefined` params itself, so the filter objects are passed
 * straight through; the only thing preserved by hand is which fields count as "empty",
 * because `min_score: 0` must survive while `test_id: 0` never occurs.
 */

export interface AdminDashboardData {
  users: {
    total: number;
    active: number;
    new_this_week: number;
    new_this_month: number;
  };
  tests: {
    total: number;
    published: number;
  };
  attempts: {
    total: number;
    completed: number;
    this_week: number;
    completion_rate: number;
  };
  scores: {
    average: number | null;
  };
  recent_activity: Array<{
    user_name: string;
    test_title: string;
    score: number | null;
    completed_at: string | null;
  }>;
  top_performers: Array<{
    user_id: number;
    user_name: string;
    best_score: number;
  }>;
}

export interface UserAnalyticsData {
  daily_signups: Array<{ date: string; count: number }>;
  cumulative_growth: Array<{ date: string; total: number }>;
  role_distribution: Record<string, number>;
}

export interface TestAnalyticsData {
  popular_tests: Array<{
    test_id: number;
    title: string;
    test_type: string;
    attempt_count: number;
  }>;
  completion_rates: Array<{
    test_id: number;
    title: string;
    total_attempts: number;
    completed: number;
    rate: number;
  }>;
  difficult_questions: Array<{
    question_id: number;
    question_number: number;
    domain: string | null;
    times_answered: number;
    accuracy: number;
    test_id: number | null;
    test_title: string | null;
    module: string | null;
  }>;
}

export interface TrendsData {
  daily: Array<{
    date: string;
    tests_completed: number;
    average_score: number | null;
    new_users: number;
    active_users: number;
  }>;
  period_days: number;
}

/**
 * GET /analytics/admin/traffic. Deliberately not folded into TrendsData: that endpoint buckets
 * by UTC day and this one by Asia/Tashkent day, so the two series do not line up date for date.
 */
export interface TrafficDay {
  date: string;
  /** null means the counter was not running yet that day — not that nobody came. */
  visitors: number | null;
  signed_in: number | null;
  anonymous: number | null;
  page_views: number | null;
  logged_in_users: number;
  active_students: number;
}

export interface TrafficData {
  period_days: number;
  timezone: string;
  counting_since: string | null;
  daily: TrafficDay[];
  visitors: {
    today: number | null;
    yesterday: number | null;
    avg_daily: number | null;
    peak: number | null;
    peak_date: string | null;
    signed_in_share: number | null;
    bots_excluded: number | null;
  };
  students: {
    total: number;
    active_today: number;
    active_7d: number;
    active_30d: number;
    dormant_30d: number;
  };
  clients: { web: number | null; mobile: number | null };
}

export interface ScoreDistributionData {
  distribution: Record<string, number>;
  stats: {
    count: number;
    average: number;
    min: number;
    max: number;
    median: number;
  };
}

export interface ScoreAnalyticsFilters {
  start_time?: string;
  end_time?: string;
  start_date?: string;
  end_date?: string;
  min_score?: number;
  max_score?: number;
  test_id?: number;
  user_id?: number;
  user_search?: string;
  sort_by?: 'completed_at' | 'total_score' | 'user_name';
  sort_order?: 'asc' | 'desc';
  page?: number;
  page_size?: number;
}

export interface ScoreAnalyticsItem {
  user_id: number;
  user_name: string;
  user_email: string;
  test_id: number;
  test_title: string;
  total_score: number | null;
  reading_writing_score: number | null;
  math_score: number | null;
  started_at: string;
  completed_at: string | null;
  time_taken_minutes: number | null;
}

export interface ScoreAnalyticsSummary {
  total_attempts: number;
  average_score: number | null;
  highest_score: number | null;
  lowest_score: number | null;
  unique_users: number;
}

export interface ScoreAnalyticsResponse {
  items: ScoreAnalyticsItem[];
  total: number;
  page: number;
  page_size: number;
  total_pages: number;
  summary: ScoreAnalyticsSummary;
}

export type UserRole = 'student' | 'teacher' | 'admin' | 'head_counselor' | 'cashier' | 'offline_teacher' | 'manager' | 'head_manager' | 'checker';

export interface AdminUser {
  id: number;
  email: string;
  full_name: string | null;
  phone: string | null;
  avatar_url: string | null;
  role: UserRole;
  is_active: boolean;
  is_verified: boolean;
  /** Preview mode: this account sees features that are deployed but not released. */
  is_preview: boolean;
  /**
   * When this pupil took the free week, or null if they never have. It lives on the user and not
   * on a code because that is where the cap lives: a pupil is minted a trial code per mock
   * sitting and may spend exactly one of them, for life, so no single promo row can answer "has
   * this account had its week yet" once there are thirteen of them.
   */
  trial_redeemed_at: string | null;
  last_login_at: string | null;
  total_points: number;
  level: number;
  created_at: string;
  updated_at: string;
}

/** The half-price code a pupil gets once their free week is over. */
export interface PostTrialOffer {
  code: string;
  discount_percent: number;
  /** The deadline for using it. An offer that never expired would not be an offer. */
  expires_at: string;
  /** When it was spent at checkout, or null while it is still good. */
  used_at: string | null;
}

/** What `POST /promo-codes/end-trial` reports back. Three things happen and each can be "no". */
export interface EndTrialResult {
  user_id: number;
  email: string;
  full_name: string | null;
  trial_redeemed_at: string;
  /**
   * False when the pupil's subscription was funded by a payment or an admin grant. The free week
   * is ended either way — but a purchase is never cut short to end one.
   */
  subscription_ended: boolean;
  /** Minted now if it did not already exist. Null only if minting failed. */
  offer: PostTrialOffer | null;
}

export interface SubscriptionInfo {
  id: number;
  plan: 'free' | 'basic' | 'premium';
  status: 'active' | 'expired' | 'cancelled' | 'pending';
  starts_at: string | null;
  expires_at: string | null;
}

/** What `GET /users/:id` and `POST /users/grant-subscription` return. */
export interface AdminUserWithSubscription extends AdminUser {
  subscription: SubscriptionInfo | null;
}

/**
 * The manual grant. `expires_at` is an ISO instant or null for "never expires"; `plan: 'free'`
 * takes a grant back, since the premium gate reads the plan off the same row.
 */
export interface GrantSubscriptionData {
  email: string;
  plan: 'free' | 'basic' | 'premium';
  expires_at: string | null;
}

export interface UserListResponse {
  items: AdminUser[];
  total: number;
  page: number;
  page_size: number;
  total_pages: number;
}

export interface CreateUserData {
  email: string;
  password: string;
  full_name?: string;
  phone?: string;
  role?: UserRole;
  is_active?: boolean;
  is_verified?: boolean;
}

export interface UpdateUserData {
  full_name?: string;
  phone?: string;
  role?: UserRole;
  is_active?: boolean;
  is_verified?: boolean;
  is_preview?: boolean;
}

export interface UserListParams {
  page?: number;
  page_size?: number;
  search?: string;
  role?: string;
  is_active?: boolean;
  /** Preview mode. Omitted by default, so the list keeps returning everybody. */
  is_preview?: boolean;
}

/** A teacher's group as `/admin/groups` returns it — the teacher's own row plus who owns it. */
export interface AdminGroupOut {
  id: number;
  name: string;
  description: string | null;
  teacher_id: number;
  teacher_name: string | null;
  teacher_email: string | null;
  course_id: number | null;
  course_title: string | null;
  student_count: number;
  sat_exam_date: string | null;
  schedule_days: string[] | null;
  is_active: boolean;
  archived_at: string | null;
}

/**
 * One head counselor as `/admin/counselors` returns them — the user row plus their totals.
 *
 * The counts are over the counselor's live classes only, the same set their own portal shows.
 * "Active" is a live non-free subscription; a student in two of one counselor's classes is
 * counted once, because the question here is how many people they look after.
 */
export interface AdminCounselor {
  id: number;
  full_name: string | null;
  email: string;
  phone: string | null;
  is_active: boolean;
  created_at: string;
  class_count: number;
  active_class_count: number;
  student_count: number;
  active_student_count: number;
}

/** GET /users/all — the flat admin roster, already ordered newest-registered first. */
export interface UserAllRow {
  id: number;
  full_name: string;
  email: string;
  phone: string;
  role: string;
  is_active: boolean;
  created_at: string | null;
}

/**
 * GET /users/parent-contacts. Hand-copied from packages/contracts/src/users.ts, as every type
 * in web/ is - the SPA does not import the contracts package.
 *
 * A row is a pupil who has a guardian's number on file and has finished at least one mock sat
 * under a sitting code, plus the link for that sitting. `share_url` is null unless the state is
 * `live`: a pupil can switch their link off, and one older than the share window has lapsed.
 */
export interface ParentContactRow {
  user_id: number;
  full_name: string | null;
  email: string;
  phone: string | null;
  parent_phone: string;
  attempt_id: number;
  test_title: string;
  completed_at: string | null;
  total_score: number | null;
  share_url: string | null;
  share_state: 'live' | 'revoked' | 'expired';
}

@Injectable({ providedIn: 'root' })
export class AdminService {
  private readonly api = inject(ApiClient);

  getDashboard(): Observable<AdminDashboardData> {
    return this.api.get<AdminDashboardData>('/analytics/admin/dashboard');
  }

  getUserAnalytics(days = 30): Observable<UserAnalyticsData> {
    return this.api.get<UserAnalyticsData>('/analytics/admin/users', { days });
  }

  getTestAnalytics(): Observable<TestAnalyticsData> {
    return this.api.get<TestAnalyticsData>('/analytics/admin/tests');
  }

  getTrends(days = 30): Observable<TrendsData> {
    return this.api.get<TrendsData>('/analytics/admin/trends', { days });
  }

  getTraffic(days = 30): Observable<TrafficData> {
    return this.api.get<TrafficData>('/analytics/admin/traffic', { days });
  }

  getScoreDistribution(): Observable<ScoreDistributionData> {
    return this.api.get<ScoreDistributionData>('/analytics/platform/score-distribution');
  }

  getPlatformAnalytics(periodType = 'daily', days = 30): Observable<unknown> {
    return this.api.get('/analytics/platform', { period_type: periodType, days });
  }

  getScoreAnalytics(filters: ScoreAnalyticsFilters): Observable<ScoreAnalyticsResponse> {
    return this.api.get<ScoreAnalyticsResponse>(
      '/analytics/admin/score-analytics',
      scoreParams(filters, true),
    );
  }

  /**
   * The dropdown of tests to filter by. `/tests/admin` is paginated, so React asked for one
   * large page and used `items`; anything past 100 tests would silently fall off the list in
   * both apps.
   */
  getTestsList(): Observable<Array<{ id: number; title: string }>> {
    return this.api
      .get<{ items: Array<{ id: number; title: string }> }>('/tests/admin', { page_size: 100 })
      .pipe(map((r) => r.items ?? []));
  }

  exportScoreAnalytics(
    filters: ScoreAnalyticsFilters,
    format: 'csv' | 'pdf' = 'csv',
  ): Observable<Blob> {
    return this.api.blob('/analytics/admin/score-analytics/export', {
      ...scoreParams(filters, false),
      format,
    });
  }

  getUsers(params?: UserListParams): Observable<UserListResponse> {
    return this.api.get<UserListResponse>('/users', {
      page: params?.page,
      page_size: params?.page_size,
      search: params?.search || undefined,
      role: params?.role || undefined,
      is_active: params?.is_active,
      is_preview: params?.is_preview,
    });
  }

  getUser(userId: number): Observable<AdminUserWithSubscription> {
    return this.api.get<AdminUserWithSubscription>(`/users/${userId}`);
  }

  /** Hand out (or take back) a paid plan without a payment. Admin-only, by email. */
  grantSubscription(data: GrantSubscriptionData): Observable<AdminUserWithSubscription> {
    return this.api.post<AdminUserWithSubscription>('/users/grant-subscription', data);
  }

  createUser(data: CreateUserData): Observable<AdminUser> {
    return this.api.post<AdminUser>('/users', data);
  }

  updateUser(userId: number, data: UpdateUserData): Observable<AdminUser> {
    return this.api.patch<AdminUser>(`/users/${userId}`, data);
  }

  deleteUser(userId: number): Observable<void> {
    return this.api.delete<void>(`/users/${userId}`);
  }

  /**
   * End a pupil's free week now and hand them the half-price code that follows it.
   *
   * The offer falls due seven days after the week is claimed, and nothing in the platform brings
   * that forward — there is no scheduler, so a lapsed subscription is a past date nobody has
   * looked at yet. This is how staff see what a tester gets next without waiting a week.
   *
   * A purchase is never shortened to end a free week; when the pupil's subscription was funded
   * by a real payment the answer comes back with `subscription_ended: false` and the caller says
   * so rather than claiming access was revoked.
   */
  endTrial(userId: number): Observable<EndTrialResult> {
    return this.api.post<EndTrialResult>('/promo-codes/end-trial', { user_id: userId });
  }

  /** Multipart: no Content-Type header — the browser must set its own boundary. */
  uploadImage(file: File): Observable<{ url: string }> {
    const form = new FormData();
    form.append('file', file);
    return this.api.post<{ url: string }>('/uploads/image', form);
  }

  getUserTestAccess(userId: number): Observable<Array<{ test_id: number }>> {
    return this.api.get<Array<{ test_id: number }>>(`/admin/users/${userId}/tests`);
  }

  grantUserTestAccess(userId: number, testId: number): Observable<void> {
    return this.api.post<void>(`/admin/users/${userId}/tests`, { test_id: testId });
  }

  revokeUserTestAccess(userId: number, testId: number): Observable<void> {
    return this.api.delete<void>(`/admin/users/${userId}/tests/${testId}`);
  }

  // ----- teacher groups, seen from the admin side ----------------------------------------------
  // Port of `adminGroupService` in frontend/src/services/teacher.ts. Most of these are the very
  // same `/teacher/groups/*` paths the teacher uses — only the group list, the student list and
  // the analytics have admin-only routes.

  /** Not `/admin/users`: this is the compact, unpaged roster the Results & Users page reads. */
  getAllUsersList(): Observable<UserAllRow[]> {
    return this.api.get<UserAllRow[]>('/users/all');
  }

  /** The counsellor's SMS list: latest coded mock per pupil, for pupils with a parent on file. */
  getParentContacts(): Observable<ParentContactRow[]> {
    return this.api.get<ParentContactRow[]>('/users/parent-contacts');
  }

  /** The admin console asks for everything and splits the two piles itself. */
  listAllGroups(includeArchived = false): Observable<AdminGroupOut[]> {
    return this.api.get<AdminGroupOut[]>(
      '/admin/groups',
      includeArchived ? { include_archived: 'true' } : undefined,
    );
  }

  /** Both routes live under /teacher/*, and both accept an admin on anybody's group. */
  archiveGroup(id: number): Observable<unknown> {
    return this.api.post<unknown>(`/teacher/groups/${id}/archive`, {});
  }

  restoreGroup(id: number): Observable<unknown> {
    return this.api.post<unknown>(`/teacher/groups/${id}/restore`, {});
  }

  listAllStudents(): Observable<GroupStudent[]> {
    return this.api.get<GroupStudent[]>('/admin/students');
  }

  getGroupStudents(groupId: number): Observable<GroupStudent[]> {
    return this.api.get<GroupStudent[]>(`/teacher/groups/${groupId}/students`);
  }

  addGroupStudent(groupId: number, userId: number): Observable<GroupStudent> {
    return this.api.post<GroupStudent>(`/teacher/groups/${groupId}/students`, { user_id: userId });
  }

  removeGroupStudent(groupId: number, studentId: number): Observable<void> {
    return this.api.delete<void>(`/teacher/groups/${groupId}/students/${studentId}`);
  }

  listGroupCourses(groupId: number): Observable<GroupCourseLinkOut[]> {
    return this.api.get<GroupCourseLinkOut[]>(`/teacher/groups/${groupId}/courses`);
  }

  linkGroupCourse(
    groupId: number,
    courseId: number,
    unlockedCount: number,
  ): Observable<GroupCourseLinkOut> {
    return this.api.post<GroupCourseLinkOut>(`/teacher/groups/${groupId}/courses`, {
      course_id: courseId,
      unlocked_lesson_count: unlockedCount,
    });
  }

  updateGroupCourseUnlock(
    groupId: number,
    courseId: number,
    count: number,
  ): Observable<GroupCourseLinkOut> {
    return this.api.patch<GroupCourseLinkOut>(`/teacher/groups/${groupId}/courses/${courseId}`, {
      unlocked_lesson_count: count,
    });
  }

  unlinkGroupCourse(groupId: number, courseId: number): Observable<void> {
    return this.api.delete<void>(`/teacher/groups/${groupId}/courses/${courseId}`);
  }

  /** The admin route, not the teacher's `/teacher/groups/:id/analytics`. */
  getGroupAnalytics(groupId: number): Observable<GroupAnalyticsStudent[]> {
    return this.api.get<GroupAnalyticsStudent[]>(`/admin/groups/${groupId}/analytics`);
  }

  // ----- head counselors -----------------------------------------------------------------------
  // New ground: the React back office had no such page. These three routes are the admin's window
  // onto the counselor portal, and they answer with the portal's own shapes because the API
  // builds them with the portal's own code — the numbers cannot drift apart.

  listCounselors(): Observable<AdminCounselor[]> {
    return this.api.get<AdminCounselor[]>('/admin/counselors');
  }

  /** `includeInactive` is the admin's one extra: the archived classes, which the portal hides. */
  listCounselorClasses(counselorId: number, includeInactive = false): Observable<CounselorClass[]> {
    return this.api.get<CounselorClass[]>(
      `/admin/counselors/${counselorId}/classes`,
      includeInactive ? { include_inactive: 'true' } : undefined,
    );
  }

  getCounselorClassStudents(counselorId: number, classId: number): Observable<ClassStudent[]> {
    return this.api.get<ClassStudent[]>(
      `/admin/counselors/${counselorId}/classes/${classId}/students`,
    );
  }
}

/**
 * The shared half of the filter query. The export route takes the filters but none of the
 * paging or sorting, which is why `withPaging` exists rather than two near-identical copies.
 */
function scoreParams(f: ScoreAnalyticsFilters, withPaging: boolean): QueryParams {
  const params: QueryParams = {
    start_time: f.start_time || undefined,
    end_time: f.end_time || undefined,
    start_date: f.start_date || undefined,
    end_date: f.end_date || undefined,
    min_score: f.min_score ?? undefined,
    max_score: f.max_score ?? undefined,
    test_id: f.test_id || undefined,
    user_id: f.user_id || undefined,
    user_search: f.user_search || undefined,
  };
  if (withPaging) {
    params['sort_by'] = f.sort_by || undefined;
    params['sort_order'] = f.sort_order || undefined;
    params['page'] = f.page || undefined;
    params['page_size'] = f.page_size || undefined;
  }
  return params;
}

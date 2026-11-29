import { Route, Routes } from '@angular/router';
import { roleGuard } from '@core/auth';

/**
 * A 1:1 copy of the route table in frontend/src/App.tsx. Every page is lazy
 * (`loadComponent`) so each feature ships as its own chunk — the React build was one 3.6 MB
 * file.
 *
 * Every path listed below now resolves to a real page; `soon()` survives as the fallback for
 * a path added to one of the arrays before its component exists, so a half-finished edit
 * says so instead of crashing the router. An address that matches nothing gets the 404 page.
 */
const comingSoon = () => import('./features/shared/coming-soon').then((m) => m.ComingSoon);
const notFound = () => import('./features/shared/not-found').then((m) => m.NotFound);
const soon = (path: string): Route => ({ path, loadComponent: comingSoon });

/**
 * The student pages that are ported. Anything not listed here still renders the placeholder,
 * so the route table stays the full 1:1 copy of App.tsx while the port lands page by page.
 */
const STUDENT_ROUTES: Partial<Record<string, NonNullable<Route['loadComponent']>>> = {
  dashboard: () => import('./features/student/dashboard-page').then((m) => m.DashboardPage),
  'study-plan': () => import('./features/student/study-plan-page').then((m) => m.StudyPlanPage),
  leaderboard: () => import('./features/student/leaderboard-page').then((m) => m.LeaderboardPage),
  'results/:attemptId': () => import('./features/student/results-page').then((m) => m.ResultsPage),
  'review/:attemptId': () => import('./features/student/review-page').then((m) => m.ReviewPage),
  drill: () => import('./features/student/drill-page').then((m) => m.DrillPage),
  'mock-exams': () => import('./features/student/mock-exams-page').then((m) => m.MockExamsPage),
  profile: () => import('./features/student/profile-page').then((m) => m.ProfilePage),
  settings: () => import('./features/student/settings-page').then((m) => m.SettingsPage),
  courses: () => import('./features/student/courses-page').then((m) => m.CoursesPage),
  'courses/:courseId': () =>
    import('./features/student/course-detail-page').then((m) => m.CourseDetailPage),
  'courses/:courseId/topics/:topicId/lessons/:lessonId': () =>
    import('./features/student/lesson-page').then((m) => m.LessonPage),
  'courses/:courseId/topics/:topicId/homework': () =>
    import('./features/student/homework-page').then((m) => m.HomeworkPage),
  'courses/:courseId/topics/:topicId/homework/:attemptId/results': () =>
    import('./features/student/homework-results-page').then((m) => m.HomeworkResultsPage),
  'courses/:courseId/topics/:topicId/homework/:attemptId/review': () =>
    import('./features/student/homework-review-page').then((m) => m.HomeworkReviewPage),
  'books/:bookId': () =>
    import('./features/student/book-detail-page').then((m) => m.BookDetailPage),
  'books/:bookId/chapters/:chapterId/units/:unitId': () =>
    import('./features/student/book-unit-page').then((m) => m.BookUnitPage),
  'books/:bookId/chapters/:chapterId/units/:unitId/lessons/:lessonId': () =>
    import('./features/student/book-lesson-page').then((m) => m.BookLessonPage),
  vocabulary: () => import('./features/student/vocabulary-page').then((m) => m.VocabularyPage),
  'vocabulary/:bookId': () =>
    import('./features/student/vocabulary-book-page').then((m) => m.VocabularyBookPage),
  'vocabulary/study/:setId': () =>
    import('./features/student/vocabulary-study-page').then((m) => m.VocabularyStudyPage),
  'math-vocab': () => import('./features/student/math-vocab-page').then((m) => m.MathVocabPage),
  'math-vocab/units/:unitId/study': () =>
    import('./features/student/math-vocab-study-page').then((m) => m.MathVocabStudyPage),
  'math-vocab/units/:unitId/quiz': () =>
    import('./features/student/math-vocab-quiz-page').then((m) => m.MathVocabQuizPage),
  'math-vocab/units/:unitId/quiz/:attemptId/review': () =>
    import('./features/student/math-vocab-review-page').then((m) => m.MathVocabReviewPage),
  questions: () => import('./features/student/question-bank-page').then((m) => m.QuestionBankPage),
  classes: () => import('./features/student/my-classes-page').then((m) => m.MyClassesPage),
};

const studentChild = (path: string): Route => {
  const loadComponent = STUDENT_ROUTES[path];
  return loadComponent ? { path, loadComponent } : soon(path);
};

const STUDENT_PATHS = [
  'dashboard',
  'study-plan',
  'leaderboard',
  'results/:attemptId',
  'review/:attemptId',
  'drill',
  'courses',
  'mock-exams',
  'courses/:courseId',
  'books/:bookId',
  'books/:bookId/chapters/:chapterId/units/:unitId',
  'books/:bookId/chapters/:chapterId/units/:unitId/lessons/:lessonId',
  'courses/:courseId/topics/:topicId/lessons/:lessonId',
  'courses/:courseId/topics/:topicId/homework',
  'courses/:courseId/topics/:topicId/homework/:attemptId/results',
  'courses/:courseId/topics/:topicId/homework/:attemptId/review',
  'vocabulary',
  'vocabulary/:bookId',
  'vocabulary/study/:setId',
  'math-vocab',
  'math-vocab/units/:unitId/study',
  'math-vocab/units/:unitId/quiz',
  'math-vocab/units/:unitId/quiz/:attemptId/review',
  'questions',
  'classes',
  'profile',
  'settings',
];

/**
 * The admin pages that are ported, keyed exactly as ADMIN_PATHS spells them. Same shape as
 * STUDENT_ROUTES above: anything absent still renders the placeholder.
 */
const ADMIN_ROUTES: Partial<Record<string, NonNullable<Route['loadComponent']>>> = {
  ocr: () => import('./features/admin/ocr/ocr-import-page').then((m) => m.OcrImportPage),
  'ocr/:jobId/review': () =>
    import('./features/admin/ocr/ocr-review-page').then((m) => m.OcrReviewPage),
  reports: () => import('./features/admin/reports-shell-page').then((m) => m.ReportsShellPage),
  'math-vocab': () =>
    import('./features/admin/math-vocab-admin-page').then((m) => m.AdminMathVocabPage),
  'promo-codes': () =>
    import('./features/admin/promo-codes/promo-codes-shell.component').then(
      (m) => m.PromoCodesShellComponent,
    ),
  'manual-sales': () =>
    import('./features/admin/manual-sales/manual-sales-page.component').then(
      (m) => m.ManualSalesPageComponent,
    ),
  'weekly-rating': () =>
    import('./features/admin/weekly-rating-page').then((m) => m.AdminWeeklyRatingPage),
  'qr-codes': () => import('./features/admin/qr-codes-page').then((m) => m.AdminQrCodesPage),
  'json-import': () =>
    import('./features/admin/json-import-page').then((m) => m.AdminJsonImportPage),
  'official-importer': () =>
    import('./features/admin/official-importer-page').then((m) => m.AdminOfficialImporterPage),
  'subscription-stats': () =>
    import('./features/admin/subscription-stats-page').then((m) => m.AdminSubscriptionStatsPage),
  investor: () =>
    import('./features/admin/investor-dashboard/investor-admin-page.component').then(
      (m) => m.InvestorAdminPageComponent,
    ),
  courses: () => import('./features/admin/courses-admin-page').then((m) => m.AdminCoursesPage),
  'mobile-app': () =>
    import('./features/admin/mobile-app-page').then((m) => m.AdminMobileAppPage),
  'courses/:courseId': () =>
    import('./features/admin/course-editor-page').then((m) => m.AdminCourseEditorPage),
  'courses/:courseId/students': () =>
    import('./features/admin/course-students-page').then((m) => m.AdminCourseStudentsPage),
  vocabulary: () =>
    import('./features/admin/vocabulary-import-page').then((m) => m.AdminVocabularyImportPage),
  'score-analytics': () =>
    import('./features/admin/score-analytics-page').then((m) => m.AdminScoreAnalyticsPage),
  traffic: () => import('./features/admin/traffic-page').then((m) => m.AdminTrafficPage),
  'ai-tagger': () => import('./features/admin/ai-tagger-page').then((m) => m.AdminAiTaggerPage),
  tests: () => import('./features/admin/tests-list-page').then((m) => m.AdminTestsListPage),
  'tests/new': () =>
    import('./features/admin/test-builder/test-builder-page').then((m) => m.AdminTestBuilderPage),
  'tests/:id': () =>
    import('./features/admin/test-builder/test-builder-page').then((m) => m.AdminTestBuilderPage),
  import: () =>
    import('./features/admin/import-questions-page').then((m) => m.AdminImportQuestionsPage),
  'create-test': () =>
    import('./features/admin/create-test/create-test-page').then((m) => m.AdminCreateTestPage),
  users: () => import('./features/admin/users-page').then((m) => m.AdminUsersPage),
  testers: () => import('./features/admin/testers-page').then((m) => m.AdminTestersPage),
  'account-generator': () =>
    import('./features/admin/account-generator-page').then((m) => m.AdminAccountGeneratorPage),
  'books/:bookId': () =>
    import('./features/admin/book-editor-page').then((m) => m.AdminBookEditorPage),
  groups: () => import('./features/admin/groups-admin-page').then((m) => m.AdminGroupsPage),
  counselors: () =>
    import('./features/admin/counselors-admin-page').then((m) => m.AdminCounselorsPage),
  'mock-sessions': () =>
    import('./features/admin/mock-sessions/mock-sessions-page').then(
      (m) => m.AdminMockSessionsPage,
    ),
  'mock-results': () =>
    import('./features/admin/mock-results-page').then((m) => m.AdminMockResultsPage),
  questions: () =>
    import('./features/admin/question-bank-page').then((m) => m.AdminQuestionBankPage),
  '': () => import('./features/admin/dashboard-page').then((m) => m.AdminDashboardPage),
};

const adminChild = (path: string): Route => {
  const loadComponent = ADMIN_ROUTES[path];
  return loadComponent ? { path, loadComponent } : soon(path);
};

const ADMIN_PATHS = [
  '',
  'tests',
  'tests/new',
  'tests/:id',
  'users',
  'testers',
  'account-generator',
  'questions',
  'import',
  'create-test',
  'score-analytics',
  'traffic',
  'ocr',
  'ocr/:jobId/review',
  'json-import',
  'courses',
  'mobile-app',
  'groups',
  'counselors',
  'courses/:courseId',
  'courses/:courseId/students',
  'books/:bookId',
  'mock-sessions',
  'mock-results',
  'vocabulary',
  'math-vocab',
  'qr-codes',
  'promo-codes',
  'manual-sales',
  'weekly-rating',
  'reports',
  'ai-tagger',
  'official-importer',
  'subscription-stats',
  'investor',
];

export const routes: Routes = [
  // Auth (public)
  {
    path: 'login',
    loadComponent: () => import('./features/auth/login-page').then((m) => m.LoginPage),
  },
  {
    path: 'register',
    loadComponent: () => import('./features/auth/register-page').then((m) => m.RegisterPage),
  },
  {
    path: 'forgot-password',
    loadComponent: () =>
      import('./features/auth/forgot-password-page').then((m) => m.ForgotPasswordPage),
  },
  {
    path: 'reset-password',
    loadComponent: () =>
      import('./features/auth/reset-password-page').then((m) => m.ResetPasswordPage),
  },
  // An investor's share link. No guard: the visitor has no account, the token in the fragment is
  // the credential, and the API checks it on every request.
  {
    path: 'investor',
    loadComponent: () =>
      import('./features/admin/investor-dashboard/investor-public-page.component').then(
        (m) => m.InvestorPublicPageComponent,
      ),
  },

  // A landing-page guest's paid order, before and after Payme. No guard: the code is the
  // credential, and the page works signed in or out.
  {
    path: 'claim',
    loadComponent: () => import('./features/public/claim-page').then((m) => m.ClaimPage),
  },
  {
    path: 'claim/:code',
    loadComponent: () => import('./features/public/claim-page').then((m) => m.ClaimPage),
  },

  // Public site
  {
    path: '',
    pathMatch: 'full',
    loadComponent: () => import('./features/public/landing-page').then((m) => m.LandingPage),
  },
  // The Instagram / Facebook ad landing page: one lead form, nothing else to click away to.
  {
    path: 'kurs',
    loadComponent: () => import('./features/public/ad-landing-page').then((m) => m.AdLandingPage),
  },
  {
    path: 'privacy',
    loadComponent: () => import('./features/public/privacy-page').then((m) => m.PrivacyPage),
  },
  {
    // A bulk email's footer link. The signed token in `?t=` is the credential; no guard.
    path: 'unsubscribe',
    loadComponent: () => import('./features/public/unsubscribe-page').then((m) => m.UnsubscribePage),
  },
  {
    path: 'return-policy',
    loadComponent: () =>
      import('./features/public/return-policy-page').then((m) => m.ReturnPolicyPage),
  },
  {
    path: 'trial/catalog',
    loadComponent: () =>
      import('./features/public/trial-catalog-page').then((m) => m.TrialCatalogPage),
  },
  {
    path: 'trial/exam',
    loadComponent: () => import('./features/public/trial-exam-page').then((m) => m.TrialExamPage),
  },
  {
    path: 'trial/results',
    loadComponent: () =>
      import('./features/public/trial-results-page').then((m) => m.TrialResultsPage),
  },
  {
    path: 'trial/review',
    loadComponent: () =>
      import('./features/public/trial-review-page').then((m) => m.TrialReviewPage),
  },
  { path: 'services', redirectTo: '', pathMatch: 'full' },

  // Teacher
  {
    path: 'teacher',
    loadComponent: () => import('./layout/teacher-shell').then((m) => m.TeacherShell),
    // Head counselors were given the teacher feature itself rather than a second copy of it:
    // the API scopes every group route to the caller's own rows, so the extra role is the
    // whole change. `homeFor('head_counselor')` still points at /counselor.
    canActivate: [roleGuard(['teacher', 'head_counselor', 'admin'])],
    children: [
      {
        path: '',
        loadComponent: () =>
          import('./features/teacher/teacher-dashboard-page').then((m) => m.TeacherDashboardPage),
      },
      {
        path: 'groups',
        loadComponent: () => import('./features/teacher/groups-page').then((m) => m.GroupsPage),
      },
      {
        path: 'groups/new',
        loadComponent: () =>
          import('./features/teacher/create-group-page').then((m) => m.CreateGroupPage),
      },
      {
        path: 'groups/:groupId',
        loadComponent: () =>
          import('./features/teacher/group-detail-page').then((m) => m.GroupDetailPage),
      },
    ],
  },

  // Exam runs full-screen, outside the student shell
  {
    path: 'exam/:attemptId',
    canActivate: [roleGuard(['student', 'offline_teacher', 'admin'])],
    loadComponent: () => import('./features/exam/exam-page').then((m) => m.ExamPage),
  },

  // Counselor
  {
    path: 'counselor',
    loadComponent: () => import('./layout/counselor-shell').then((m) => m.CounselorShell),
    canActivate: [roleGuard(['head_counselor', 'admin'])],
    children: [
      {
        path: '',
        loadComponent: () =>
          import('./features/counselor/counselor-dashboard-page').then(
            (m) => m.CounselorDashboardPage,
          ),
      },
      { path: 'classes', redirectTo: '/counselor', pathMatch: 'full' },
      {
        path: 'classes/:id',
        loadComponent: () =>
          import('./features/counselor/class-detail-page').then((m) => m.ClassDetailPage),
      },
    ],
  },

  // Admin
  {
    path: 'checker',
    canActivate: [roleGuard(['checker', 'admin'])],
    loadComponent: () => import('./features/checker/checker-page').then(m => m.CheckerPage),
  },
  {
    path: 'admin',
    loadComponent: () => import('./layout/admin-shell').then((m) => m.AdminShell),
    canActivate: [roleGuard(['admin'])],
    children: ADMIN_PATHS.map(adminChild),
  },

  // The CRM (still at /kassa, where cashiers already go): sales managers, the head manager, the
  // cashier and admin, each seeing what their role allows. Outside the admin panel.
  {
    path: 'kassa',
    canActivate: [roleGuard(['manager', 'head_manager', 'cashier', 'admin'])],
    loadChildren: () => import('./features/crm/crm.routes').then((m) => m.CRM_ROUTES),
  },

  // Student (the shell has no path prefix, exactly like the React layout route)
  {
    path: '',
    loadComponent: () => import('./layout/student-shell').then((m) => m.StudentShell),
    canActivate: [roleGuard(['student', 'offline_teacher', 'admin'])],
    children: STUDENT_PATHS.map(studentChild),
  },

  { path: '**', loadComponent: notFound },
];

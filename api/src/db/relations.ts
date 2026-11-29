import { relations } from "drizzle-orm/relations";
import { content_categories, organizations, classes, users, contents, domain_progress, leaderboard, notifications, organization_members, platform_analytics, refresh_tokens, student_analytics, study_plans, subscriptions, achievements, user_achievements, assignments, tests, class_students, content_progress, study_plan_tasks, test_modules, test_attempts, assignment_submissions, attempt_answers, questions, module_results, score_history, student_assignments, study_sessions, ocr_jobs, extracted_passages, ocr_job_pages, passages, extracted_questions, vocabulary_books, vocabulary_sets, vocabulary_words, vocabulary_progress, password_reset_tokens, courses, course_topics, topic_lessons, homework_pool, homework_attempts, homework_answers, course_enrollments, drill_attempts, teacher_groups, group_lessons, group_enrollments, group_test_access, telegram_connections, lesson_completions, math_vocab_units, math_vocab_words, math_vocab_attempts, user_reports, group_course_links, book_units, book_lesson_completions, book_lessons, book_unit_pool, trial_attempts, counselor_classes, counselor_class_members, promo_codes, payment_orders } from "./schema";

export const content_categoriesRelations = relations(content_categories, ({one, many}) => ({
	content_category: one(content_categories, {
		fields: [content_categories.parent_id],
		references: [content_categories.id],
		relationName: "content_categories_parent_id_content_categories_id"
	}),
	content_categories: many(content_categories, {
		relationName: "content_categories_parent_id_content_categories_id"
	}),
	contents: many(contents),
}));

export const classesRelations = relations(classes, ({one, many}) => ({
	organization: one(organizations, {
		fields: [classes.organization_id],
		references: [organizations.id]
	}),
	user: one(users, {
		fields: [classes.teacher_id],
		references: [users.id]
	}),
	assignments: many(assignments),
	class_students: many(class_students),
}));

export const organizationsRelations = relations(organizations, ({many}) => ({
	classes: many(classes),
	organization_members: many(organization_members),
	platform_analytics: many(platform_analytics),
	assignments: many(assignments),
}));

export const usersRelations = relations(users, ({many}) => ({
	classes: many(classes),
	domain_progresses: many(domain_progress),
	leaderboards: many(leaderboard),
	notifications: many(notifications),
	organization_members: many(organization_members),
	refresh_tokens: many(refresh_tokens),
	student_analytics: many(student_analytics),
	study_plans_created_by_id: many(study_plans, {
		relationName: "study_plans_created_by_id_users_id"
	}),
	study_plans_user_id: many(study_plans, {
		relationName: "study_plans_user_id_users_id"
	}),
	subscriptions: many(subscriptions),
	user_achievements: many(user_achievements),
	assignments: many(assignments),
	class_students: many(class_students),
	content_progresses: many(content_progress),
	test_attempts: many(test_attempts),
	assignment_submissions_graded_by_id: many(assignment_submissions, {
		relationName: "assignment_submissions_graded_by_id_users_id"
	}),
	assignment_submissions_student_id: many(assignment_submissions, {
		relationName: "assignment_submissions_student_id_users_id"
	}),
	score_histories: many(score_history),
	student_assignments: many(student_assignments),
	study_sessions: many(study_sessions),
	ocr_jobs: many(ocr_jobs),
	extracted_questions: many(extracted_questions),
	vocabulary_progresses: many(vocabulary_progress),
	password_reset_tokens: many(password_reset_tokens),
	homework_attempts: many(homework_attempts),
	course_enrollments_user_id: many(course_enrollments, {
		relationName: "course_enrollments_user_id_users_id"
	}),
	course_enrollments_enrolled_by_admin_id: many(course_enrollments, {
		relationName: "course_enrollments_enrolled_by_admin_id_users_id"
	}),
	drill_attempts: many(drill_attempts),
	teacher_groups: many(teacher_groups),
	group_enrollments: many(group_enrollments),
	telegram_connections: many(telegram_connections),
	lesson_completions: many(lesson_completions),
	math_vocab_attempts: many(math_vocab_attempts),
	user_reports: many(user_reports),
	book_lesson_completions: many(book_lesson_completions),
	trial_attempts: many(trial_attempts),
	counselor_class_members: many(counselor_class_members),
	counselor_classes: many(counselor_classes),
	promo_codes_used_by_user_id: many(promo_codes, {
		relationName: "promo_codes_used_by_user_id_users_id"
	}),
	promo_codes_created_by_user_id: many(promo_codes, {
		relationName: "promo_codes_created_by_user_id_users_id"
	}),
	payment_orders: many(payment_orders),
}));

export const contentsRelations = relations(contents, ({one, many}) => ({
	content_category: one(content_categories, {
		fields: [contents.category_id],
		references: [content_categories.id]
	}),
	content_progresses: many(content_progress),
	study_sessions: many(study_sessions),
}));

export const domain_progressRelations = relations(domain_progress, ({one}) => ({
	user: one(users, {
		fields: [domain_progress.user_id],
		references: [users.id]
	}),
}));

export const leaderboardRelations = relations(leaderboard, ({one}) => ({
	user: one(users, {
		fields: [leaderboard.user_id],
		references: [users.id]
	}),
}));

export const notificationsRelations = relations(notifications, ({one}) => ({
	user: one(users, {
		fields: [notifications.user_id],
		references: [users.id]
	}),
}));

export const organization_membersRelations = relations(organization_members, ({one}) => ({
	organization: one(organizations, {
		fields: [organization_members.organization_id],
		references: [organizations.id]
	}),
	user: one(users, {
		fields: [organization_members.user_id],
		references: [users.id]
	}),
}));

export const platform_analyticsRelations = relations(platform_analytics, ({one}) => ({
	organization: one(organizations, {
		fields: [platform_analytics.organization_id],
		references: [organizations.id]
	}),
}));

export const refresh_tokensRelations = relations(refresh_tokens, ({one}) => ({
	user: one(users, {
		fields: [refresh_tokens.user_id],
		references: [users.id]
	}),
}));

export const student_analyticsRelations = relations(student_analytics, ({one}) => ({
	user: one(users, {
		fields: [student_analytics.user_id],
		references: [users.id]
	}),
}));

export const study_plansRelations = relations(study_plans, ({one, many}) => ({
	user_created_by_id: one(users, {
		fields: [study_plans.created_by_id],
		references: [users.id],
		relationName: "study_plans_created_by_id_users_id"
	}),
	user_user_id: one(users, {
		fields: [study_plans.user_id],
		references: [users.id],
		relationName: "study_plans_user_id_users_id"
	}),
	study_plan_tasks: many(study_plan_tasks),
}));

export const subscriptionsRelations = relations(subscriptions, ({one}) => ({
	user: one(users, {
		fields: [subscriptions.user_id],
		references: [users.id]
	}),
}));

export const user_achievementsRelations = relations(user_achievements, ({one}) => ({
	achievement: one(achievements, {
		fields: [user_achievements.achievement_id],
		references: [achievements.id]
	}),
	user: one(users, {
		fields: [user_achievements.user_id],
		references: [users.id]
	}),
}));

export const achievementsRelations = relations(achievements, ({many}) => ({
	user_achievements: many(user_achievements),
}));

export const assignmentsRelations = relations(assignments, ({one, many}) => ({
	class: one(classes, {
		fields: [assignments.class_id],
		references: [classes.id]
	}),
	user: one(users, {
		fields: [assignments.created_by_id],
		references: [users.id]
	}),
	organization: one(organizations, {
		fields: [assignments.organization_id],
		references: [organizations.id]
	}),
	test: one(tests, {
		fields: [assignments.test_id],
		references: [tests.id]
	}),
	assignment_submissions: many(assignment_submissions),
	student_assignments: many(student_assignments),
}));

export const testsRelations = relations(tests, ({many}) => ({
	assignments: many(assignments),
	test_attempts: many(test_attempts),
	test_modules: many(test_modules),
	group_test_accesses: many(group_test_access),
	trial_attempts: many(trial_attempts),
}));

export const class_studentsRelations = relations(class_students, ({one}) => ({
	class: one(classes, {
		fields: [class_students.class_id],
		references: [classes.id]
	}),
	user: one(users, {
		fields: [class_students.student_id],
		references: [users.id]
	}),
}));

export const content_progressRelations = relations(content_progress, ({one}) => ({
	content: one(contents, {
		fields: [content_progress.content_id],
		references: [contents.id]
	}),
	user: one(users, {
		fields: [content_progress.user_id],
		references: [users.id]
	}),
}));

export const study_plan_tasksRelations = relations(study_plan_tasks, ({one}) => ({
	study_plan: one(study_plans, {
		fields: [study_plan_tasks.study_plan_id],
		references: [study_plans.id]
	}),
}));

export const test_attemptsRelations = relations(test_attempts, ({one, many}) => ({
	test_module: one(test_modules, {
		fields: [test_attempts.current_module_id],
		references: [test_modules.id]
	}),
	test: one(tests, {
		fields: [test_attempts.test_id],
		references: [tests.id]
	}),
	user: one(users, {
		fields: [test_attempts.user_id],
		references: [users.id]
	}),
	assignment_submissions: many(assignment_submissions),
	attempt_answers: many(attempt_answers),
	module_results: many(module_results),
	score_histories: many(score_history),
	study_sessions: many(study_sessions),
}));

export const test_modulesRelations = relations(test_modules, ({one, many}) => ({
	test_attempts: many(test_attempts),
	module_results: many(module_results),
	ocr_jobs: many(ocr_jobs),
	test: one(tests, {
		fields: [test_modules.test_id],
		references: [tests.id]
	}),
	questions: many(questions),
}));

export const assignment_submissionsRelations = relations(assignment_submissions, ({one}) => ({
	assignment: one(assignments, {
		fields: [assignment_submissions.assignment_id],
		references: [assignments.id]
	}),
	user_graded_by_id: one(users, {
		fields: [assignment_submissions.graded_by_id],
		references: [users.id],
		relationName: "assignment_submissions_graded_by_id_users_id"
	}),
	user_student_id: one(users, {
		fields: [assignment_submissions.student_id],
		references: [users.id],
		relationName: "assignment_submissions_student_id_users_id"
	}),
	test_attempt: one(test_attempts, {
		fields: [assignment_submissions.test_attempt_id],
		references: [test_attempts.id]
	}),
}));

export const attempt_answersRelations = relations(attempt_answers, ({one}) => ({
	test_attempt: one(test_attempts, {
		fields: [attempt_answers.attempt_id],
		references: [test_attempts.id]
	}),
	question: one(questions, {
		fields: [attempt_answers.question_id],
		references: [questions.id]
	}),
}));

export const questionsRelations = relations(questions, ({one, many}) => ({
	attempt_answers: many(attempt_answers),
	extracted_questions: many(extracted_questions),
	homework_pools: many(homework_pool),
	homework_answers: many(homework_answers),
	test_module: one(test_modules, {
		fields: [questions.module_id],
		references: [test_modules.id]
	}),
	passage: one(passages, {
		fields: [questions.passage_id],
		references: [passages.id]
	}),
	book_unit_pools: many(book_unit_pool),
}));

export const module_resultsRelations = relations(module_results, ({one}) => ({
	test_attempt: one(test_attempts, {
		fields: [module_results.attempt_id],
		references: [test_attempts.id]
	}),
	test_module: one(test_modules, {
		fields: [module_results.module_id],
		references: [test_modules.id]
	}),
}));

export const score_historyRelations = relations(score_history, ({one}) => ({
	test_attempt: one(test_attempts, {
		fields: [score_history.test_attempt_id],
		references: [test_attempts.id]
	}),
	user: one(users, {
		fields: [score_history.user_id],
		references: [users.id]
	}),
}));

export const student_assignmentsRelations = relations(student_assignments, ({one}) => ({
	assignment: one(assignments, {
		fields: [student_assignments.assignment_id],
		references: [assignments.id]
	}),
	user: one(users, {
		fields: [student_assignments.student_id],
		references: [users.id]
	}),
}));

export const study_sessionsRelations = relations(study_sessions, ({one}) => ({
	content: one(contents, {
		fields: [study_sessions.content_id],
		references: [contents.id]
	}),
	test_attempt: one(test_attempts, {
		fields: [study_sessions.test_attempt_id],
		references: [test_attempts.id]
	}),
	user: one(users, {
		fields: [study_sessions.user_id],
		references: [users.id]
	}),
}));

export const extracted_passagesRelations = relations(extracted_passages, ({one, many}) => ({
	ocr_job: one(ocr_jobs, {
		fields: [extracted_passages.job_id],
		references: [ocr_jobs.id]
	}),
	ocr_job_page: one(ocr_job_pages, {
		fields: [extracted_passages.source_page_id],
		references: [ocr_job_pages.id]
	}),
	passage: one(passages, {
		fields: [extracted_passages.imported_passage_id],
		references: [passages.id]
	}),
	extracted_questions: many(extracted_questions),
}));

export const ocr_jobsRelations = relations(ocr_jobs, ({one, many}) => ({
	extracted_passages: many(extracted_passages),
	ocr_job_pages: many(ocr_job_pages),
	user: one(users, {
		fields: [ocr_jobs.user_id],
		references: [users.id]
	}),
	test_module: one(test_modules, {
		fields: [ocr_jobs.target_module_id],
		references: [test_modules.id]
	}),
	extracted_questions: many(extracted_questions),
}));

export const ocr_job_pagesRelations = relations(ocr_job_pages, ({one, many}) => ({
	extracted_passages: many(extracted_passages),
	ocr_job: one(ocr_jobs, {
		fields: [ocr_job_pages.job_id],
		references: [ocr_jobs.id]
	}),
	extracted_questions: many(extracted_questions),
}));

export const passagesRelations = relations(passages, ({many}) => ({
	extracted_passages: many(extracted_passages),
	questions: many(questions),
}));

export const extracted_questionsRelations = relations(extracted_questions, ({one}) => ({
	ocr_job: one(ocr_jobs, {
		fields: [extracted_questions.job_id],
		references: [ocr_jobs.id]
	}),
	ocr_job_page: one(ocr_job_pages, {
		fields: [extracted_questions.source_page_id],
		references: [ocr_job_pages.id]
	}),
	user: one(users, {
		fields: [extracted_questions.reviewed_by_id],
		references: [users.id]
	}),
	question: one(questions, {
		fields: [extracted_questions.imported_question_id],
		references: [questions.id]
	}),
	extracted_passage: one(extracted_passages, {
		fields: [extracted_questions.extracted_passage_id],
		references: [extracted_passages.id]
	}),
}));

export const vocabulary_setsRelations = relations(vocabulary_sets, ({one, many}) => ({
	vocabulary_book: one(vocabulary_books, {
		fields: [vocabulary_sets.book_id],
		references: [vocabulary_books.id]
	}),
	vocabulary_words: many(vocabulary_words),
	vocabulary_progresses: many(vocabulary_progress),
}));

export const vocabulary_booksRelations = relations(vocabulary_books, ({many}) => ({
	vocabulary_sets: many(vocabulary_sets),
}));

export const vocabulary_wordsRelations = relations(vocabulary_words, ({one}) => ({
	vocabulary_set: one(vocabulary_sets, {
		fields: [vocabulary_words.set_id],
		references: [vocabulary_sets.id]
	}),
}));

export const vocabulary_progressRelations = relations(vocabulary_progress, ({one}) => ({
	vocabulary_set: one(vocabulary_sets, {
		fields: [vocabulary_progress.set_id],
		references: [vocabulary_sets.id]
	}),
	user: one(users, {
		fields: [vocabulary_progress.user_id],
		references: [users.id]
	}),
}));

export const password_reset_tokensRelations = relations(password_reset_tokens, ({one}) => ({
	user: one(users, {
		fields: [password_reset_tokens.user_id],
		references: [users.id]
	}),
}));

export const course_topicsRelations = relations(course_topics, ({one, many}) => ({
	course: one(courses, {
		fields: [course_topics.course_id],
		references: [courses.id]
	}),
	topic_lessons: many(topic_lessons),
	homework_pools: many(homework_pool),
	homework_attempts: many(homework_attempts),
	book_units: many(book_units),
}));

export const coursesRelations = relations(courses, ({many}) => ({
	course_topics: many(course_topics),
	course_enrollments: many(course_enrollments),
	teacher_groups: many(teacher_groups),
	group_course_links: many(group_course_links),
}));

export const topic_lessonsRelations = relations(topic_lessons, ({one, many}) => ({
	course_topic: one(course_topics, {
		fields: [topic_lessons.topic_id],
		references: [course_topics.id]
	}),
	lesson_completions: many(lesson_completions),
}));

export const homework_poolRelations = relations(homework_pool, ({one}) => ({
	course_topic: one(course_topics, {
		fields: [homework_pool.topic_id],
		references: [course_topics.id]
	}),
	question: one(questions, {
		fields: [homework_pool.question_id],
		references: [questions.id]
	}),
}));

export const homework_attemptsRelations = relations(homework_attempts, ({one, many}) => ({
	user: one(users, {
		fields: [homework_attempts.user_id],
		references: [users.id]
	}),
	course_topic: one(course_topics, {
		fields: [homework_attempts.topic_id],
		references: [course_topics.id]
	}),
	homework_answers: many(homework_answers),
}));

export const homework_answersRelations = relations(homework_answers, ({one}) => ({
	homework_attempt: one(homework_attempts, {
		fields: [homework_answers.attempt_id],
		references: [homework_attempts.id]
	}),
	question: one(questions, {
		fields: [homework_answers.question_id],
		references: [questions.id]
	}),
}));

export const course_enrollmentsRelations = relations(course_enrollments, ({one}) => ({
	user_user_id: one(users, {
		fields: [course_enrollments.user_id],
		references: [users.id],
		relationName: "course_enrollments_user_id_users_id"
	}),
	course: one(courses, {
		fields: [course_enrollments.course_id],
		references: [courses.id]
	}),
	user_enrolled_by_admin_id: one(users, {
		fields: [course_enrollments.enrolled_by_admin_id],
		references: [users.id],
		relationName: "course_enrollments_enrolled_by_admin_id_users_id"
	}),
}));

export const drill_attemptsRelations = relations(drill_attempts, ({one}) => ({
	user: one(users, {
		fields: [drill_attempts.user_id],
		references: [users.id]
	}),
}));

export const teacher_groupsRelations = relations(teacher_groups, ({one, many}) => ({
	user: one(users, {
		fields: [teacher_groups.teacher_id],
		references: [users.id]
	}),
	course: one(courses, {
		fields: [teacher_groups.course_id],
		references: [courses.id]
	}),
	group_lessons: many(group_lessons),
	group_enrollments: many(group_enrollments),
	group_test_accesses: many(group_test_access),
	group_course_links: many(group_course_links),
}));

export const group_lessonsRelations = relations(group_lessons, ({one}) => ({
	teacher_group: one(teacher_groups, {
		fields: [group_lessons.group_id],
		references: [teacher_groups.id]
	}),
}));

export const group_enrollmentsRelations = relations(group_enrollments, ({one}) => ({
	teacher_group: one(teacher_groups, {
		fields: [group_enrollments.group_id],
		references: [teacher_groups.id]
	}),
	user: one(users, {
		fields: [group_enrollments.student_id],
		references: [users.id]
	}),
}));

export const group_test_accessRelations = relations(group_test_access, ({one}) => ({
	teacher_group: one(teacher_groups, {
		fields: [group_test_access.group_id],
		references: [teacher_groups.id]
	}),
	test: one(tests, {
		fields: [group_test_access.test_id],
		references: [tests.id]
	}),
}));

export const telegram_connectionsRelations = relations(telegram_connections, ({one}) => ({
	user: one(users, {
		fields: [telegram_connections.user_id],
		references: [users.id]
	}),
}));

export const lesson_completionsRelations = relations(lesson_completions, ({one}) => ({
	user: one(users, {
		fields: [lesson_completions.user_id],
		references: [users.id]
	}),
	topic_lesson: one(topic_lessons, {
		fields: [lesson_completions.lesson_id],
		references: [topic_lessons.id]
	}),
}));

export const math_vocab_wordsRelations = relations(math_vocab_words, ({one}) => ({
	math_vocab_unit: one(math_vocab_units, {
		fields: [math_vocab_words.unit_id],
		references: [math_vocab_units.id]
	}),
}));

export const math_vocab_unitsRelations = relations(math_vocab_units, ({many}) => ({
	math_vocab_words: many(math_vocab_words),
	math_vocab_attempts: many(math_vocab_attempts),
}));

export const math_vocab_attemptsRelations = relations(math_vocab_attempts, ({one}) => ({
	user: one(users, {
		fields: [math_vocab_attempts.user_id],
		references: [users.id]
	}),
	math_vocab_unit: one(math_vocab_units, {
		fields: [math_vocab_attempts.unit_id],
		references: [math_vocab_units.id]
	}),
}));

export const user_reportsRelations = relations(user_reports, ({one}) => ({
	user: one(users, {
		fields: [user_reports.user_id],
		references: [users.id]
	}),
}));

export const group_course_linksRelations = relations(group_course_links, ({one}) => ({
	teacher_group: one(teacher_groups, {
		fields: [group_course_links.group_id],
		references: [teacher_groups.id]
	}),
	course: one(courses, {
		fields: [group_course_links.course_id],
		references: [courses.id]
	}),
}));

export const book_unitsRelations = relations(book_units, ({one, many}) => ({
	course_topic: one(course_topics, {
		fields: [book_units.topic_id],
		references: [course_topics.id]
	}),
	book_unit_pools: many(book_unit_pool),
	book_lessons: many(book_lessons),
}));

export const book_lesson_completionsRelations = relations(book_lesson_completions, ({one}) => ({
	user: one(users, {
		fields: [book_lesson_completions.user_id],
		references: [users.id]
	}),
	book_lesson: one(book_lessons, {
		fields: [book_lesson_completions.lesson_id],
		references: [book_lessons.id]
	}),
}));

export const book_lessonsRelations = relations(book_lessons, ({one, many}) => ({
	book_lesson_completions: many(book_lesson_completions),
	book_unit: one(book_units, {
		fields: [book_lessons.unit_id],
		references: [book_units.id]
	}),
}));

export const book_unit_poolRelations = relations(book_unit_pool, ({one}) => ({
	book_unit: one(book_units, {
		fields: [book_unit_pool.unit_id],
		references: [book_units.id]
	}),
	question: one(questions, {
		fields: [book_unit_pool.question_id],
		references: [questions.id]
	}),
}));

export const trial_attemptsRelations = relations(trial_attempts, ({one}) => ({
	test: one(tests, {
		fields: [trial_attempts.test_id],
		references: [tests.id]
	}),
	user: one(users, {
		fields: [trial_attempts.user_id],
		references: [users.id]
	}),
}));

export const counselor_class_membersRelations = relations(counselor_class_members, ({one}) => ({
	counselor_class: one(counselor_classes, {
		fields: [counselor_class_members.class_id],
		references: [counselor_classes.id]
	}),
	user: one(users, {
		fields: [counselor_class_members.student_id],
		references: [users.id]
	}),
}));

export const counselor_classesRelations = relations(counselor_classes, ({one, many}) => ({
	counselor_class_members: many(counselor_class_members),
	user: one(users, {
		fields: [counselor_classes.counselor_id],
		references: [users.id]
	}),
}));

export const promo_codesRelations = relations(promo_codes, ({one, many}) => ({
	user_used_by_user_id: one(users, {
		fields: [promo_codes.used_by_user_id],
		references: [users.id],
		relationName: "promo_codes_used_by_user_id_users_id"
	}),
	user_created_by_user_id: one(users, {
		fields: [promo_codes.created_by_user_id],
		references: [users.id],
		relationName: "promo_codes_created_by_user_id_users_id"
	}),
	payment_orders: many(payment_orders),
}));

export const payment_ordersRelations = relations(payment_orders, ({one}) => ({
	user: one(users, {
		fields: [payment_orders.user_id],
		references: [users.id]
	}),
	promo_code: one(promo_codes, {
		fields: [payment_orders.promo_code_id],
		references: [promo_codes.id]
	}),
}));
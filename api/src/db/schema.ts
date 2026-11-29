import { customType, pgTable, varchar, check, index, uniqueIndex, foreignKey, unique, serial, text, integer, timestamp, jsonb, boolean, doublePrecision, json, date, bigint, smallint, pgEnum } from "drizzle-orm/pg-core"

/** Postgres bytea — drizzle-kit pull cannot express it, so it is declared here by hand. */
const bytea = customType<{ data: Uint8Array; driverData: Uint8Array }>({
	dataType() {
		return "bytea";
	},
});
import { sql } from "drizzle-orm"

export const attemptstatus = pgEnum("attemptstatus", ['IN_PROGRESS', 'COMPLETED', 'ABANDONED', 'TIMED_OUT'])
export const contenttype = pgEnum("contenttype", ['VIDEO', 'ARTICLE', 'PRACTICE', 'LESSON'])
export const moduledifficulty = pgEnum("moduledifficulty", ['STANDARD', 'EASIER', 'HARDER'])
export const ocrjobstatus = pgEnum("ocrjobstatus", ['pending', 'uploading', 'processing', 'structuring', 'review', 'importing', 'completed', 'failed', 'cancelled', 'analyzing', 'extracting', 'validating'])
export const ocrprovider = pgEnum("ocrprovider", ['deepinfra', 'openai', 'hybrid', 'replicate', 'openrouter', 'google'])
export const questiondifficulty = pgEnum("questiondifficulty", ['EASY', 'MEDIUM', 'HARD'])
export const questiondomain = pgEnum("questiondomain", ['CRAFT_AND_STRUCTURE', 'INFORMATION_AND_IDEAS', 'STANDARD_ENGLISH_CONVENTIONS', 'EXPRESSION_OF_IDEAS', 'ALGEBRA', 'ADVANCED_MATH', 'PROBLEM_SOLVING_DATA_ANALYSIS', 'GEOMETRY_TRIGONOMETRY'])
export const questionreviewstatus = pgEnum("questionreviewstatus", ['pending', 'approved', 'rejected', 'needs_edit', 'imported'])
export const questiontype = pgEnum("questiontype", ['MULTIPLE_CHOICE', 'MULTIPLE_CHOICE_MATH', 'STUDENT_PRODUCED_RESPONSE'])
export const satmodule = pgEnum("satmodule", ['MODULE_1', 'MODULE_2'])
export const satsection = pgEnum("satsection", ['READING_WRITING', 'MATH'])
export const subscriptionplan = pgEnum("subscriptionplan", ['FREE', 'BASIC', 'PREMIUM'])
export const subscriptionstatus = pgEnum("subscriptionstatus", ['ACTIVE', 'EXPIRED', 'CANCELLED', 'PENDING'])
export const testtype = pgEnum("testtype", ['FULL_TEST', 'SECTION_TEST', 'MODULE_TEST', 'MINI_TEST'])
export const userrole = pgEnum("userrole", ['STUDENT', 'TEACHER', 'ADMIN', 'HEAD_COUNSELOR', 'CASHIER', 'OFFLINE_TEACHER', 'MANAGER', 'HEAD_MANAGER', 'CHECKER'])


export const alembic_version = pgTable("alembic_version", {
	version_num: varchar({ length: 32 }).primaryKey().notNull(),
});

export const content_categories = pgTable("content_categories", {
	id: serial().primaryKey().notNull(),
	name: varchar({ length: 255 }).notNull(),
	slug: varchar({ length: 255 }).notNull(),
	description: text(),
	icon: varchar({ length: 100 }),
	section: satsection(),
	domain: questiondomain(),
	parent_id: integer(),
	order_index: integer().notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("ix_content_categories_id").using("btree", table.id.asc().nullsLast().op("int4_ops")),
	index("ix_content_categories_parent_id").using("btree", table.parent_id.asc().nullsLast().op("int4_ops")),
	uniqueIndex("ix_content_categories_slug").using("btree", table.slug.asc().nullsLast().op("text_ops")),
	foreignKey({
			columns: [table.parent_id],
			foreignColumns: [table.id],
			name: "content_categories_parent_id_fkey"
		}).onDelete("set null"),
	unique("content_categories_name_key").on(table.name),
]);

export const organizations = pgTable("organizations", {
	id: serial().primaryKey().notNull(),
	name: varchar({ length: 255 }).notNull(),
	slug: varchar({ length: 255 }).notNull(),
	description: text(),
	logo_url: varchar({ length: 500 }),
	website: varchar({ length: 500 }),
	org_type: varchar({ length: 50 }).notNull(),
	email: varchar({ length: 255 }),
	phone: varchar({ length: 50 }),
	address: text(),
	settings: jsonb(),
	max_students: integer(),
	max_teachers: integer(),
	is_active: boolean().notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("ix_organizations_id").using("btree", table.id.asc().nullsLast().op("int4_ops")),
	uniqueIndex("ix_organizations_slug").using("btree", table.slug.asc().nullsLast().op("text_ops")),
]);

export const classes = pgTable("classes", {
	id: serial().primaryKey().notNull(),
	organization_id: integer().notNull(),
	name: varchar({ length: 255 }).notNull(),
	description: text(),
	teacher_id: integer(),
	schedule: varchar({ length: 255 }),
	start_date: timestamp({ withTimezone: true, mode: 'string' }),
	end_date: timestamp({ withTimezone: true, mode: 'string' }),
	is_active: boolean().notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("ix_classes_id").using("btree", table.id.asc().nullsLast().op("int4_ops")),
	index("ix_classes_organization_id").using("btree", table.organization_id.asc().nullsLast().op("int4_ops")),
	index("ix_classes_teacher_id").using("btree", table.teacher_id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.organization_id],
			foreignColumns: [organizations.id],
			name: "classes_organization_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.teacher_id],
			foreignColumns: [users.id],
			name: "classes_teacher_id_fkey"
		}).onDelete("set null"),
]);

export const contents = pgTable("contents", {
	id: serial().primaryKey().notNull(),
	title: varchar({ length: 255 }).notNull(),
	slug: varchar({ length: 255 }).notNull(),
	description: text(),
	content_type: contenttype().notNull(),
	category_id: integer(),
	body: text(),
	video_url: varchar({ length: 500 }),
	video_duration_seconds: integer(),
	video_thumbnail_url: varchar({ length: 500 }),
	resources: jsonb(),
	section: satsection(),
	domain: questiondomain(),
	skill_tags: jsonb(),
	is_published: boolean().notNull(),
	is_premium: boolean().notNull(),
	order_index: integer().notNull(),
	estimated_time_minutes: integer(),
	related_question_ids: jsonb(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("ix_contents_category_id").using("btree", table.category_id.asc().nullsLast().op("int4_ops")),
	index("ix_contents_id").using("btree", table.id.asc().nullsLast().op("int4_ops")),
	uniqueIndex("ix_contents_slug").using("btree", table.slug.asc().nullsLast().op("text_ops")),
	foreignKey({
			columns: [table.category_id],
			foreignColumns: [content_categories.id],
			name: "contents_category_id_fkey"
		}).onDelete("set null"),
]);

export const domain_progress = pgTable("domain_progress", {
	id: serial().primaryKey().notNull(),
	user_id: integer().notNull(),
	domain: varchar({ length: 100 }).notNull(),
	section: varchar({ length: 50 }).notNull(),
	total_questions: integer().notNull(),
	correct_answers: integer().notNull(),
	accuracy: doublePrecision().notNull(),
	accuracy_trend: varchar({ length: 20 }),
	recent_results: jsonb(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("ix_domain_progress_id").using("btree", table.id.asc().nullsLast().op("int4_ops")),
	index("ix_domain_progress_user_id").using("btree", table.user_id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.user_id],
			foreignColumns: [users.id],
			name: "domain_progress_user_id_fkey"
		}).onDelete("cascade"),
]);

export const leaderboard = pgTable("leaderboard", {
	id: serial().primaryKey().notNull(),
	user_id: integer().notNull(),
	scope_type: varchar({ length: 20 }).notNull(),
	scope_id: integer(),
	period_type: varchar({ length: 20 }).notNull(),
	rank: integer().notNull(),
	score: integer().notNull(),
	tests_completed: integer().notNull(),
	study_time_minutes: integer().notNull(),
	average_accuracy: doublePrecision(),
	period_start: timestamp({ withTimezone: true, mode: 'string' }).notNull(),
	period_end: timestamp({ withTimezone: true, mode: 'string' }).notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("ix_leaderboard_id").using("btree", table.id.asc().nullsLast().op("int4_ops")),
	index("ix_leaderboard_user_id").using("btree", table.user_id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.user_id],
			foreignColumns: [users.id],
			name: "leaderboard_user_id_fkey"
		}).onDelete("cascade"),
]);

export const notifications = pgTable("notifications", {
	id: serial().primaryKey().notNull(),
	user_id: integer().notNull(),
	title: varchar({ length: 255 }).notNull(),
	message: text().notNull(),
	notification_type: varchar({ length: 50 }).notNull(),
	action_url: varchar({ length: 500 }),
	is_read: boolean().notNull(),
	read_at: timestamp({ withTimezone: true, mode: 'string' }),
	related_type: varchar({ length: 50 }),
	related_id: integer(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("ix_notifications_id").using("btree", table.id.asc().nullsLast().op("int4_ops")),
	index("ix_notifications_user_id").using("btree", table.user_id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.user_id],
			foreignColumns: [users.id],
			name: "notifications_user_id_fkey"
		}).onDelete("cascade"),
]);

export const organization_members = pgTable("organization_members", {
	id: serial().primaryKey().notNull(),
	organization_id: integer().notNull(),
	user_id: integer().notNull(),
	role: varchar({ length: 50 }).notNull(),
	parent_name: varchar({ length: 255 }),
	parent_email: varchar({ length: 255 }),
	parent_phone: varchar({ length: 50 }),
	grade_level: integer(),
	target_score: integer(),
	test_date: timestamp({ withTimezone: true, mode: 'string' }),
	is_active: boolean().notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("ix_organization_members_id").using("btree", table.id.asc().nullsLast().op("int4_ops")),
	index("ix_organization_members_organization_id").using("btree", table.organization_id.asc().nullsLast().op("int4_ops")),
	index("ix_organization_members_user_id").using("btree", table.user_id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.organization_id],
			foreignColumns: [organizations.id],
			name: "organization_members_organization_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.user_id],
			foreignColumns: [users.id],
			name: "organization_members_user_id_fkey"
		}).onDelete("cascade"),
	unique("uq_org_user").on(table.organization_id, table.user_id),
]);

export const platform_analytics = pgTable("platform_analytics", {
	id: serial().primaryKey().notNull(),
	period_type: varchar({ length: 20 }).notNull(),
	period_start: timestamp({ withTimezone: true, mode: 'string' }).notNull(),
	period_end: timestamp({ withTimezone: true, mode: 'string' }).notNull(),
	organization_id: integer(),
	total_users: integer().notNull(),
	new_users: integer().notNull(),
	active_users: integer().notNull(),
	engaged_users: integer().notNull(),
	tests_started: integer().notNull(),
	tests_completed: integer().notNull(),
	average_score: doublePrecision(),
	content_views: integer().notNull(),
	content_completions: integer().notNull(),
	total_study_minutes: integer().notNull(),
	total_questions_answered: integer().notNull(),
	score_distribution: jsonb(),
	domain_accuracy: jsonb(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("ix_platform_analytics_id").using("btree", table.id.asc().nullsLast().op("int4_ops")),
	index("ix_platform_analytics_organization_id").using("btree", table.organization_id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.organization_id],
			foreignColumns: [organizations.id],
			name: "platform_analytics_organization_id_fkey"
		}).onDelete("cascade"),
]);

export const refresh_tokens = pgTable("refresh_tokens", {
	id: serial().primaryKey().notNull(),
	user_id: integer().notNull(),
	token_hash: varchar({ length: 255 }).notNull(),
	expires_at: timestamp({ withTimezone: true, mode: 'string' }).notNull(),
	revoked: boolean().notNull(),
	revoked_at: timestamp({ withTimezone: true, mode: 'string' }),
	user_agent: text(),
	ip_address: varchar({ length: 45 }),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("ix_refresh_tokens_id").using("btree", table.id.asc().nullsLast().op("int4_ops")),
	uniqueIndex("ix_refresh_tokens_token_hash").using("btree", table.token_hash.asc().nullsLast().op("text_ops")),
	index("ix_refresh_tokens_user_id").using("btree", table.user_id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.user_id],
			foreignColumns: [users.id],
			name: "refresh_tokens_user_id_fkey"
		}).onDelete("cascade"),
]);

export const student_analytics = pgTable("student_analytics", {
	id: serial().primaryKey().notNull(),
	user_id: integer().notNull(),
	total_tests_taken: integer().notNull(),
	total_questions_answered: integer().notNull(),
	total_study_time_minutes: integer().notNull(),
	first_score: integer(),
	highest_score: integer(),
	latest_score: integer(),
	average_score: doublePrecision(),
	score_improvement: integer(),
	reading_writing_avg: doublePrecision(),
	math_avg: doublePrecision(),
	domain_performance: jsonb(),
	skill_performance: jsonb(),
	weak_domains: jsonb(),
	weak_skills: jsonb(),
	strong_domains: jsonb(),
	strong_skills: jsonb(),
	avg_time_per_question_seconds: doublePrecision(),
	avg_time_per_test_minutes: doublePrecision(),
	current_streak_days: integer().notNull(),
	longest_streak_days: integer().notNull(),
	last_activity_date: timestamp({ withTimezone: true, mode: 'string' }),
	predicted_score: integer(),
	last_calculated_at: timestamp({ withTimezone: true, mode: 'string' }).notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("ix_student_analytics_id").using("btree", table.id.asc().nullsLast().op("int4_ops")),
	uniqueIndex("ix_student_analytics_user_id").using("btree", table.user_id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.user_id],
			foreignColumns: [users.id],
			name: "student_analytics_user_id_fkey"
		}).onDelete("cascade"),
]);

export const study_plans = pgTable("study_plans", {
	id: serial().primaryKey().notNull(),
	user_id: integer().notNull(),
	title: varchar({ length: 255 }).notNull(),
	description: text(),
	target_score: integer(),
	target_date: timestamp({ withTimezone: true, mode: 'string' }),
	focus_domains: jsonb(),
	focus_skills: jsonb(),
	weekly_schedule: jsonb(),
	total_tasks: integer().notNull(),
	completed_tasks: integer().notNull(),
	is_active: boolean().notNull(),
	created_by_id: integer(),
	is_ai_generated: boolean().notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("ix_study_plans_id").using("btree", table.id.asc().nullsLast().op("int4_ops")),
	index("ix_study_plans_user_id").using("btree", table.user_id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.created_by_id],
			foreignColumns: [users.id],
			name: "study_plans_created_by_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.user_id],
			foreignColumns: [users.id],
			name: "study_plans_user_id_fkey"
		}).onDelete("cascade"),
]);

export const subscriptions = pgTable("subscriptions", {
	id: serial().primaryKey().notNull(),
	user_id: integer().notNull(),
	plan: subscriptionplan().notNull(),
	status: subscriptionstatus().notNull(),
	starts_at: timestamp({ withTimezone: true, mode: 'string' }),
	expires_at: timestamp({ withTimezone: true, mode: 'string' }),
	payment_reference: varchar({ length: 255 }),
	payment_provider: varchar({ length: 50 }),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("ix_subscriptions_id").using("btree", table.id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.user_id],
			foreignColumns: [users.id],
			name: "subscriptions_user_id_fkey"
		}).onDelete("cascade"),
	unique("subscriptions_user_id_key").on(table.user_id),
]);

export const achievements = pgTable("achievements", {
	id: serial().primaryKey().notNull(),
	code: varchar({ length: 100 }).notNull(),
	name: varchar({ length: 255 }).notNull(),
	description: text().notNull(),
	icon: varchar({ length: 100 }),
	requirement_type: varchar({ length: 50 }).notNull(),
	requirement_value: integer().notNull(),
	requirement_domain: varchar({ length: 100 }),
	points: integer().notNull(),
	is_active: boolean().notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("ix_achievements_id").using("btree", table.id.asc().nullsLast().op("int4_ops")),
	unique("achievements_code_key").on(table.code),
]);

export const user_achievements = pgTable("user_achievements", {
	id: serial().primaryKey().notNull(),
	user_id: integer().notNull(),
	achievement_id: integer().notNull(),
	earned_at: timestamp({ withTimezone: true, mode: 'string' }).notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("ix_user_achievements_achievement_id").using("btree", table.achievement_id.asc().nullsLast().op("int4_ops")),
	index("ix_user_achievements_id").using("btree", table.id.asc().nullsLast().op("int4_ops")),
	index("ix_user_achievements_user_id").using("btree", table.user_id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.achievement_id],
			foreignColumns: [achievements.id],
			name: "user_achievements_achievement_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.user_id],
			foreignColumns: [users.id],
			name: "user_achievements_user_id_fkey"
		}).onDelete("cascade"),
]);

export const assignments = pgTable("assignments", {
	id: serial().primaryKey().notNull(),
	organization_id: integer().notNull(),
	title: varchar({ length: 255 }).notNull(),
	description: text(),
	created_by_id: integer(),
	class_id: integer(),
	assignment_type: varchar({ length: 50 }).notNull(),
	test_id: integer(),
	content_ids: jsonb(),
	due_date: timestamp({ withTimezone: true, mode: 'string' }),
	allow_late_submission: boolean().notNull(),
	max_attempts: integer(),
	is_published: boolean().notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("ix_assignments_class_id").using("btree", table.class_id.asc().nullsLast().op("int4_ops")),
	index("ix_assignments_created_by_id").using("btree", table.created_by_id.asc().nullsLast().op("int4_ops")),
	index("ix_assignments_id").using("btree", table.id.asc().nullsLast().op("int4_ops")),
	index("ix_assignments_organization_id").using("btree", table.organization_id.asc().nullsLast().op("int4_ops")),
	index("ix_assignments_test_id").using("btree", table.test_id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.class_id],
			foreignColumns: [classes.id],
			name: "assignments_class_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.created_by_id],
			foreignColumns: [users.id],
			name: "assignments_created_by_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.organization_id],
			foreignColumns: [organizations.id],
			name: "assignments_organization_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.test_id],
			foreignColumns: [tests.id],
			name: "assignments_test_id_fkey"
		}).onDelete("set null"),
]);

export const class_students = pgTable("class_students", {
	id: serial().primaryKey().notNull(),
	class_id: integer().notNull(),
	student_id: integer().notNull(),
	enrolled_at: timestamp({ withTimezone: true, mode: 'string' }).notNull(),
	is_active: boolean().notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("ix_class_students_class_id").using("btree", table.class_id.asc().nullsLast().op("int4_ops")),
	index("ix_class_students_id").using("btree", table.id.asc().nullsLast().op("int4_ops")),
	index("ix_class_students_student_id").using("btree", table.student_id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.class_id],
			foreignColumns: [classes.id],
			name: "class_students_class_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.student_id],
			foreignColumns: [users.id],
			name: "class_students_student_id_fkey"
		}).onDelete("cascade"),
	unique("uq_class_student").on(table.class_id, table.student_id),
]);

export const content_progress = pgTable("content_progress", {
	id: serial().primaryKey().notNull(),
	user_id: integer().notNull(),
	content_id: integer().notNull(),
	is_completed: boolean().notNull(),
	completed_at: timestamp({ withTimezone: true, mode: 'string' }),
	progress_percent: integer().notNull(),
	last_position_seconds: integer().notNull(),
	total_time_seconds: integer().notNull(),
	notes: text(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("ix_content_progress_content_id").using("btree", table.content_id.asc().nullsLast().op("int4_ops")),
	index("ix_content_progress_id").using("btree", table.id.asc().nullsLast().op("int4_ops")),
	index("ix_content_progress_user_id").using("btree", table.user_id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.content_id],
			foreignColumns: [contents.id],
			name: "content_progress_content_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.user_id],
			foreignColumns: [users.id],
			name: "content_progress_user_id_fkey"
		}).onDelete("cascade"),
	unique("uq_user_content_progress").on(table.user_id, table.content_id),
]);

export const passages = pgTable("passages", {
	id: serial().primaryKey().notNull(),
	title: varchar({ length: 255 }),
	content: text().notNull(),
	source: varchar({ length: 255 }),
	author: varchar({ length: 255 }),
	word_count: integer(),
	figures: jsonb(),
	genre: varchar({ length: 100 }),
	topic_tags: jsonb(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("ix_passages_id").using("btree", table.id.asc().nullsLast().op("int4_ops")),
]);

export const study_plan_tasks = pgTable("study_plan_tasks", {
	id: serial().primaryKey().notNull(),
	study_plan_id: integer().notNull(),
	title: varchar({ length: 255 }).notNull(),
	description: text(),
	task_type: varchar({ length: 50 }).notNull(),
	target_id: integer(),
	due_date: timestamp({ withTimezone: true, mode: 'string' }),
	day_of_week: integer(),
	order_index: integer().notNull(),
	estimated_minutes: integer(),
	is_completed: boolean().notNull(),
	completed_at: timestamp({ withTimezone: true, mode: 'string' }),
	domain: varchar({ length: 100 }),
	skills: jsonb(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("ix_study_plan_tasks_id").using("btree", table.id.asc().nullsLast().op("int4_ops")),
	index("ix_study_plan_tasks_study_plan_id").using("btree", table.study_plan_id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.study_plan_id],
			foreignColumns: [study_plans.id],
			name: "study_plan_tasks_study_plan_id_fkey"
		}).onDelete("cascade"),
]);

export const test_attempts = pgTable("test_attempts", {
	id: serial().primaryKey().notNull(),
	user_id: integer().notNull(),
	test_id: integer().notNull(),
	status: attemptstatus().notNull(),
	started_at: timestamp({ withTimezone: true, mode: 'string' }).notNull(),
	completed_at: timestamp({ withTimezone: true, mode: 'string' }),
	current_module_id: integer(),
	current_question_number: integer().notNull(),
	time_spent_per_module: jsonb(),
	reading_writing_raw_score: integer(),
	math_raw_score: integer(),
	reading_writing_scaled_score: integer(),
	math_scaled_score: integer(),
	total_score: integer(),
	percentile: doublePrecision(),
	domain_breakdown: jsonb(),
	// The parent link, and the two dates that can switch it off. Added by the migration in the
	// push before this one, alone, for the reason spelled out on users.is_preview.
	//
	// 22 base64url characters from tokenUrlsafe(16), so 128 bits - and every character of that
	// alphabet is in GSM-7, so a link pasted into an SMS cannot silently promote the whole
	// message to UCS-2 and halve how much of it fits in one part.
	share_token: varchar({ length: 64 }),
	share_expires_at: timestamp({ withTimezone: true, mode: 'string' }),
	share_revoked_at: timestamp({ withTimezone: true, mode: 'string' }),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("ix_test_attempts_id").using("btree", table.id.asc().nullsLast().op("int4_ops")),
	index("ix_test_attempts_test_id").using("btree", table.test_id.asc().nullsLast().op("int4_ops")),
	index("ix_test_attempts_user_id").using("btree", table.user_id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.current_module_id],
			foreignColumns: [test_modules.id],
			name: "test_attempts_current_module_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.test_id],
			foreignColumns: [tests.id],
			name: "test_attempts_test_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.user_id],
			foreignColumns: [users.id],
			name: "test_attempts_user_id_fkey"
		}).onDelete("cascade"),
]);

export const assignment_submissions = pgTable("assignment_submissions", {
	id: serial().primaryKey().notNull(),
	assignment_id: integer().notNull(),
	student_id: integer().notNull(),
	test_attempt_id: integer(),
	status: varchar({ length: 50 }).notNull(),
	submitted_at: timestamp({ withTimezone: true, mode: 'string' }),
	grade: doublePrecision(),
	feedback: text(),
	graded_at: timestamp({ withTimezone: true, mode: 'string' }),
	graded_by_id: integer(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("ix_assignment_submissions_assignment_id").using("btree", table.assignment_id.asc().nullsLast().op("int4_ops")),
	index("ix_assignment_submissions_id").using("btree", table.id.asc().nullsLast().op("int4_ops")),
	index("ix_assignment_submissions_student_id").using("btree", table.student_id.asc().nullsLast().op("int4_ops")),
	index("ix_assignment_submissions_test_attempt_id").using("btree", table.test_attempt_id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.assignment_id],
			foreignColumns: [assignments.id],
			name: "assignment_submissions_assignment_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.graded_by_id],
			foreignColumns: [users.id],
			name: "assignment_submissions_graded_by_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.student_id],
			foreignColumns: [users.id],
			name: "assignment_submissions_student_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.test_attempt_id],
			foreignColumns: [test_attempts.id],
			name: "assignment_submissions_test_attempt_id_fkey"
		}).onDelete("set null"),
	unique("uq_submission").on(table.assignment_id, table.student_id, table.test_attempt_id),
]);

export const attempt_answers = pgTable("attempt_answers", {
	id: serial().primaryKey().notNull(),
	attempt_id: integer().notNull(),
	question_id: integer().notNull(),
	answer: varchar({ length: 255 }),
	is_correct: boolean(),
	time_spent_seconds: integer(),
	is_flagged: boolean().notNull(),
	answer_history: jsonb(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("ix_attempt_answers_attempt_id").using("btree", table.attempt_id.asc().nullsLast().op("int4_ops")),
	index("ix_attempt_answers_id").using("btree", table.id.asc().nullsLast().op("int4_ops")),
	index("ix_attempt_answers_question_id").using("btree", table.question_id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.attempt_id],
			foreignColumns: [test_attempts.id],
			name: "attempt_answers_attempt_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.question_id],
			foreignColumns: [questions.id],
			name: "attempt_answers_question_id_fkey"
		}).onDelete("cascade"),
	unique("uq_attempt_question").on(table.attempt_id, table.question_id),
]);

export const module_results = pgTable("module_results", {
	id: serial().primaryKey().notNull(),
	attempt_id: integer().notNull(),
	module_id: integer().notNull(),
	correct_count: integer().notNull(),
	total_count: integer().notNull(),
	started_at: timestamp({ withTimezone: true, mode: 'string' }),
	completed_at: timestamp({ withTimezone: true, mode: 'string' }),
	time_spent_seconds: integer(),
	next_module_difficulty: moduledifficulty(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("ix_module_results_attempt_id").using("btree", table.attempt_id.asc().nullsLast().op("int4_ops")),
	index("ix_module_results_id").using("btree", table.id.asc().nullsLast().op("int4_ops")),
	index("ix_module_results_module_id").using("btree", table.module_id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.attempt_id],
			foreignColumns: [test_attempts.id],
			name: "module_results_attempt_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.module_id],
			foreignColumns: [test_modules.id],
			name: "module_results_module_id_fkey"
		}).onDelete("cascade"),
	unique("uq_attempt_module").on(table.attempt_id, table.module_id),
]);

export const score_history = pgTable("score_history", {
	id: serial().primaryKey().notNull(),
	user_id: integer().notNull(),
	test_attempt_id: integer().notNull(),
	total_score: integer(),
	reading_writing_score: integer(),
	math_score: integer(),
	recorded_at: timestamp({ withTimezone: true, mode: 'string' }).notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("ix_score_history_id").using("btree", table.id.asc().nullsLast().op("int4_ops")),
	index("ix_score_history_test_attempt_id").using("btree", table.test_attempt_id.asc().nullsLast().op("int4_ops")),
	index("ix_score_history_user_id").using("btree", table.user_id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.test_attempt_id],
			foreignColumns: [test_attempts.id],
			name: "score_history_test_attempt_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.user_id],
			foreignColumns: [users.id],
			name: "score_history_user_id_fkey"
		}).onDelete("cascade"),
]);

export const student_assignments = pgTable("student_assignments", {
	id: serial().primaryKey().notNull(),
	assignment_id: integer().notNull(),
	student_id: integer().notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("ix_student_assignments_assignment_id").using("btree", table.assignment_id.asc().nullsLast().op("int4_ops")),
	index("ix_student_assignments_id").using("btree", table.id.asc().nullsLast().op("int4_ops")),
	index("ix_student_assignments_student_id").using("btree", table.student_id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.assignment_id],
			foreignColumns: [assignments.id],
			name: "student_assignments_assignment_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.student_id],
			foreignColumns: [users.id],
			name: "student_assignments_student_id_fkey"
		}).onDelete("cascade"),
	unique("uq_assignment_student").on(table.assignment_id, table.student_id),
]);

export const study_sessions = pgTable("study_sessions", {
	id: serial().primaryKey().notNull(),
	user_id: integer().notNull(),
	started_at: timestamp({ withTimezone: true, mode: 'string' }).notNull(),
	ended_at: timestamp({ withTimezone: true, mode: 'string' }),
	duration_minutes: integer(),
	activity_type: varchar({ length: 50 }).notNull(),
	test_attempt_id: integer(),
	content_id: integer(),
	questions_answered: integer().notNull(),
	questions_correct: integer().notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("ix_study_sessions_id").using("btree", table.id.asc().nullsLast().op("int4_ops")),
	index("ix_study_sessions_user_id").using("btree", table.user_id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.content_id],
			foreignColumns: [contents.id],
			name: "study_sessions_content_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.test_attempt_id],
			foreignColumns: [test_attempts.id],
			name: "study_sessions_test_attempt_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.user_id],
			foreignColumns: [users.id],
			name: "study_sessions_user_id_fkey"
		}).onDelete("cascade"),
]);

export const extracted_passages = pgTable("extracted_passages", {
	id: serial().primaryKey().notNull(),
	job_id: integer().notNull(),
	source_page_id: integer(),
	title: varchar({ length: 255 }),
	content: text().notNull(),
	source: varchar({ length: 255 }),
	author: varchar({ length: 255 }),
	word_count: integer(),
	figures: jsonb(),
	genre: varchar({ length: 100 }),
	topic_tags: jsonb(),
	review_status: questionreviewstatus().default('pending').notNull(),
	extraction_confidence: doublePrecision().default(0).notNull(),
	imported_passage_id: integer(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("ix_extracted_passages_id").using("btree", table.id.asc().nullsLast().op("int4_ops")),
	index("ix_extracted_passages_job_id").using("btree", table.job_id.asc().nullsLast().op("int4_ops")),
	index("ix_extracted_passages_source_page_id").using("btree", table.source_page_id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.job_id],
			foreignColumns: [ocr_jobs.id],
			name: "extracted_passages_job_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.source_page_id],
			foreignColumns: [ocr_job_pages.id],
			name: "extracted_passages_source_page_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.imported_passage_id],
			foreignColumns: [passages.id],
			name: "extracted_passages_imported_passage_id_fkey"
		}).onDelete("set null"),
]);

export const ocr_job_pages = pgTable("ocr_job_pages", {
	id: serial().primaryKey().notNull(),
	job_id: integer().notNull(),
	page_number: integer().notNull(),
	ocr_markdown: text(),
	is_question_page: boolean().default(false).notNull(),
	detected_figures: jsonb(),
	page_image_s3_key: varchar({ length: 500 }),
	ocr_completed: boolean().default(false).notNull(),
	structuring_completed: boolean().default(false).notNull(),
	ocr_cost_cents: integer().default(0).notNull(),
	structuring_cost_cents: integer().default(0).notNull(),
	error_message: text(),
	retry_count: integer().default(0).notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	last_error_at: timestamp({ withTimezone: true, mode: 'string' }),
	provider_used: varchar({ length: 50 }),
	page_image_data: bytea("page_image_data"),
}, (table) => [
	index("ix_ocr_job_pages_id").using("btree", table.id.asc().nullsLast().op("int4_ops")),
	index("ix_ocr_job_pages_job_id").using("btree", table.job_id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.job_id],
			foreignColumns: [ocr_jobs.id],
			name: "ocr_job_pages_job_id_fkey"
		}).onDelete("cascade"),
]);

export const ocr_jobs = pgTable("ocr_jobs", {
	id: serial().primaryKey().notNull(),
	user_id: integer().notNull(),
	target_module_id: integer(),
	status: ocrjobstatus().default('pending').notNull(),
	pdf_filename: varchar({ length: 255 }).notNull(),
	pdf_s3_key: varchar({ length: 500 }).notNull(),
	pdf_hash: varchar({ length: 64 }),
	total_pages: integer().notNull(),
	processed_pages: integer().default(0).notNull(),
	question_pages: integer().default(0).notNull(),
	skipped_pages: integer().default(0).notNull(),
	extracted_questions: integer().default(0).notNull(),
	approved_questions: integer().default(0).notNull(),
	imported_questions: integer().default(0).notNull(),
	ocr_provider: ocrprovider().default('hybrid'),
	estimated_cost_cents: integer().default(0).notNull(),
	actual_cost_cents: integer().default(0).notNull(),
	started_at: timestamp({ withTimezone: true, mode: 'string' }),
	completed_at: timestamp({ withTimezone: true, mode: 'string' }),
	error_message: text(),
	last_error_page: integer(),
	retry_count: integer().default(0).notNull(),
	celery_task_id: varchar({ length: 255 }),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	test_configs: jsonb(),
	created_test_ids: jsonb(),
	processing_mode: varchar({ length: 20 }).default('balanced'),
	failed_pages_count: integer().default(0),
	pdf_data: bytea("pdf_data"),
	page_map: json(),
}, (table) => [
	index("ix_ocr_jobs_celery_task_id").using("btree", table.celery_task_id.asc().nullsLast().op("text_ops")),
	index("ix_ocr_jobs_id").using("btree", table.id.asc().nullsLast().op("int4_ops")),
	index("ix_ocr_jobs_pdf_hash").using("btree", table.pdf_hash.asc().nullsLast().op("text_ops")),
	index("ix_ocr_jobs_target_module_id").using("btree", table.target_module_id.asc().nullsLast().op("int4_ops")),
	index("ix_ocr_jobs_user_id").using("btree", table.user_id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.user_id],
			foreignColumns: [users.id],
			name: "ocr_jobs_user_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.target_module_id],
			foreignColumns: [test_modules.id],
			name: "ocr_jobs_target_module_id_fkey"
		}).onDelete("set null"),
]);

export const extracted_questions = pgTable("extracted_questions", {
	id: serial().primaryKey().notNull(),
	job_id: integer().notNull(),
	source_page_id: integer().notNull(),
	review_status: questionreviewstatus().default('pending').notNull(),
	reviewed_by_id: integer(),
	reviewed_at: timestamp({ withTimezone: true, mode: 'string' }),
	extraction_confidence: doublePrecision().default(0).notNull(),
	answer_confidence: doublePrecision().default(0).notNull(),
	question_text: text().notNull(),
	question_type: questiontype().default('MULTIPLE_CHOICE').notNull(),
	question_image_s3_key: varchar({ length: 500 }),
	question_image_url: varchar({ length: 500 }),
	passage_text: text(),
	chart_title: varchar({ length: 255 }),
	chart_data: text(),
	options: jsonb(),
	correct_answer: jsonb(),
	needs_answer: boolean().default(false).notNull(),
	explanation: text(),
	difficulty: questiondifficulty(),
	domain: questiondomain(),
	skill_tags: jsonb(),
	needs_image: boolean().default(false).notNull(),
	image_extraction_status: varchar({ length: 50 }),
	validation_errors: jsonb(),
	imported_question_id: integer(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	table_data: jsonb(),
	extracted_passage_id: integer(),
	cropped_figure_data: bytea("cropped_figure_data"),
	figure_bbox: json(),
	pdf_question_number: integer(),
}, (table) => [
	index("ix_extracted_questions_extracted_passage_id").using("btree", table.extracted_passage_id.asc().nullsLast().op("int4_ops")),
	index("ix_extracted_questions_id").using("btree", table.id.asc().nullsLast().op("int4_ops")),
	index("ix_extracted_questions_imported_question_id").using("btree", table.imported_question_id.asc().nullsLast().op("int4_ops")),
	index("ix_extracted_questions_job_id").using("btree", table.job_id.asc().nullsLast().op("int4_ops")),
	index("ix_extracted_questions_source_page_id").using("btree", table.source_page_id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.job_id],
			foreignColumns: [ocr_jobs.id],
			name: "extracted_questions_job_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.source_page_id],
			foreignColumns: [ocr_job_pages.id],
			name: "extracted_questions_source_page_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.reviewed_by_id],
			foreignColumns: [users.id],
			name: "extracted_questions_reviewed_by_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.imported_question_id],
			foreignColumns: [questions.id],
			name: "extracted_questions_imported_question_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.extracted_passage_id],
			foreignColumns: [extracted_passages.id],
			name: "extracted_questions_extracted_passage_id_fkey"
		}).onDelete("set null"),
]);

export const vocabulary_books = pgTable("vocabulary_books", {
	id: serial().primaryKey().notNull(),
	title: varchar({ length: 255 }).notNull(),
	description: text(),
	cover_color: varchar({ length: 20 }).default('#4F46E5').notNull(),
	order_index: integer().default(0).notNull(),
	is_published: boolean().default(true).notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
});

export const vocabulary_sets = pgTable("vocabulary_sets", {
	id: serial().primaryKey().notNull(),
	book_id: integer().notNull(),
	title: varchar({ length: 255 }).notNull(),
	order_index: integer().default(0).notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("ix_vocabulary_sets_book_id").using("btree", table.book_id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.book_id],
			foreignColumns: [vocabulary_books.id],
			name: "vocabulary_sets_book_id_fkey"
		}).onDelete("cascade"),
]);

export const vocabulary_words = pgTable("vocabulary_words", {
	id: serial().primaryKey().notNull(),
	set_id: integer().notNull(),
	word: varchar({ length: 255 }).notNull(),
	definition: text().notNull(),
	example_sentence: text(),
	part_of_speech: varchar({ length: 50 }),
	order_index: integer().default(0).notNull(),
}, (table) => [
	index("ix_vocabulary_words_set_id").using("btree", table.set_id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.set_id],
			foreignColumns: [vocabulary_sets.id],
			name: "vocabulary_words_set_id_fkey"
		}).onDelete("cascade"),
]);

export const vocabulary_progress = pgTable("vocabulary_progress", {
	id: serial().primaryKey().notNull(),
	user_id: integer().notNull(),
	set_id: integer().notNull(),
	words_mastered: json().default({}).notNull(),
	last_studied_at: timestamp({ withTimezone: true, mode: 'string' }),
}, (table) => [
	index("ix_vocabulary_progress_set_id").using("btree", table.set_id.asc().nullsLast().op("int4_ops")),
	index("ix_vocabulary_progress_user_id").using("btree", table.user_id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.set_id],
			foreignColumns: [vocabulary_sets.id],
			name: "vocabulary_progress_set_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.user_id],
			foreignColumns: [users.id],
			name: "vocabulary_progress_user_id_fkey"
		}).onDelete("cascade"),
	unique("uq_vocab_progress_user_set").on(table.user_id, table.set_id),
]);

export const password_reset_tokens = pgTable("password_reset_tokens", {
	id: serial().primaryKey().notNull(),
	token: varchar({ length: 64 }).notNull(),
	user_id: integer().notNull(),
	expires_at: timestamp({ withTimezone: true, mode: 'string' }).notNull(),
	used_at: timestamp({ withTimezone: true, mode: 'string' }),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("ix_password_reset_tokens_token").using("btree", table.token.asc().nullsLast().op("text_ops")),
	index("ix_prt_token").using("btree", table.token.asc().nullsLast().op("text_ops")),
	index("ix_prt_user_id").using("btree", table.user_id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.user_id],
			foreignColumns: [users.id],
			name: "password_reset_tokens_user_id_fkey"
		}).onDelete("cascade"),
	unique("password_reset_tokens_token_key").on(table.token),
]);

export const course_topics = pgTable("course_topics", {
	id: serial().primaryKey().notNull(),
	course_id: integer().notNull(),
	title: varchar({ length: 255 }).notNull(),
	description: text(),
	order_index: integer().default(0).notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("ix_course_topics_course_id").using("btree", table.course_id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.course_id],
			foreignColumns: [courses.id],
			name: "course_topics_course_id_fkey"
		}).onDelete("cascade"),
]);

export const courses = pgTable("courses", {
	id: serial().primaryKey().notNull(),
	title: varchar({ length: 255 }).notNull(),
	description: text(),
	cover_color: varchar({ length: 20 }).default('#4F46E5').notNull(),
	order_index: integer().default(0).notNull(),
	is_published: boolean().default(true).notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	cover_image_url: text(),
	is_mock_course: boolean().default(false).notNull(),
	is_book_course: boolean().default(false).notNull(),
	coming_soon: boolean().default(false).notNull(),
	unit_test_every: integer().default(5).notNull(),
	window_skips_gate: boolean().default(false).notNull(),
	show_in_app: boolean().default(true).notNull(),
});

export const topic_lessons = pgTable("topic_lessons", {
	id: serial().primaryKey().notNull(),
	topic_id: integer().notNull(),
	title: varchar({ length: 255 }).notNull(),
	video_url: varchar({ length: 500 }),
	description: text(),
	duration_minutes: integer(),
	order_index: integer().default(0).notNull(),
	is_published: boolean().default(true).notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("ix_topic_lessons_topic_id").using("btree", table.topic_id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.topic_id],
			foreignColumns: [course_topics.id],
			name: "topic_lessons_topic_id_fkey"
		}).onDelete("cascade"),
]);

export const homework_pool = pgTable("homework_pool", {
	id: serial().primaryKey().notNull(),
	topic_id: integer().notNull(),
	question_id: integer().notNull(),
	order_index: integer().default(0).notNull(),
}, (table) => [
	index("ix_homework_pool_question_id").using("btree", table.question_id.asc().nullsLast().op("int4_ops")),
	index("ix_homework_pool_topic_id").using("btree", table.topic_id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.topic_id],
			foreignColumns: [course_topics.id],
			name: "homework_pool_topic_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.question_id],
			foreignColumns: [questions.id],
			name: "homework_pool_question_id_fkey"
		}).onDelete("cascade"),
]);

export const homework_attempts = pgTable("homework_attempts", {
	id: serial().primaryKey().notNull(),
	user_id: integer().notNull(),
	topic_id: integer().notNull(),
	started_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	completed_at: timestamp({ withTimezone: true, mode: 'string' }),
	score_correct: integer(),
	score_total: integer(),
	question_ids_used: json().default([]).notNull(),
}, (table) => [
	index("ix_homework_attempts_topic_id").using("btree", table.topic_id.asc().nullsLast().op("int4_ops")),
	index("ix_homework_attempts_user_id").using("btree", table.user_id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.user_id],
			foreignColumns: [users.id],
			name: "homework_attempts_user_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.topic_id],
			foreignColumns: [course_topics.id],
			name: "homework_attempts_topic_id_fkey"
		}).onDelete("cascade"),
]);

export const homework_answers = pgTable("homework_answers", {
	id: serial().primaryKey().notNull(),
	attempt_id: integer().notNull(),
	question_id: integer().notNull(),
	user_answer: varchar({ length: 500 }),
	is_correct: boolean().default(false).notNull(),
}, (table) => [
	index("ix_homework_answers_attempt_id").using("btree", table.attempt_id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.attempt_id],
			foreignColumns: [homework_attempts.id],
			name: "homework_answers_attempt_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.question_id],
			foreignColumns: [questions.id],
			name: "homework_answers_question_id_fkey"
		}).onDelete("cascade"),
]);

export const course_enrollments = pgTable("course_enrollments", {
	id: serial().primaryKey().notNull(),
	user_id: integer().notNull(),
	course_id: integer().notNull(),
	enrolled_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	enrolled_by_admin_id: integer(),
}, (table) => [
	index("ix_course_enrollments_course_id").using("btree", table.course_id.asc().nullsLast().op("int4_ops")),
	index("ix_course_enrollments_user_id").using("btree", table.user_id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.user_id],
			foreignColumns: [users.id],
			name: "course_enrollments_user_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.course_id],
			foreignColumns: [courses.id],
			name: "course_enrollments_course_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.enrolled_by_admin_id],
			foreignColumns: [users.id],
			name: "course_enrollments_enrolled_by_admin_id_fkey"
		}).onDelete("set null"),
	unique("uq_course_enrollment_user_course").on(table.user_id, table.course_id),
]);

export const test_modules = pgTable("test_modules", {
	id: serial().primaryKey().notNull(),
	test_id: integer().notNull(),
	section: satsection().notNull(),
	module: satmodule().notNull(),
	difficulty: moduledifficulty().notNull(),
	time_limit_minutes: integer().notNull(),
	order_index: integer().notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	explanation_video_url: varchar({ length: 500 }),
}, (table) => [
	index("ix_test_modules_id").using("btree", table.id.asc().nullsLast().op("int4_ops")),
	index("ix_test_modules_test_id").using("btree", table.test_id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.test_id],
			foreignColumns: [tests.id],
			name: "test_modules_test_id_fkey"
		}).onDelete("cascade"),
	unique("uq_test_module_section_difficulty").on(table.test_id, table.section, table.module, table.difficulty),
]);

export const drill_attempts = pgTable("drill_attempts", {
	id: serial().primaryKey().notNull(),
	user_id: integer().notNull(),
	total_questions: integer().notNull(),
	correct_count: integer().notNull(),
	accuracy: doublePrecision().notNull(),
	section: varchar({ length: 50 }),
	difficulty: varchar({ length: 20 }),
	domain_breakdown: json(),
	completed_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("ix_drill_attempts_id").using("btree", table.id.asc().nullsLast().op("int4_ops")),
	index("ix_drill_attempts_user_id").using("btree", table.user_id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.user_id],
			foreignColumns: [users.id],
			name: "drill_attempts_user_id_fkey"
		}).onDelete("cascade"),
]);

export const teacher_groups = pgTable("teacher_groups", {
	id: serial().primaryKey().notNull(),
	teacher_id: integer().notNull(),
	course_id: integer(),
	name: varchar({ length: 200 }).notNull(),
	description: text(),
	sat_exam_date: date(),
	schedule_days: json(),
	lessons_per_week: integer().default(2).notNull(),
	unlocked_lesson_count: integer().default(0).notNull(),
	is_active: boolean().default(true).notNull(),
	archived_at: timestamp({ withTimezone: true, mode: 'string' }),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("ix_teacher_groups_teacher_id").using("btree", table.teacher_id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.teacher_id],
			foreignColumns: [users.id],
			name: "teacher_groups_teacher_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.course_id],
			foreignColumns: [courses.id],
			name: "teacher_groups_course_id_fkey"
		}).onDelete("set null"),
]);

export const group_lessons = pgTable("group_lessons", {
	id: serial().primaryKey().notNull(),
	group_id: integer().notNull(),
	name: varchar({ length: 300 }).notNull(),
	lesson_order: integer().notNull(),
	scheduled_date: date(),
	is_conducted: boolean().default(false).notNull(),
	is_unlocked: boolean().default(false).notNull(),
	notes: text(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("ix_group_lessons_group_id").using("btree", table.group_id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.group_id],
			foreignColumns: [teacher_groups.id],
			name: "group_lessons_group_id_fkey"
		}).onDelete("cascade"),
	unique("uq_group_lesson_order").on(table.group_id, table.lesson_order),
]);

export const group_enrollments = pgTable("group_enrollments", {
	id: serial().primaryKey().notNull(),
	group_id: integer().notNull(),
	student_id: integer().notNull(),
	is_active: boolean().default(true).notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("ix_group_enrollments_group_id").using("btree", table.group_id.asc().nullsLast().op("int4_ops")),
	index("ix_group_enrollments_student_id").using("btree", table.student_id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.group_id],
			foreignColumns: [teacher_groups.id],
			name: "group_enrollments_group_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.student_id],
			foreignColumns: [users.id],
			name: "group_enrollments_student_id_fkey"
		}).onDelete("cascade"),
	unique("uq_group_enrollment").on(table.group_id, table.student_id),
]);

export const users = pgTable("users", {
	id: serial().primaryKey().notNull(),
	email: varchar({ length: 255 }).notNull(),
	password_hash: varchar({ length: 255 }).notNull(),
	full_name: varchar({ length: 255 }),
	phone: varchar({ length: 50 }),
	// The guardian's number, for the SMS a counsellor sends with a mock result. Added by the
	// migration in the push before this one, alone, for the reason spelled out on is_preview
	// below. Nullable and staying that way: every account that predates it has none, and a
	// parent's number is not derivable from a pupil's own.
	parent_phone: varchar({ length: 50 }),
	avatar_url: varchar({ length: 500 }),
	role: userrole().notNull(),
	is_active: boolean().notNull(),
	is_verified: boolean().notNull(),
	// Preview mode. The column already exists in every database this describes — it was
	// added by the migration in the push before this one, deliberately alone, because auth.ts
	// re-reads this row on every authenticated request and Drizzle names every column it knows
	// about. `.default(false)` is not decoration: without it $inferInsert makes this required
	// and the four places that insert a user stop compiling.
	is_preview: boolean().default(false).notNull(),
	last_login_at: timestamp({ withTimezone: true, mode: 'string' }),
	total_points: integer().notNull(),
	level: integer().notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	personal_code: varchar({ length: 8 }).notNull(),
	// When this pupil took their one free week, or null if they never have. Added by the
	// migration in the push before this one, alone, for the reason spelled out on is_preview
	// above. Nullable on purpose: "has not redeemed" is the absence of a fact, not a sentinel
	// date, and it is what the conditional UPDATE in promoCodes/routes.ts matches on to make
	// two simultaneous activations produce one week between them.
	trial_redeemed_at: timestamp({ withTimezone: true, mode: 'string' }),
	// Where the pupil lives and studies, as a sale by hand writes it down: free text, filled when
	// an admin records a sale (modules/manualSales). Added by the migration in the push before
	// this one, alone, for the reason spelled out on is_preview above.
	region: varchar({ length: 100 }),
	district: varchar({ length: 100 }),
	school_or_center: varchar({ length: 255 }),
	// When this pupil was given the 24-hour entry trial (promoCodes/entryTrial.ts), or null if
	// never. Added by the migration in the push before this one, alone, for the reason spelled out
	// on is_preview above. Separate from trial_redeemed_at on purpose: the day and the mock week
	// are two different gifts, and taking one must not spend the other.
	entry_trial_at: timestamp({ withTimezone: true, mode: 'string' }),
}, (table) => [
	uniqueIndex("ix_users_email").using("btree", table.email.asc().nullsLast().op("text_ops")),
	index("ix_users_id").using("btree", table.id.asc().nullsLast().op("int4_ops")),
	uniqueIndex("ix_users_personal_code").using("btree", table.personal_code.asc().nullsLast().op("text_ops")),
	unique("uq_users_personal_code").on(table.personal_code),
]);

export const group_test_access = pgTable("group_test_access", {
	id: serial().primaryKey().notNull(),
	group_id: integer().notNull(),
	test_id: integer().notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("ix_group_test_access_group_id").using("btree", table.group_id.asc().nullsLast().op("int4_ops")),
	index("ix_group_test_access_test_id").using("btree", table.test_id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.group_id],
			foreignColumns: [teacher_groups.id],
			name: "group_test_access_group_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.test_id],
			foreignColumns: [tests.id],
			name: "group_test_access_test_id_fkey"
		}).onDelete("cascade"),
	unique("uq_group_test_access").on(table.group_id, table.test_id),
]);

export const questions = pgTable("questions", {
	id: serial().primaryKey().notNull(),
	module_id: integer().notNull(),
	question_number: integer().notNull(),
	question_text: text().notNull(),
	question_type: questiontype().notNull(),
	question_image_url: text(),
	question_image_alt: text(),
	passage_id: integer(),
	options: jsonb(),
	correct_answer: jsonb().notNull(),
	explanation: text(),
	explanation_image_url: text(),
	difficulty: questiondifficulty().notNull(),
	domain: questiondomain(),
	skill_tags: jsonb(),
	answer_constraints: jsonb(),
	times_answered: integer().notNull(),
	times_correct: integer().notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	table_data: jsonb(),
	explanation_video_url: varchar({ length: 500 }),
	explanation_video_start_seconds: integer(),
	is_official: boolean().default(false).notNull(),
}, (table) => [
	index("ix_questions_id").using("btree", table.id.asc().nullsLast().op("int4_ops")),
	index("ix_questions_module_id").using("btree", table.module_id.asc().nullsLast().op("int4_ops")),
	index("ix_questions_passage_id").using("btree", table.passage_id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.module_id],
			foreignColumns: [test_modules.id],
			name: "questions_module_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.passage_id],
			foreignColumns: [passages.id],
			name: "questions_passage_id_fkey"
		}).onDelete("set null"),
	unique("uq_module_question_number").on(table.module_id, table.question_number),
]);

export const telegram_connections = pgTable("telegram_connections", {
	id: serial().primaryKey().notNull(),
	user_id: integer().notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	chat_id: bigint({ mode: "number" }),
	connect_code: varchar({ length: 10 }),
	code_expires_at: timestamp({ withTimezone: true, mode: 'string' }),
	created_at: timestamp({ withTimezone: true, mode: 'string' }),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }),
}, (table) => [
	index("ix_telegram_connections_chat_id").using("btree", table.chat_id.asc().nullsLast().op("int8_ops")),
	index("ix_telegram_connections_connect_code").using("btree", table.connect_code.asc().nullsLast().op("text_ops")),
	index("ix_telegram_connections_user_id").using("btree", table.user_id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.user_id],
			foreignColumns: [users.id],
			name: "telegram_connections_user_id_fkey"
		}).onDelete("cascade"),
	unique("telegram_connections_user_id_key").on(table.user_id),
	unique("telegram_connections_chat_id_key").on(table.chat_id),
]);

export const lesson_completions = pgTable("lesson_completions", {
	id: serial().primaryKey().notNull(),
	user_id: integer().notNull(),
	lesson_id: integer().notNull(),
	completed_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("ix_lesson_completions_lesson_id").using("btree", table.lesson_id.asc().nullsLast().op("int4_ops")),
	index("ix_lesson_completions_user_id").using("btree", table.user_id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.user_id],
			foreignColumns: [users.id],
			name: "lesson_completions_user_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.lesson_id],
			foreignColumns: [topic_lessons.id],
			name: "lesson_completions_lesson_id_fkey"
		}).onDelete("cascade"),
	unique("lesson_completions_user_id_lesson_id_key").on(table.user_id, table.lesson_id),
]);

export const math_vocab_units = pgTable("math_vocab_units", {
	id: serial().primaryKey().notNull(),
	title: varchar({ length: 255 }).notNull(),
	order_index: integer().default(0).notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
});

export const math_vocab_words = pgTable("math_vocab_words", {
	id: serial().primaryKey().notNull(),
	unit_id: integer().notNull(),
	word: varchar({ length: 255 }).notNull(),
	definition: text().notNull(),
	example_sentence: text(),
	part_of_speech: varchar({ length: 50 }),
	order_index: integer().default(0).notNull(),
}, (table) => [
	index("ix_math_vocab_words_unit_id").using("btree", table.unit_id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.unit_id],
			foreignColumns: [math_vocab_units.id],
			name: "math_vocab_words_unit_id_fkey"
		}).onDelete("cascade"),
]);

export const tests = pgTable("tests", {
	id: serial().primaryKey().notNull(),
	title: varchar({ length: 255 }).notNull(),
	description: text(),
	test_type: testtype().notNull(),
	section: satsection(),
	time_limit_minutes: integer(),
	is_published: boolean().notNull(),
	is_premium: boolean().notNull(),
	order_index: integer().notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	is_mock: boolean().default(false).notNull(),
	mock_code: varchar({ length: 20 }),
	mock_status: varchar({ length: 20 }),
	in_mock_course: boolean().default(false).notNull(),
	is_hero_test: boolean().default(false).notNull(),
	requires_mock_session: boolean().default(false).notNull(),
	mock_course_id: integer(),
	unit_course_id: integer(),
	unit_after_lesson_id: integer(),
	unit_pick_count: integer(),
}, (table) => [
	index("ix_tests_id").using("btree", table.id.asc().nullsLast().op("int4_ops")),
	index("ix_tests_mock_code").using("btree", table.mock_code.asc().nullsLast().op("text_ops")),
	index("ix_tests_mock_course_id").using("btree", table.mock_course_id.asc().nullsLast().op("int4_ops")),
	index("ix_tests_unit_course_id").using("btree", table.unit_course_id.asc().nullsLast().op("int4_ops")),
	unique("uq_tests_mock_code").on(table.mock_code),
	foreignKey({
			columns: [table.mock_course_id],
			foreignColumns: [courses.id],
			name: "tests_mock_course_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.unit_course_id],
			foreignColumns: [courses.id],
			name: "tests_unit_course_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.unit_after_lesson_id],
			foreignColumns: [topic_lessons.id],
			name: "tests_unit_after_lesson_id_fkey"
		}).onDelete("set null"),
]);

export const math_vocab_attempts = pgTable("math_vocab_attempts", {
	id: serial().primaryKey().notNull(),
	user_id: integer().notNull(),
	unit_id: integer().notNull(),
	score_correct: integer().default(0).notNull(),
	score_total: integer().default(0).notNull(),
	question_ids_used: jsonb().default([]).notNull(),
	answers: jsonb().default({}).notNull(),
	completed_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("ix_math_vocab_attempts_unit_id").using("btree", table.unit_id.asc().nullsLast().op("int4_ops")),
	index("ix_math_vocab_attempts_user_id").using("btree", table.user_id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.user_id],
			foreignColumns: [users.id],
			name: "math_vocab_attempts_user_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.unit_id],
			foreignColumns: [math_vocab_units.id],
			name: "math_vocab_attempts_unit_id_fkey"
		}).onDelete("cascade"),
]);

export const qr_codes = pgTable("qr_codes", {
	id: serial().primaryKey().notNull(),
	slug: varchar({ length: 100 }).notNull(),
	title: varchar({ length: 255 }).notNull(),
	destination_url: text().notNull(),
	scan_count: integer().default(0).notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("ix_qr_codes_slug").using("btree", table.slug.asc().nullsLast().op("text_ops")),
	unique("qr_codes_slug_key").on(table.slug),
]);

export const user_reports = pgTable("user_reports", {
	screenshot: text(),
	page_path: varchar({ length: 500 }),
	id: serial().primaryKey().notNull(),
	user_id: integer().notNull(),
	subject: varchar({ length: 255 }).notNull(),
	message: text().notNull(),
	status: varchar({ length: 20 }).default('open').notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("ix_user_reports_status").using("btree", table.status.asc().nullsLast().op("text_ops")),
	index("ix_user_reports_user_id").using("btree", table.user_id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.user_id],
			foreignColumns: [users.id],
			name: "user_reports_user_id_fkey"
		}).onDelete("cascade"),
]);

export const group_course_links = pgTable("group_course_links", {
	id: serial().primaryKey().notNull(),
	group_id: integer().notNull(),
	course_id: integer().notNull(),
	unlocked_lesson_count: integer().default(0).notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("ix_group_course_links_course_id").using("btree", table.course_id.asc().nullsLast().op("int4_ops")),
	index("ix_group_course_links_group_id").using("btree", table.group_id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.group_id],
			foreignColumns: [teacher_groups.id],
			name: "group_course_links_group_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.course_id],
			foreignColumns: [courses.id],
			name: "group_course_links_course_id_fkey"
		}).onDelete("cascade"),
	unique("group_course_links_group_id_course_id_key").on(table.group_id, table.course_id),
]);

export const book_units = pgTable("book_units", {
	id: serial().primaryKey().notNull(),
	topic_id: integer().notNull(),
	title: varchar({ length: 255 }).notNull(),
	description: text(),
	order_index: integer().default(0).notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("ix_book_units_topic_id").using("btree", table.topic_id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.topic_id],
			foreignColumns: [course_topics.id],
			name: "book_units_topic_id_fkey"
		}).onDelete("cascade"),
]);

export const book_lesson_completions = pgTable("book_lesson_completions", {
	id: serial().primaryKey().notNull(),
	user_id: integer().notNull(),
	lesson_id: integer().notNull(),
	completed_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("ix_book_lesson_completions_lesson_id").using("btree", table.lesson_id.asc().nullsLast().op("int4_ops")),
	index("ix_book_lesson_completions_user_id").using("btree", table.user_id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.user_id],
			foreignColumns: [users.id],
			name: "book_lesson_completions_user_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.lesson_id],
			foreignColumns: [book_lessons.id],
			name: "book_lesson_completions_lesson_id_fkey"
		}).onDelete("cascade"),
	unique("book_lesson_completions_user_id_lesson_id_key").on(table.user_id, table.lesson_id),
]);

export const book_unit_pool = pgTable("book_unit_pool", {
	id: serial().primaryKey().notNull(),
	unit_id: integer().notNull(),
	question_id: integer().notNull(),
	order_index: integer().default(0).notNull(),
}, (table) => [
	index("ix_book_unit_pool_unit_id").using("btree", table.unit_id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.unit_id],
			foreignColumns: [book_units.id],
			name: "book_unit_pool_unit_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.question_id],
			foreignColumns: [questions.id],
			name: "book_unit_pool_question_id_fkey"
		}).onDelete("cascade"),
]);

export const book_lessons = pgTable("book_lessons", {
	id: serial().primaryKey().notNull(),
	unit_id: integer().notNull(),
	title: varchar({ length: 255 }).notNull(),
	difficulty: varchar({ length: 10 }).default('easy').notNull(),
	video_url: varchar({ length: 500 }),
	text_content: text(),
	order_index: integer().default(0).notNull(),
	is_published: boolean().default(true).notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	task_json: text(),
}, (table) => [
	index("ix_book_lessons_unit_id").using("btree", table.unit_id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.unit_id],
			foreignColumns: [book_units.id],
			name: "book_lessons_unit_id_fkey"
		}).onDelete("cascade"),
]);

export const trial_attempts = pgTable("trial_attempts", {
	id: serial().primaryKey().notNull(),
	token: varchar({ length: 64 }).notNull(),
	test_id: integer(),
	guest_name: varchar({ length: 100 }).notNull(),
	guest_surname: varchar({ length: 100 }).notNull(),
	user_id: integer(),
	modules_done: jsonb().default([]).notNull(),
	all_answers: jsonb().default({}).notNull(),
	score_data: jsonb(),
	status: varchar({ length: 20 }).default('in_progress').notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	finished_at: timestamp({ withTimezone: true, mode: 'string' }),
}, (table) => [
	uniqueIndex("ix_trial_attempts_token").using("btree", table.token.asc().nullsLast().op("text_ops")),
	index("ix_trial_attempts_user_id").using("btree", table.user_id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.test_id],
			foreignColumns: [tests.id],
			name: "trial_attempts_test_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.user_id],
			foreignColumns: [users.id],
			name: "trial_attempts_user_id_fkey"
		}).onDelete("set null"),
]);

export const counselor_class_members = pgTable("counselor_class_members", {
	id: serial().primaryKey().notNull(),
	class_id: integer().notNull(),
	student_id: integer().notNull(),
	joined_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("ix_counselor_class_members_class_id").using("btree", table.class_id.asc().nullsLast().op("int4_ops")),
	index("ix_counselor_class_members_student_id").using("btree", table.student_id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.class_id],
			foreignColumns: [counselor_classes.id],
			name: "counselor_class_members_class_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.student_id],
			foreignColumns: [users.id],
			name: "counselor_class_members_student_id_fkey"
		}).onDelete("cascade"),
	unique("counselor_class_members_class_id_student_id_key").on(table.class_id, table.student_id),
]);

export const counselor_classes = pgTable("counselor_classes", {
	id: serial().primaryKey().notNull(),
	counselor_id: integer().notNull(),
	name: varchar({ length: 255 }).notNull(),
	description: text(),
	join_code: varchar({ length: 20 }).notNull(),
	is_active: boolean().default(true).notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("ix_counselor_classes_counselor_id").using("btree", table.counselor_id.asc().nullsLast().op("int4_ops")),
	index("ix_counselor_classes_join_code").using("btree", table.join_code.asc().nullsLast().op("text_ops")),
	foreignKey({
			columns: [table.counselor_id],
			foreignColumns: [users.id],
			name: "counselor_classes_counselor_id_fkey"
		}).onDelete("cascade"),
	unique("counselor_classes_join_code_key").on(table.join_code),
]);

export const promo_codes = pgTable("promo_codes", {
	id: serial().primaryKey().notNull(),
	code: varchar({ length: 64 }).notNull(),
	description: varchar({ length: 255 }),
	discount_percent: integer().notNull(),
	expires_at: timestamp({ withTimezone: true, mode: 'string' }),
	is_active: boolean().default(true).notNull(),
	used_by_user_id: integer(),
	used_at: timestamp({ withTimezone: true, mode: 'string' }),
	/**
	 * How many pupils may spend it. NULL is the original behaviour and the default: one use,
	 * guarded by `used_by_user_id IS NULL` rather than by the counter.
	 */
	max_uses: integer(),
	/** How many have. Only compared against `max_uses`, so it means nothing on a NULL cap. */
	used_count: integer().default(0).notNull(),
	/** 'discount' or 'trial'. Only a discount code may be spent at checkout. */
	kind: varchar({ length: 16 }).default('discount').notNull(),
	/** Days of access activating a trial code grants; null on a discount code. */
	duration_days: integer(),
	/** The one pupil who may use it; null means anybody. */
	owner_user_id: integer(),
	/** The mock sitting it was earned from; unique, so one code per result. */
	attempt_id: integer(),
	/** Who minted it. Null once that account is gone - see the ON DELETE SET NULL. */
	created_by_user_id: integer(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	/**
	 * A fixed discount, in tiyin. Set only on a `kind = 'discount'` code (CHECK ck_promo_codes_amount),
	 * and such a code stores `discount_percent = 0`, so anything that reads only the percent gives 0% off.
	 */
	discount_amount_tiyin: integer(),
	/** Not spendable before this instant; null means from creation. */
	starts_at: timestamp({ withTimezone: true, mode: 'string' }),
	/** How many live redemptions one pupil may hold. Counted in promo_redemptions. */
	per_user_limit: integer().default(1).notNull(),
	/** 'all' | 'basic' | 'premium' - which paid tier the code may be spent on. */
	scope: varchar({ length: 16 }).default('all').notNull(),
	/** 'public' | 'user' | 'group' | 'centre' - who may spend an admin code. */
	target_type: varchar({ length: 16 }).default('public').notNull(),
	target_user_id: integer(),
	target_group_id: integer(),
	/** A head counselor: every pupil in any of their active classes. */
	target_counselor_id: integer(),
}, (table) => [
	index("ix_promo_codes_code").using("btree", table.code.asc().nullsLast().op("text_ops")),
	foreignKey({
			columns: [table.used_by_user_id],
			foreignColumns: [users.id],
			name: "promo_codes_used_by_user_id_fkey"
		}),
	foreignKey({
			columns: [table.created_by_user_id],
			foreignColumns: [users.id],
			name: "promo_codes_created_by_user_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.owner_user_id],
			foreignColumns: [users.id],
			name: "promo_codes_owner_user_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.attempt_id],
			foreignColumns: [test_attempts.id],
			name: "promo_codes_attempt_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.target_user_id],
			foreignColumns: [users.id],
			name: "promo_codes_target_user_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.target_group_id],
			foreignColumns: [teacher_groups.id],
			name: "promo_codes_target_group_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.target_counselor_id],
			foreignColumns: [users.id],
			name: "promo_codes_target_counselor_id_fkey"
		}).onDelete("set null"),
	unique("promo_codes_code_key").on(table.code),
]);

export const payment_orders = pgTable("payment_orders", {
	id: serial().primaryKey().notNull(),
	// Null while a landing-page guest has paid and not yet registered - see claim_token_hash.
	user_id: integer(),
	days: integer().notNull(),
	amount_tiyin: integer().notNull(),
	status: varchar({ length: 20 }).default('pending').notNull(),
	payme_transaction_id: varchar({ length: 255 }),
	payme_state: integer(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	payme_create_time_ms: bigint({ mode: "number" }),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	payme_perform_time_ms: bigint({ mode: "number" }),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	payme_cancel_time_ms: bigint({ mode: "number" }),
	payme_cancel_reason: integer(),
	discount_tiyin: integer().default(0).notNull(),
	plan: subscriptionplan().default('BASIC').notNull(),
	promo_code_id: integer(),
	claim_token_hash: varchar({ length: 64 }),
	guest_name: varchar({ length: 255 }),
	guest_phone: varchar({ length: 50 }),
	claimed_at: timestamp({ withTimezone: true, mode: 'string' }),
}, (table) => [
	uniqueIndex("uq_payment_orders_claim_token").using("btree", table.claim_token_hash.asc().nullsLast().op("text_ops")).where(sql`(claim_token_hash IS NOT NULL)`),
	index("ix_payment_orders_payme_tid").using("btree", table.payme_transaction_id.asc().nullsLast().op("text_ops")),
	index("ix_payment_orders_user_id").using("btree", table.user_id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.user_id],
			foreignColumns: [users.id],
			name: "payment_orders_user_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.promo_code_id],
			foreignColumns: [promo_codes.id],
			name: "payment_orders_promo_code_id_fkey"
		}),
]);

/**
 * The Multicard (Rahmat) invoice behind an order paid that way - modules/payments/multicard.ts.
 * Status: draft (sent, unpaid) | success | revert (refunded).
 */
export const multicard_invoices = pgTable("multicard_invoices", {
	order_id: integer().primaryKey().notNull(),
	invoice_uuid: varchar({ length: 64 }).notNull(),
	checkout_url: text().notNull(),
	amount_tiyin: integer().notNull(),
	status: varchar({ length: 20 }).default('draft').notNull(),
	payment_uuid: varchar({ length: 64 }),
	ps: varchar({ length: 32 }),
	billing_id: varchar({ length: 64 }),
	receipt_url: text(),
	paid_at: timestamp({ withTimezone: true, mode: 'string' }),
	reverted_at: timestamp({ withTimezone: true, mode: 'string' }),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	unique("multicard_invoices_invoice_uuid_key").on(table.invoice_uuid),
	foreignKey({
			columns: [table.order_id],
			foreignColumns: [payment_orders.id],
			name: "multicard_invoices_order_id_fkey"
		}).onDelete("cascade"),
]);

/**
 * One row per spend of a promo code. `released_at` rather than a delete: a cancelled Payme order
 * gives the use back and the row says when. Only rows with it NULL count against a per-pupil limit.
 */
export const promo_redemptions = pgTable("promo_redemptions", {
	id: serial().primaryKey().notNull(),
	promo_code_id: integer().notNull(),
	user_id: integer(),
	/** Null for a trial activation, which has no order. */
	order_id: integer(),
	redeemed_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	released_at: timestamp({ withTimezone: true, mode: 'string' }),
}, (table) => [
	index("ix_promo_redemptions_code_user").using("btree", table.promo_code_id.asc().nullsLast().op("int4_ops"), table.user_id.asc().nullsLast().op("int4_ops")),
	index("ix_promo_redemptions_user").using("btree", table.user_id.asc().nullsLast().op("int4_ops")),
	uniqueIndex("uq_promo_redemptions_order").using("btree", table.order_id.asc().nullsLast().op("int4_ops")).where(sql`(order_id IS NOT NULL)`),
	foreignKey({
			columns: [table.promo_code_id],
			foreignColumns: [promo_codes.id],
			name: "promo_redemptions_promo_code_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.user_id],
			foreignColumns: [users.id],
			name: "promo_redemptions_user_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.order_id],
			foreignColumns: [payment_orders.id],
			name: "promo_redemptions_order_id_fkey"
		}).onDelete("set null"),
]);

/** The two automatic promo rules. A single row, pinned to id 1 by its CHECK. */
export const promo_settings = pgTable("promo_settings", {
	id: smallint().default(1).primaryKey().notNull(),
	/** On: every pupil who finishes a mock is offered the free week. Off: testers only. */
	mock_trial_enabled: boolean().default(false).notNull(),
	/** On: every pupil whose free week has ended is offered a discount. Off: testers only. */
	post_trial_enabled: boolean().default(false).notNull(),
	post_trial_percent: integer().default(50).notNull(),
	/** On: every pupil is given 24 hours of Standard the first time they open the platform. */
	entry_trial_enabled: boolean().default(false).notNull(),
	/** The shared code Rule 2 offers instead of minting a personal one. No foreign key. */
	post_trial_code_id: integer(),
	updated_by_user_id: integer(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	foreignKey({
			columns: [table.updated_by_user_id],
			foreignColumns: [users.id],
			name: "promo_settings_updated_by_user_id_fkey"
		}).onDelete("set null"),
	check("promo_settings_id_check", sql`id = 1`),
	check("promo_settings_post_trial_percent_check", sql`(post_trial_percent >= 1) AND (post_trial_percent <= 100)`),
]);

export const user_test_access = pgTable("user_test_access", {
	id: serial().primaryKey().notNull(),
	user_id: integer().notNull(),
	test_id: integer().notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("ix_user_test_access_test_id").using("btree", table.test_id.asc().nullsLast().op("int4_ops")),
	index("ix_user_test_access_user_id").using("btree", table.user_id.asc().nullsLast().op("int4_ops")),
	unique("user_test_access_user_id_test_id_key").on(table.user_id, table.test_id),
]);

export const mock_sessions = pgTable("mock_sessions", {
	id: serial().primaryKey().notNull(),
	test_id: integer().notNull(),
	title: varchar({ length: 255 }).notNull(),
	code: varchar({ length: 20 }).notNull(),
	max_participants: integer().default(30).notNull(),
	seats_taken: integer().default(0).notNull(),
	status: varchar({ length: 20 }).default('draft').notNull(),
	scheduled_for: timestamp({ withTimezone: true, mode: 'string' }),
	opened_at: timestamp({ withTimezone: true, mode: 'string' }),
	closed_at: timestamp({ withTimezone: true, mode: 'string' }),
	notes: text(),
	created_by: integer(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("ix_mock_sessions_status").using("btree", table.status.asc().nullsLast().op("text_ops")),
	index("ix_mock_sessions_test_id").using("btree", table.test_id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.test_id],
			foreignColumns: [tests.id],
			name: "mock_sessions_test_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.created_by],
			foreignColumns: [users.id],
			name: "mock_sessions_created_by_fkey"
		}).onDelete("set null"),
	unique("mock_sessions_code_key").on(table.code),
	check("ck_mock_sessions_capacity", sql`(max_participants > 0) AND (seats_taken >= 0)`),
	check("ck_mock_sessions_status", sql`(status)::text = ANY ((ARRAY['draft'::character varying, 'active'::character varying, 'closed'::character varying])::text[])`),
]);

export const mock_session_participants = pgTable("mock_session_participants", {
	id: serial().primaryKey().notNull(),
	session_id: integer().notNull(),
	user_id: integer().notNull(),
	// Keep this line as it is when re-pulling: drizzle-kit writes an empty-string default as
	// .default(') — its own output does not compile.
	display_name: varchar({ length: 255 }).default('').notNull(),
	attempt_id: integer(),
	status: varchar({ length: 20 }).default('joined').notNull(),
	rw_score: integer(),
	math_score: integer(),
	total_score: integer(),
	joined_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	submitted_at: timestamp({ withTimezone: true, mode: 'string' }),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("ix_mock_session_participants_attempt_id").using("btree", table.attempt_id.asc().nullsLast().op("int4_ops")),
	index("ix_mock_session_participants_session_id").using("btree", table.session_id.asc().nullsLast().op("int4_ops")),
	index("ix_mock_session_participants_unbound").using("btree", table.user_id.asc().nullsLast().op("int4_ops")).where(sql`(attempt_id IS NULL)`),
	index("ix_mock_session_participants_user_id").using("btree", table.user_id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.session_id],
			foreignColumns: [mock_sessions.id],
			name: "mock_session_participants_session_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.user_id],
			foreignColumns: [users.id],
			name: "mock_session_participants_user_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.attempt_id],
			foreignColumns: [test_attempts.id],
			name: "mock_session_participants_attempt_id_fkey"
		}).onDelete("set null"),
	unique("mock_session_participants_session_id_user_id_key").on(table.session_id, table.user_id),
	check("ck_mock_session_participants_status", sql`(status)::text = ANY ((ARRAY['joined'::character varying, 'started'::character varying, 'submitted'::character varying, 'no_show'::character varying, 'removed'::character varying])::text[])`),
]);

export const generated_account_batches = pgTable("generated_account_batches", {
	id: serial().primaryKey().notNull(),
	label: varchar({ length: 200 }),
	domain: varchar({ length: 255 }).notNull(),
	password: varchar({ length: 255 }).notNull(),
	first_number: integer().notNull(),
	last_number: integer().notNull(),
	emails: jsonb().notNull(),
	created_by: integer(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("ix_gab_created_at").using("btree", table.created_at.desc().nullsFirst().op("timestamptz_ops")),
	index("ix_gab_domain").using("btree", table.domain.asc().nullsLast().op("text_ops")),
	foreignKey({
			columns: [table.created_by],
			foreignColumns: [users.id],
			name: "generated_account_batches_created_by_fkey"
		}).onDelete("set null"),
]);

/**
 * The investor dashboard's share links. Only the SHA-256 of a token is kept - the token itself is
 * shown once, inside the URL fragment - and a link ends by `expires_at` or `revoked_at`, never by
 * deletion. Read and written with raw SQL by modules/analytics/investorLinks.ts.
 */
export const investor_links = pgTable("investor_links", {
	id: serial().primaryKey().notNull(),
	token_hash: varchar({ length: 64 }).notNull(),
	label: varchar({ length: 120 }).notNull(),
	created_by_user_id: integer(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	expires_at: timestamp({ withTimezone: true, mode: 'string' }).notNull(),
	revoked_at: timestamp({ withTimezone: true, mode: 'string' }),
	last_opened_at: timestamp({ withTimezone: true, mode: 'string' }),
	open_count: integer().default(0).notNull(),
}, (table) => [
	foreignKey({
			columns: [table.created_by_user_id],
			foreignColumns: [users.id],
			name: "investor_links_created_by_user_id_fkey"
		}).onDelete("set null"),
	unique("investor_links_token_hash_key").on(table.token_hash),
]);

/**
 * The one reminder email a pupil who never activated their free week may be sent. Unique on
 * user_id: the sender claims the row before it calls Resend and deletes it again if the send
 * fails, so a row with `provider_message_id` set is an email Resend accepted. No foreign key on
 * user_id - the promo_code_id one cascades, and an account's own codes go when it does.
 */
export const trial_reminders = pgTable("trial_reminders", {
	id: serial().primaryKey().notNull(),
	user_id: integer().notNull(),
	promo_code_id: integer().notNull(),
	/** The admin who pressed Send. Not a foreign key: an admin leaving must not rewrite history. */
	sent_by_user_id: integer(),
	/** The code's claim deadline before this send moved it. */
	previous_expires_at: timestamp({ withTimezone: true, mode: 'string' }),
	/** The deadline the email printed, and the code's own from then on. */
	claim_until: timestamp({ withTimezone: true, mode: 'string' }),
	/** Resend's id for the message; null only while the send is in flight. */
	provider_message_id: varchar({ length: 100 }),
	sent_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	foreignKey({
			columns: [table.promo_code_id],
			foreignColumns: [promo_codes.id],
			name: "trial_reminders_promo_code_id_fkey"
		}).onDelete("cascade"),
	uniqueIndex("uq_trial_reminders_user").using("btree", table.user_id.asc().nullsLast().op("int4_ops")),
]);

export const offer_emails = pgTable("offer_emails", {
	id: serial().primaryKey().notNull(),
	/** Not a foreign key: a deleted account leaves an orphan row nothing reads. */
	user_id: integer().notNull(),
	/** The admin who pressed Send. */
	sent_by_user_id: integer(),
	/** Resend's id for the message; null only while the send is in flight. */
	provider_message_id: varchar({ length: 100 }),
	sent_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	uniqueIndex("uq_offer_emails_user").using("btree", table.user_id.asc().nullsLast().op("int4_ops")),
]);

export const email_unsubscribes = pgTable("email_unsubscribes", {
	/** Not a foreign key, like offer_emails. One row per user who opted out of the bulk emails. */
	user_id: integer().primaryKey().notNull(),
	/** 'one_click' (the mail client's button) or 'page' (the footer link). */
	source: varchar({ length: 20 }).default('page').notNull(),
	unsubscribed_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
});

/**
 * One finished RW vocabulary quiz round (learn mode on a vocabulary set). The weekly rating
 * counts a set as passed when a round in that week reached 70%. The score is what the client
 * reported, bounded by the set's word count.
 */
export const vocab_quiz_results = pgTable("vocab_quiz_results", {
	id: serial().primaryKey().notNull(),
	user_id: integer().notNull(),
	set_id: integer().notNull(),
	score_correct: integer().notNull(),
	score_total: integer().notNull(),
	completed_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("ix_vocab_quiz_results_user_completed").using("btree", table.user_id.asc().nullsLast().op("int4_ops"), table.completed_at.asc().nullsLast().op("timestamptz_ops")),
	index("ix_vocab_quiz_results_set_id").using("btree", table.set_id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.user_id],
			foreignColumns: [users.id],
			name: "vocab_quiz_results_user_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.set_id],
			foreignColumns: [vocabulary_sets.id],
			name: "vocab_quiz_results_set_id_fkey"
		}).onDelete("cascade"),
	check("vocab_quiz_results_check", sql`(score_total > 0) AND (score_correct >= 0) AND (score_correct <= score_total)`),
]);

/**
 * A course's topics in a different order for some pupils. `topic_ids` is the order; a topic not
 * in it (added later) follows in order_index, and an id whose topic was deleted is skipped.
 */
export const course_topic_orders = pgTable("course_topic_orders", {
	id: serial().primaryKey().notNull(),
	course_id: integer().notNull(),
	name: varchar({ length: 100 }).notNull(),
	topic_ids: integer().array().default([]).notNull(),
	created_by_user_id: integer(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("ix_course_topic_orders_course_id").using("btree", table.course_id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.course_id],
			foreignColumns: [courses.id],
			name: "course_topic_orders_course_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.created_by_user_id],
			foreignColumns: [users.id],
			name: "course_topic_orders_created_by_user_id_fkey"
		}).onDelete("set null"),
	unique("uq_course_topic_orders_id_course").on(table.id, table.course_id),
]);

/** Which pupils see a course_topic_orders row: at most one order per pupil per course. */
export const course_topic_order_students = pgTable("course_topic_order_students", {
	id: serial().primaryKey().notNull(),
	order_id: integer().notNull(),
	course_id: integer().notNull(),
	user_id: integer().notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("ix_course_topic_order_students_order_id").using("btree", table.order_id.asc().nullsLast().op("int4_ops")),
	index("ix_course_topic_order_students_user_id").using("btree", table.user_id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.order_id, table.course_id],
			foreignColumns: [course_topic_orders.id, course_topic_orders.course_id],
			name: "fk_course_topic_order_students_order"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.user_id],
			foreignColumns: [users.id],
			name: "course_topic_order_students_user_id_fkey"
		}).onDelete("cascade"),
	unique("uq_course_topic_order_students").on(table.course_id, table.user_id),
]);

export const group_student_unlocks = pgTable("group_student_unlocks", {
	id: serial().primaryKey().notNull(),
	group_id: integer().notNull(),
	student_id: integer().notNull(),
	course_id: integer().notNull(),
	unlocked_lesson_count: integer().default(0).notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("ix_group_student_unlocks_student_course").using("btree", table.student_id.asc().nullsLast().op("int4_ops"), table.course_id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.group_id],
			foreignColumns: [teacher_groups.id],
			name: "group_student_unlocks_group_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.student_id],
			foreignColumns: [users.id],
			name: "group_student_unlocks_student_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.course_id],
			foreignColumns: [courses.id],
			name: "group_student_unlocks_course_id_fkey"
		}).onDelete("cascade"),
	unique("uq_group_student_unlocks").on(table.group_id, table.student_id, table.course_id),
]);

// One topic opened for one pupil of a group, outside their window (migrations.ts, 2026-11-24).
export const group_student_topic_opens = pgTable("group_student_topic_opens", {
	id: serial().primaryKey().notNull(),
	group_id: integer().notNull(),
	student_id: integer().notNull(),
	course_id: integer().notNull(),
	topic_id: integer().notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("ix_group_student_topic_opens_student_course").using("btree", table.student_id.asc().nullsLast().op("int4_ops"), table.course_id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.group_id],
			foreignColumns: [teacher_groups.id],
			name: "group_student_topic_opens_group_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.student_id],
			foreignColumns: [users.id],
			name: "group_student_topic_opens_student_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.course_id],
			foreignColumns: [courses.id],
			name: "group_student_topic_opens_course_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.topic_id],
			foreignColumns: [course_topics.id],
			name: "group_student_topic_opens_topic_id_fkey"
		}).onDelete("cascade"),
	unique("uq_group_student_topic_opens").on(table.group_id, table.student_id, table.topic_id),
]);

// One topic opened for every pupil of a group, outside the window (migrations.ts, 2026-11-24).
export const group_topic_opens = pgTable("group_topic_opens", {
	id: serial().primaryKey().notNull(),
	group_id: integer().notNull(),
	course_id: integer().notNull(),
	topic_id: integer().notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("ix_group_topic_opens_group_course").using("btree", table.group_id.asc().nullsLast().op("int4_ops"), table.course_id.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.group_id],
			foreignColumns: [teacher_groups.id],
			name: "group_topic_opens_group_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.course_id],
			foreignColumns: [courses.id],
			name: "group_topic_opens_course_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.topic_id],
			foreignColumns: [course_topics.id],
			name: "group_topic_opens_topic_id_fkey"
		}).onDelete("cascade"),
	unique("uq_group_topic_opens").on(table.group_id, table.topic_id),
]);

// Why a checkout was not paid, one answer per order (migrations.ts, 2026-11-21). Read with raw
// SQL that tolerates the table being absent until its migration has run.
export const payment_order_feedback = pgTable("payment_order_feedback", {
	order_id: integer().primaryKey().notNull(),
	user_id: integer().notNull(),
	reason: varchar({ length: 32 }).notNull(),
	note: text(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("ix_payment_order_feedback_user").using("btree", table.user_id.asc().nullsLast().op("int4_ops"), table.created_at.asc().nullsLast().op("timestamptz_ops")),
	foreignKey({
			columns: [table.order_id],
			foreignColumns: [payment_orders.id],
			name: "payment_order_feedback_order_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.user_id],
			foreignColumns: [users.id],
			name: "payment_order_feedback_user_id_fkey"
		}).onDelete("cascade"),
]);

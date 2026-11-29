/**
 * Postgres enum labels are the SQLAlchemy member NAMES (STUDENT, FREE, ACTIVE…);
 * the API speaks the member VALUES (student, free, active…). These two-way maps are
 * the only place that difference lives.
 */
export const dbRoleToApi = {
  STUDENT: "student",
  TEACHER: "teacher",
  ADMIN: "admin",
  HEAD_COUNSELOR: "head_counselor",
  CASHIER: "cashier",
  OFFLINE_TEACHER: "offline_teacher",
  MANAGER: "manager",
  HEAD_MANAGER: "head_manager",
  CHECKER: "checker",
} as const;
export type DbRole = keyof typeof dbRoleToApi;
export type ApiRole = (typeof dbRoleToApi)[DbRole];
export const apiRoleToDb = Object.fromEntries(
  Object.entries(dbRoleToApi).map(([k, v]) => [v, k]),
) as Record<ApiRole, DbRole>;

export const dbPlanToApi = { FREE: "free", BASIC: "basic", PREMIUM: "premium" } as const;
export type DbPlan = keyof typeof dbPlanToApi;
export type ApiPlan = (typeof dbPlanToApi)[DbPlan];
export const apiPlanToDb = Object.fromEntries(
  Object.entries(dbPlanToApi).map(([k, v]) => [v, k]),
) as Record<ApiPlan, DbPlan>;

export const dbSubStatusToApi = {
  ACTIVE: "active",
  EXPIRED: "expired",
  CANCELLED: "cancelled",
  PENDING: "pending",
} as const;
export type DbSubStatus = keyof typeof dbSubStatusToApi;
export type ApiSubStatus = (typeof dbSubStatusToApi)[DbSubStatus];
export const apiSubStatusToDb = Object.fromEntries(
  Object.entries(dbSubStatusToApi).map(([k, v]) => [v, k]),
) as Record<ApiSubStatus, DbSubStatus>;

/** Invert a NAME→value map into value→NAME. */
function invert<T extends Record<string, string>>(map: T): Record<T[keyof T], keyof T> {
  return Object.fromEntries(Object.entries(map).map(([k, v]) => [v, k])) as Record<T[keyof T], keyof T>;
}

export const dbSectionToApi = { READING_WRITING: "reading_writing", MATH: "math" } as const;
export const apiSectionToDb = invert(dbSectionToApi);
export type ApiSection = (typeof dbSectionToApi)[keyof typeof dbSectionToApi];

export const dbModuleToApi = { MODULE_1: "module_1", MODULE_2: "module_2" } as const;
export const apiModuleToDb = invert(dbModuleToApi);
export type ApiModule = (typeof dbModuleToApi)[keyof typeof dbModuleToApi];

export const dbDifficultyToApi = { STANDARD: "standard", EASIER: "easier", HARDER: "harder" } as const;
export const apiDifficultyToDb = invert(dbDifficultyToApi);
export type ApiDifficulty = (typeof dbDifficultyToApi)[keyof typeof dbDifficultyToApi];

export const dbAttemptStatusToApi = {
  IN_PROGRESS: "in_progress",
  COMPLETED: "completed",
  ABANDONED: "abandoned",
  TIMED_OUT: "timed_out",
} as const;
export const apiAttemptStatusToDb = invert(dbAttemptStatusToApi);
export type ApiAttemptStatus = (typeof dbAttemptStatusToApi)[keyof typeof dbAttemptStatusToApi];

export const dbTestTypeToApi = {
  FULL_TEST: "full_test",
  SECTION_TEST: "section_test",
  MODULE_TEST: "module_test",
  MINI_TEST: "mini_test",
} as const;
export const apiTestTypeToDb = invert(dbTestTypeToApi);
export type ApiTestType = (typeof dbTestTypeToApi)[keyof typeof dbTestTypeToApi];

export const dbQuestionTypeToApi = {
  MULTIPLE_CHOICE: "multiple_choice",
  MULTIPLE_CHOICE_MATH: "multiple_choice_math",
  STUDENT_PRODUCED_RESPONSE: "student_produced_response",
} as const;
export const apiQuestionTypeToDb = invert(dbQuestionTypeToApi);
export type ApiQuestionType = (typeof dbQuestionTypeToApi)[keyof typeof dbQuestionTypeToApi];

export const dbQuestionDifficultyToApi = { EASY: "easy", MEDIUM: "medium", HARD: "hard" } as const;
export const apiQuestionDifficultyToDb = invert(dbQuestionDifficultyToApi);
export type ApiQuestionDifficulty = (typeof dbQuestionDifficultyToApi)[keyof typeof dbQuestionDifficultyToApi];

export const dbDomainToApi = {
  CRAFT_AND_STRUCTURE: "craft_and_structure",
  INFORMATION_AND_IDEAS: "information_and_ideas",
  STANDARD_ENGLISH_CONVENTIONS: "standard_english_conventions",
  EXPRESSION_OF_IDEAS: "expression_of_ideas",
  ALGEBRA: "algebra",
  ADVANCED_MATH: "advanced_math",
  PROBLEM_SOLVING_DATA_ANALYSIS: "problem_solving_data_analysis",
  GEOMETRY_TRIGONOMETRY: "geometry_trigonometry",
} as const;
export const apiDomainToDb = invert(dbDomainToApi);
export type ApiDomain = (typeof dbDomainToApi)[keyof typeof dbDomainToApi];

export const dbContentTypeToApi = {
  VIDEO: "video",
  ARTICLE: "article",
  PRACTICE: "practice",
  LESSON: "lesson",
} as const;
export const apiContentTypeToDb = invert(dbContentTypeToApi);
export type ApiContentType = (typeof dbContentTypeToApi)[keyof typeof dbContentTypeToApi];

/** Test scope lives only in JSON config, never in a Postgres enum — values are already lowercase. */
export const TEST_SCOPES = ["full", "rw_only", "math_only", "single_module"] as const;
export type TestScope = (typeof TEST_SCOPES)[number];

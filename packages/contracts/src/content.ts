/**
 * Port of backend/app/schemas/content.py, plus the query parameters
 * backend/app/api/v1/endpoints/content.py declares inline on the two list routes.
 *
 * Every response order below is Pydantic's MRO order: `class X(Base, TimestampSchema)`
 * collects TimestampSchema's two timestamps first, then Base's own fields, then X's — which
 * is why `id` lands near the end of a content or category object rather than at the front.
 */
import { z } from "zod";
import { PyBool } from "./common";
import { queryBool } from "./query";

export const CONTENT_TYPES = [
  "video",
  "article",
  "practice",
  "lesson",
] as const;

const ContentTypeEnum = z.enum(CONTENT_TYPES);
const SectionEnum = z.enum(["reading_writing", "math"]);
const DomainEnum = z.enum([
  "craft_and_structure",
  "information_and_ideas",
  "standard_english_conventions",
  "expression_of_ideas",
  "algebra",
  "advanced_math",
  "problem_solving_data_analysis",
  "geometry_trigonometry",
]);

export type ContentTypeValue = z.infer<typeof ContentTypeEnum>;

/**
 * ContentResource — all three fields are required, and because it is a response model too,
 * Pydantic re-validates what the JSON column holds on the way out: a stored resource with
 * extra keys comes back trimmed to these three.
 */
export const ContentResource = z.object({
  title: z.string(),
  url: z.string(),
  type: z.string(),
});
export type ContentResource = z.infer<typeof ContentResource>;

// ---------------------------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------------------------

/**
 * The filters here *are* typed as enums in Python (unlike the question bank's, which are bare
 * strings), so a nonsense `section` is an ordinary 422 rather than a driver crash.
 */
export const ContentListQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  page_size: z.coerce.number().int().min(1).max(100).default(20),
  category_id: z.coerce.number().int().optional(),
  section: SectionEnum.optional(),
  domain: DomainEnum.optional(),
  content_type: ContentTypeEnum.optional(),
  search: z.string().optional(),
});
export type ContentListQuery = z.infer<typeof ContentListQuery>;

export const AdminContentListQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  page_size: z.coerce.number().int().min(1).max(100).default(20),
  is_published: queryBool,
});
export type AdminContentListQuery = z.infer<typeof AdminContentListQuery>;

// ---------------------------------------------------------------------------------------------
// Request bodies
// ---------------------------------------------------------------------------------------------

/** ContentCreate = ContentBase + category_id + related_question_ids. */
export const ContentCreate = z.object({
  title: z.string().max(255),
  slug: z.string().max(255),
  description: z.string().nullable().optional(),
  content_type: ContentTypeEnum,
  body: z.string().nullable().optional(),
  video_url: z.string().nullable().optional(),
  video_duration_seconds: z.number().int().nullable().optional(),
  video_thumbnail_url: z.string().nullable().optional(),
  resources: z.array(ContentResource).nullable().optional(),
  section: SectionEnum.nullable().optional(),
  domain: DomainEnum.nullable().optional(),
  skill_tags: z.array(z.string()).nullable().optional(),
  is_published: PyBool.default(false),
  is_premium: PyBool.default(false),
  order_index: z.number().int().default(0),
  estimated_time_minutes: z.number().int().nullable().optional(),
  category_id: z.number().int().nullable().optional(),
  related_question_ids: z.array(z.number().int()).nullable().optional(),
});
export type ContentCreate = z.infer<typeof ContentCreate>;

/** ContentUpdate is its own model, not a partial of ContentBase: every field is optional. */
export const ContentUpdate = z.object({
  title: z.string().max(255).nullable().optional(),
  slug: z.string().max(255).nullable().optional(),
  description: z.string().nullable().optional(),
  content_type: ContentTypeEnum.nullable().optional(),
  body: z.string().nullable().optional(),
  video_url: z.string().nullable().optional(),
  video_duration_seconds: z.number().int().nullable().optional(),
  video_thumbnail_url: z.string().nullable().optional(),
  resources: z.array(ContentResource).nullable().optional(),
  section: SectionEnum.nullable().optional(),
  domain: DomainEnum.nullable().optional(),
  skill_tags: z.array(z.string()).nullable().optional(),
  category_id: z.number().int().nullable().optional(),
  is_published: PyBool.nullable().optional(),
  is_premium: PyBool.nullable().optional(),
  order_index: z.number().int().nullable().optional(),
  estimated_time_minutes: z.number().int().nullable().optional(),
  related_question_ids: z.array(z.number().int()).nullable().optional(),
});
export type ContentUpdate = z.infer<typeof ContentUpdate>;

export const ContentCategoryCreate = z.object({
  name: z.string().max(255),
  slug: z.string().max(255),
  description: z.string().nullable().optional(),
  icon: z.string().nullable().optional(),
  section: SectionEnum.nullable().optional(),
  domain: DomainEnum.nullable().optional(),
  order_index: z.number().int().default(0),
  parent_id: z.number().int().nullable().optional(),
});
export type ContentCategoryCreate = z.infer<typeof ContentCategoryCreate>;

export const ContentCategoryUpdate = z.object({
  name: z.string().max(255).nullable().optional(),
  slug: z.string().max(255).nullable().optional(),
  description: z.string().nullable().optional(),
  icon: z.string().nullable().optional(),
  section: SectionEnum.nullable().optional(),
  domain: DomainEnum.nullable().optional(),
  parent_id: z.number().int().nullable().optional(),
  order_index: z.number().int().nullable().optional(),
});
export type ContentCategoryUpdate = z.infer<typeof ContentCategoryUpdate>;

export const ContentProgressUpdate = z.object({
  progress_percent: z.number().int().min(0).max(100).nullable().optional(),
  last_position_seconds: z.number().int().nullable().optional(),
  is_completed: PyBool.nullable().optional(),
  notes: z.string().nullable().optional(),
  time_spent_seconds: z.number().int().nullable().optional(),
});
export type ContentProgressUpdate = z.infer<typeof ContentProgressUpdate>;

// ---------------------------------------------------------------------------------------------
// Responses
// ---------------------------------------------------------------------------------------------

export interface ContentResponse {
  created_at: string | null;
  updated_at: string | null;
  title: string;
  slug: string;
  description: string | null;
  content_type: string;
  body: string | null;
  video_url: string | null;
  video_duration_seconds: number | null;
  video_thumbnail_url: string | null;
  resources: ContentResource[] | null;
  section: string | null;
  domain: string | null;
  skill_tags: string[] | null;
  is_published: boolean;
  is_premium: boolean;
  order_index: number;
  estimated_time_minutes: number | null;
  id: number;
  category_id: number | null;
}

export interface ContentProgressResponse {
  id: number;
  content_id: number;
  is_completed: boolean;
  completed_at: string | null;
  progress_percent: number;
  last_position_seconds: number;
  total_time_seconds: number;
  notes: string | null;
}

export interface ContentWithProgressResponse extends ContentResponse {
  progress: ContentProgressResponse | null;
}

export interface ContentListResponse {
  total: number;
  page: number;
  page_size: number;
  total_pages: number;
  items: ContentResponse[];
}

export interface ContentCategoryResponse {
  created_at: string | null;
  updated_at: string | null;
  name: string;
  slug: string;
  description: string | null;
  icon: string | null;
  section: string | null;
  domain: string | null;
  order_index: number;
  id: number;
  parent_id: number | null;
  content_count: number;
}

/** The tree route never nests: see modules/content/routes.ts for why `children` is always []. */
export interface ContentCategoryTreeResponse extends ContentCategoryResponse {
  children: ContentCategoryTreeResponse[];
}

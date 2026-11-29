/**
 * The three response shapes of backend/app/schemas/content.py. Field order is Pydantic's MRO
 * order — TimestampSchema first, then the Base, then the subclass — which is why `id` sits
 * near the end of a content or category object instead of at the front.
 */
import type {
  ContentCategoryResponse,
  ContentProgressResponse,
  ContentResource,
  ContentResponse,
} from "@sat/contracts";
import type { schema } from "../../db/client";
import { dbContentTypeToApi, dbDomainToApi, dbSectionToApi } from "../../lib/enums";
import { iso } from "../../lib/serialize";

type ContentRow = typeof schema.contents.$inferSelect;
type CategoryRow = typeof schema.content_categories.$inferSelect;
type ProgressRow = typeof schema.content_progress.$inferSelect;

const apiSection = (label: string | null) =>
  label ? (dbSectionToApi[label as keyof typeof dbSectionToApi] ?? label) : null;
const apiDomain = (label: string | null) =>
  label ? (dbDomainToApi[label as keyof typeof dbDomainToApi] ?? label) : null;
const apiContentType = (label: string) =>
  dbContentTypeToApi[label as keyof typeof dbContentTypeToApi] ?? label;

/**
 * `resources` is a free-form jsonb column, but ContentResponse declares it as
 * `list[ContentResource] | None`, so Pydantic re-validates it on the way out and hands back
 * exactly `title`, `url` and `type` — extra keys in the stored object are dropped. (A stored
 * entry that is missing one of the three is a ResponseValidationError, i.e. a 500, on both
 * sides: here the reader gets `undefined` where Python gets the exception.)
 */
export function toResources(raw: unknown): ContentResource[] | null {
  if (!Array.isArray(raw)) return null;
  return raw.map((entry) => {
    const resource = (entry ?? {}) as Record<string, unknown>;
    return {
      title: resource.title as string,
      url: resource.url as string,
      type: resource.type as string,
    };
  });
}

export function toContentResponse(row: ContentRow): ContentResponse {
  return {
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
    title: row.title,
    slug: row.slug,
    description: row.description,
    content_type: apiContentType(row.content_type),
    body: row.body,
    video_url: row.video_url,
    video_duration_seconds: row.video_duration_seconds,
    video_thumbnail_url: row.video_thumbnail_url,
    resources: toResources(row.resources),
    section: apiSection(row.section),
    domain: apiDomain(row.domain),
    skill_tags: (row.skill_tags ?? null) as string[] | null,
    is_published: row.is_published,
    is_premium: row.is_premium,
    order_index: row.order_index,
    estimated_time_minutes: row.estimated_time_minutes,
    id: row.id,
    category_id: row.category_id,
  };
}

/** ContentProgressResponse does not inherit TimestampSchema, so it carries no timestamps. */
export function toProgressResponse(row: ProgressRow): ContentProgressResponse {
  return {
    id: row.id,
    content_id: row.content_id,
    is_completed: row.is_completed,
    completed_at: iso(row.completed_at),
    progress_percent: row.progress_percent,
    last_position_seconds: row.last_position_seconds,
    total_time_seconds: row.total_time_seconds,
    notes: row.notes,
  };
}

/** `content_count` is not a column — every route that returns a category computes it. */
export function toCategoryResponse(row: CategoryRow, contentCount: number): ContentCategoryResponse {
  return {
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
    name: row.name,
    slug: row.slug,
    description: row.description,
    icon: row.icon,
    section: apiSection(row.section),
    domain: apiDomain(row.domain),
    order_index: row.order_index,
    id: row.id,
    parent_id: row.parent_id,
    content_count: contentCount,
  };
}

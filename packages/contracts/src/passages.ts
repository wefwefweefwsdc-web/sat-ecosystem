/**
 * backend/app/schemas/test.py, the passage half — plus the query and list shapes that
 * backend/app/api/v1/endpoints/passages.py declares inline. Admin-only routes, all of them.
 */
import { z } from "zod";
import type { PassageResponse } from "./tests";

/** `alt` and `caption` default to null, so Pydantic hands them back on every figure. */
export const PassageFigure = z.object({
  url: z.string(),
  alt: z.string().nullable().default(null),
  caption: z.string().nullable().default(null),
});
export type PassageFigure = z.infer<typeof PassageFigure>;

/** PassageBase: `content` is the only required field. */
export const PassageCreate = z.object({
  title: z.string().nullable().optional(),
  content: z.string(),
  source: z.string().nullable().optional(),
  author: z.string().nullable().optional(),
  // Declared on PassageBase, so a client may send it — but the route recomputes it and never
  // reads what arrived. Kept here so an unexpected type still 422s the way FastAPI does.
  word_count: z.number().int().nullable().optional(),
  figures: z.array(PassageFigure).nullable().optional(),
  genre: z.string().nullable().optional(),
  topic_tags: z.array(z.string()).nullable().optional(),
});
export type PassageCreate = z.infer<typeof PassageCreate>;

/** PassageUpdate drops `word_count` — the route derives it from `content` instead. */
export const PassageUpdate = z.object({
  title: z.string().nullable().optional(),
  content: z.string().nullable().optional(),
  source: z.string().nullable().optional(),
  author: z.string().nullable().optional(),
  figures: z.array(PassageFigure).nullable().optional(),
  genre: z.string().nullable().optional(),
  topic_tags: z.array(z.string()).nullable().optional(),
});
export type PassageUpdate = z.infer<typeof PassageUpdate>;

export const PassageListQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  page_size: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().optional(),
});
export type PassageListQuery = z.infer<typeof PassageListQuery>;

export interface PassageListResponse {
  total: number;
  page: number;
  page_size: number;
  total_pages: number;
  items: PassageResponse[];
}

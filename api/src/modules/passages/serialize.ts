/**
 * PassageResponse, shared by the passage routes and by the student question view that embeds
 * a passage inside every Reading & Writing question.
 */
import type { PassageResponse } from "@sat/contracts";
import type { schema } from "../../db/client";
import { iso } from "../../lib/serialize";

type PassageRow = typeof schema.passages.$inferSelect;

/**
 * PassageFigure declares `alt` and `caption` as `str | None = None`, so Pydantic hands them
 * back on every figure even when the stored object omitted them.
 */
export function toFigures(raw: unknown): PassageFigureOut[] | null {
  if (!Array.isArray(raw)) return null;
  return raw.map((entry) => {
    const figure = (entry ?? {}) as Record<string, unknown>;
    return {
      url: figure.url as string,
      alt: (figure.alt ?? null) as string | null,
      caption: (figure.caption ?? null) as string | null,
    };
  });
}

interface PassageFigureOut {
  url: string;
  alt: string | null;
  caption: string | null;
}

/** Fields in Pydantic's MRO order: TimestampSchema, then PassageBase, then the id. */
export function toPassageResponse(p: PassageRow): PassageResponse {
  return {
    created_at: iso(p.created_at),
    updated_at: iso(p.updated_at),
    title: p.title,
    content: p.content,
    source: p.source,
    author: p.author,
    word_count: p.word_count,
    figures: toFigures(p.figures),
    genre: p.genre,
    topic_tags: (p.topic_tags ?? null) as string[] | null,
    id: p.id,
  };
}

/** `len(content.split())` — Python splits on runs of any whitespace and drops the empties. */
export function wordCount(content: string): number {
  return content.split(/\s+/).filter(Boolean).length;
}

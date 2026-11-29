/**
 * backend/app/schemas/vocabulary.py — the vocabulary shelf: books hold sets, sets hold words,
 * and a per-user progress row records which words a student has marked mastered.
 *
 * Response key order follows Pydantic's: base-class fields first, then the subclass's.
 */
import { z } from "zod";
import { PyBool } from "./common";

// ---------------------------------------------------------------------------------------------
// Responses
// ---------------------------------------------------------------------------------------------

export interface VocabularyWordResponse {
  word: string;
  definition: string;
  example_sentence: string | null;
  part_of_speech: string | null;
  order_index: number;
  id: number;
  set_id: number;
}

export interface VocabularySetResponse {
  title: string;
  order_index: number;
  id: number;
  book_id: number;
  created_at: string;
  word_count: number;
}

export interface VocabularySetWithWords extends VocabularySetResponse {
  words: VocabularyWordResponse[];
}

export interface VocabularyBookResponse {
  title: string;
  description: string | null;
  cover_color: string;
  order_index: number;
  is_published: boolean;
  id: number;
  created_at: string;
  set_count: number;
}

/** GET /vocabulary/books/{id}: the sets come back without their words, only a count. */
export interface VocabularyBookWithSets extends VocabularyBookResponse {
  sets: VocabularySetResponse[];
}

// ---------------------------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------------------------

export const WordImport = z.object({
  word: z.string(),
  definition: z.string(),
  example_sentence: z.string().nullable().optional(),
  part_of_speech: z.string().nullable().optional(),
});
export type WordImport = z.infer<typeof WordImport>;

export const SetImport = z.object({
  title: z.string(),
  words: z.array(WordImport),
});
export type SetImport = z.infer<typeof SetImport>;

export const BookImport = z.object({
  title: z.string(),
  description: z.string().nullable().optional(),
  cover_color: z.string().default("#4F46E5"),
  sets: z.array(SetImport),
});
export type BookImport = z.infer<typeof BookImport>;

export interface BookImportResult {
  status: string;
  book_id: number;
  sets: number;
}

// ---------------------------------------------------------------------------------------------
// Progress
// ---------------------------------------------------------------------------------------------

/** `words_mastered: dict[str, bool]` — the study page sends `{ "<word id>": true }`. */
export const VocabularyProgressUpdate = z.object({
  words_mastered: z.record(z.string(), PyBool).default({}),
});
export type VocabularyProgressUpdate = z.infer<typeof VocabularyProgressUpdate>;

/**
 * One finished vocabulary quiz round (learn mode). `score_total` is the number of words asked;
 * the route refuses more than the set holds. A round at 70% or better counts as a pass on the
 * weekly rating, once per set per week however many rounds are sent.
 */
export const VocabQuizResultCreate = z.object({
  score_correct: z.number().int().min(0),
  score_total: z.number().int().min(1),
});
export type VocabQuizResultCreate = z.infer<typeof VocabQuizResultCreate>;

export interface VocabQuizResultResponse {
  id: number;
  set_id: number;
  score_correct: number;
  score_total: number;
  passed: boolean;
  completed_at: string;
}

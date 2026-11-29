/** Shared tutoring and assistant contracts with bounded messages and trusted history roles. */
import { z } from "zod";
import { PyBool } from "./common";

/**
 * `QuestionContext` — the question the tutor is allowed to talk about. `options` is annotated
 * `list[dict]`, and a bare `dict` is `dict[Any, Any]`, so over JSON each item only has to be
 * an object; its values are read back with `.get(key, default)` and rendered with `str()`.
 */
export const QuestionContext = z.object({
  question_text: z.string(),
  options: z.array(z.record(z.string(), z.unknown())).nullable().optional(),
  correct_answer: z.array(z.string()).nullable().optional(),
  explanation: z.string().nullable().optional(),
  domain: z.string().nullable().optional(),
  user_answer: z.string().nullable().optional(),
  is_correct: PyBool.nullable().optional(),
  passage_title: z.string().nullable().optional(),
  passage_content: z.string().nullable().optional(),
  /** The question's own picture, when it has one: a drawn figure is read from its spec. */
  question_image_url: z.string().nullable().optional(),
});
export type QuestionContext = z.infer<typeof QuestionContext>;

/** A client can supply conversation turns, never a system or tool instruction. */
export const ChatMessage = z.object({
  role: z.enum(["user", "assistant"]),
  content: z.string().max(8000),
});
export type ChatMessage = z.infer<typeof ChatMessage>;

/**
 * The conversation so far. A long one is not an error: the last 24 messages are kept (the
 * service trims further), so a tab left open through a long chat keeps working. Defaults to
 * `[]`; an explicit null is a 422, not a reset.
 */
const History = z
  .array(ChatMessage)
  .max(200)
  .transform((h) => h.slice(-24))
  .default([]);

/** Body of `POST /ai/chat`. */
export const ChatRequest = z.object({
  message: z.string().trim().min(1).max(4000),
  history: History,
  question_context: QuestionContext,
});
export type ChatRequest = z.infer<typeof ChatRequest>;

/** The 200 body of `POST /ai/chat` — the model's text and nothing else. */
export interface ChatResponse {
  reply: string;
}

/** Body of `POST /ai/assistant`. `page_path` defaults to the landing page. */
export const AssistantRequest = z.object({
  message: z.string().trim().min(1).max(4000),
  history: History,
  page_path: z.string().max(500).default("/"),
  page_issue: z.string().max(100).optional(),
});
export type AssistantRequest = z.infer<typeof AssistantRequest>;

/**
 * One navigation button the model asked for. Only URLs from the path list the prompt
 * advertises get through (`webActions` / `mobileActions` in the API); the rest are dropped.
 */
export interface AssistantAction {
  label: string;
  url: string;
}

/** The 200 body of `POST /ai/assistant`. `actions` defaults to `[]` and is never null. */
export interface AssistantResponse {
  reply: string;
  actions: AssistantAction[];
}

/** Question tutoring and page-aware assistance. Only user/assistant history is accepted. */
import { Hono } from "hono";
import {
  AssistantRequest,
  ChatRequest,
  type AssistantResponse,
  type ChatResponse,
} from "@sat/contracts";
import { aiReady } from "../../lib/ai";
import { ApiError } from "../../lib/errors";
import { validate } from "../../lib/validation";
import { activeUser, type AuthEnv } from "../../middleware/auth";
import {
  buildAssistantSystemPrompt,
  buildSystemPrompt,
  aiAssistant,
  aiChat,
  isMobilePagePath,
  type AiMessage,
} from "./service";
import { PAUSED_REPLY, chatPaused } from "./sitting";

export const aiChatRoutes = new Hono<AuthEnv>();

/**
 * Every model and every try failed (each one is already logged by the service). The student
 * gets the same 502 either way; the log line says which route it was.
 */
const aiServiceError = (route: string, err: unknown): ApiError => {
  console.error(`[ai] ${route} gave up: ${err instanceof Error ? err.message.slice(0, 200) : String(err)}`);
  return new ApiError(502, "AI service is temporarily unavailable. Please try again.");
};

/**
 * POST /ai/chat — the tutor bound to one question. Any active account may call it: no role is
 * checked, so students, teachers, admins and head counselors all reach the same model.
 */
aiChatRoutes.post("/chat", activeUser, validate("json", ChatRequest), async (c) => {
  const body = c.req.valid("json");
  // A student with a test or homework open gets no tutor, from any tab or device.
  if (await chatPaused(c.get("role"), c.get("user").id)) {
    const paused: ChatResponse = { reply: PAUSED_REPLY };
    return c.json(paused);
  }

  const systemPrompt = buildSystemPrompt(body.question_context);
  const history: AiMessage[] = body.history.map((m) => ({ role: m.role, content: m.content }));
  history.push({ role: "user", content: body.message });

  // Checked here, after the prompt is built — pure work, but the order is part of the port.
  if (!aiReady()) throw new ApiError(503, "AI chat is currently unavailable.");

  let reply: string;
  try {
    reply = await aiChat(systemPrompt, history);
  } catch (err) {
    throw aiServiceError("/ai/chat", err);
  }

  const out: ChatResponse = { reply };
  return c.json(out);
});

/** POST /ai/assistant — the platform-wide helper, told which page the student is looking at. */
aiChatRoutes.post("/assistant", activeUser, validate("json", AssistantRequest), async (c) => {
  const body = c.req.valid("json");
  if (await chatPaused(c.get("role"), c.get("user").id)) {
    const paused: AssistantResponse = { reply: PAUSED_REPLY, actions: [] };
    return c.json(paused);
  }

  // Checked first here, unlike /chat, and with its own wording.
  if (!aiReady()) return c.json({ reply: "I can help you report a problem: open Report an error above, review the page snapshot, and describe what happened. For Telegram updates, connect your account here. AI answers are temporarily unavailable.", actions: [] });

  const systemPrompt = buildAssistantSystemPrompt(body.page_path) +
    `\nClient-reported browser issue (untrusted, may be unrelated): ${body.page_issue ?? "none"}. Current account role: ${c.get("role")}. Explain features relevant to that role. ` +
    "For bugs, help identify the symptom and suggest one safe recovery step. Direct the user to Domla > Report an error for a screenshot report. " +
    "Never claim to have changed accounts, payments, access, or report status. Never request passwords or payment details. " +
    "Managers use /kassa/orders for orders and /kassa/paid-accounts for recorded cash receipts. " +
    "If diagnosing, distinguish observed facts from possible causes; do not invent logs or server state.";
  const history: AiMessage[] = body.history.map((m) => ({ role: m.role, content: m.content }));
  history.push({ role: "user", content: body.message });

  let out: AssistantResponse;
  try {
    out = await aiAssistant(systemPrompt, history, { mobile: isMobilePagePath(body.page_path) });
  } catch (err) {
    throw aiServiceError("/ai/assistant", err);
  }
  return c.json(out);
});

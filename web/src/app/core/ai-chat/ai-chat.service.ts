import { Injectable, inject } from '@angular/core';
import { Observable, map } from 'rxjs';
import { ApiClient } from '../api/api-client';

/** Port of frontend/src/services/aiChat.ts — /ai/chat and /ai/assistant. */

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

/** Everything the model is told about the question the student is looking at. */
export interface QuestionContext {
  question_text: string;
  options?: Array<{ id: string; text: string; image_url?: string | null }> | null;
  correct_answer?: string[] | null;
  explanation?: string | null;
  domain?: string | null;
  user_answer?: string | null;
  is_correct?: boolean | null;
  passage_title?: string | null;
  passage_content?: string | null;
  question_image_url?: string | null;
}

/**
 * A photo pasted into a question is a base64 `data:` URL of hundreds of kilobytes that the tutor
 * cannot look at anyway, so it travels as the word `photo` and the server marks it as a picture.
 * A drawn figure (`data:image/svg+xml`) is kept: the server reads the figure's data out of it.
 */
const RASTER_DATA_URL = /^data:image\/(?!svg\+xml)[^"'\s]*/i;
const RASTER_SRC = /src=(["'])data:image\/(?!svg\+xml)[^"']*\1/gi;

function slimUrl(url: string | null | undefined): string | null | undefined {
  return url && RASTER_DATA_URL.test(url) ? 'photo' : url;
}

function slimHtml(html: string | null | undefined): string | null | undefined {
  return html ? html.replace(RASTER_SRC, 'src="photo"') : html;
}

function slimContext(ctx: QuestionContext): QuestionContext {
  return {
    ...ctx,
    question_text: slimHtml(ctx.question_text) ?? '',
    explanation: slimHtml(ctx.explanation),
    passage_content: slimHtml(ctx.passage_content),
    question_image_url: slimUrl(ctx.question_image_url),
    options: ctx.options?.map((o) => ({
      id: o.id,
      text: slimHtml(o.text) ?? '',
      image_url: slimUrl(o.image_url),
    })),
  };
}

export interface AssistantAction {
  label: string;
  url: string;
}

export interface AssistantReply {
  reply: string;
  actions: AssistantAction[];
}

@Injectable({ providedIn: 'root' })
export class AiChatService {
  private readonly api = inject(ApiClient);

  /** The question-scoped tutor in the exam and review pages. */
  sendChatMessage(
    message: string,
    history: ChatMessage[],
    context: QuestionContext,
  ): Observable<string> {
    return this.api
      .post<{ reply: string }>('/ai/chat', {
        message,
        history,
        question_context: slimContext(context),
      })
      .pipe(map((res) => res.reply));
  }

  /** The site-wide assistant, which may answer with links to follow. */
  sendAssistantMessage(
    message: string,
    history: ChatMessage[],
    pagePath: string,
    pageIssue?: string,
  ): Observable<AssistantReply> {
    return this.api.post<AssistantReply>('/ai/assistant', {
      message,
      history,
      page_path: pagePath,
      page_issue: pageIssue,
    });
  }
}

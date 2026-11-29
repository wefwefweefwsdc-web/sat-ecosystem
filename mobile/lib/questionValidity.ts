/**
 * Client-side mirror of the backend's completeness gate
 * (`backend/app/services/question_quality.py::is_question_unusable`).
 *
 * The backend now refuses to publish/approve/serve a question that would
 * render blank, so a stray unusable question here should be rare. This stays
 * as belt-and-suspenders: if one ever slips through (older content, a cache,
 * a bug), every question-rendering screen degrades the same way instead of
 * showing an empty gap.
 */

const HTML_TAG_RE = /<[^>]+>/g;

export interface QuestionOptionLike {
  id?: string;
  text?: string | null;
  image_url?: string | null;
}

/** True if `text` has real (non-HTML-markup) content, or an image is set. */
function hasTextOrImage(text: string | null | undefined, imageUrl: string | null | undefined): boolean {
  const stripped = (text ?? '').replace(HTML_TAG_RE, '').trim();
  if (stripped) return true;
  if (imageUrl) return true;
  return /<img/i.test(text ?? '');
}

/** True if the question stem has something to read or look at. */
export function hasQuestionBody(
  questionText: string | null | undefined,
  questionImageUrl?: string | null,
): boolean {
  return hasTextOrImage(questionText, questionImageUrl);
}

/** True if `opt` has real text or an image — i.e. isn't a blank choice. */
export function hasOptionBody(opt: QuestionOptionLike | null | undefined): boolean {
  if (!opt) return false;
  return hasTextOrImage(opt.text, opt.image_url);
}

/**
 * True if there are enough real answer options to choose between. Grid-in
 * (`student_produced_response`) questions have no options by design and
 * always pass.
 */
export function hasUsableOptions(
  options: QuestionOptionLike[] | null | undefined,
  questionType?: string | null,
): boolean {
  if (questionType === 'student_produced_response') return true;
  if (!options || options.length === 0) return false;
  return options.filter(hasOptionBody).length >= 2;
}

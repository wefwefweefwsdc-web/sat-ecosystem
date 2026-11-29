"""Hard completeness gate for questions reaching students.

`is_question_unusable()` answers one narrow question: would a student looking
at this question see literally nothing to read or answer? It is deliberately
stricter-only-where-it-matters and looser everywhere else than
`app.services.ocr_validator.validate_question()`, which is a separate,
*advisory* SAT-format quality linter (exactly-4-options-for-MCQ, correct_answer
presence, LaTeX balance, etc.) used to drive OCR auto-approval hints. A
question can fail that softer lint and still be perfectly servable — e.g. it's
fine to import a question now and fix its answer key later in Test Builder.
This predicate, by contrast, is meant to be reused as a hard gate at every
write/approve/publish/serve site so a blank-looking card never reaches a
student.
"""

import re

from app.models.enums import QuestionType

_HTML_TAG_RE = re.compile(r"<[^>]+>")

# Question types that legitimately have no `options` (grid-in / free response).
_NO_OPTIONS_TYPES = {QuestionType.STUDENT_PRODUCED_RESPONSE}


def _has_text_or_image(text: str | None, image_url: str | None) -> bool:
    """True if `text` has real (non-HTML-markup) content, or an image is set."""
    stripped = _HTML_TAG_RE.sub("", text or "").strip()
    if stripped:
        return True
    if image_url:
        return True
    return "<img" in (text or "").lower()


def has_usable_stem(question_text: str | None, question_image_url: str | None) -> bool:
    """True if the question stem itself has something to read or look at.

    Image-only stems (common in SAT math) are legitimate and must pass; only a
    stem that is blank/markup-only AND has no image is unusable.
    """
    return _has_text_or_image(question_text, question_image_url)


def has_usable_options(options: list[dict] | None, question_type) -> bool:
    """True if there are enough real answer options, or none are required.

    Skipped entirely for question types with no options by design (grid-in).
    Otherwise requires at least 2 options that each carry real text or an
    image — fewer than that leaves the student with nothing to choose between.
    """
    qtype_value = question_type.value if hasattr(question_type, "value") else question_type
    if qtype_value in {t.value for t in _NO_OPTIONS_TYPES}:
        return True

    if not options:
        return False

    usable = [
        opt for opt in options
        if isinstance(opt, dict) and _has_text_or_image(opt.get("text"), opt.get("image_url"))
    ]
    return len(usable) >= 2


def is_question_unusable(
    question_text: str | None,
    question_image_url: str | None,
    options: list[dict] | None,
    question_type,
) -> bool:
    """True if a student would see nothing to read/answer for this question.

    This is the single check every write/approve/publish/serve path should
    call before letting a question reach a student — see module docstring.
    """
    if not has_usable_stem(question_text, question_image_url):
        return True
    if not has_usable_options(options, question_type):
        return True
    return False

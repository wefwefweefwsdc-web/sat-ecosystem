"""
`POST /courses/{course_id}/topics/{topic_id}/import-pdf` — lifted out of
backend/app/api/v1/endpoints/courses.py, where it was one route among forty.

It is here, and not in the Hono API, for one reason: its first step renders every page of the
uploaded PDF with PyMuPDF. Everything after that — the Gemini sliding-window extraction, the
option-image cropping, the writes into the topic's homework pool — could have been ported, but
splitting a single request across two services would have bought a distributed transaction and
nothing else. So the whole route stays on the Python side, and Hono forwards it here
(api/src/modules/ocr/routes.ts, `courseImportPdfRoutes`).

The route body and the `_shuffle_options` helper it calls are copied unchanged. The only edit
is the import block: courses.py imported forty routes' worth of models and schemas, and this
file imports what these two functions actually touch.
"""

import random
from datetime import UTC, datetime
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, UploadFile, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.core.deps import AdminUser
from app.models.courses import CourseTopic, HomeworkPool
from app.models.enums import (
    ModuleDifficulty,
    QuestionDifficulty,
    QuestionDomain,
    QuestionType,
    SATModule,
    SATSection,
    TestType,
)
from app.models.test import Passage, Question, Test, TestModule
from app.schemas.courses import CourseQuestionsImportResponse

# Same prefix courses.py used, so the path the proxy forwards is the path that answers.
router = APIRouter(prefix="/courses", tags=["courses"])


def _shuffle_options(
    options: list[dict] | None,
    correct_answer: list[str],
) -> tuple[list[dict], list[str]]:
    """Randomize option order and remap correct_answer letters.

    Only applies to MCQ questions (where correct_answer contains option letter
    IDs like "A"/"B"). Grid-in questions (numeric correct_answer) are returned
    unchanged.
    """
    if not options or len(options) < 2:
        return options or [], correct_answer

    option_ids = {opt.get("id", "") for opt in options}
    if not any(ca in option_ids for ca in correct_answer):
        return options, correct_answer

    old_correct = set(correct_answer)
    shuffled = options.copy()
    random.shuffle(shuffled)

    labels = ["A", "B", "C", "D", "E"]
    new_options: list[dict] = []
    new_correct: list[str] = []
    for i, opt in enumerate(shuffled):
        old_id = opt.get("id", "")
        new_id = labels[i] if i < len(labels) else str(i)
        if old_id in old_correct:
            new_correct.append(new_id)
        new_options.append({**opt, "id": new_id})

    return new_options, new_correct


@router.post(
    "/{course_id}/topics/{topic_id}/import-pdf",
    response_model=CourseQuestionsImportResponse,
    status_code=status.HTTP_201_CREATED,
)
async def import_pdf_to_pool(
    course_id: int,
    topic_id: int,
    _admin: AdminUser,
    db: Annotated[AsyncSession, Depends(get_db)],
    file: UploadFile,
):
    """Upload a PDF → run OCR → auto-extract questions with images → add to homework pool."""
    import asyncio
    import base64

    topic_result = await db.execute(
        select(CourseTopic).where(CourseTopic.id == topic_id, CourseTopic.course_id == course_id)
    )
    if not topic_result.scalar_one_or_none():
        raise HTTPException(status_code=404, detail="Topic not found")

    pdf_bytes = await file.read()

    # Render PDF pages to JPEG images
    try:
        import fitz  # PyMuPDF
    except ImportError:
        raise HTTPException(status_code=500, detail="PyMuPDF is not installed")

    try:
        doc = fitz.open(stream=pdf_bytes, filetype="pdf")
        total_pages = len(doc)
        page_data: dict[int, dict] = {}
        for i in range(total_pages):
            page = doc[i]
            mat = fitz.Matrix(2.0, 2.0)
            pix = page.get_pixmap(matrix=mat, alpha=False)
            img_bytes = pix.tobytes("jpeg")
            page_data[i + 1] = {
                "image_b64": base64.b64encode(img_bytes).decode("utf-8"),
                "text": None,
            }
        doc.close()
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Failed to read PDF: {exc}")

    if not page_data:
        raise HTTPException(status_code=400, detail="PDF has no pages")

    # Run OCR extraction pipeline
    from app.services.ocr_pipeline import (
        build_sliding_windows,
        extract_window,
        dedup_merge_questions,
        crop_and_save_option_images,
    )
    from app.services.gemini_client import GeminiClient

    client = GeminiClient()
    windows = build_sliding_windows(total_pages, window_size=3, overlap=1)

    # Cap at 3 concurrent Gemini calls to avoid hitting rate limits
    semaphore = asyncio.Semaphore(3)

    async def _extract(w: list[int]) -> list[dict]:
        async with semaphore:
            return await extract_window(w, page_data, client)

    window_results = await asyncio.gather(
        *[_extract(w) for w in windows],
        return_exceptions=True,
    )

    all_questions: list[dict] = []
    for r in window_results:
        if isinstance(r, list):
            all_questions.extend(r)

    questions = dedup_merge_questions(all_questions)
    with_images = crop_and_save_option_images(questions, page_data)

    # Create questions and add to pool
    ts = int(datetime.now(UTC).timestamp())
    hidden_test = Test(
        title=f"__pdf_c{course_id}_t{topic_id}_{ts}__",
        test_type=TestType.MINI_TEST,
        is_published=False,
        is_premium=False,
        order_index=0,
    )
    db.add(hidden_test)
    await db.flush()

    hidden_module = TestModule(
        test_id=hidden_test.id,
        section=SATSection.MATH,
        module=SATModule.MODULE_1,
        difficulty=ModuleDifficulty.STANDARD,
        time_limit_minutes=60,
        order_index=0,
    )
    db.add(hidden_module)
    await db.flush()

    qtype_map = {
        "multiple_choice": QuestionType.MULTIPLE_CHOICE,
        "multiple_choice_math": QuestionType.MULTIPLE_CHOICE_MATH,
        "student_produced_response": QuestionType.STUDENT_PRODUCED_RESPONSE,
    }
    diff_map = {
        "easy": QuestionDifficulty.EASY,
        "medium": QuestionDifficulty.MEDIUM,
        "hard": QuestionDifficulty.HARD,
    }
    domain_map = {d.value: d for d in QuestionDomain}

    def _sanitize(v: str | None) -> str | None:
        """Strip null bytes that PostgreSQL rejects in text columns."""
        return v.replace("\x00", "") if isinstance(v, str) else v

    passage_cache: dict[str, int] = {}
    created = 0
    added_to_pool = 0
    errors: list[str] = []

    for idx, q in enumerate(questions):
        label = f"Q{idx + 1}"
        qtype_str = q.get("question_type", "multiple_choice")
        qtype = qtype_map.get(qtype_str)
        if not qtype:
            errors.append(f"{label}: unknown question_type '{qtype_str}'")
            continue

        question_text = _sanitize(q.get("question_text", "")) or ""
        passage_text_raw = _sanitize(q.get("passage_text"))
        explanation = _sanitize(q.get("explanation"))
        question_image_url = q.get("question_image_url")

        difficulty = diff_map.get(q.get("difficulty", "medium"), QuestionDifficulty.MEDIUM)
        domain_val = q.get("domain")
        domain = domain_map.get(domain_val) if domain_val else None
        shuffled_opts, shuffled_ans = _shuffle_options(
            q.get("options"), q.get("correct_answer") or []
        )

        async def _try_save(img_url: str | None, opts: list[dict] | None) -> tuple[bool, str]:
            """Attempt to save inside a savepoint. Returns (success, error_str)."""
            nonlocal passage_cache
            _passage_text = passage_text_raw
            try:
                async with db.begin_nested():
                    passage_id: int | None = None
                    if _passage_text:
                        key = _passage_text.strip()
                        if key in passage_cache:
                            passage_id = passage_cache[key]
                        else:
                            p = Passage(content=key)
                            db.add(p)
                            await db.flush()
                            passage_id = p.id
                            passage_cache[key] = passage_id

                    new_q = Question(
                        module_id=hidden_module.id,
                        question_number=idx + 1,
                        question_text=question_text,
                        question_type=qtype,
                        options=opts,
                        correct_answer=shuffled_ans,
                        difficulty=difficulty,
                        domain=domain,
                        explanation=explanation,
                        question_image_url=img_url,
                        passage_id=passage_id,
                    )
                    db.add(new_q)
                    await db.flush()
                    db.add(HomeworkPool(topic_id=topic_id, question_id=new_q.id))
                return True, ""
            except Exception as exc:
                if _passage_text:
                    passage_cache.pop(_passage_text.strip(), None)
                return False, str(exc)

        # First attempt: with inline image URLs
        ok, err = await _try_save(question_image_url, shuffled_opts)
        if not ok:
            # Retry without inline image data (avoids varchar(500) limit if migration not applied)
            opts_no_img = (
                [{k: v for k, v in opt.items() if k != "image_url"} for opt in shuffled_opts]
                if shuffled_opts else shuffled_opts
            )
            ok, err2 = await _try_save(None, opts_no_img)
            if ok:
                import logging as _logging
                _logging.getLogger(__name__).warning(
                    "PDF import %s: saved without inline image (original error: %s)", label, err
                )
            else:
                errors.append(f"{label}: {err2}")

        if ok:
            created += 1
            added_to_pool += 1

    return CourseQuestionsImportResponse(
        created=created,
        added_to_pool=added_to_pool,
        errors=errors,
        with_images=with_images,
    )

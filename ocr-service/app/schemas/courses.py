from datetime import datetime

from pydantic import BaseModel


# ----- Lesson -----

class LessonCreate(BaseModel):
    title: str
    video_url: str | None = None
    description: str | None = None
    duration_minutes: int | None = None
    order_index: int = 0
    is_published: bool = True


class LessonUpdate(BaseModel):
    title: str | None = None
    video_url: str | None = None
    description: str | None = None
    duration_minutes: int | None = None
    order_index: int | None = None
    is_published: bool | None = None


class LessonResponse(BaseModel):
    id: int
    topic_id: int
    title: str
    video_url: str | None
    description: str | None
    duration_minutes: int | None
    order_index: int
    is_published: bool
    is_locked: bool = False
    is_completed: bool = False
    is_accessible: bool = True

    model_config = {"from_attributes": True}


# ----- Topic -----

class TopicCreate(BaseModel):
    title: str
    description: str | None = None
    order_index: int = 0


class TopicUpdate(BaseModel):
    title: str | None = None
    description: str | None = None
    order_index: int | None = None


class TopicSummary(BaseModel):
    id: int
    course_id: int
    title: str
    description: str | None
    order_index: int
    lesson_count: int = 0
    pool_count: int = 0
    is_accessible: bool = True
    is_paywall_locked: bool = False

    model_config = {"from_attributes": True}


class TopicDetail(TopicSummary):
    lessons: list[LessonResponse] = []


# ----- Course -----

class CourseCreate(BaseModel):
    title: str
    description: str | None = None
    cover_color: str = "#00356B"  # brand navy — keep in step with PRESET_COLORS[0]
    cover_image_url: str | None = None
    order_index: int = 0
    is_published: bool = True
    is_mock_course: bool = False
    is_book_course: bool = False


class CourseUpdate(BaseModel):
    title: str | None = None
    description: str | None = None
    cover_color: str | None = None
    cover_image_url: str | None = None
    order_index: int | None = None
    is_published: bool | None = None
    is_mock_course: bool | None = None
    is_book_course: bool | None = None


class CourseSummary(BaseModel):
    id: int
    title: str
    description: str | None
    cover_color: str
    cover_image_url: str | None = None
    order_index: int
    is_published: bool
    is_mock_course: bool = False
    is_book_course: bool = False
    topic_count: int = 0

    model_config = {"from_attributes": True}


class CourseDetail(CourseSummary):
    topics: list[TopicSummary] = []
    is_enrolled: bool = False


# ----- Homework -----

class HomeworkStartResponse(BaseModel):
    attempt_id: int
    topic_id: int
    question_ids: list[int]
    total: int


class HomeworkAnswerSubmit(BaseModel):
    question_id: int
    answer: str | None = None


class HomeworkSubmitRequest(BaseModel):
    answers: list[HomeworkAnswerSubmit]


class HomeworkSubmitResponse(BaseModel):
    attempt_id: int
    score_correct: int
    score_total: int
    percentage: float


class HomeworkAnswerReview(BaseModel):
    question_id: int
    user_answer: str | None
    is_correct: bool
    correct_answer: list[str]
    question_text: str
    question_image_url: str | None = None
    options: list[dict] | None
    question_type: str
    explanation: str | None

    model_config = {"from_attributes": True}


class HomeworkReviewResponse(BaseModel):
    attempt_id: int
    topic_id: int
    score_correct: int
    score_total: int
    percentage: float
    completed_at: datetime | None
    answers: list[HomeworkAnswerReview]


class HomeworkAttemptSummary(BaseModel):
    id: int
    topic_id: int
    started_at: datetime
    completed_at: datetime | None
    score_correct: int | None
    score_total: int | None

    model_config = {"from_attributes": True}


class HomeworkAttemptResult(BaseModel):
    attempt_id: int
    score_correct: int
    score_total: int
    score_wrong: int
    score_unanswered: int
    percentage: float
    time_spent_seconds: int | None
    completed_at: datetime
    passed: bool


# ----- Admin -----

class PoolAddRequest(BaseModel):
    question_id: int


class EnrollRequest(BaseModel):
    user_id: int


# ----- AI Question Import -----

class CourseQuestionImportItem(BaseModel):
    question_text: str
    question_type: str  # multiple_choice | multiple_choice_math | student_produced_response
    options: list[dict] | None = None
    correct_answer: list[str]
    difficulty: str = "medium"
    domain: str | None = None
    explanation: str | None = None
    passage_text: str | None = None
    question_image_url: str | None = None


class CourseQuestionsImportRequest(BaseModel):
    questions: list[CourseQuestionImportItem]


class CourseQuestionsImportResponse(BaseModel):
    created: int
    added_to_pool: int
    errors: list[str] = []
    with_images: int = 0


# ----- Bulk pool import -----

class PoolBulkImportRequest(BaseModel):
    question_ids: list[int]


class PoolBulkImportResponse(BaseModel):
    added: int
    skipped: int
    not_found: int


# ----- Student progress monitor -----

class TopicProgressItem(BaseModel):
    topic_id: int
    title: str
    lessons_completed: int
    lessons_total: int
    last_completed_at: datetime | None
    homework_score: float | None


class StudentProgressResponse(BaseModel):
    user_id: int
    full_name: str
    email: str
    enrolled_at: datetime
    topics: list[TopicProgressItem]
    current_topic_title: str | None
    last_activity: datetime | None
    total_lessons_completed: int
    total_lessons: int
    status: str  # "active", "slow", "inactive"

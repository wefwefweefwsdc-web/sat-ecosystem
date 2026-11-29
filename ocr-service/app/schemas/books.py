from pydantic import BaseModel


class BookLessonCreate(BaseModel):
    title: str
    difficulty: str = "easy"
    video_url: str | None = None
    text_content: str | None = None
    task_json: str | None = None
    order_index: int = 0
    is_published: bool = True


class BookLessonUpdate(BaseModel):
    title: str | None = None
    difficulty: str | None = None
    video_url: str | None = None
    text_content: str | None = None
    task_json: str | None = None
    order_index: int | None = None
    is_published: bool | None = None


class BookLessonOut(BaseModel):
    id: int
    unit_id: int
    title: str
    difficulty: str
    video_url: str | None
    text_content: str | None
    task_json: str | None = None
    order_index: int
    is_published: bool
    is_completed: bool = False
    is_locked: bool = False

    model_config = {"from_attributes": True}


class BookUnitCreate(BaseModel):
    title: str
    description: str | None = None
    order_index: int = 0


class BookUnitUpdate(BaseModel):
    title: str | None = None
    description: str | None = None
    order_index: int | None = None


class BookUnitOut(BaseModel):
    id: int
    topic_id: int
    title: str
    description: str | None
    order_index: int
    lessons: list[BookLessonOut] = []
    pool_count: int = 0
    completed_lessons: int = 0
    total_lessons: int = 0

    model_config = {"from_attributes": True}


class BookChapterOut(BaseModel):
    id: int
    course_id: int
    title: str
    description: str | None
    order_index: int
    units: list[BookUnitOut] = []

    model_config = {"from_attributes": True}


class BookOut(BaseModel):
    id: int
    title: str
    description: str | None
    cover_color: str
    cover_image_url: str | None
    order_index: int
    is_published: bool
    chapters: list[BookChapterOut] = []
    total_units: int = 0
    completed_units: int = 0

    model_config = {"from_attributes": True}


class BookSummary(BaseModel):
    id: int
    title: str
    description: str | None
    cover_color: str
    cover_image_url: str | None
    order_index: int
    is_published: bool
    chapter_count: int = 0

    model_config = {"from_attributes": True}


class BookPoolBulkRequest(BaseModel):
    question_ids: list[int]

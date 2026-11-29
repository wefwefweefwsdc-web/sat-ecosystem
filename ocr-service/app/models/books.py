from datetime import UTC, datetime

from sqlalchemy import Boolean, DateTime, ForeignKey, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base
from app.models.base import TimestampMixin


class BookUnit(Base, TimestampMixin):
    __tablename__ = "book_units"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    topic_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("course_topics.id", ondelete="CASCADE"), nullable=False, index=True
    )
    title: Mapped[str] = mapped_column(String(255), nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    order_index: Mapped[int] = mapped_column(Integer, default=0, server_default="0")

    lessons: Mapped[list["BookLesson"]] = relationship(
        "BookLesson", back_populates="unit", cascade="all, delete-orphan",
        order_by="BookLesson.order_index",
    )
    pool: Mapped[list["BookUnitPool"]] = relationship(
        "BookUnitPool", back_populates="unit", cascade="all, delete-orphan",
        order_by="BookUnitPool.order_index",
    )


class BookLesson(Base, TimestampMixin):
    __tablename__ = "book_lessons"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    unit_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("book_units.id", ondelete="CASCADE"), nullable=False, index=True
    )
    title: Mapped[str] = mapped_column(String(255), nullable=False)
    difficulty: Mapped[str] = mapped_column(String(10), default="easy", server_default="easy")
    video_url: Mapped[str | None] = mapped_column(String(500), nullable=True)
    text_content: Mapped[str | None] = mapped_column(Text, nullable=True)
    task_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    order_index: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    is_published: Mapped[bool] = mapped_column(Boolean, default=True, server_default="true")

    unit: Mapped["BookUnit"] = relationship("BookUnit", back_populates="lessons")


class BookLessonCompletion(Base):
    __tablename__ = "book_lesson_completions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    lesson_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("book_lessons.id", ondelete="CASCADE"), nullable=False, index=True
    )
    completed_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=lambda: datetime.now(UTC), server_default="now()"
    )

    __table_args__ = (
        UniqueConstraint("user_id", "lesson_id", name="uq_book_lesson_completion_user_lesson"),
    )


class BookUnitPool(Base):
    __tablename__ = "book_unit_pool"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    unit_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("book_units.id", ondelete="CASCADE"), nullable=False, index=True
    )
    question_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("questions.id", ondelete="CASCADE"), nullable=False
    )
    order_index: Mapped[int] = mapped_column(Integer, default=0, server_default="0")

    unit: Mapped["BookUnit"] = relationship("BookUnit", back_populates="pool")

from datetime import UTC, datetime

from sqlalchemy import DateTime, ForeignKey, Integer, JSON, String, Text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base


class MathVocabUnit(Base):
    __tablename__ = "math_vocab_units"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    title: Mapped[str] = mapped_column(String(255), nullable=False)
    order_index: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=lambda: datetime.now(UTC), server_default="NOW()"
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=lambda: datetime.now(UTC),
        onupdate=lambda: datetime.now(UTC), server_default="NOW()"
    )

    words: Mapped[list["MathVocabWord"]] = relationship(
        "MathVocabWord", back_populates="unit", cascade="all, delete-orphan",
        order_by="MathVocabWord.order_index"
    )
    attempts: Mapped[list["MathVocabAttempt"]] = relationship(
        "MathVocabAttempt", back_populates="unit", cascade="all, delete-orphan"
    )


class MathVocabWord(Base):
    __tablename__ = "math_vocab_words"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    unit_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("math_vocab_units.id", ondelete="CASCADE"),
        nullable=False, index=True
    )
    word: Mapped[str] = mapped_column(String(255), nullable=False)
    definition: Mapped[str] = mapped_column(Text, nullable=False)
    example_sentence: Mapped[str | None] = mapped_column(Text, nullable=True)
    part_of_speech: Mapped[str | None] = mapped_column(String(50), nullable=True)
    order_index: Mapped[int] = mapped_column(Integer, default=0, server_default="0")

    unit: Mapped["MathVocabUnit"] = relationship("MathVocabUnit", back_populates="words")


class MathVocabAttempt(Base):
    __tablename__ = "math_vocab_attempts"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    unit_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("math_vocab_units.id", ondelete="CASCADE"), nullable=False, index=True
    )
    score_correct: Mapped[int] = mapped_column(Integer, default=0)
    score_total: Mapped[int] = mapped_column(Integer, default=0)
    question_ids_used: Mapped[list] = mapped_column(JSON, default=list, server_default="[]")
    answers: Mapped[dict] = mapped_column(JSON, default=dict, server_default="{}")
    completed_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=lambda: datetime.now(UTC), server_default="NOW()"
    )

    unit: Mapped["MathVocabUnit"] = relationship("MathVocabUnit", back_populates="attempts")

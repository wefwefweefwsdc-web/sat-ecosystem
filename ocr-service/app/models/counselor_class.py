from __future__ import annotations

from datetime import datetime

from sqlalchemy import Boolean, DateTime, ForeignKey, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base
from app.models.base import TimestampMixin


class CounselorClass(Base, TimestampMixin):
    __tablename__ = "counselor_classes"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    counselor_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    description: Mapped[str | None] = mapped_column(Text)
    join_code: Mapped[str] = mapped_column(String(20), unique=True, nullable=False, index=True)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, server_default="true", nullable=False)

    counselor: Mapped["User"] = relationship("User", foreign_keys=[counselor_id])  # type: ignore[name-defined]
    members: Mapped[list["CounselorClassMember"]] = relationship(
        "CounselorClassMember", back_populates="cls", cascade="all, delete-orphan"
    )


class CounselorClassMember(Base, TimestampMixin):
    __tablename__ = "counselor_class_members"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    class_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("counselor_classes.id", ondelete="CASCADE"), nullable=False, index=True
    )
    student_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    joined_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False
    )

    cls: Mapped["CounselorClass"] = relationship("CounselorClass", back_populates="members")
    student: Mapped["User"] = relationship("User", foreign_keys=[student_id])  # type: ignore[name-defined]

    __table_args__ = (UniqueConstraint("class_id", "student_id", name="uq_counselor_class_member"),)

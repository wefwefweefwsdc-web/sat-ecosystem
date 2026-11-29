from datetime import date

from sqlalchemy import Boolean, Date, ForeignKey, Integer, JSON, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base
from app.models.base import TimestampMixin


class TeacherGroup(Base, TimestampMixin):
    __tablename__ = "teacher_groups"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    teacher_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    course_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("courses.id", ondelete="SET NULL"), nullable=True
    )
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    sat_exam_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    schedule_days: Mapped[list | None] = mapped_column(JSON, nullable=True)
    lessons_per_week: Mapped[int] = mapped_column(Integer, default=2, server_default="2")
    unlocked_lesson_count: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, server_default="true")

    teacher: Mapped["User"] = relationship("User", foreign_keys=[teacher_id])
    course: Mapped["Course"] = relationship("Course")
    lessons: Mapped[list["GroupLesson"]] = relationship(
        "GroupLesson",
        back_populates="group",
        cascade="all, delete-orphan",
        order_by="GroupLesson.lesson_order",
    )
    enrollments: Mapped[list["GroupEnrollment"]] = relationship(
        "GroupEnrollment",
        back_populates="group",
        cascade="all, delete-orphan",
    )
    course_links: Mapped[list["GroupCourseLink"]] = relationship(
        "GroupCourseLink",
        back_populates="group",
        cascade="all, delete-orphan",
    )


class GroupLesson(Base, TimestampMixin):
    __tablename__ = "group_lessons"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    group_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("teacher_groups.id", ondelete="CASCADE"), nullable=False, index=True
    )
    name: Mapped[str] = mapped_column(String(300), nullable=False)
    lesson_order: Mapped[int] = mapped_column(Integer, nullable=False)
    scheduled_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    is_conducted: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    is_unlocked: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)

    group: Mapped["TeacherGroup"] = relationship("TeacherGroup", back_populates="lessons")

    __table_args__ = (
        UniqueConstraint("group_id", "lesson_order", name="uq_group_lesson_order"),
    )


class GroupEnrollment(Base, TimestampMixin):
    __tablename__ = "group_enrollments"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    group_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("teacher_groups.id", ondelete="CASCADE"), nullable=False, index=True
    )
    student_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, server_default="true")

    group: Mapped["TeacherGroup"] = relationship("TeacherGroup", back_populates="enrollments")
    student: Mapped["User"] = relationship("User", foreign_keys=[student_id])

    __table_args__ = (
        UniqueConstraint("group_id", "student_id", name="uq_group_enrollment"),
    )


class GroupCourseLink(Base, TimestampMixin):
    """Links a teacher group to a course with a per-lesson unlock limit."""

    __tablename__ = "group_course_links"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    group_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("teacher_groups.id", ondelete="CASCADE"), nullable=False, index=True
    )
    course_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("courses.id", ondelete="CASCADE"), nullable=False, index=True
    )
    unlocked_lesson_count: Mapped[int] = mapped_column(Integer, default=0, server_default="0")

    group: Mapped["TeacherGroup"] = relationship("TeacherGroup", back_populates="course_links")
    course: Mapped["Course"] = relationship("Course")

    __table_args__ = (
        UniqueConstraint("group_id", "course_id", name="uq_group_course_link"),
    )


class GroupTestAccess(Base, TimestampMixin):
    """Links a teacher group to a mock test, granting all enrolled students access."""

    __tablename__ = "group_test_access"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    group_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("teacher_groups.id", ondelete="CASCADE"), nullable=False, index=True
    )
    test_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("tests.id", ondelete="CASCADE"), nullable=False, index=True
    )

    group: Mapped["TeacherGroup"] = relationship("TeacherGroup")

    __table_args__ = (
        UniqueConstraint("group_id", "test_id", name="uq_group_test_access"),
    )


class UserTestAccess(Base, TimestampMixin):
    """Direct per-user mock test access granted by admin (mirrors CourseEnrollment for tests)."""

    __tablename__ = "user_test_access"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    test_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("tests.id", ondelete="CASCADE"), nullable=False, index=True
    )

    __table_args__ = (
        UniqueConstraint("user_id", "test_id", name="uq_user_test_access"),
    )

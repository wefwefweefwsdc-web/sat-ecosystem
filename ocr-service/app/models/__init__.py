from app.models.base import Base, TimestampMixin
from app.models.enums import (
    AttemptStatus,
    ContentType,
    ModuleDifficulty,
    QuestionDifficulty,
    QuestionDomain,
    QuestionType,
    SATModule,
    SATSection,
    SubscriptionPlan,
    SubscriptionStatus,
    TestScope,
    TestType,
    UserRole,
)
# OCR-specific enums: OCRJobStatus, OCRProvider, QuestionReviewStatus
# Import from app.models.enums or app.models.ocr when needed
from app.models.user import RefreshToken, Subscription, User
from app.models.test import (
    AttemptAnswer,
    ModuleResult,
    Passage,
    Question,
    Test,
    TestAttempt,
    TestModule,
)
from app.models.content import Content, ContentCategory, ContentProgress
from app.models.vocabulary import VocabularyBook, VocabularyProgress, VocabularySet, VocabularyWord
from app.models.password_reset import PasswordResetToken
from app.models.courses import Course, CourseTopic, TopicLesson, HomeworkPool, HomeworkAttempt, HomeworkAnswer, LessonCompletion, CourseEnrollment
from app.models.books import BookUnit, BookLesson, BookLessonCompletion, BookUnitPool
from app.models.qr_code import QRCode
from app.models.teacher_groups import GroupEnrollment, GroupLesson, GroupTestAccess, TeacherGroup
from app.models.organization import (
    Assignment,
    AssignmentSubmission,
    Class,
    ClassStudent,
    Organization,
    OrganizationMember,
    StudentAssignment,
)
from app.models.analytics import (
    Achievement,
    DomainProgress,
    DrillAttempt,
    Leaderboard,
    Notification,
    PlatformAnalytics,
    ScoreHistory,
    StudentAnalytics,
    StudyPlan,
    StudyPlanTask,
    StudySession,
    UserAchievement,
)
from app.models.telegram import TelegramConnection
from app.models.payment import PaymentOrder, PaymentOrderStatus
# OCR models are imported separately to avoid circular deps and enum conflicts
# Import directly from app.models.ocr when needed
# from app.models.ocr import ExtractedQuestion, OCRJob, OCRJobPage

__all__ = [
    # Base
    "Base",
    "TimestampMixin",
    # Enums
    "AttemptStatus",
    "ContentType",
    "ModuleDifficulty",
    "QuestionDifficulty",
    "QuestionDomain",
    "QuestionType",
    "SATModule",
    "SATSection",
    "SubscriptionPlan",
    "SubscriptionStatus",
    "TestScope",
    "TestType",
    "UserRole",
    # User models
    "RefreshToken",
    "Subscription",
    "User",
    # Test models
    "AttemptAnswer",
    "ModuleResult",
    "Passage",
    "Question",
    "Test",
    "TestAttempt",
    "TestModule",
    # Content models
    "Content",
    "ContentCategory",
    "ContentProgress",
    # Vocabulary models
    "VocabularyBook",
    "VocabularySet",
    "VocabularyWord",
    "VocabularyProgress",
    # Organization models
    "Assignment",
    "AssignmentSubmission",
    "Class",
    "ClassStudent",
    "Organization",
    "OrganizationMember",
    "StudentAssignment",
    # Analytics models
    "Achievement",
    "DomainProgress",
    "DrillAttempt",
    "Leaderboard",
    "Notification",
    "PlatformAnalytics",
    "ScoreHistory",
    "StudentAnalytics",
    "StudyPlan",
    "StudyPlanTask",
    "StudySession",
    "UserAchievement",
    # Course models
    "Course",
    "CourseTopic",
    "TopicLesson",
    "HomeworkPool",
    "HomeworkAttempt",
    "HomeworkAnswer",
    "CourseEnrollment",
    # Book models
    "BookUnit",
    "BookLesson",
    "BookLessonCompletion",
    "BookUnitPool",
    # Telegram
    "TelegramConnection",
    # QR code models
    "QRCode",
    # Teacher group models
    "TeacherGroup",
    "GroupLesson",
    "GroupEnrollment",
    "GroupTestAccess",
    # Payment models
    "PaymentOrder",
    "PaymentOrderStatus",
    # OCR models - import from app.models.ocr directly
    # "ExtractedQuestion", "OCRJob", "OCRJobPage",
    # OCR enums - import from app.models.enums directly
    # "OCRJobStatus", "OCRProvider", "QuestionReviewStatus",
]

from __future__ import annotations

from enum import Enum

from sqlalchemy import BigInteger, ForeignKey, Integer, String
from sqlalchemy import Enum as SAEnum
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, TimestampMixin
from app.models.enums import SubscriptionPlan


class PaymentOrderStatus(str, Enum):
    PENDING = "pending"
    PAID = "paid"
    CANCELLED = "cancelled"


class PaymentOrder(Base, TimestampMixin):
    __tablename__ = "payment_orders"

    id: Mapped[int] = mapped_column(primary_key=True, index=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    days: Mapped[int] = mapped_column(Integer, nullable=False)
    # Which named tier this order buys. BASIC is marketed as "Standard", PREMIUM as "Pro";
    # both grant identical content access (Pro's extras are copy-only perks). Historical
    # orders predate tiers — they were all effectively Standard, hence the BASIC default.
    plan: Mapped[SubscriptionPlan] = mapped_column(
        SAEnum(SubscriptionPlan), nullable=False, default=SubscriptionPlan.BASIC
    )
    amount_tiyin: Mapped[int] = mapped_column(Integer, nullable=False)
    status: Mapped[str] = mapped_column(String(20), nullable=False, default=PaymentOrderStatus.PENDING)
    payme_transaction_id: Mapped[str | None] = mapped_column(String(255))
    payme_state: Mapped[int | None] = mapped_column(Integer)
    payme_create_time_ms: Mapped[int | None] = mapped_column(BigInteger)
    payme_perform_time_ms: Mapped[int | None] = mapped_column(BigInteger)
    payme_cancel_time_ms: Mapped[int | None] = mapped_column(BigInteger)
    payme_cancel_reason: Mapped[int | None] = mapped_column(Integer)
    promo_code_id: Mapped[int | None] = mapped_column(ForeignKey("promo_codes.id"), default=None)
    discount_tiyin: Mapped[int] = mapped_column(Integer, default=0, nullable=False)

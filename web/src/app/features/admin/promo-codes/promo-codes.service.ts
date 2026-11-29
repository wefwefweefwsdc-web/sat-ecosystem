import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { ToastService } from '@ui';
import { ApiClient } from '@core/api/api-client';
import { TIER_PRICES } from '@core/payments/payment.service';
import { daysLeft, isPast } from '@lib/tashkent-time';
import type {
  AdminPromoCode,
  AdminTrialList,
  OfferEmailSummary,
  PromoCodeCreateBody,
  PromoCodeDetail,
  PromoCodeFields,
  PromoCodeResponse,
  PromoCodeStats,
  PromoCodeStatus,
  PromoCodeToggleBody,
  PromoCodeUpdateBody,
  PromoCodeViolation,
  PromoRules,
  PromoRulesUpdateBody,
  PromoScope,
  PromoTargetType,
  TrialReminderPreview,
  TrialReminderSendBody,
  TrialReminderSendResponse,
  TrialReminderSendToResponse,
  TrialReminderSummary,
  TrialReminderTestResponse,
} from './promo-codes.types';

/**
 * `/admin/promo-codes` talks to the API through here, and every piece of the screen spells a
 * code the same way through the pure helpers below it: the table's badge, the details dialog
 * and the analytics leaderboard must not disagree about what "50,000 UZS" or "Barchaga" means.
 *
 * The Uzbek strings are the spec's own words and are kept verbatim; everything else is English.
 */
@Injectable({ providedIn: 'root' })
export class PromoCodesService {
  private readonly api = inject(ApiClient);
  private readonly toast = inject(ToastService);

  /** Every admin code, any type, newest first. The pupils' own codes are on `trials()`. */
  list(): Observable<AdminPromoCode[]> {
    return this.api.get<AdminPromoCode[]>('/promo-codes');
  }

  stats(): Observable<PromoCodeStats> {
    return this.api.get<PromoCodeStats>('/promo-codes/stats');
  }

  /** The minted free-week codes and the post-trial offers, each list capped with its true count. */
  trials(): Observable<AdminTrialList> {
    return this.api.get<AdminTrialList>('/promo-codes/trials');
  }

  /** Who the free-week reminder would reach now, who is left out, and how it has done so far. */
  reminderSummary(): Observable<TrialReminderSummary> {
    return this.api.get<TrialReminderSummary>('/promo-codes/trial-reminders');
  }

  /** The reminder email with sample data. `reopened` shows a lapsed pupil's wording. */
  reminderPreview(reopened: boolean): Observable<TrialReminderPreview> {
    return this.api.get<TrialReminderPreview>('/promo-codes/trial-reminders/preview', {
      reopened: reopened ? 'true' : 'false',
    });
  }

  /** The sample, actually sent, to the signed-in admin only. */
  sendReminderTest(): Observable<TrialReminderTestResponse> {
    return this.api.post<TrialReminderTestResponse>('/promo-codes/trial-reminders/test');
  }

  /** Mails the real email to the pupils named (at most 20), to check before the big send. */
  sendRemindersTo(emails: string[]): Observable<TrialReminderSendToResponse> {
    return this.api.post<TrialReminderSendToResponse>('/promo-codes/trial-reminders/send-to', {
      emails,
    });
  }

  /** Mails real pupils: at most `limit` of them, after `after_user_id`. */
  sendReminders(body: TrialReminderSendBody): Observable<TrialReminderSendResponse> {
    return this.api.post<TrialReminderSendResponse>('/promo-codes/trial-reminders/send', body);
  }

  /** Who the discount email would reach now, who is left out, and the terms it would state. */
  offerEmailSummary(): Observable<OfferEmailSummary> {
    return this.api.get<OfferEmailSummary>('/promo-codes/offer-emails');
  }

  /** The discount email with the admin's own name and today's terms. */
  offerEmailPreview(): Observable<TrialReminderPreview> {
    return this.api.get<TrialReminderPreview>('/promo-codes/offer-emails/preview');
  }

  /** The sample, actually sent, to the signed-in admin only. */
  sendOfferEmailTest(): Observable<TrialReminderTestResponse> {
    return this.api.post<TrialReminderTestResponse>('/promo-codes/offer-emails/test');
  }

  /** Mails the real discount email to the pupils named (at most 20). */
  sendOfferEmailsTo(emails: string[]): Observable<TrialReminderSendToResponse> {
    return this.api.post<TrialReminderSendToResponse>('/promo-codes/offer-emails/send-to', { emails });
  }

  /** Mails real pupils the discount: at most `limit` of them, after `after_user_id`. */
  sendOfferEmails(body: TrialReminderSendBody): Observable<TrialReminderSendResponse> {
    return this.api.post<TrialReminderSendResponse>('/promo-codes/offer-emails/send', body);
  }

  /** The code plus up to 200 of its redemptions. 404 for a pupil's own code. */
  detail(id: number): Observable<PromoCodeDetail> {
    return this.api.get<PromoCodeDetail>('/promo-codes/' + id);
  }

  /** Answers 201 with the code as the list shows it, so the caller can insert it as is. */
  create(body: PromoCodeCreateBody): Observable<AdminPromoCode> {
    return this.api.post<AdminPromoCode>('/promo-codes', body);
  }

  /**
   * Answers with the edited code. A code in use refuses a change to its name, type, value, plan
   * or audience with a 400 — resending them unchanged is fine, the server compares values.
   */
  update(id: number, body: PromoCodeUpdateBody): Observable<AdminPromoCode> {
    return this.api.patch<AdminPromoCode>('/promo-codes/' + id, body);
  }

  /**
   * Set the switch, or flip it when `isActive` is omitted. The Switch passes the value it now
   * shows, so a double-click cannot undo itself.
   */
  toggle(id: number, isActive?: boolean): Observable<AdminPromoCode> {
    const body: PromoCodeToggleBody = isActive === undefined ? {} : { is_active: isActive };
    return this.api.patch<AdminPromoCode>('/promo-codes/' + id + '/toggle', body);
  }

  /** 204. A code in use is refused with a 400 — switch it off instead. */
  remove(id: number): Observable<void> {
    return this.api.delete<void>('/promo-codes/' + id);
  }

  rules(): Observable<PromoRules> {
    return this.api.get<PromoRules>('/promo-codes/rules');
  }

  /** The switches and the percent together; they apply from the next request. */
  saveRules(body: PromoRulesUpdateBody): Observable<PromoRules> {
    return this.api.put<PromoRules>('/promo-codes/rules', body);
  }

  /**
   * Every copy button on the page. "Nusxalandi!" only once the write has landed: the API is
   * undefined on plain http outside localhost, and a refused write must not reach the global
   * ErrorHandler as an unhandled rejection (it would be beaconed as a client crash).
   */
  copyCode(code: string): void {
    const failed = () =>
      this.toast.toast({ variant: 'destructive', title: 'Could not copy', description: code });
    const clipboard = typeof navigator === 'undefined' ? undefined : navigator.clipboard;
    if (!clipboard) {
      failed();
      return;
    }
    clipboard
      .writeText(code)
      .then(() => this.toast.toast({ title: 'Nusxalandi!', description: code }), failed);
  }
}

// ---------------------------------------------------------------------------------------------
// The server's bounds, so a form can refuse what the schema would 422
// ---------------------------------------------------------------------------------------------

/** What the free week lasts when a trial code names no length — the server's own fallback. */
export const DEFAULT_TRIAL_DAYS = 7;

/** The ranges `PromoCodeCreate` / `PromoCodeUpdate` enforce, inclusive. */
export const PROMO_LIMITS = {
  codeLength: 64,
  descriptionLength: 255,
  percent: { min: 1, max: 100 },
  amountSom: { min: 1, max: 10_000_000 },
  durationDays: { min: 1, max: 90 },
  maxUses: { min: 1, max: 100_000 },
  perUserLimit: { min: 1, max: 100 },
} as const;

/** The paid plans as the checkout names them. */
export const SCOPE_LABELS: Record<PromoScope, string> = {
  all: 'All plans',
  basic: 'Standard',
  premium: 'Pro',
};

/**
 * `promoCodeViolations` from the contracts package, copied rule for rule: the same checks the
 * create schema answers with a 422 and the edit route with a 400, so the form can say so first.
 */
export function promoCodeViolations(v: PromoCodeFields): PromoCodeViolation[] {
  const out: PromoCodeViolation[] = [];
  const type = v.discount_type ?? 'percent';
  if (type === 'percent' && v.discount_percent == null) {
    out.push({
      field: 'discount_percent',
      message: 'A percentage discount needs discount_percent',
      missing: true,
    });
  }
  if (type === 'fixed' && v.discount_amount_som == null) {
    out.push({
      field: 'discount_amount_som',
      message: 'A fixed discount needs discount_amount_som',
      missing: true,
    });
  }
  if (type === 'trial' && v.duration_days == null) {
    out.push({
      field: 'duration_days',
      message: 'A free-trial code needs duration_days',
      missing: true,
    });
  }
  if ((v.target_type ?? 'public') !== 'public' && v.target_id == null) {
    out.push({ field: 'target_id', message: 'Choose who this code is for', missing: true });
  }
  const perUser = v.per_user_limit ?? 1;
  if (type === 'trial' && perUser > 1) {
    // The free week is once per pupil for life, whichever code pays for it.
    out.push({
      field: 'per_user_limit',
      message: 'A free-trial code can be used once per pupil',
      missing: false,
    });
  } else if (perUser > (v.max_uses ?? 1)) {
    out.push({
      field: 'per_user_limit',
      message: 'The per-pupil limit cannot be higher than the total number of uses',
      missing: false,
    });
  }
  if (v.starts_at && v.expires_at && Date.parse(v.starts_at) >= Date.parse(v.expires_at)) {
    out.push({
      field: 'starts_at',
      message: 'The start date must be before the end date',
      missing: false,
    });
  }
  return out;
}

/** The cheapest plan a code of this scope can buy, in so'm. */
export function cheapestPriceSom(scope: PromoScope): number {
  if (scope === 'all') return Math.min(TIER_PRICES.basic, TIER_PRICES.premium);
  return TIER_PRICES[scope];
}

/**
 * The server refuses a fixed amount at or above the cheapest plan in scope — that would be a
 * free plan billed at the 1 so'm floor. Null when the amount is fine; otherwise its sentence.
 */
export function fixedAmountProblem(scope: PromoScope, som: number | null): string | null {
  if (som === null) return null;
  const cheapest = cheapestPriceSom(scope);
  if (som < cheapest) return null;
  return (
    'A fixed discount must be less than ' +
    cheapest.toLocaleString('en-US') +
    ' UZS, the cheapest plan it applies to'
  );
}

/**
 * Eight characters from `crypto.getRandomValues`, with no I, O, 0 or 1 to misread on a poster.
 * The alphabet is exactly 32 long, so masking a byte to five bits is unbiased.
 */
export function randomPromoCode(length = 8): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let out = '';
  for (const b of bytes) out += alphabet[b & 31];
  return out;
}

// ---------------------------------------------------------------------------------------------
// How a code is spelled on screen
// ---------------------------------------------------------------------------------------------

/** `50000` → `50,000 UZS`. Commas, as the spec writes it and as /validate's message does. */
export function formatUzs(som: number): string {
  return Math.floor(som).toLocaleString('en-US') + ' UZS';
}

/** Payme amounts are stored in tiyin; shown as whole so'm. */
export function formatTiyin(tiyin: number): string {
  return formatUzs(tiyin / 100);
}

/** The fields that say what a code gives — shared by admin codes and the top-codes rows. */
export type PromoValueFields = Pick<
  PromoCodeResponse,
  'discount_type' | 'discount_percent' | 'discount_amount_som' | 'duration_days'
>;

export type PromoTone = 'green' | 'blue' | 'purple';

export interface PromoTypeBadge {
  /** `100% (7 kun Trial)`, `20% Chegirma` or `50,000 UZS`. */
  label: string;
  tone: PromoTone;
  /** Tailwind classes for `<span appBadge variant="outline" [class]="…">`. */
  class: string;
}

const TONE_CLASSES: Record<PromoTone, string> = {
  green:
    'border-transparent bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400',
  blue: 'border-transparent bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400',
  purple:
    'border-transparent bg-purple-100 text-purple-700 dark:bg-purple-900/30 dark:text-purple-400',
};

/** What a code gives, in the spec's words. */
export function typeLabel(code: PromoValueFields): string {
  if (code.discount_type === 'trial') {
    return '100% (' + (code.duration_days ?? DEFAULT_TRIAL_DAYS) + ' kun Trial)';
  }
  if (code.discount_type === 'fixed') return formatUzs(code.discount_amount_som ?? 0);
  return code.discount_percent + '% Chegirma';
}

/** Green for free days, blue for a percentage, purple for a fixed amount. */
export function typeBadge(code: PromoValueFields): PromoTypeBadge {
  const tone: PromoTone =
    code.discount_type === 'trial' ? 'green' : code.discount_type === 'fixed' ? 'purple' : 'blue';
  return { label: typeLabel(code), tone, class: TONE_CLASSES[tone] };
}

export type PromoAudienceFields = Pick<AdminPromoCode, 'target_type' | 'target_name'>;

/**
 * A targeted code whose pupil, group or counselor has been deleted. The server nulls the target
 * and the code quietly matches nobody, so the screen has to say so.
 */
export function targetDeleted(code: PromoAudienceFields): boolean {
  return code.target_type !== 'public' && code.target_name === null;
}

/**
 * `Barchaga`, `Individual: <name>`, `Guruh: <name>`, or `Guruh: <counselor> (learning centre)`
 * for a centre. A deleted target reads `(deleted)` in the name's place.
 */
export function audienceLabel(code: PromoAudienceFields): string {
  const name = code.target_name ?? '(deleted)';
  switch (code.target_type) {
    case 'user':
      return 'Individual: ' + name;
    case 'group':
      return 'Guruh: ' + name;
    case 'centre':
      return 'Guruh: ' + name + ' (learning centre)';
    default:
      return 'Barchaga';
  }
}

/** The list's audience filter. A learning centre is a group from where the admin sits. */
export type AudienceFilter = 'all' | 'public' | 'individual' | 'group';

export function audienceKind(type: PromoTargetType): Exclude<AudienceFilter, 'all'> {
  if (type === 'public') return 'public';
  if (type === 'user') return 'individual';
  return 'group';
}

export function matchesAudience(
  code: Pick<AdminPromoCode, 'target_type'>,
  filter: AudienceFilter,
): boolean {
  return filter === 'all' || audienceKind(code.target_type) === filter;
}

/** The list's status filter. A used-up code is as finished as an expired one. */
export type StatusFilter = 'all' | 'active' | 'expired';

export function matchesStatus(code: Pick<AdminPromoCode, 'status'>, filter: StatusFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'active') return code.status === 'active';
  return code.status === 'expired' || code.status === 'exhausted';
}

export const STATUS_LABELS: Record<PromoCodeStatus, string> = {
  active: 'Active',
  expired: 'Expired',
  exhausted: 'Exhausted',
  inactive: 'Inactive',
  scheduled: 'Scheduled',
};

/** The status pill, in the same rounded-full style the rest of the admin tables use. */
export function statusClass(status: PromoCodeStatus): string {
  const base = 'rounded-full px-2 py-0.5 text-xs';
  switch (status) {
    case 'active':
      return base + ' bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400';
    case 'scheduled':
      return base + ' bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400';
    case 'exhausted':
      return base + ' bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400';
    case 'expired':
      return base + ' bg-red-100 text-red-600 dark:bg-red-900/30 dark:text-red-400';
    default:
      return base + ' bg-muted text-muted-foreground';
  }
}

type UsesFields = Pick<PromoCodeResponse, 'max_uses' | 'used_count' | 'used_by_user_id'>;

/**
 * Uses so far against the cap. An uncapped code is single-use, and the server's guard on it is
 * `used_by_user_id`, not the counter — so that is what counts here, as it does in `status`.
 */
function usesOf(code: UsesFields): { used: number; limit: number } {
  if (code.max_uses !== null) return { used: code.used_count, limit: code.max_uses };
  return { used: code.used_by_user_id !== null ? 1 : 0, limit: 1 };
}

/** `12 / 50`. Always a fraction: an uncapped code really does allow exactly one use. */
export function usesLabel(code: UsesFields): string {
  const { used, limit } = usesOf(code);
  return used + ' / ' + limit;
}

/** 0..100, for the `Progress` bar beside `usesLabel`. */
export function usesPercent(code: UsesFields): number {
  const { used, limit } = usesOf(code);
  return limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 0;
}

/**
 * `No end date`, `Expired`, `Ends today`, `1 day left`, `12 days left` — counted in Tashkent
 * calendar days. Pair it with `formatTashkent(expires_at)` for the date itself.
 */
export function daysLeftLabel(
  expiresAt: string | null,
  now: string | number | Date = Date.now(),
): string {
  if (!expiresAt) return 'No end date';
  if (isPast(expiresAt, now)) return 'Expired';
  const days = daysLeft(expiresAt, now) ?? 0;
  if (days <= 0) return 'Ends today';
  return days === 1 ? '1 day left' : days + ' days left';
}

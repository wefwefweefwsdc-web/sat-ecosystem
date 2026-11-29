import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { ToastService } from '@ui';
import { ApiClient, type QueryParams } from '@core/api/api-client';
import type {
  ManualSaleCreateBody,
  ManualSaleCreateResult,
  ManualSaleCredentials,
  ManualSaleList,
  ManualSaleListQuery,
  ManualSaleMethod,
  ManualSaleMethodCode,
  ManualSalePlan,
  ManualSalePlanCode,
  PupilProfile,
} from './manual-sales.types';

/**
 * `/admin/manual-sales` talks to `/orders/manual` through here. Named for the ledger rather than
 * for `/orders`, which is also the public book-order form and has nothing to do with this page.
 *
 * The labels are the "Manual selling" sheet's own Uzbek words, because the operators who use the
 * page are the people who filled that sheet in.
 */
@Injectable({ providedIn: 'root' })
export class ManualSalesService {
  private readonly api = inject(ApiClient);
  private readonly toast = inject(ToastService);

  /** One page of the ledger, both sources, with the totals of everything the filters match. */
  list(query: ManualSaleListQuery): Observable<ManualSaleList> {
    const params: QueryParams = {};
    for (const [key, value] of Object.entries(query)) {
      if (value === '' || value === null || value === undefined) continue;
      params[key] = value as string | number;
    }
    return this.api.get<ManualSaleList>('/orders/manual', params);
  }

  /**
   * 201 with the credentials when the sale made the account, 200 `replayed: true` when this
   * `request_id` already made its sale. A 409's `detail` is a `ManualSaleConflict`.
   */
  create(body: ManualSaleCreateBody): Observable<ManualSaleCreateResult> {
    return this.api.post<ManualSaleCreateResult>('/orders/manual', body);
  }

  /** A new temporary password, for a pupil this panel created who has not signed in yet. 409 otherwise. */
  resetPassword(saleId: number): Observable<ManualSaleCredentials> {
    return this.api.post<ManualSaleCredentials>('/orders/manual/' + saleId + '/reset-password');
  }

  /** The pupil as `GET /users/:id` answers, with the region, district and school a sale fills. */
  getPupil(userId: number): Observable<PupilProfile> {
    return this.api.get<PupilProfile>('/users/' + userId);
  }

  /**
   * Copies `text` and says so. The toast names what was copied, never the text itself: the
   * password must not be repeated anywhere the dialog does not already show it.
   */
  copy(text: string, what: string): void {
    const failed = () =>
      this.toast.toast({ variant: 'destructive', title: "Nusxalab bo'lmadi", description: what });
    const clipboard = typeof navigator === 'undefined' ? undefined : navigator.clipboard;
    if (!clipboard) {
      failed();
      return;
    }
    clipboard
      .writeText(text)
      .then(() => this.toast.toast({ title: 'Nusxalandi!', description: what }), failed);
  }
}

// ---------------------------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------------------------

export const PLAN_LABELS: Record<ManualSalePlan, string> = {
  basic: 'Standard',
  premium: 'Pro',
};

export const PLAN_CODE_LABELS: Record<ManualSalePlanCode, string> = {
  ...PLAN_LABELS,
  other: 'Boshqa',
};

export const METHOD_LABELS: Record<ManualSaleMethod, string> = {
  cash: 'Naqd',
  card: 'Karta',
  bank: "Bank o'tkazmasi",
  payme: 'Payme',
};

export const METHOD_CODE_LABELS: Record<ManualSaleMethodCode, string> = {
  ...METHOD_LABELS,
  other: 'Boshqa',
};

/** The fourteen top-level divisions, for the region field's suggestions. Free text is still accepted. */
export const UZ_REGIONS: readonly string[] = [
  'Toshkent shahri',
  'Toshkent viloyati',
  'Andijon viloyati',
  'Buxoro viloyati',
  "Farg'ona viloyati",
  'Jizzax viloyati',
  'Xorazm viloyati',
  'Namangan viloyati',
  'Navoiy viloyati',
  'Qashqadaryo viloyati',
  'Samarqand viloyati',
  'Sirdaryo viloyati',
  'Surxondaryo viloyati',
  "Qoraqalpog'iston Respublikasi",
];

const SOM = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 });

/** `1 399 000 so'm`. A dash for null, so a table cell never has to test first. */
export function formatSom(amount: number | null | undefined): string {
  if (amount === null || amount === undefined || Number.isNaN(amount)) return '—';
  return SOM.format(amount) + " so'm";
}

// ---------------------------------------------------------------------------------------------
// Phones — a hand copy of packages/contracts/src/phone.ts; keep the two identical
// ---------------------------------------------------------------------------------------------

const PHONE_PUNCTUATION = /[\s\-().+  ]/g;

/**
 * Digits with the country code first and no `+`, or null when it is not a phone number: nine
 * digits get their 998, a 998 number must be twelve digits, an international one 11 to 15 digits
 * not starting with 0. The same rule the API applies, so the form refuses what the server would.
 */
export function normalizePhone(raw: string): string | null {
  const digits = raw.replace(PHONE_PUNCTUATION, '');
  if (!/^\d+$/.test(digits)) return null;
  if (digits.length === 9) return '998' + digits;
  if (digits.startsWith('998')) return digits.length === 12 ? digits : null;
  if (digits.length >= 11 && digits.length <= 15 && !digits.startsWith('0')) return digits;
  return null;
}

/** `+998 90 123 45 67` for an Uzbek number, `+` and the digits for anything else. */
export function formatPhone(phone: string): string {
  const d = phone.replace(/\D/g, '');
  if (d.length === 12 && d.startsWith('998')) {
    return '+998 ' + d.slice(3, 5) + ' ' + d.slice(5, 8) + ' ' + d.slice(8, 10) + ' ' + d.slice(10);
  }
  return d ? '+' + d : phone;
}

/**
 * A phone with its middle hidden: `+998 •••••• 67`. The ledger is a list of pupils' numbers, and
 * an admin reading it on a projector or over a shoulder should not be showing all of them.
 * One click on the row's eye shows it in full.
 */
export function maskPhone(phone: string): string {
  const shown = formatPhone(phone);
  if (shown.length <= 6) return shown;
  return shown.slice(0, 4) + ' ' + '•'.repeat(6) + ' ' + shown.slice(-2);
}

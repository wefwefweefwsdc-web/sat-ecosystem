/**
 * The CRM behind /kassa, /api/v1/crm (api/src/modules/crm). The types are hand-copied from
 * packages/contracts/src/crm.ts: the web never imports @sat/contracts. Keep the two in step.
 *
 * A pupil has a balance in so'm. A top-up adds to it and is the kassa's income; a purchase spends
 * it, opens what the product grants, and is the sale.
 */
import { Injectable, inject } from '@angular/core';
import type { Observable } from 'rxjs';
import { ApiClient } from '../api/api-client';

export type CrmPayMethod = 'cash' | 'card' | 'transfer' | 'payme';
export type CrmMethod = CrmPayMethod | 'balance';
export type CrmChannel = 'online' | 'offline' | 'books' | 'other';
export type CrmTrialStatus = 'planned' | 'done' | 'no_show' | 'cancelled';
export type CrmLedgerKind = 'topup' | 'purchase';
export type CrmPlan = 'basic' | 'premium';

export const CRM_PAY_METHODS: readonly CrmPayMethod[] = ['cash', 'card', 'transfer', 'payme'];
export const CRM_CHANNELS: readonly CrmChannel[] = ['online', 'offline', 'books', 'other'];
export const CRM_TRIAL_STATUSES: readonly CrmTrialStatus[] = ['planned', 'done', 'no_show', 'cancelled'];

export interface CrmAccess {
  plan: CrmPlan;
  expires_at: string | null;
}

export interface CrmStudent {
  id: number;
  full_name: string;
  phone: string | null;
  parent_phone: string | null;
  email: string | null;
  user_id: number | null;
  manager_id: number | null;
  manager_name: string | null;
  source: string | null;
  note: string | null;
  /** False: another manager's pupil, and the money fields say nothing. */
  money_visible: boolean;
  balance_uzs: number;
  spent_uzs: number;
  last_paid_on: string | null;
  access: CrmAccess | null;
  created_at: string;
}

export interface CrmPage<T> {
  items: T[];
  total: number;
  page: number;
  page_size: number;
  total_pages: number;
}

export interface CrmProgress {
  tests_completed: number;
  best_total_score: number | null;
  last_total_score: number | null;
  last_test_at: string | null;
  homework_done: number;
  lessons_done: number;
}

export interface CrmAccount {
  user_id: number;
  email: string;
  full_name: string | null;
  phone: string | null;
  personal_code: string;
  is_active: boolean;
  last_login_at: string | null;
  created_at: string;
  subscription: {
    plan: 'free' | CrmPlan;
    status: string;
    expires_at: string | null;
    payment_provider: string | null;
  } | null;
  progress: CrmProgress;
}

export interface CrmLedgerRow {
  id: number;
  student_id: number;
  student_name: string;
  student_phone: string | null;
  kind: CrmLedgerKind;
  amount_uzs: number;
  method: CrmMethod;
  is_income: boolean;
  product_id: number | null;
  product_name: string | null;
  list_price_uzs: number | null;
  manager_id: number | null;
  manager_name: string | null;
  access_plan: CrmPlan | null;
  access_until: string | null;
  note: string | null;
  paid_on: string;
  created_by_name: string | null;
  created_at: string;
  legacy: boolean;
}

export interface CrmTrial {
  id: number;
  student_id: number;
  student_name: string;
  student_phone: string | null;
  subject: string;
  scheduled_at: string;
  teacher_name: string | null;
  note: string | null;
  status: CrmTrialStatus;
  manager_id: number | null;
  manager_name: string | null;
  created_at: string;
}

export interface CrmStudentProfile {
  student: CrmStudent;
  ledger: CrmLedgerRow[];
  trials: CrmTrial[];
  account: CrmAccount | null;
}

/** The 409 `detail` when a phone or an account already belongs to someone. */
export interface CrmConflict {
  code: 'PHONE_TAKEN' | 'ACCOUNT_LINKED' | 'EMAIL_TAKEN' | 'ACCOUNT_PHONE_TAKEN';
  message: string;
  existing_student_id?: number;
  existing_user_id?: number;
}

export interface CrmAccountHit {
  user_id: number;
  email: string;
  full_name: string | null;
  phone: string | null;
  linked_student_id: number | null;
}

export interface CrmAccountLinkResult {
  account: CrmAccount;
  credentials: { email: string; temporary_password: string } | null;
}

export interface CrmMoneyResult {
  entries: CrmLedgerRow[];
  balance_uzs: number;
  replayed: boolean;
  access: CrmAccess | null;
  telegram_link: string | null;
}

export interface CrmMethodSum {
  method: CrmPayMethod;
  income_uzs: number;
  count: number;
}

export interface CrmManagerSum {
  manager_id: number | null;
  manager_name: string | null;
  income_uzs: number;
  income_count: number;
  sales_uzs: number;
  sales_count: number;
}

export interface CrmProductSum {
  product_id: number | null;
  product_name: string;
  sales_uzs: number;
  count: number;
}

export interface CrmDaySum {
  day: string;
  income_uzs: number;
  sales_uzs: number;
}

export interface CrmReportBlock {
  from: string;
  to: string;
  income_uzs: number;
  income_count: number;
  sales_uzs: number;
  sales_count: number;
  bonus_uzs: number;
  by_method: CrmMethodSum[];
  by_manager: CrmManagerSum[];
  by_product: CrmProductSum[];
  by_day: CrmDaySum[];
  /** Income per Tashkent hour, for a one-day window; empty otherwise. */
  by_hour: number[];
}

export interface CrmReport {
  scope: 'all' | 'mine';
  today: string;
  current: CrmReportBlock;
  previous: CrmReportBlock | null;
}

export interface CrmDashboard {
  scope: 'all' | 'mine';
  today: string;
  month_start: string;
  today_block: CrmReportBlock;
  month: CrmReportBlock;
  previous_month: CrmReportBlock;
  students_total: number;
  students_new_month: number;
  students_mine: number;
  trials_planned: number;
  balances_uzs: number;
  recent: CrmLedgerRow[];
}

export interface CrmProduct {
  id: number;
  name: string;
  channel: CrmChannel;
  /** Set on the website's own two plans: this row's price is the site's price. */
  tier: CrmPlan | null;
  grants_plan: CrmPlan | null;
  months: number;
  price_uzs: number;
  teacher_name: string | null;
  telegram_link: string | null;
  description: string | null;
  is_active: boolean;
  sort_order: number;
  updated_at: string;
  updated_by_name: string | null;
}

export interface CrmManager {
  id: number;
  full_name: string | null;
  email: string;
  role: 'manager' | 'head_manager';
  is_active: boolean;
  students_count: number;
  today_income_uzs: number | null;
  month_income_uzs: number | null;
  month_sales_uzs: number | null;
}

export interface CrmManagerCreateResult {
  manager: CrmManager;
  credentials: { email: string; temporary_password: string };
}

export interface CrmLegacyPreview {
  pending_rows: number;
  pending_uzs: number;
  usd_rows: number;
  already_imported: number;
}

export interface CrmLegacyResult {
  imported_rows: number;
  students_created: number;
  students_matched: number;
  skipped_usd: number;
}

// Request bodies and queries. Query shapes are type aliases so they are assignable to QueryParams.

export interface CrmStudentCreate {
  request_id: string;
  full_name: string;
  phone?: string | null;
  parent_phone?: string | null;
  email?: string | null;
  manager_id?: number | null;
  source?: string | null;
  note?: string | null;
}

export type CrmStudentUpdate = Partial<Omit<CrmStudentCreate, 'request_id'>>;

export type CrmStudentQuery = {
  search?: string;
  mine?: boolean;
  manager_id?: number;
  unassigned?: boolean;
  page?: number;
  page_size?: number;
};

export interface CrmTopupCreate {
  request_id: string;
  amount_uzs: number;
  method: CrmPayMethod;
  bonus?: boolean;
  note?: string | null;
}

export interface CrmPurchaseCreate {
  request_id: string;
  product_id: number;
  price_uzs?: number | null;
  /** Pay now: the shortfall is topped up in this method first. */
  pay_method?: CrmPayMethod | null;
  note?: string | null;
}

export type CrmAccountLink = { mode: 'link'; user_id: number } | { mode: 'create'; email: string };

export type CrmLedgerQuery = {
  from?: string;
  to?: string;
  manager_id?: number;
  kind?: CrmLedgerKind;
  method?: CrmMethod;
  search?: string;
  page?: number;
  page_size?: number;
};

export type CrmReportQuery = {
  from?: string;
  to?: string;
  manager_id?: number;
  compare?: boolean;
};

export interface CrmTrialCreate {
  subject: string;
  /** Without an offset it is Tashkent time. */
  scheduled_at: string;
  teacher_name?: string | null;
  note?: string | null;
}

export type CrmTrialUpdate = Partial<CrmTrialCreate> & { status?: CrmTrialStatus };

export type CrmTrialQuery = {
  status?: CrmTrialStatus;
  from?: string;
  to?: string;
  mine?: boolean;
};

export interface CrmProductCreate {
  name: string;
  channel: CrmChannel;
  grants_plan: CrmPlan | null;
  months: number;
  price_uzs: number;
  teacher_name?: string | null;
  telegram_link?: string | null;
  description?: string | null;
  is_active?: boolean;
  sort_order?: number;
}

export type CrmProductUpdate = Partial<CrmProductCreate>;

export interface CrmManagerCreate {
  full_name: string;
  email: string;
  phone?: string | null;
}

/** One line of a pupil's own history on the website: money paid in, or something it bought. */
export interface CrmMyEntry {
  id: number;
  kind: CrmLedgerKind;
  amount_uzs: number;
  /** How a top-up was paid; `balance` for a purchase. */
  method: CrmMethod;
  /** A top-up the centre gave, not one the pupil paid for. */
  bonus: boolean;
  product_name: string | null;
  access_plan: CrmPlan | null;
  access_until: string | null;
  /** `YYYY-MM-DD` in Tashkent. */
  paid_on: string;
}

/** GET /crm/me — the signed-in pupil's own centre account; `linked: false` for everyone else. */
export type CrmMyAccount =
  | { linked: false }
  | { linked: true; balance_uzs: number; entries: CrmMyEntry[]; entries_total: number };

/** `mine` and `unassigned` go only when true: `false` on the wire would still be a filter word. */
function flags<T extends Record<string, unknown>>(q: T): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(q)) {
    if (v === false || v === '' || v === undefined || v === null) continue;
    out[k] = v;
  }
  return out as T;
}

@Injectable({ providedIn: 'root' })
export class CrmService {
  private readonly api = inject(ApiClient);

  dashboard(): Observable<CrmDashboard> {
    return this.api.get<CrmDashboard>('/crm/dashboard');
  }

  /** The pupil's side: their own balance and history, read-only. Any signed-in user may ask. */
  me(): Observable<CrmMyAccount> {
    return this.api.get<CrmMyAccount>('/crm/me');
  }

  students(q: CrmStudentQuery): Observable<CrmPage<CrmStudent>> {
    return this.api.get<CrmPage<CrmStudent>>('/crm/students', flags(q));
  }

  createStudent(body: CrmStudentCreate): Observable<{ student: CrmStudent; replayed: boolean }> {
    return this.api.post('/crm/students', body);
  }

  profile(id: number): Observable<CrmStudentProfile> {
    return this.api.get<CrmStudentProfile>('/crm/students/' + id);
  }

  updateStudent(id: number, body: CrmStudentUpdate): Observable<CrmStudent> {
    return this.api.patch<CrmStudent>('/crm/students/' + id, body);
  }

  /** Admin only. */
  deleteStudent(id: number): Observable<void> {
    return this.api.delete<void>('/crm/students/' + id);
  }

  topup(id: number, body: CrmTopupCreate): Observable<CrmMoneyResult> {
    return this.api.post<CrmMoneyResult>('/crm/students/' + id + '/topups', body);
  }

  purchase(id: number, body: CrmPurchaseCreate): Observable<CrmMoneyResult> {
    return this.api.post<CrmMoneyResult>('/crm/students/' + id + '/purchases', body);
  }

  linkAccount(id: number, body: CrmAccountLink): Observable<CrmAccountLinkResult> {
    return this.api.post<CrmAccountLinkResult>('/crm/students/' + id + '/account', body);
  }

  /** The head manager and the admin. */
  unlinkAccount(id: number): Observable<void> {
    return this.api.delete<void>('/crm/students/' + id + '/account');
  }

  searchAccounts(search: string): Observable<CrmAccountHit[]> {
    return this.api.get<CrmAccountHit[]>('/crm/accounts', { search });
  }

  createTrial(id: number, body: CrmTrialCreate): Observable<CrmTrial> {
    return this.api.post<CrmTrial>('/crm/students/' + id + '/trials', body);
  }

  trials(q: CrmTrialQuery): Observable<CrmTrial[]> {
    return this.api.get<CrmTrial[]>('/crm/trials', flags(q));
  }

  updateTrial(id: number, body: CrmTrialUpdate): Observable<CrmTrial> {
    return this.api.patch<CrmTrial>('/crm/trials/' + id, body);
  }

  ledger(q: CrmLedgerQuery): Observable<CrmPage<CrmLedgerRow>> {
    return this.api.get<CrmPage<CrmLedgerRow>>('/crm/ledger', flags(q));
  }

  /** A semicolon CSV, BOM first so Excel reads it. */
  ledgerCsv(q: CrmLedgerQuery): Observable<Blob> {
    return this.api.blob('/crm/ledger/export', flags(q));
  }

  /** Admin only. */
  deleteLedgerRow(id: number): Observable<void> {
    return this.api.delete<void>('/crm/ledger/' + id);
  }

  report(q: CrmReportQuery): Observable<CrmReport> {
    return this.api.get<CrmReport>('/crm/reports', flags(q));
  }

  products(): Observable<CrmProduct[]> {
    return this.api.get<CrmProduct[]>('/crm/products');
  }

  createProduct(body: CrmProductCreate): Observable<CrmProduct> {
    return this.api.post<CrmProduct>('/crm/products', body);
  }

  updateProduct(id: number, body: CrmProductUpdate): Observable<CrmProduct> {
    return this.api.patch<CrmProduct>('/crm/products/' + id, body);
  }

  managers(): Observable<CrmManager[]> {
    return this.api.get<CrmManager[]>('/crm/managers');
  }

  assign(studentIds: number[], managerId: number | null): Observable<unknown> {
    return this.api.post('/crm/managers/assign', { student_ids: studentIds, manager_id: managerId });
  }

  createManager(body: CrmManagerCreate): Observable<CrmManagerCreateResult> {
    return this.api.post<CrmManagerCreateResult>('/crm/managers', body);
  }

  setManagerActive(id: number, isActive: boolean): Observable<CrmManager> {
    return this.api.patch<CrmManager>('/crm/managers/' + id, { is_active: isActive });
  }

  legacyPreview(): Observable<CrmLegacyPreview> {
    return this.api.get<CrmLegacyPreview>('/crm/legacy');
  }

  legacyImport(): Observable<CrmLegacyResult> {
    return this.api.post<CrmLegacyResult>('/crm/legacy/import');
  }
}

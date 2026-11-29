/**
 * Hand copies of `packages/contracts/src/manualSales.ts` — the web never imports
 * `@sat/contracts`. Keep the two in step: a field added there and not here is a field this page
 * silently ignores.
 */
import type { AdminUserWithSubscription } from '@core/admin';

export type ManualSalePlan = 'basic' | 'premium';
export type ManualSaleMethod = 'cash' | 'card' | 'bank' | 'payme';
export type ManualSaleMethodCode = ManualSaleMethod | 'other';
export type ManualSalePlanCode = ManualSalePlan | 'other';

export type ManualSaleSource = 'all' | 'admin_panel' | 'sheet';
export type ManualSaleSort =
  | 'recorded_on'
  | 'starts_on'
  | 'ends_on'
  | 'amount_uzs'
  | 'full_name'
  | 'created_at';
export type ManualSaleDateField = 'recorded_on' | 'starts_on' | 'ends_on' | 'registered_on';

/** The server's own limits, so the form refuses what the API would refuse before it is sent. */
export const MANUAL_SALE_LIMITS = {
  fullName: 255,
  phone: 50,
  email: 255,
  region: 100,
  district: 100,
  school: 255,
  receipt: 255,
  promo: 100,
  amountMax: 100_000_000,
  maxDays: 1100,
} as const;

/** `POST /orders/manual`. */
export interface ManualSaleCreateBody {
  request_id: string;
  is_new_user: boolean;
  user_id: number | null;
  full_name: string;
  phone: string | null;
  phone_2: string | null;
  email: string | null;
  region: string | null;
  district: string | null;
  school_or_center: string | null;
  plan: ManualSalePlan;
  amount_uzs: number;
  payment_method: ManualSaleMethod;
  receipt_or_transaction_id: string | null;
  promo_code: string | null;
  start_date: string;
  end_date: string;
}

/** `GET /orders/manual`. Blank and undefined are both "no filter". */
export interface ManualSaleListQuery {
  source?: ManualSaleSource;
  payment_method?: ManualSaleMethodCode | '';
  plan?: ManualSalePlanCode | '';
  payment_status?: string;
  region?: string;
  district?: string;
  school?: string;
  operator_id?: number;
  user_id?: number;
  amount_min?: number;
  amount_max?: number;
  date_field?: ManualSaleDateField;
  date_from?: string;
  date_to?: string;
  search?: string;
  sort?: ManualSaleSort;
  order?: 'asc' | 'desc';
  page?: number;
  page_size?: number;
}

/** One ledger row, from either source. */
export interface ManualSaleRow {
  id: number;
  /** `W-12` for a panel sale, the sheet's own row number for an imported one. */
  label: string;
  source: string;
  is_panel: boolean;
  sheet_row: number;
  user_id: number | null;
  operator_id: number | null;
  full_name: string | null;
  phone: string | null;
  phone_2: string | null;
  email: string | null;
  registered_on: string | null;
  region: string | null;
  district: string | null;
  school: string | null;
  plan_name: string | null;
  plan_code: ManualSalePlanCode;
  amount_uzs: number | null;
  payment_method: string | null;
  payment_method_code: ManualSaleMethodCode;
  payment_status: string | null;
  starts_on: string | null;
  ends_on: string | null;
  recorded_by_name: string | null;
  promo_code: string | null;
  /** The panel's receipt or transaction id, or the sheet's note, which is where the sheet kept it. */
  receipt: string | null;
  recorded_on: string | null;
  created_at: string;
  created_account: boolean;
  /** The pupil closed their account: the name, numbers, address and receipt are gone. */
  personal_data_removed: boolean;
}

export interface ManualSaleList {
  items: ManualSaleRow[];
  total: number;
  page: number;
  page_size: number;
  total_pages: number;
  /** Sums over every row the filters match, not only this page. */
  totals: { amount_uzs: number; admin_panel_uzs: number; sheet_uzs: number };
}

export interface ManualSaleCredentials {
  email: string;
  /** Shown to the operator once. Never stored in plain text, never logged. */
  temporary_password: string;
}

export interface ManualSaleSubscription {
  plan: string;
  status: string;
  starts_at: string | null;
  expires_at: string | null;
}

export interface ManualSaleCreateResult {
  sale: ManualSaleRow;
  /** True when this request_id had already made its sale: nothing new was written. */
  replayed: boolean;
  /** Only on the request that created the account. */
  credentials: ManualSaleCredentials | null;
  subscription: ManualSaleSubscription | null;
}

/** The structured `detail` of a 409 from `POST /orders/manual`. */
export type ManualSaleConflictCode =
  | 'EMAIL_TAKEN'
  | 'PHONE_TAKEN'
  | 'ALREADY_UNLIMITED'
  | 'TIER_CONFLICT'
  | 'OVERLAP';

export interface ManualSaleConflict {
  code: ManualSaleConflictCode;
  message: string;
  existing_user_id?: number;
  current_expires_at?: string;
  /** For OVERLAP: the first day after the pupil's current time runs out. */
  suggested_start?: string;
}

/** `GET /users/:id` as it now answers: the admin view plus the three profile fields a sale fills. */
export interface PupilProfile extends AdminUserWithSubscription {
  region: string | null;
  district: string | null;
  school_or_center: string | null;
}

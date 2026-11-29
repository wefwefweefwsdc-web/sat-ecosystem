/** Port of frontend/src/types/auth.ts: the same JSON the API returns. */
export type Role = 'student' | 'teacher' | 'admin' | 'head_counselor' | 'cashier' | 'offline_teacher' | 'manager' | 'head_manager' | 'checker';

export interface User {
  id: number;
  email: string;
  full_name: string | null;
  role: Role;
  is_active: boolean;
  /**
   * Preview mode: this account sees work that is deployed but not released. Optional because a
   * browser that was signed in before this shipped still holds a persisted user without the key
   * — which reads as false, the safe answer. The refresh in app.config.ts fills it in on the
   * next page load.
   */
  is_preview?: boolean;
  avatar_url?: string | null;
  /**
   * The guardian's number, for the SMS a counsellor sends with a mock result. Optional for the
   * same reason `is_preview` is: a browser signed in before this shipped holds a persisted user
   * without the key. Null means nobody has been asked yet - the results page asks at Share.
   */
  parent_phone?: string | null;
  personal_code?: string;
  subscription_plan?: SubscriptionPlan;
  /**
   * The row behind the plan, as `GET /users/me` has always sent it. Optional for the same
   * reason `is_preview` is: a browser signed in before this shipped holds a persisted user
   * without the key, and the refresh in app.config.ts fills it in on the next page load.
   *
   * Read it through `core/auth/subscription.ts` rather than directly — `status` is not
   * trustworthy on its own, because nothing on the server ever moves a row to EXPIRED.
   */
  subscription?: SubscriptionInfo | null;
  /**
   * When the 24-hour entry trial was given, or null if it never has been. Optional for the same
   * reason `is_preview` is. Its subscription row starts at this same instant, which is how the
   * dashboard tells the free hours apart from a plan bought later.
   */
  entry_trial_at?: string | null;
}

export type SubscriptionPlan = 'free' | 'basic' | 'premium';

/** schemas/user.py SubscriptionResponse — packages/contracts/src/users.ts SubscriptionInfo. */
export interface SubscriptionInfo {
  id: number;
  plan: SubscriptionPlan;
  status: string;
  starts_at: string | null;
  /** null means the grant never expires, not that it has run out. */
  expires_at: string | null;
}

export interface UserResponse extends User {
  created_at: string;
  updated_at: string;
}

/** TokenResponse from the API: refresh_token is null for web (it rides in the cookie). */
export interface AuthResponse {
  access_token: string;
  token_type: string;
  expires_in?: number;
  refresh_token?: string | null;
}

export interface LoginCredentials {
  email: string;
  password: string;
}

export interface RegisterData {
  email: string;
  password: string;
  full_name: string;
  phone: string;
  /** The guardian's number. Required by this form; optional on the wire, because the shipped
   *  mobile app does not send it and a 422 there would be unfixable from the server. */
  parent_phone: string;
  /** A landing-page guest's code: the account starts on the plan they already paid for. */
  claim_code?: string;
}

export interface MessageResponse {
  message: string;
  success: boolean;
}

/** Where each role lands after login, or when it hits a page it may not see (ProtectedRoute.tsx). */
export function homeFor(role: Role | undefined): string {
  switch (role) {
    case 'checker':
      return '/checker';
    case 'admin':
      return '/admin';
    case 'teacher':
      return '/teacher';
    case 'head_counselor':
      return '/counselor';
    case 'cashier':
    case 'manager':
    case 'head_manager':
      return '/kassa';
    default:
      return '/dashboard';
  }
}

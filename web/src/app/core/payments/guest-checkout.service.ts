import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { ApiClient } from '../api/api-client';
import type { SubscriptionTier } from './payment.service';

/*
 * Orders paid with no account behind them, and the claim codes that put them on one. The landing
 * page took such payments until 30 Oct 2026 and now asks for an account first; this is what lets
 * the ones already paid still reach an account. Apart from PaymentService because that one is in
 * the first bundle every visitor downloads, and only the landing page, /claim and /register ever
 * need this.
 */

export interface GuestOrderStatus {
  /** `claimed`: an account already holds the month. `cancelled`: Payme took it back. */
  status: 'pending' | 'paid' | 'claimed' | 'cancelled';
  tier: SubscriptionTier;
  days: number;
  amount_som: number;
  guest_name: string | null;
  guest_phone: string | null;
}

/**
 * Where the browser keeps a guest's claim code between the checkout and the registration, so a
 * tab closed on the Payme page can still find its way back. The code is also in the address
 * Payme returns to; this is the copy for somebody who comes back to the site some other way.
 */
export const GUEST_CLAIM_KEY = 'sat_guest_claim';

export interface StoredGuestClaim {
  code: string;
  tier: SubscriptionTier;
  at: number;
}

export function readGuestClaim(): StoredGuestClaim | null {
  try {
    const raw = localStorage.getItem(GUEST_CLAIM_KEY);
    const v = raw ? (JSON.parse(raw) as StoredGuestClaim) : null;
    return v && typeof v.code === 'string' ? v : null;
  } catch {
    return null;
  }
}

export function writeGuestClaim(v: StoredGuestClaim | null): void {
  try {
    if (v) localStorage.setItem(GUEST_CLAIM_KEY, JSON.stringify(v));
    else localStorage.removeItem(GUEST_CLAIM_KEY);
  } catch {
    // Private mode: the code on screen and in Payme's return address still work.
  }
}

@Injectable({ providedIn: 'root' })
export class GuestCheckoutService {
  private readonly api = inject(ApiClient);

  guestStatus(code: string): Observable<GuestOrderStatus> {
    return this.api.get<GuestOrderStatus>(`/payments/guest/${encodeURIComponent(code)}`);
  }

  /** Put a paid guest order on the signed-in account. */
  claimGuest(code: string): Observable<{ ok: boolean }> {
    return this.api.post<{ ok: boolean }>(`/payments/guest/${encodeURIComponent(code)}/claim`, {});
  }
}

import { Injectable, inject, signal } from '@angular/core';
import { PaymentService } from './payment.service';

/** Public availability, never a client-side grant or a visitor-based expiry clock. */
@Injectable({ providedIn: 'root' })
export class EntryTrialOffer {
  private readonly payments = inject(PaymentService);
  readonly hours = signal<number | null>(null);
  private requested = false;
  private requestedAt = 0;

  load(): void {
    if (this.requested && Date.now() - this.requestedAt < 30000) return;
    this.requested = true;
    this.requestedAt = Date.now();
    this.payments.getStatus().subscribe({
      next: (status) => {
        const hours = status.entry_trial_hours;
        this.hours.set(
          typeof hours === 'number' && Number.isFinite(hours) && hours > 0 ? hours : null,
        );
      },
      error: () => {
        this.hours.set(null);
        this.requested = false;
      },
    });
  }
}

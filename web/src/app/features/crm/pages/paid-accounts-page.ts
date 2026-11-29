import { Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ApiClient } from '@core/api/api-client';
interface Paid {
  id: number | null;
  source: string;
  user_id: number | null;
  full_name: string;
  income_uzs: string;
  payments: number;
  last_paid_on: string;
  plan: string | null;
  expires_at: string | null;
}
@Component({
  selector: 'app-paid-accounts',
  imports: [RouterLink],
  template: `
    <div class="card">
      <h2>Accounts with recorded payments</h2>
      <p class="muted">
        Actual kassa cash receipts. Free trials and bonus top-ups are excluded. Managers see their
        own receipts. Payme receipts are shown separately by source. Legacy journals are excluded.
        Do not enter the same online payment manually in kassa.
      </p>
      <p class="note">
        {{ total().toLocaleString() }} UZS &middot; {{ rows().length }} account/source rows shown
        (up to 500)
      </p>
      @if (error()) {
        <p class="err">Could not load paid accounts.</p>
        <button class="btn" (click)="load()">Retry</button>
      }
      @if (loading()) {
        <p>Loading...</p>
      }
      <div class="tw">
        <table>
          <thead>
            <tr>
              <th>Source</th>
              <th>Student</th>
              <th>Actual receipts</th>
              <th>Payments</th>
              <th>Last paid</th>
              <th>Current plan</th>
            </tr>
          </thead>
          <tbody>
            @for (r of rows(); track $index) {
              <tr>
                <td>{{ r.source }}</td>
                <td>
                  @if (r.id) {
                    <a class="link" [routerLink]="['/kassa/students', r.id]">{{ r.full_name }}</a>
                  } @else {
                    {{ r.full_name }}
                  }
                </td>
                <td>{{ (+r.income_uzs).toLocaleString() }} UZS</td>
                <td>{{ r.payments }}</td>
                <td>{{ r.last_paid_on }}</td>
                <td>
                  {{ r.plan || 'FREE'
                  }}<small class="muted">
                    {{ r.expires_at ? ' / ' + r.expires_at.slice(0, 10) : '' }}</small
                  >
                </td>
              </tr>
            }
          </tbody>
        </table>
      </div>
    </div>
  `,
})
export class PaidAccountsPage {
  private readonly api = inject(ApiClient);
  readonly rows = signal<Paid[]>([]);
  readonly error = signal(false);
  readonly loading = signal(false);
  readonly total = computed(() => this.rows().reduce((n, r) => n + Number(r.income_uzs), 0));
  constructor() {
    this.load();
  }
  load() {
    this.loading.set(true);
    this.error.set(false);
    this.api.get<Paid[]>('/crm/paid-accounts').subscribe({
      next: (r) => {
        this.rows.set(r);
        this.loading.set(false);
      },
      error: () => {
        this.error.set(true);
        this.loading.set(false);
      },
    });
  }
}

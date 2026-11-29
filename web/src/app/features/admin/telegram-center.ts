import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ApiClient } from '@core/api/api-client';
interface Overview {
  total: number;
  connected: number;
  missing: Array<{ id: number; full_name: string | null; email: string; role: string }>;
}
@Component({
  selector: 'app-telegram-center',
  imports: [FormsModule],
  template: ` <section class="mt-6 space-y-4 rounded-2xl border bg-card p-6" data-private>
    <div class="flex items-start justify-between gap-4">
      <div>
        <h2 class="text-lg font-semibold">Telegram connection &amp; broadcasts</h2>
        <p class="text-sm text-muted-foreground">
          Members can connect from Domla on every page. Telegram requires each person to start the
          bot.
        </p>
      </div>
      <button class="rounded border px-3 py-2 text-sm" (click)="load()">Refresh</button>
    </div>
    @if (overview(); as o) {
      <p class="text-sm font-medium">
        {{ o.connected }} / {{ o.total }} active accounts connected &middot;
        {{ o.total - o.connected }} still to connect
      </p>
      <details>
        <summary class="cursor-pointer text-sm">View unconnected accounts (latest 50)</summary>
        <div class="mt-3 max-h-56 overflow-auto text-sm">
          @for (u of o.missing; track u.id) {
            <p class="border-b py-2">
              {{ u.full_name || u.email }}
              <span class="text-muted-foreground">&middot; {{ u.role }}</span>
            </p>
          }
        </div>
      </details>
      <label class="block text-sm font-medium"
        >Announcement<textarea
          class="mt-2 w-full rounded-xl border bg-background p-3 font-normal"
          [(ngModel)]="text"
          (ngModelChange)="confirming.set(false)"
          maxlength="4000"
          rows="4"
          placeholder="Write an announcement for connected members"
        ></textarea>
      </label>
      @if (confirming()) {
        <div class="rounded-xl border border-primary/30 p-4">
          <p class="mb-3 text-sm">
            Send this message to {{ o.connected }} connected active accounts? The message will be
            sent as plain text.
          </p>
          <p class="mb-3 whitespace-pre-wrap text-sm">{{ text }}</p>
          <button
            class="rounded bg-primary px-4 py-2 text-sm text-primary-foreground"
            [disabled]="sending()"
            (click)="send()"
          >
            {{ sending() ? 'Sending...' : 'Confirm and send' }}</button
          ><button class="ml-3 text-sm" [disabled]="sending()" (click)="confirming.set(false)">
            Cancel
          </button>
        </div>
      } @else {
        <button
          class="rounded bg-primary px-4 py-2 text-sm text-primary-foreground"
          [disabled]="!text.trim() || !o.connected"
          (click)="confirming.set(true)"
        >
          Review broadcast
        </button>
      }
    }
    @if (message()) {
      <p class="text-sm" role="status">{{ message() }}</p>
    }
  </section>`,
})
export class TelegramCenter {
  private readonly api = inject(ApiClient);
  readonly overview = signal<Overview | null>(null);
  readonly confirming = signal(false);
  readonly sending = signal(false);
  readonly message = signal('');
  text = '';
  constructor() {
    this.load();
  }
  load() {
    this.api
      .get<Overview>('/telegram/overview')
      .subscribe({
        next: (o) => this.overview.set(o),
        error: () => this.message.set('Could not load Telegram connections.'),
      });
  }
  send() {
    if (this.sending()) return;
    this.sending.set(true);
    this.message.set('');
    this.api
      .post<{ sent: number; total_connected: number }>('/telegram/broadcast', { text: this.text })
      .subscribe({
        next: (r) => {
          this.sending.set(false);
          this.confirming.set(false);
          this.text = '';
          this.message.set(
            'Delivered: ' +
              r.sent +
              ' / ' +
              r.total_connected +
              '. Failed recipients are not counted as sent.',
          );
        },
        error: () => {
          this.sending.set(false);
          this.confirming.set(false);
          this.message.set(
            'Broadcast did not finish. Some messages may already have been sent; check before retrying.',
          );
        },
      });
  }
}

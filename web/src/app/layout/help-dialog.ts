import { Component, inject, model, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ApiClient } from '@core/api/api-client';
import { Button, DIALOG, Dialog } from '@ui';

/**
 * The "Send a report" dialog behind the student footer's Help button. POSTs /reports the way
 * StudentLayout.tsx does; the form resets whenever the dialog closes.
 */
@Component({
  selector: 'app-help-dialog',
  imports: [FormsModule, Button, ...DIALOG],
  template: `
    <app-dialog [open]="open()" (openChange)="onOpenChange($event)" class="sm:max-w-md">
      <div appDialogHeader>
        <h2 appDialogTitle>Send a report</h2>
        <p appDialogDescription>Describe your issue or question and we'll get back to you.</p>
      </div>

      @if (sent()) {
        <div class="py-6 text-center space-y-2">
          <p class="text-2xl">✅</p>
          <p class="font-medium">Sent successfully!</p>
          <p class="text-sm text-muted-foreground">We received your message and will reply soon.</p>
          <button appButton class="mt-4 w-full" (click)="onOpenChange(false)">Close</button>
        </div>
      } @else {
        <form class="space-y-4 pt-2" (ngSubmit)="submit()">
          <div class="space-y-1.5">
            <label class="text-sm font-medium">Subject</label>
            <input
              class="w-full rounded-md border bg-background px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-primary/30"
              placeholder="e.g. Bug, question, feedback…"
              name="subject"
              [(ngModel)]="subject"
              required
            />
          </div>
          <div class="space-y-1.5">
            <label class="text-sm font-medium">Message</label>
            <textarea
              class="w-full rounded-md border bg-background px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-primary/30 resize-none"
              rows="5"
              placeholder="Describe your issue in detail…"
              name="message"
              [(ngModel)]="message"
              required
            ></textarea>
          </div>
          <button appButton type="submit" class="w-full" [disabled]="pending()">
            {{ pending() ? 'Sending…' : 'Send report' }}
          </button>
        </form>
      }
    </app-dialog>
  `,
})
export class HelpDialog {
  private readonly api = inject(ApiClient);
  readonly open = model(false);
  protected readonly sent = signal(false);
  protected readonly pending = signal(false);
  protected subject = '';
  protected message = '';

  protected onOpenChange(value: boolean): void {
    this.open.set(value);
    if (!value) {
      this.sent.set(false);
      this.subject = '';
      this.message = '';
    }
  }

  protected submit(): void {
    const subject = this.subject.trim();
    const message = this.message.trim();
    if (!subject || !message || this.pending()) return;
    this.pending.set(true);
    this.api.post('/reports', { subject, message }).subscribe({
      next: () => {
        this.pending.set(false);
        this.sent.set(true);
      },
      error: () => this.pending.set(false),
    });
  }
}

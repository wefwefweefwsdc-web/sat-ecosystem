import { Component, DestroyRef, computed, inject, input, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ApiClient } from '@core/api/api-client';
import { cn } from '@lib/utils';
import { isQuestionPage } from '@core/support';
import { ToastService } from '@ui';

/** The API's limit on one answer (REPORT_REPLY_MAX in the contracts). */
const ANSWER_MAX = 2000;

/**
 * Port of frontend/src/pages/admin/ReportsPage.tsx — `/admin/reports`.
 *
 * The help reports a student files from the settings page. Two endpoints, no filters, no
 * paging: small enough that it calls ApiClient directly rather than earning a service.
 */

interface Report {
  id: number;
  subject: string;
  message: string;
  status: 'open' | 'in_process' | 'resolved' | 'rejected';
  has_screenshot?: boolean;
  page_path?: string | null;
  created_at: string;
  full_name: string | null;
  email: string;
  /** Staff answers sent to the pupil, oldest first. */
  replies?: ReportAnswer[];
}

interface ReportAnswer {
  id: number;
  message: string;
  created_at: string;
  /** The pupil has opened it. */
  is_read: boolean;
}

@Component({
  selector: 'app-admin-reports-page',
  imports: [],
  host: { class: 'block space-y-6' },
  template: `
    @if (loadError()) { <div class="rounded border p-4 text-sm" role="alert">{{ loadError() }} <button type="button" class="text-primary" (click)="load()">Retry</button></div> }
    @if (loading()) {
      <div class="p-6 text-sm text-muted-foreground">Loading…</div>
    } @else {
      <div>
        @if (!embedded()) {
          <h1 class="text-xl font-bold">Yordam xabarlari</h1>
        }
        <p class="mt-0.5 text-sm text-muted-foreground">
          {{ openCount() }} open · {{ resolvedCount() }} resolved
        </p>
      </div>

      @if (reports().length === 0) {
        <p class="text-sm text-muted-foreground">No reports yet.</p>
      }

      <div class="space-y-3">
        @for (r of reports(); track r.id) {
          <div [class]="cardClass(r)">
            <div class="flex items-start justify-between gap-4">
              <div class="min-w-0">
                <p class="truncate font-medium">{{ r.subject }}</p>
                @if (duringSitting(r.page_path)) {
                  <p class="mt-1 inline-flex rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-xs font-medium text-amber-700 dark:text-amber-300">
                    Sent during a test or homework &#8212; fix bugs only, don&#8217;t answer the question
                  </p>
                }
                <p class="mt-0.5 text-xs text-muted-foreground">
                  {{ r.full_name || r.email }} · {{ formatDate(r.created_at) }}
                </p>
              </div>
              <select aria-label="Report status" [value]="r.status" [disabled]="resolving()" (change)="setStatus(r.id, $any($event.target).value)" class="rounded border bg-background p-2 text-sm">
                <option value="open">Open</option><option value="in_process">In process</option><option value="resolved">Solved</option><option value="rejected">Rejected</option>
              </select>
            </div>
            <p class="whitespace-pre-wrap text-sm text-muted-foreground">{{ r.message }}</p>@if (r.page_path) { <p class="text-xs">{{ r.page_path }}</p> } @if (r.has_screenshot) { <button type="button" class="mt-3 text-sm text-primary" (click)="loadScreenshot(r.id)">View screenshot</button> }
            @if (screenshots()[r.id]; as screenshot) { <img [src]="screenshot" alt="Reported page screenshot" class="mt-3 max-h-80 rounded-lg border object-contain" /> }
            @if (imageError() === r.id) { <p class="text-xs text-destructive">Could not load screenshot. Try again.</p> }

            @if (r.replies?.length) {
              <div class="space-y-2 border-t pt-3">
                @for (a of r.replies; track a.id) {
                  <div class="rounded-lg bg-primary/5 px-3 py-2">
                    <p class="text-xs text-muted-foreground">
                      Answered · {{ formatDate(a.created_at) }} ·
                      <span [class]="a.is_read ? 'text-emerald-600 dark:text-emerald-400' : ''">{{ a.is_read ? 'Seen' : 'Not seen yet' }}</span>
                    </p>
                    <p class="mt-1 whitespace-pre-wrap break-words text-sm">{{ a.message }}</p>
                  </div>
                }
              </div>
            }

            @if (answering() === r.id) {
              <div class="space-y-2 border-t pt-3">
                <textarea
                  rows="4"
                  [attr.maxlength]="answerMax"
                  [value]="draft()"
                  (input)="draft.set($any($event.target).value)"
                  class="w-full rounded border bg-background p-2 text-sm"
                  placeholder="Your answer. The pupil sees it in a popup next time they open the site, and in their notifications."
                  aria-label="Answer to the pupil"
                ></textarea>
                <div class="flex flex-wrap items-center gap-3">
                  <label class="flex items-center gap-2 text-sm">
                    <input type="checkbox" [checked]="resolveOnSend()" (change)="resolveOnSend.set($any($event.target).checked)" />
                    Mark solved
                  </label>
                  <span class="text-xs tabular-nums text-muted-foreground">{{ draftLength() }}/{{ answerMax }}</span>
                  <button type="button" class="ml-auto text-sm text-muted-foreground hover:text-foreground" [disabled]="sending()" (click)="cancelAnswer()">Cancel</button>
                  <button
                    type="button"
                    class="rounded bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground disabled:opacity-50"
                    [disabled]="sending() || !draft().trim() || draftLength() > answerMax"
                    (click)="send(r.id)"
                  >
                    {{ sending() ? 'Sending…' : 'Send to pupil' }}
                  </button>
                </div>
                @if (sendError()) { <p class="text-xs text-destructive" role="alert">{{ sendError() }}</p> }
              </div>
            } @else {
              <button type="button" class="text-sm font-medium text-primary hover:underline" (click)="startAnswer(r.id)">
                {{ r.replies?.length ? 'Answer again' : 'Answer the pupil' }}
              </button>
            }
          </div>
        }
      </div>
    }
  `,
})
export class AdminReportsPage {
  /** Shown as a tab of Hisobotlar, where the tab itself is the heading. */
  readonly embedded = input(false);
  private readonly api = inject(ApiClient);
  private readonly destroyRef = inject(DestroyRef);


  protected readonly reports = signal<Report[]>([]);
  protected readonly duringSitting = isQuestionPage;
  readonly screenshots = signal<Record<number, string>>({});
  readonly imageError = signal<number | null>(null);
  loadScreenshot(id: number) {
    if (this.screenshots()[id]) return;
    this.imageError.set(null);
    this.api.get<{ screenshot: string }>('/admin/reports/' + id + '/screenshot').pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: r => this.screenshots.update(images => ({ ...images, [id]: r.screenshot })),
      error: () => this.imageError.set(id),
    });
  }
  protected readonly loading = signal(true);
  readonly loadError = signal('');
  protected readonly resolving = signal(false);

  private readonly toasts = inject(ToastService);
  protected readonly answerMax = ANSWER_MAX;
  /** The report whose answer box is open. */
  protected readonly answering = signal<number | null>(null);
  protected readonly draft = signal('');
  protected readonly draftLength = computed(() => [...this.draft()].length);
  protected readonly resolveOnSend = signal(true);
  protected readonly sending = signal(false);
  protected readonly sendError = signal('');

  protected readonly openCount = computed(
    () => this.reports().filter((r) => r.status === 'open').length,
  );
  protected readonly resolvedCount = computed(
    () => this.reports().filter((r) => r.status === 'resolved').length,
  );

  constructor() {
    this.load();
  }

  protected load(): void {
    this.loadError.set('');
    this.api
      .get<Report[]>('/admin/reports')
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (reports) => {
          this.reports.set(reports);
          this.loading.set(false);
        },
        error: () => { this.loading.set(false); this.loadError.set('Could not load reports.'); },
      });
  }

  protected setStatus(id: number, status: string): void {
    this.resolving.set(true);
    this.api.patch('/admin/reports/' + id + '/status', { status }).subscribe({
      next: () => { this.resolving.set(false); this.load(); }, error: () => { this.resolving.set(false); this.loadError.set('Could not change report status. Try again.'); },
    });
  }
  protected resolve(id: number): void {
    if (this.resolving()) return;
    this.resolving.set(true);
    this.api
      .patch(`/admin/reports/${id}/resolve`)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.resolving.set(false);
          this.load();
        },
        error: () => this.resolving.set(false),
      });
  }

  protected startAnswer(id: number): void {
    if (this.answering() !== id) this.draft.set('');
    this.answering.set(id);
    this.resolveOnSend.set(true);
    this.sendError.set('');
  }

  protected cancelAnswer(): void {
    this.answering.set(null);
    this.draft.set('');
    this.sendError.set('');
  }

  protected send(id: number): void {
    const message = this.draft().trim();
    if (!message || this.sending()) return;
    this.sending.set(true);
    this.sendError.set('');
    this.api
      .post('/admin/reports/' + id + '/reply', { message, resolve: this.resolveOnSend() })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.sending.set(false);
          this.cancelAnswer();
          this.toasts.toast({ title: 'Sent', description: 'The pupil will see it next time they open the site.' });
          this.load();
        },
        error: () => {
          this.sending.set(false);
          this.sendError.set('Could not send the answer. Try again.');
        },
      });
  }

  protected cardClass(r: Report): string {
    return cn(
      'space-y-2 rounded-xl border p-4',
      r.status === 'open' ? 'bg-card' : 'bg-muted/30 opacity-70',
    );
  }

  protected formatDate(value: string): string {
    return new Date(value).toLocaleString();
  }
}

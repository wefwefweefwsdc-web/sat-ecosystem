import { Component, DestroyRef, computed, inject, output, signal } from '@angular/core';
import { DomSanitizer } from '@angular/platform-browser';
import { firstValueFrom } from 'rxjs';
import {
  BadgePercent,
  CircleCheck,
  Eye,
  Info,
  LoaderCircle,
  Mail,
  RefreshCw,
  Send,
  TriangleAlert,
  UserCheck,
} from 'lucide';
import { ALERT_DIALOG, Button, CARD, DIALOG, Icon, Progress, Textarea, ToastService } from '@ui';
import { apiErrorMessage } from '@core/api/api-error';
import { formatTashkent } from '@lib/tashkent-time';
import { PromoCodesService } from './promo-codes.service';
import type {
  OfferEmailSummary,
  TrialReminderFailure,
  TrialReminderPreview,
  TrialReminderSendResponse,
  TrialReminderSendToResult,
} from './promo-codes.types';

/** Pupils per request. Each request stays a few seconds long; the run is many of them. */
const CHUNK = 20;

/** How many pupils "Send to specific pupils" takes at once; the server refuses more. */
const SEND_TO_LIMIT = 20;

/** "Slow down" from the mail service is waited out this long, this many times in a row. */
const RATE_WAIT_MS = 4000;
const MAX_RATE_WAITS = 5;

type RunEnd =
  | { kind: 'done' }
  | { kind: 'cancelled' }
  | { kind: 'quota' | 'provider' | 'rate_limited' | 'error'; message: string };

/**
 * The discount email ("95% chegirma sizga berildi"), on the Automatic Rules tab under the rules it
 * speaks for: who would be emailed, a preview, a test send to yourself, and the send itself. The
 * email states Rule 2's percent and, while the 24-hour trial is On, promises the free hours to
 * the pupils who have not had them. It carries no code: the pupil's own code appears on their
 * dashboard when the free time ends, which is what Rule 2 mints.
 *
 * The same machinery as the free-week reminder (./trial-reminder-card.component.ts), kept as its
 * own card because the two emails say different things to different pupils.
 *
 * The send is a run of short requests, CHUNK pupils each, driven from here with the cursor each
 * answer hands back - there is no job runner on the server to give it to. That makes the run
 * stoppable between any two requests, and leaving the tab stops it the same way. Stopping costs
 * nothing: every pupil is claimed, emailed and recorded one at a time, and each is emailed once
 * ever, so pressing Send again simply carries on with whoever has not had it.
 *
 * Emits `offerEmailsSent` when a run ends having sent anything.
 */
@Component({
  selector: 'app-offer-email-card',
  imports: [Button, Icon, Progress, Textarea, ...ALERT_DIALOG, ...CARD, ...DIALOG],
  host: { class: 'block' },
  template: `
    <div appCard>
      <div appCardHeader class="flex-row items-start gap-3 space-y-0">
        <div
          class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-violet-100 dark:bg-violet-900/30"
        >
          <svg [appIcon]="BadgePercent" class="h-5 w-5 text-violet-600 dark:text-violet-400"></svg>
        </div>
        <div class="min-w-0 space-y-1.5">
          <h3 class="text-base font-semibold leading-none">
            Email every pupil their {{ summary()?.percent ?? '' }}% discount
          </h3>
          <p appCardDescription>
            One email per pupil, in Uzbek: “{{ summary()?.percent ?? '' }}% chegirma sizga berildi”.
            @if (summary(); as s) {
              Standard for {{ som(s.price_offer_uzs) }} so'm instead of {{ som(s.price_full_uzs) }}.
            }
            While the {{ summary()?.entry_trial_hours ?? 24 }}-hour trial is On, pupils who have not
            had it are told the videos open free first, and the button takes them to the courses.
            @if (summary()?.code; as code) {
              The email prints the promo code <span class="font-mono font-semibold">{{ code }}</span>.
            } @else {
              The code itself appears on their dashboard when the free time ends.
            }
          </p>
        </div>
      </div>

      <div appCardContent class="space-y-4">
        @if (summaryLoading() && !summary()) {
          <div class="grid grid-cols-2 gap-3 lg:grid-cols-4">
            @for (i of skeletons; track i) {
              <div class="h-20 animate-pulse rounded-xl bg-muted"></div>
            }
          </div>
        } @else if (summary(); as s) {
          <div class="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <div class="rounded-xl border bg-violet-50/60 p-3 dark:bg-violet-950/20">
              <p class="text-xs font-medium text-muted-foreground">Will be emailed</p>
              <p class="mt-1 text-2xl font-bold">{{ s.eligible }}</p>
              <p class="mt-0.5 text-xs text-muted-foreground">
                {{ s.percent }}% off · {{ som(s.price_offer_uzs) }} so'm
                @if (s.code) {
                  · <span class="font-mono">{{ s.code }}</span>
                }
              </p>
            </div>
            <div class="rounded-xl border p-3">
              <p class="text-xs font-medium text-muted-foreground">Already emailed</p>
              <p class="mt-1 text-2xl font-bold">{{ s.excluded.already_emailed }}</p>
              <p class="mt-0.5 text-xs text-muted-foreground" [title]="at(s.last_sent_at)">
                {{ s.last_sent_at ? 'Last sent ' + day(s.last_sent_at) : 'Nobody emailed yet' }}
              </p>
            </div>
            <div class="rounded-xl border p-3">
              <p class="text-xs font-medium text-muted-foreground">Bought after the email</p>
              <p class="mt-1 text-2xl font-bold">{{ s.bought_after }}</p>
              <p class="mt-0.5 text-xs text-muted-foreground">
                of {{ s.sent_total }} emailed{{ conversion() }}
              </p>
            </div>
            <div class="rounded-xl border p-3">
              <p class="text-xs font-medium text-muted-foreground">Never emailed</p>
              <p class="mt-1 text-2xl font-bold">
                {{
                  s.excluded.paying + s.excluded.offer_used + s.excluded.unsubscribed + s.excluded.no_inbox
                }}
              </p>
              <p class="mt-0.5 text-xs text-muted-foreground">
                {{ s.excluded.paying }} paying · {{ s.excluded.offer_used }} used a discount ·
                {{ s.excluded.unsubscribed }} unsubscribed · {{ s.excluded.no_inbox }} no inbox
              </p>
            </div>
          </div>

          @if (!s.configured) {
            <div
              class="flex gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200"
            >
              <svg [appIcon]="TriangleAlert" class="mt-0.5 h-4 w-4 shrink-0"></svg>
              <p>
                This server cannot send email (no RESEND_API_KEY), so sending is switched off here.
                The preview still works.
              </p>
            </div>
          }

          @if (!s.offer_enabled) {
            <div
              class="flex gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200"
            >
              <svg [appIcon]="TriangleAlert" class="mt-0.5 h-4 w-4 shrink-0"></svg>
              <p>
                Rule 2 is Off. The email promises the discount Rule 2 gives, so sending stays
                switched off until Rule 2 is On. The preview and the test still work.
              </p>
            </div>
          } @else if (!s.entry_trial_enabled) {
            <div class="flex gap-2 rounded-lg border bg-muted/40 p-3 text-sm text-muted-foreground">
              <svg [appIcon]="Info" class="mt-0.5 h-4 w-4 shrink-0"></svg>
              <p>
                The {{ s.entry_trial_hours }}-hour trial is Off, so the email promises the discount
                only, no free hours. Turn it on above first if the videos should open for them.
              </p>
            </div>
          }

          @if (running()) {
            <div class="space-y-2 rounded-xl border p-4">
              <div class="flex items-center justify-between gap-3 text-sm">
                <span class="flex items-center gap-2 font-medium">
                  <svg [appIcon]="LoaderCircle" class="h-4 w-4 animate-spin"></svg>
                  Sending… {{ done() }} of {{ total() }}
                </span>
                <button
                  appButton
                  variant="outline"
                  size="sm"
                  [disabled]="stopping()"
                  (click)="stop()"
                >
                  {{ stopping() ? 'Stopping…' : 'Stop' }}
                </button>
              </div>
              <app-progress [value]="percent()" />
              <p class="text-xs text-muted-foreground">
                {{ sentCount() }} sent · {{ failures().length }} failed
                @if (waiting()) {
                  · the mail service asked us to slow down, carrying on in a few seconds
                }
              </p>
            </div>
          } @else {
            <div class="flex flex-wrap items-center gap-2">
              <button appButton variant="outline" size="sm" class="gap-1.5" (click)="openPreview()">
                <svg [appIcon]="Eye" class="h-3.5 w-3.5"></svg>
                Preview email
              </button>
              <button
                appButton
                variant="outline"
                size="sm"
                class="gap-1.5"
                [disabled]="!s.configured || testing()"
                (click)="sendTest()"
              >
                <svg [appIcon]="Send" class="h-3.5 w-3.5"></svg>
                {{ testing() ? 'Sending…' : 'Send me a test' }}
              </button>
              <button
                appButton
                variant="outline"
                size="sm"
                class="gap-1.5"
                [disabled]="!s.configured || !s.offer_enabled"
                (click)="openSendTo()"
              >
                <svg [appIcon]="UserCheck" class="h-3.5 w-3.5"></svg>
                Send to specific pupils
              </button>
              <button
                appButton
                size="sm"
                class="gap-1.5 bg-violet-600 text-white hover:bg-violet-700"
                [disabled]="!s.configured || !s.offer_enabled || s.eligible === 0"
                (click)="confirmOpen.set(true)"
              >
                <svg [appIcon]="Mail" class="h-3.5 w-3.5"></svg>
                {{ s.eligible === 0 ? 'Nobody to email' : 'Email ' + s.eligible + ' pupils' }}
              </button>
            </div>
          }

          @if (ended(); as end) {
            <div [class]="endClass(end.kind)">
              <div class="flex gap-2">
                <svg
                  [appIcon]="end.kind === 'done' ? CircleCheck : TriangleAlert"
                  class="mt-0.5 h-4 w-4 shrink-0"
                ></svg>
                <div class="space-y-1">
                  <p class="font-medium">{{ endTitle(end) }}</p>
                  @if (endMessage(end); as message) {
                    <p>{{ message }}</p>
                  }
                </div>
              </div>
              @if (failures().length > 0) {
                <details class="mt-2">
                  <summary class="cursor-pointer text-xs font-medium">
                    {{ failures().length }} address(es) failed. They are tried again the next time
                    you press Send.
                  </summary>
                  <ul class="mt-2 max-h-40 space-y-1 overflow-y-auto text-xs">
                    @for (f of failures(); track f.user_id) {
                      <li>
                        <span class="font-mono">{{ f.email }}</span> — {{ f.reason }}
                      </li>
                    }
                  </ul>
                </details>
              }
            </div>
          }

          <p class="text-xs text-muted-foreground">
            Each pupil gets this email once, ever: pressing Send again only reaches pupils who have
            not had it. Pupils on a paid plan, pupils who already spent a personal discount, and
            generated logins are never emailed. A few hundred emails go out a minute. Resend's free
            plan stops at 100 a day, so a send to everyone needs a paid plan; a run that hits the
            limit pauses and carries on from where it stopped.
          </p>
        } @else {
          <div class="rounded-xl border-2 border-dashed border-destructive/30 py-6 text-center">
            <p class="text-sm font-semibold text-destructive">Could not load the email numbers.</p>
            <button
              appButton
              variant="outline"
              size="sm"
              class="mt-3 gap-1.5"
              (click)="loadSummary()"
            >
              <svg [appIcon]="RefreshCw" class="h-3.5 w-3.5"></svg>
              Try again
            </button>
          </div>
        }
      </div>
    </div>

    <!-- Sending is real and cannot be taken back, so it is asked twice -->
    <app-alert-dialog [open]="confirmOpen()" (openChange)="confirmOpen.set($event)">
      @if (summary(); as s) {
        <div appAlertDialogHeader>
          <h2 appAlertDialogTitle>Email {{ s.eligible }} pupils now?</h2>
          <p appAlertDialogDescription>
            Each one gets a single email: {{ s.percent }}% off Standard, {{ som(s.price_offer_uzs) }}
            so'm instead of {{ som(s.price_full_uzs) }}.
            @if (s.entry_trial_enabled) {
              Those who have not had the {{ s.entry_trial_hours }}-hour trial are told the videos
              open free first.
            }
          </p>
          <p appAlertDialogDescription>
            These are real emails to real pupils and cannot be taken back. Keep this tab open while
            it sends; you can stop at any point and carry on later.
          </p>
        </div>
        <div appAlertDialogFooter>
          <button appAlertDialogCancel type="button" (click)="confirmOpen.set(false)">Cancel</button>
          <button appAlertDialogAction type="button" (click)="run()">
            Send {{ s.eligible }} emails
          </button>
        </div>
      }
    </app-alert-dialog>

    <app-dialog [(open)]="sendToOpen" class="flex max-h-[92vh] flex-col sm:max-w-xl">
      <div appDialogHeader>
        <h2 appDialogTitle>Send to specific pupils</h2>
        <p appDialogDescription>
          The real email to the pupils you name, so you can check everything works before emailing
          everyone. Each pupil still gets it only once.
        </p>
      </div>
      <div class="space-y-1.5">
        <textarea
          appTextarea
          rows="4"
          placeholder="pupil1@gmail.com, pupil2@gmail.com"
          aria-label="Emails"
          [value]="sendToText()"
          [disabled]="sendingTo()"
          (input)="sendToText.set($any($event.target).value)"
        ></textarea>
        <p
          class="text-xs"
          [class.text-destructive]="sendToEmails().length > sendToLimit"
          [class.text-muted-foreground]="sendToEmails().length <= sendToLimit"
        >
          {{ sendToEmails().length }} of up to {{ sendToLimit }} emails · separate them with commas,
          spaces or new lines. Same rules as the big send, but staff accounts are allowed so you can
          use your own.
        </p>
      </div>
      @if (sendToResults(); as results) {
        <ul class="max-h-60 space-y-1.5 overflow-y-auto">
          @for (r of results; track r.email) {
            <li class="flex items-start justify-between gap-3 rounded-md border px-3 py-2 text-sm">
              <div class="min-w-0">
                <p class="truncate font-mono text-xs">{{ r.email }}</p>
                @if (r.reason) {
                  <p class="mt-0.5 text-xs text-muted-foreground">{{ r.reason }}</p>
                }
              </div>
              <span [class]="resultPill(r.status)">{{ resultLabel(r.status) }}</span>
            </li>
          }
        </ul>
      }
      <div appDialogFooter>
        <button appButton variant="outline" type="button" (click)="sendToOpen.set(false)">Close</button>
        <button
          appButton
          type="button"
          class="gap-1.5 bg-violet-600 text-white hover:bg-violet-700"
          [disabled]="!canSendTo()"
          (click)="sendTo()"
        >
          @if (sendingTo()) {
            <svg [appIcon]="LoaderCircle" class="h-3.5 w-3.5 animate-spin"></svg>
            Sending…
          } @else {
            {{ sendToEmails().length === 1 ? 'Send 1 email' : 'Send ' + sendToEmails().length + ' emails' }}
          }
        </button>
      </div>
    </app-dialog>

    <app-dialog [(open)]="previewOpen" class="flex max-h-[92vh] flex-col sm:max-w-3xl">
      <div appDialogHeader>
        <h2 appDialogTitle>Email preview</h2>
        <p appDialogDescription>
          With your name and today's terms, as a pupil who has not had the free hours sees it. A
          pupil who has had them is not promised them again.
        </p>
      </div>
      @if (preview(); as p) {
        <p class="text-sm">
          <span class="text-muted-foreground">Subject:&nbsp;</span>
          <span class="font-medium">{{ p.subject }}</span>
        </p>
        <!-- sandbox with no allowances: nothing in the frame can run or reach this page -->
        <iframe
          title="Email preview"
          sandbox=""
          class="h-[62vh] w-full rounded-md border bg-white"
          [srcdoc]="previewHtml()"
        ></iframe>
      } @else if (previewFailed()) {
        <p class="py-10 text-center text-sm text-destructive">Could not load the preview.</p>
      } @else {
        <div class="h-[62vh] animate-pulse rounded-md bg-muted"></div>
      }
    </app-dialog>
  `,
})
export class OfferEmailCardComponent {
  private readonly promo = inject(PromoCodesService);
  private readonly toast = inject(ToastService);
  private readonly sanitizer = inject(DomSanitizer);

  /** A run ended having sent at least one email. */
  readonly offerEmailsSent = output<void>();

  protected readonly BadgePercent = BadgePercent;
  protected readonly CircleCheck = CircleCheck;
  protected readonly Eye = Eye;
  protected readonly Info = Info;
  protected readonly LoaderCircle = LoaderCircle;
  protected readonly Mail = Mail;
  protected readonly RefreshCw = RefreshCw;
  protected readonly Send = Send;
  protected readonly TriangleAlert = TriangleAlert;
  protected readonly UserCheck = UserCheck;
  protected readonly skeletons = [1, 2, 3, 4];
  protected readonly sendToLimit = SEND_TO_LIMIT;

  // ── Send to specific pupils ────────────────────────────────────────────────────────────────

  protected readonly sendToOpen = signal(false);
  protected readonly sendToText = signal('');
  protected readonly sendingTo = signal(false);
  protected readonly sendToResults = signal<TrialReminderSendToResult[] | null>(null);
  /** What the box holds, split on commas, semicolons and whitespace, each address once. */
  protected readonly sendToEmails = computed(() => {
    const seen = new Set<string>();
    for (const part of this.sendToText().split(/[\s,;]+/)) {
      const email = part.trim().toLowerCase();
      if (email) seen.add(email);
    }
    return [...seen];
  });
  protected readonly canSendTo = computed(() => {
    const n = this.sendToEmails().length;
    return n > 0 && n <= SEND_TO_LIMIT && !this.sendingTo() && !this.running();
  });

  protected readonly summary = signal<OfferEmailSummary | null>(null);
  protected readonly summaryLoading = signal(true);

  protected readonly confirmOpen = signal(false);
  protected readonly testing = signal(false);

  protected readonly previewOpen = signal(false);
  protected readonly preview = signal<TrialReminderPreview | null>(null);
  protected readonly previewFailed = signal(false);
  /**
   * Trusted because it is the server's own template with every pupil-typed value escaped, and
   * because it is only ever shown inside `sandbox=""`, where no script can run anyway. Angular's
   * sanitizer would strip the inline styles that are the whole of an email's design.
   */
  protected readonly previewHtml = computed(() => {
    const p = this.preview();
    return p ? this.sanitizer.bypassSecurityTrustHtml(p.html) : '';
  });

  // ── A run ──────────────────────────────────────────────────────────────────────────────────

  protected readonly running = signal(false);
  protected readonly stopping = signal(false);
  protected readonly waiting = signal(false);
  protected readonly sentCount = signal(0);
  protected readonly skippedCount = signal(0);
  protected readonly failures = signal<TrialReminderFailure[]>([]);
  /** Done so far plus what the last answer said remains: the bar's honest denominator. */
  protected readonly total = signal(0);
  protected readonly ended = signal<RunEnd | null>(null);

  protected readonly done = computed(
    () => this.sentCount() + this.skippedCount() + this.failures().length,
  );
  protected readonly percent = computed(() => {
    const total = this.total();
    return total === 0 ? 0 : Math.min(100, Math.round((this.done() / total) * 100));
  });

  protected readonly conversion = computed(() => {
    const s = this.summary();
    if (!s || s.sent_total === 0) return '';
    return ' (' + Math.round((s.bought_after / s.sent_total) * 100) + '%)';
  });

  private stopRequested = false;

  constructor() {
    // Leaving the tab destroys this card; a run must not carry on unseen behind it.
    inject(DestroyRef).onDestroy(() => {
      this.stopRequested = true;
    });
    this.loadSummary();
  }

  protected loadSummary(): void {
    this.summaryLoading.set(true);
    this.promo.offerEmailSummary().subscribe({
      next: (s) => {
        this.summary.set(s);
        this.summaryLoading.set(false);
      },
      error: () => {
        this.summary.set(null);
        this.summaryLoading.set(false);
      },
    });
  }

  protected openPreview(): void {
    this.previewOpen.set(true);
    this.preview.set(null);
    this.previewFailed.set(false);
    this.promo.offerEmailPreview().subscribe({
      next: (p) => this.preview.set(p),
      error: () => this.previewFailed.set(true),
    });
  }

  protected sendTest(): void {
    this.testing.set(true);
    this.promo.sendOfferEmailTest().subscribe({
      next: (res) => {
        this.testing.set(false);
        this.toast.toast({ title: 'Test email sent', description: 'Check the inbox of ' + res.to + '.' });
      },
      error: (err: unknown) => {
        this.testing.set(false);
        this.toast.toast({
          variant: 'destructive',
          title: 'The test email was not sent',
          description: apiErrorMessage(err, '') || undefined,
        });
      },
    });
  }

  protected openSendTo(): void {
    this.sendToResults.set(null);
    this.sendToOpen.set(true);
  }

  protected sendTo(): void {
    if (!this.canSendTo()) return;
    this.sendingTo.set(true);
    this.promo.sendOfferEmailsTo(this.sendToEmails()).subscribe({
      next: (res) => {
        this.sendingTo.set(false);
        this.sendToResults.set(res.results);
        const sent = res.results.filter((r) => r.status === 'sent').length;
        if (sent > 0) {
          // Only the ones that went out leave the box, so a refused address can be fixed and resent.
          const left = res.results.filter((r) => r.status !== 'sent').map((r) => r.email);
          this.sendToText.set(left.join(', '));
          this.loadSummary();
          this.offerEmailsSent.emit();
        }
      },
      error: (err: unknown) => {
        this.sendingTo.set(false);
        this.toast.toast({
          variant: 'destructive',
          title: 'Nothing was sent',
          description: apiErrorMessage(err, '') || undefined,
        });
      },
    });
  }

  protected resultLabel(status: TrialReminderSendToResult['status']): string {
    return status === 'sent' ? 'Sent' : status === 'failed' ? 'Failed' : 'Not sent';
  }

  protected resultPill(status: TrialReminderSendToResult['status']): string {
    const base = 'shrink-0 rounded-full px-2 py-0.5 text-xs ';
    if (status === 'sent')
      return base + 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400';
    if (status === 'failed') return base + 'bg-red-100 text-red-600 dark:bg-red-900/30 dark:text-red-400';
    return base + 'bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300';
  }

  protected stop(): void {
    this.stopRequested = true;
    this.stopping.set(true);
  }

  protected async run(): Promise<void> {
    const s = this.summary();
    if (!s || this.running()) return;
    this.confirmOpen.set(false);
    this.stopRequested = false;
    this.running.set(true);
    this.stopping.set(false);
    this.waiting.set(false);
    this.sentCount.set(0);
    this.skippedCount.set(0);
    this.failures.set([]);
    this.total.set(s.eligible);
    this.ended.set(null);

    let cursor = 0;
    let rateWaits = 0;
    let end: RunEnd = { kind: 'done' };
    try {
      for (;;) {
        if (this.stopRequested) {
          end = { kind: 'cancelled' };
          break;
        }
        const res: TrialReminderSendResponse = await firstValueFrom(
          this.promo.sendOfferEmails({ limit: CHUNK, after_user_id: cursor }),
        );
        this.sentCount.update((n) => n + res.sent);
        this.skippedCount.update((n) => n + res.skipped);
        if (res.failed.length > 0) this.failures.update((f) => [...f, ...res.failed]);
        cursor = res.next_after_user_id;
        this.total.set(this.done() + res.remaining);

        if (res.stopped === 'rate_limited') {
          rateWaits += 1;
          if (rateWaits > MAX_RATE_WAITS) {
            end = { kind: 'rate_limited', message: res.stopped_message ?? '' };
            break;
          }
          this.waiting.set(true);
          await new Promise((resolve) => setTimeout(resolve, RATE_WAIT_MS));
          this.waiting.set(false);
          continue;
        }
        rateWaits = 0;
        if (res.stopped) {
          end = { kind: res.stopped, message: res.stopped_message ?? '' };
          break;
        }
        // Nothing left, or a call that moved nobody forward: either way there is no more to do.
        if (res.remaining === 0 || res.sent + res.skipped + res.failed.length === 0) break;
      }
    } catch (err: unknown) {
      end = { kind: 'error', message: apiErrorMessage(err, 'The server did not answer.') };
    }

    this.running.set(false);
    this.stopping.set(false);
    this.waiting.set(false);
    this.ended.set(end);
    this.loadSummary();
    if (this.sentCount() > 0) this.offerEmailsSent.emit();
  }

  protected endTitle(end: RunEnd): string {
    const sent = this.sentCount();
    const n = sent + (sent === 1 ? ' email' : ' emails') + ' sent';
    switch (end.kind) {
      case 'done':
        return 'Done. ' + n + '.';
      case 'cancelled':
        return 'Stopped. ' + n + '; press Send again to carry on.';
      case 'quota':
        return 'Paused: the email plan’s sending limit is used up. ' + n + '.';
      case 'rate_limited':
        return 'Paused: the email service kept asking us to slow down. ' + n + '.';
      case 'provider':
        return 'Stopped: the email service refused to send. ' + n + '.';
      case 'error':
        return 'Stopped: something went wrong. ' + n + '.';
    }
  }

  protected endMessage(end: RunEnd): string | null {
    if (end.kind === 'done' || end.kind === 'cancelled') return null;
    const advice =
      end.kind === 'quota'
        ? 'Press Send again once the limit resets (usually tomorrow) to reach the rest; nobody is emailed twice.'
        : end.kind === 'provider'
          ? 'Check the RESEND_API_KEY and that the sender domain is verified in Resend.'
          : 'Press Send again to carry on; nobody is emailed twice.';
    return end.message ? end.message + ' ' + advice : advice;
  }

  protected endClass(kind: RunEnd['kind']): string {
    const base = 'rounded-lg border p-3 text-sm ';
    if (kind === 'done' || kind === 'cancelled')
      return (
        base +
        'border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-200'
      );
    if (kind === 'quota' || kind === 'rate_limited')
      return (
        base +
        'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200'
      );
    return base + 'border-destructive/40 bg-destructive/5 text-destructive';
  }

  /** 17950 as "17 950", the way the email prints it. */
  protected som(n: number): string {
    return n.toLocaleString('en-US').replace(/,/g, '\u00a0');
  }

  protected day(value: string | null): string {
    return formatTashkent(value, { time: false });
  }

  protected at(value: string | null): string {
    return value ? formatTashkent(value) + ' (Tashkent)' : '';
  }
}

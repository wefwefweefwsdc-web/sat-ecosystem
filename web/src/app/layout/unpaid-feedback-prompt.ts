import {
  Component,
  DestroyRef,
  Injector,
  TemplateRef,
  ViewContainerRef,
  computed,
  effect,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { OverlayRef, createGlobalPositionStrategy, createOverlayRef } from '@angular/cdk/overlay';
import { TemplatePortal } from '@angular/cdk/portal';
import { catchError, of } from 'rxjs';
import { MessageCircleQuestion, X } from 'lucide';
import {
  UNPAID_NOTE_MAX,
  UNPAID_REASONS,
  UNPAID_REASON_PUPIL,
  type UnpaidAnswer,
  type UnpaidAsk,
  type UnpaidReason,
} from '@core/payments/unpaid.types';
import { AuthStore } from '@core/auth';
import { ApiClient } from '@core/api/api-client';
import { TIER_LABELS } from '@core/payments/payment.service';
import { claimPopup, isQuestionPage, popupOnScreen, releasePopup } from '@core/support';
import { Icon } from '@ui';
import { currentPath } from './current-path';

const NAME = 'unpaid-feedback';
/** Later than the other popups: the page should be usable before anything asks for attention. */
const SETTLE_MS = 2500;
/** How long the thank-you stays before the card goes. */
const THANKS_MS = 2600;

type Ask = NonNullable<UnpaidAsk['order']>;

/**
 * "Why didn't you finish paying?" — asked once about the pupil's last checkout that was started
 * and not paid (the API decides which, and when: never sooner than half an hour after it, at most
 * once a week). A small card in the corner, not a dialog: the page behind stays usable, and
 * closing it is an answer too ("skipped"), so it does not come back for that checkout.
 */
@Component({
  selector: 'app-unpaid-feedback-prompt',
  imports: [Icon],
  template: `
    <ng-template #tpl>
      @if (order(); as o) {
        <section
          class="uf-card bg-card text-card-foreground border"
          role="dialog"
          aria-modal="false"
          aria-labelledby="uf-title"
        >
          @if (thanks()) {
            <p class="px-5 py-5 text-sm font-medium text-foreground" role="status">{{ thanks() }}</p>
          } @else {
            <div class="flex items-start gap-3 px-4 pt-4 sm:px-5 sm:pt-5">
              <span class="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
                <svg [appIcon]="MessageCircleQuestion" class="h-[18px] w-[18px]"></svg>
              </span>
              <div class="min-w-0 flex-1">
                <p class="text-[11px] font-semibold uppercase tracking-[0.08em] text-primary">Quick question</p>
                <h2 id="uf-title" class="mt-0.5 text-[15px] font-semibold leading-snug text-foreground [text-wrap:balance]">
                  Why didn't you finish paying for {{ planName(o) }}?
                </h2>
                <p class="mt-0.5 text-xs text-muted-foreground">
                  {{ when(o.created_at) }} · {{ som(o.amount_som) }} so'm · one tap helps us fix it
                </p>
              </div>
              <button
                type="button"
                class="-mr-1 -mt-1 rounded-full p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                aria-label="Close"
                [disabled]="sending()"
                (click)="send('skipped')"
              >
                <svg [appIcon]="X" class="h-4 w-4"></svg>
              </button>
            </div>

            <div class="grid grid-cols-1 gap-1.5 px-4 pb-4 pt-3 sm:px-5 sm:pb-5">
              @for (r of reasons; track r) {
                <button
                  type="button"
                  class="uf-option"
                  [class.uf-picked]="picked() === r"
                  [attr.aria-pressed]="picked() === r"
                  [disabled]="sending()"
                  (click)="pick(r)"
                >
                  <span class="text-sm font-medium text-foreground">{{ label[r].en }}</span>
                  <span class="text-xs text-muted-foreground">{{ label[r].uz }}</span>
                </button>
              }

              @if (picked() === 'other') {
                <textarea
                  class="mt-1 min-h-[72px] w-full resize-none rounded-xl border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  placeholder="What stopped you? (optional)"
                  [attr.maxlength]="noteMax"
                  [value]="note()"
                  (input)="note.set($any($event.target).value)"
                ></textarea>
                <button
                  type="button"
                  class="mt-1 inline-flex h-9 items-center justify-center justify-self-end rounded-full bg-primary px-5 text-sm font-semibold text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50"
                  [disabled]="sending()"
                  (click)="send('other')"
                >
                  Send
                </button>
              }
              @if (failed()) {
                <p class="text-xs text-destructive" role="alert">Couldn't send that. Check your connection and tap again.</p>
              }
            </div>
          }
        </section>
      }
    </ng-template>
  `,
  styles: [
    `
      .uf-card {
        position: fixed;
        z-index: 9990;
        left: 12px;
        right: 12px;
        bottom: calc(68px + env(safe-area-inset-bottom));
        max-height: calc(100dvh - 140px);
        overflow-y: auto;
        overscroll-behavior: contain;
        border-radius: 18px;
        box-shadow: 0 18px 44px rgba(0, 18, 38, 0.28);
        animation: uf-in 0.32s cubic-bezier(0.34, 1.2, 0.64, 1) both;
      }
      @media (min-width: 768px) {
        .uf-card {
          left: 24px;
          right: auto;
          bottom: 24px;
          width: 380px;
        }
      }
      .uf-option {
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        gap: 1px;
        width: 100%;
        padding: 8px 12px;
        border-radius: 12px;
        border: 1px solid hsl(var(--border));
        text-align: left;
        transition: background-color 0.15s, border-color 0.15s;
      }
      .uf-option:hover:not(:disabled) {
        background-color: hsl(var(--muted));
      }
      .uf-option:focus-visible {
        outline: 2px solid hsl(var(--ring));
        outline-offset: 1px;
      }
      .uf-option:disabled {
        opacity: 0.6;
      }
      .uf-picked {
        border-color: hsl(var(--primary));
        background-color: hsl(var(--primary) / 0.08);
      }
      @keyframes uf-in {
        from {
          opacity: 0;
          transform: translateY(16px);
        }
        to {
          opacity: 1;
          transform: none;
        }
      }
      @media (prefers-reduced-motion: reduce) {
        .uf-card {
          animation: none;
        }
      }
    `,
  ],
  host: { class: 'contents' },
})
export class UnpaidFeedbackPrompt {
  private readonly api = inject(ApiClient);
  private readonly auth = inject(AuthStore);
  private readonly injector = inject(Injector);
  private readonly vcr = inject(ViewContainerRef);
  private readonly path = currentPath();

  protected readonly MessageCircleQuestion = MessageCircleQuestion;
  protected readonly X = X;
  protected readonly reasons = UNPAID_REASONS;
  protected readonly label = UNPAID_REASON_PUPIL;
  protected readonly noteMax = UNPAID_NOTE_MAX;

  protected readonly order = signal<Ask | null>(null);
  protected readonly picked = signal<UnpaidReason | null>(null);
  protected readonly note = signal('');
  protected readonly sending = signal(false);
  protected readonly failed = signal(false);
  protected readonly thanks = signal<string | null>(null);

  private readonly settled = signal(false);
  private readonly tpl = viewChild<TemplateRef<unknown>>('tpl');
  private ref: OverlayRef | null = null;
  private askedFor: number | null = null;
  private thanksTimer: ReturnType<typeof setTimeout> | undefined;

  /** Never mid-question, and never over another popup; it waits for the slot instead. */
  private readonly visible = computed(() => {
    if (!this.order() || !this.settled()) return false;
    if (this.thanks()) return true;
    if (isQuestionPage(this.path())) return false;
    const up = popupOnScreen();
    return up === null || up === NAME;
  });

  constructor() {
    effect(() => {
      const user = this.auth.user();
      if (!user || user.role !== 'student' || this.askedFor === user.id) return;
      this.askedFor = user.id;
      this.api
        .get<UnpaidAsk>('/payments/unpaid/ask')
        .pipe(catchError(() => of({ order: null } as UnpaidAsk)))
        .subscribe((res) => this.order.set(res.order));
    });

    const timer = setTimeout(() => this.settled.set(true), SETTLE_MS);

    effect(() => {
      if (this.visible()) claimPopup(NAME);
      else releasePopup(NAME);
    });

    effect(() => {
      const tpl = this.tpl();
      if (this.visible() && tpl) this.attach(tpl);
      else this.detach();
    });

    inject(DestroyRef).onDestroy(() => {
      clearTimeout(timer);
      clearTimeout(this.thanksTimer);
      this.detach();
      releasePopup(NAME);
    });
  }

  protected pick(r: UnpaidReason): void {
    this.picked.set(r);
    this.failed.set(false);
    // "Other" waits for the note (or an empty Send); every other answer is one tap.
    if (r !== 'other') this.send(r);
  }

  protected send(reason: UnpaidAnswer): void {
    const o = this.order();
    if (!o || this.sending()) return;
    this.sending.set(true);
    this.failed.set(false);
    const note = reason === 'other' ? this.note().trim() : '';
    this.api
      .post(`/payments/unpaid/${o.order_id}/feedback`, note ? { reason, note } : { reason })
      .subscribe({
        next: () => this.done(reason),
        error: (err: { status?: number }) => {
          this.sending.set(false);
          // 404 / 409: that checkout is gone or was paid after all — nothing left to ask.
          if (err?.status === 404 || err?.status === 409) this.close();
          else if (reason === 'skipped') this.close();
          else this.failed.set(true);
        },
      });
  }

  private done(reason: UnpaidAnswer): void {
    this.sending.set(false);
    if (reason === 'skipped') return this.close();
    this.thanks.set(
      reason === 'pay_cash'
        ? 'Thanks! Come to the centre any time — the front desk takes cash. A manager may call you.'
        : reason === 'no_card' || reason === 'payment_failed'
          ? 'Thanks — a manager will get in touch to help you pay another way.'
          : 'Thanks, that helps us a lot.',
    );
    this.thanksTimer = setTimeout(() => this.close(), THANKS_MS);
  }

  private close(): void {
    this.order.set(null);
    this.thanks.set(null);
  }

  protected planName(o: Ask): string {
    return TIER_LABELS[o.plan];
  }

  protected som(n: number): string {
    return Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  }

  protected when(iso: string): string {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  }

  private attach(tpl: TemplateRef<unknown>): void {
    if (this.ref) return;
    this.ref = createOverlayRef(this.injector, {
      positionStrategy: createGlobalPositionStrategy(this.injector),
      hasBackdrop: false,
    });
    this.ref.attach(new TemplatePortal(tpl, this.vcr));
  }

  private detach(): void {
    if (!this.ref) return;
    this.ref.dispose();
    this.ref = null;
  }
}

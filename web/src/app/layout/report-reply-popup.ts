import {
  Component,
  DestroyRef,
  ElementRef,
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
import { MessageSquareReply, X } from 'lucide';
import { AuthStore } from '@core/auth';
import { ReportReplies, claimPopup, isQuestionPage, popupOnScreen, releasePopup } from '@core/support';
import { Icon } from '@ui';
import { currentPath } from './current-path';

const NAME = 'report-reply';
/** Lets the page settle first, like the dashboard's own popups. */
const SETTLE_MS = 800;
const LINK = /(https?:\/\/[^\s<>"]+[^\s<>".,;:!?)\]'])/g;

interface Segment {
  text: string;
  href: string | null;
}

/**
 * A staff answer to one of the user's bug reports, shown once when they next open the site.
 *
 * It waits while another full-screen popup is up and never opens on a page where the pupil is
 * answering questions; the dashboard's own popups wait for it in turn (`replyWaiting`). "Got it"
 * marks the answer read, so it is not shown again; the bell keeps it.
 */
@Component({
  selector: 'app-report-reply-popup',
  imports: [Icon],
  template: `
    <ng-template #tpl>
      <div class="rr-overlay" (click)="dismiss()"></div>
      <div class="rr-centering">
        @if (replies.current(); as reply) {
          <div
            #card
            class="rr-card bg-card text-card-foreground border"
            role="dialog"
            aria-modal="true"
            aria-labelledby="rr-title"
          >
            <div class="flex items-start gap-3 px-5 pt-5 sm:px-6 sm:pt-6">
              <span class="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
                <svg [appIcon]="MessageSquareReply" class="h-5 w-5"></svg>
              </span>
              <div class="min-w-0 flex-1">
                <p class="text-[11px] font-semibold uppercase tracking-[0.08em] text-primary">Support replied</p>
                <h2 id="rr-title" class="mt-0.5 text-base font-semibold leading-snug text-foreground [text-wrap:balance]">
                  {{ reply.subject }}
                </h2>
                <p class="mt-0.5 text-xs text-muted-foreground">{{ when(reply.created_at) }}</p>
              </div>
              <button
                type="button"
                class="-mr-1 -mt-1 rounded-full p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                aria-label="Close"
                (click)="dismiss()"
              >
                <svg [appIcon]="X" class="h-4 w-4"></svg>
              </button>
            </div>

            <div class="space-y-4 px-5 pb-5 pt-4 sm:px-6 sm:pb-6">
              <p class="whitespace-pre-wrap break-words text-[15px] leading-relaxed text-foreground">
                @for (part of segments(reply.message); track $index) {
                  @if (part.href) {
                    <a [href]="part.href" target="_blank" rel="noopener noreferrer" class="text-primary underline underline-offset-2">{{ part.text }}</a>
                  } @else {
                    {{ part.text }}
                  }
                }
              </p>

              @if (reply.report_message) {
                <div class="rounded-xl bg-muted/60 px-3.5 py-3">
                  <p class="text-[11px] font-medium uppercase tracking-[0.06em] text-muted-foreground">You wrote</p>
                  <p class="mt-1 line-clamp-4 whitespace-pre-wrap break-words text-sm text-muted-foreground">{{ reply.report_message }}</p>
                </div>
              }

              <div class="flex items-center gap-3">
                @if (replies.total() > 1) {
                  <span class="text-xs tabular-nums text-muted-foreground">1 of {{ replies.total() }}</span>
                }
                <button
                  #ok
                  type="button"
                  class="ml-auto inline-flex h-10 items-center justify-center rounded-full bg-primary px-6 text-sm font-semibold text-primary-foreground transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                  (click)="dismiss()"
                >
                  {{ replies.total() > 1 ? 'Next' : 'Got it' }}
                </button>
              </div>
            </div>
          </div>
        }
      </div>
    </ng-template>
  `,
  styles: [
    `
      .rr-overlay {
        position: fixed;
        inset: 0;
        z-index: 99999;
        background-color: rgba(0, 18, 38, 0.6);
        backdrop-filter: blur(6px);
        -webkit-backdrop-filter: blur(6px);
        animation: rr-bg 0.2s ease forwards;
      }
      .rr-centering {
        position: fixed;
        inset: 0;
        z-index: 99999;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 16px;
        pointer-events: none;
      }
      .rr-card {
        width: 100%;
        max-width: 440px;
        max-height: calc(100dvh - 32px);
        overflow-y: auto;
        overscroll-behavior: contain;
        border-radius: 20px;
        box-shadow: 0 24px 56px rgba(0, 18, 38, 0.35);
        pointer-events: auto;
        animation: rr-in 0.3s cubic-bezier(0.34, 1.25, 0.64, 1) forwards;
      }
      @keyframes rr-in {
        from {
          opacity: 0;
          transform: scale(0.94) translateY(12px);
        }
        to {
          opacity: 1;
          transform: none;
        }
      }
      @keyframes rr-bg {
        from {
          opacity: 0;
        }
        to {
          opacity: 1;
        }
      }
      @media (prefers-reduced-motion: reduce) {
        .rr-overlay,
        .rr-card {
          animation: none;
        }
      }
    `,
  ],
  host: { class: 'contents', '(document:keydown.escape)': 'onEscape()' },
})
export class ReportReplyPopup {
  protected readonly replies = inject(ReportReplies);
  private readonly auth = inject(AuthStore);
  private readonly injector = inject(Injector);
  private readonly vcr = inject(ViewContainerRef);
  private readonly path = currentPath();

  protected readonly MessageSquareReply = MessageSquareReply;
  protected readonly X = X;

  private readonly settled = signal(false);
  private readonly tpl = viewChild<TemplateRef<unknown>>('tpl');
  private readonly ok = viewChild<ElementRef<HTMLButtonElement>>('ok');
  private ref: OverlayRef | null = null;

  /**
   * One opened from the bell shows at once, anywhere. A waiting one shows after the page has
   * settled, never mid-question, and only when no other popup is up.
   */
  private readonly visible = computed(() => {
    if (this.replies.opened()) return true;
    if (!this.replies.current() || !this.settled() || isQuestionPage(this.path())) return false;
    const up = popupOnScreen();
    return up === null || up === NAME;
  });

  constructor() {
    effect(() => {
      const id = this.auth.user()?.id;
      if (id !== undefined) this.replies.start(id);
    });

    const timer = setTimeout(() => this.settled.set(true), SETTLE_MS);

    effect(() => {
      if (this.visible()) claimPopup(NAME);
      else releasePopup(NAME);
    });

    // Nothing behind the popup scrolls while it is up.
    effect((onCleanup) => {
      if (!this.visible()) return;
      document.documentElement.style.overflow = 'hidden';
      document.body.style.overflow = 'hidden';
      onCleanup(() => {
        document.documentElement.style.overflow = '';
        document.body.style.overflow = '';
      });
    });

    effect(() => {
      const tpl = this.tpl();
      if (this.visible() && tpl) this.attach(tpl);
      else this.detach();
    });

    // Keyboard users land on the button; the next answer keeps the focus there.
    effect(() => {
      const button = this.ok();
      if (button && this.replies.current()) setTimeout(() => button.nativeElement.focus({ preventScroll: true }));
    });

    inject(DestroyRef).onDestroy(() => {
      clearTimeout(timer);
      this.detach();
      releasePopup(NAME);
    });
  }

  protected dismiss(): void {
    this.replies.dismiss();
  }

  protected onEscape(): void {
    if (this.visible()) this.dismiss();
  }

  protected when(iso: string): string {
    const d = new Date(iso);
    return Number.isNaN(d.getTime())
      ? ''
      : d.toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  }

  /** Plain text with its web links made clickable; nothing else in the answer is markup. */
  protected segments(text: string): Segment[] {
    const out: Segment[] = [];
    let last = 0;
    for (const m of text.matchAll(LINK)) {
      const at = m.index ?? 0;
      if (at > last) out.push({ text: text.slice(last, at), href: null });
      out.push({ text: m[0], href: m[0] });
      last = at + m[0].length;
    }
    if (last < text.length) out.push({ text: text.slice(last), href: null });
    return out;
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

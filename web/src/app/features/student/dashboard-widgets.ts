import {
  Component,
  DestroyRef,
  Injector,
  TemplateRef,
  ViewContainerRef,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { Router } from '@angular/router';
import { OverlayRef, createGlobalPositionStrategy, createOverlayRef } from '@angular/cdk/overlay';
import { TemplatePortal } from '@angular/cdk/portal';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { retry } from 'rxjs';
import {
  ChevronRight,
  Clock,
  Copy,
  GraduationCap,
  PlayCircle,
  Send,
  Sparkles,
  Target,
  TrendingUp,
  X,
} from 'lucide';
import { CountUp, Icon, ToastService } from '@ui';
import { AuthStore, type User } from '@core/auth';
import { claimPopup, popupOnScreen, releasePopup, replyWaiting, tourDue, tourPending } from '@core/support';
import { TelegramService } from '@core/leaderboard';
import type { PostTrialOffer } from '@core/payments';
import { StudyPlanService, type StudyPlan } from '@core/study-plan';
import { nextSatDate, satDateLabel, satDateValue } from '@lib/sat-dates';

/**
 * The five small components that live at the top of frontend/src/pages/student/DashboardPage.tsx.
 * They are their own file here only because the dashboard page is long enough already; every
 * one of them is a straight port, same markup and same numbers.
 */

const TELEGRAM_BENEFITS = [
  { emoji: '📅', text: 'Daily study plan reminders' },
  { emoji: '⏰', text: 'Exam alerts — 7 days, 3 days, and morning of' },
  { emoji: '✨', text: 'New courses and exclusive tips' },
];

/** A day's worth of dismissal. */
const DISMISS_MS = 86_400_000;

/** False switches the "connect Telegram" popup off without touching the dashboard. */
const TELEGRAM_NUDGE_ON = true;

/**
 * True while the what's-new popup has something unseen to announce on this dashboard visit.
 * The Telegram popup gives way to it: the two never stack, and Telegram waits for the next visit.
 */
const whatsNewPending = signal(false);

/** Their names in `popupOnScreen`, which keeps every full-screen student popup from stacking. */
const TELEGRAM_POPUP = 'telegram';
const WHATS_NEW_POPUP = 'whats-new';

/**
 * The "connect Telegram" popup, shown once a day to a student whose account is not linked.
 *
 * React's `createPortal(…, document.body)` becomes a CDK overlay, as in BluebookGate: the
 * card covers the viewport and must not be trapped by a transformed ancestor. The three
 * keyframes React injected in an inline <style> tag are this component's own styles.
 */
@Component({
  selector: 'app-telegram-nudge',
  imports: [Icon],
  template: `
    <ng-template #tpl>
      <div class="tg-overlay"></div>

      <div class="tg-centering">
        <div class="tg-card">
          <!-- ── Gradient hero ── -->
          <div
            class="relative flex flex-col items-center pt-8 pb-6 px-6 text-white overflow-hidden"
            style="background: linear-gradient(135deg, #2AABEE 0%, #1a7fc4 60%, #0d5fa0 100%)"
          >
            <div class="absolute -top-8 -right-8 w-36 h-36 rounded-full bg-white/10"></div>
            <div class="absolute -bottom-10 -left-6 w-28 h-28 rounded-full bg-white/10"></div>
            <button
              type="button"
              (click)="dismiss()"
              class="absolute top-3.5 right-3.5 p-1.5 rounded-full bg-white/20 hover:bg-white/30 transition-colors text-white"
            >
              <svg [appIcon]="X" class="w-4 h-4"></svg>
            </button>
            <div
              class="tg-float relative z-10 w-16 h-16 rounded-2xl bg-white/20 backdrop-blur-sm flex items-center justify-center mb-4 shadow-lg"
            >
              <svg [appIcon]="Send" class="w-8 h-8 text-white"></svg>
            </div>
            <h2 class="relative z-10 text-xl font-bold tracking-tight">Connect Telegram</h2>
            <p class="relative z-10 text-sm text-white/80 mt-1 text-center">
              Get notified by <span class="font-semibold text-white">&#64;aidomla_bot</span>
            </p>
          </div>

          <!-- ── Body ── -->
          <div class="bg-card px-6 pt-5 pb-6 space-y-5">
            <ul class="space-y-3">
              @for (benefit of benefits; track benefit.text) {
                <li class="flex items-center gap-3 text-sm">
                  <span class="text-lg w-7 text-center shrink-0">{{ benefit.emoji }}</span>
                  <span class="text-foreground/80">{{ benefit.text }}</span>
                </li>
              }
            </ul>

            <button
              type="button"
              (click)="connect()"
              [disabled]="pending()"
              class="w-full flex items-center justify-center gap-2 text-white font-semibold py-3.5 rounded-2xl transition-all active:scale-95 disabled:opacity-60"
              style="background: linear-gradient(135deg,#2AABEE,#1a7fc4)"
            >
              <svg [appIcon]="Send" class="w-4 h-4"></svg>
              {{ pending() ? 'Opening Telegram…' : 'Connect now' }}
            </button>

            <button
              type="button"
              (click)="dismiss()"
              class="w-full text-sm text-muted-foreground hover:text-foreground py-1 transition-colors"
            >
              Maybe later
            </button>
          </div>
        </div>
      </div>
    </ng-template>
  `,
  styles: [
    `
      .tg-overlay {
        position: fixed;
        inset: 0;
        z-index: 99999;
        background-color: rgba(0, 0, 0, 0.65);
        backdrop-filter: blur(8px);
        -webkit-backdrop-filter: blur(8px);
        animation: tg-bg 0.25s ease forwards;
      }
      .tg-centering {
        position: fixed;
        inset: 0;
        z-index: 99999;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 20px;
        pointer-events: none;
      }
      .tg-card {
        width: 100%;
        max-width: 380px;
        border-radius: 24px;
        overflow: hidden;
        box-shadow: 0 25px 60px rgba(0, 0, 0, 0.4);
        pointer-events: auto;
        animation: tg-in 0.35s cubic-bezier(0.34, 1.3, 0.64, 1) forwards;
      }
      .tg-float {
        animation: tg-float 3s ease-in-out infinite;
      }
      @keyframes tg-in {
        from {
          opacity: 0;
          transform: scale(0.88) translateY(20px);
        }
        to {
          opacity: 1;
          transform: scale(1) translateY(0);
        }
      }
      @keyframes tg-bg {
        from {
          opacity: 0;
        }
        to {
          opacity: 1;
        }
      }
      @keyframes tg-float {
        0%,
        100% {
          transform: translateY(0);
        }
        50% {
          transform: translateY(-6px);
        }
      }
    `,
  ],
  host: { class: 'contents' },
})
export class TelegramNudge {
  private readonly telegram = inject(TelegramService);
  private readonly auth = inject(AuthStore);
  private readonly injector = inject(Injector);
  private readonly vcr = inject(ViewContainerRef);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly benefits = TELEGRAM_BENEFITS;
  protected readonly Send = Send;
  protected readonly X = X;

  protected readonly pending = signal(false);
  private readonly visible = signal(false);
  private readonly connected = signal(false);
  /** React's `isSuccess`: nothing is decided until the status query has answered. */
  private readonly loaded = signal(false);

  /** Per-user key, so two accounts on one device each get their own popup. */
  private readonly dismissKey = computed(() => `tg_nudge_${this.auth.user()?.id ?? 'guest'}_until`);
  private readonly showing = computed(() => this.visible() && !this.connected());

  private readonly tpl = viewChild<TemplateRef<unknown>>('tpl');
  private ref: OverlayRef | null = null;
  /** Set once what's-new has taken this visit; cleared by the next visit (a new component). */
  private yielded = false;

  constructor() {
    if (TELEGRAM_NUDGE_ON) this.loadStatus();

    // The 1.2 s delay React used, so the popup lands after the dashboard has settled.
    // What's-new outranks it: once that popup has claimed this visit, Telegram waits for the next.
    // So does a staff answer to the pupil's own report, unless this popup is already up, and so
    // does the site tour a new account gets on its first visits.
    effect((onCleanup) => {
      const touring = tourPending() || untracked(() => tourDue(this.auth.user()));
      if (whatsNewPending() || touring || (replyWaiting() && !untracked(this.visible))) {
        this.yielded = true;
        this.visible.set(false);
        return;
      }
      if (!TELEGRAM_NUDGE_ON || this.yielded || !this.loaded() || this.connected()) return;
      let until: string | null = null;
      try {
        until = localStorage.getItem(this.dismissKey());
      } catch {
        // A private window: no stored dismissal, so the popup shows.
      }
      if (until && Date.now() < Number(until)) return;
      const timer = setTimeout(() => {
        if (whatsNewPending() || tourPending() || replyWaiting() || popupOnScreen() !== null) return;
        claimPopup(TELEGRAM_POPUP);
        this.visible.set(true);
      }, 1200);
      onCleanup(() => clearTimeout(timer));
    });
    effect(() => {
      if (!this.showing()) releasePopup(TELEGRAM_POPUP);
    });

    // Nothing behind the popup scrolls while it is up.
    effect((onCleanup) => {
      if (!this.showing()) return;
      document.documentElement.style.overflow = 'hidden';
      document.body.style.overflow = 'hidden';
      onCleanup(() => {
        document.documentElement.style.overflow = '';
        document.body.style.overflow = '';
      });
    });

    effect(() => {
      const tpl = this.tpl();
      if (this.showing() && tpl) this.attach(tpl);
      else this.detach();
    });

    this.destroyRef.onDestroy(() => {
      this.detach();
      releasePopup(TELEGRAM_POPUP);
    });
  }

  /**
   * React opened Telegram from the mutation's `onSuccess`, then refetched the status and
   * dismissed the popup. Same three steps, same order.
   */
  protected connect(): void {
    this.pending.set(true);
    this.telegram
      .requestCode()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (data) => {
          window.open(`https://t.me/aidomla_bot?start=${data.code}`, '_blank');
          this.pending.set(false);
          this.loadStatus();
          this.dismiss();
        },
        error: () => this.pending.set(false),
      });
  }

  protected dismiss(): void {
    localStorage.setItem(this.dismissKey(), String(Date.now() + DISMISS_MS));
    this.visible.set(false);
  }

  private loadStatus(): void {
    this.telegram
      .status()
      .pipe(retry(1), takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (status) => {
          this.connected.set(status.connected);
          this.loaded.set(true);
        },
        error: () => {},
      });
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

/** Which announcement the what's-new popup is making. */
type WhatsNewKind = 'trial' | 'offer';

/**
 * When this pupil's 24-hour entry trial ends, or null when it is not what they are on now.
 *
 * The trial's subscription row is written in the same transaction as `entry_trial_at`, from the
 * same instant, so a row that starts then is the trial; anything else (a plan bought since, an
 * admin's grant) is not, and gets no "your free hours" popup.
 */
export function entryTrialEnd(user: User | null, now = Date.now()): Date | null {
  const at = user?.entry_trial_at;
  const sub = user?.subscription;
  if (!at || !sub?.starts_at || !sub.expires_at || sub.plan !== 'basic') return null;
  if (Math.abs(new Date(sub.starts_at).getTime() - new Date(at).getTime()) > 60_000) return null;
  const end = new Date(sub.expires_at);
  return end.getTime() > now ? end : null;
}

/** 9900 as "9 900", the way the dashboard card and the email print it. */
function som(n: number): string {
  return n.toLocaleString('en-US').replace(/,/g, ' ');
}

/**
 * The what's-new popup: tells a pupil, once, about the plan they have just been given.
 *
 *  - **trial**: their 24 hours of Standard have started: what is open, and how long is left.
 *  - **offer**: the hours (or the free week) are over and Rule 2's code is waiting: the price,
 *    the code, and a button into the upgrade modal, which fills the code in by itself.
 *
 * Each is shown once per pupil per device (the trial once, an offer once per code) and then
 * remembered in localStorage. The dashboard's own offer card stays for anyone who closes this.
 * The overlay is the TelegramNudge's: a CDK overlay so no transformed ancestor can trap it.
 */
@Component({
  selector: 'app-whats-new',
  imports: [Icon],
  template: `
    <ng-template #tpl>
      <div class="wn-overlay" (click)="dismiss()"></div>

      <div class="wn-centering">
        <div class="wn-card" role="dialog" aria-modal="true" aria-labelledby="whats-new-title">
          <!-- ── Navy hero, the dashboard's own gradient ── -->
          <div
            class="relative flex flex-col items-center px-6 text-center text-white overflow-hidden"
            [class]="kind() === 'offer' ? 'pt-8 pb-6' : 'pt-7 pb-5'"
            style="background: linear-gradient(135deg,#0B4A8F 0%,#00356B 55%,#001F3F 100%)"
          >
            <div class="absolute -top-10 -right-10 w-40 h-40 rounded-full bg-white/5"></div>
            <div class="absolute -bottom-12 -left-8 w-32 h-32 rounded-full bg-white/5"></div>
            <button
              type="button"
              aria-label="Close"
              (click)="dismiss()"
              class="absolute top-3.5 right-3.5 p-1.5 rounded-full bg-white/15 hover:bg-white/25 transition-colors text-white"
            >
              <svg [appIcon]="X" class="w-4 h-4"></svg>
            </button>
            <!-- The trial's video stands where the icon would, so the icon is the offer's alone -->
            @if (kind() === 'offer') {
              <div
                class="relative z-10 w-14 h-14 rounded-2xl bg-white/15 flex items-center justify-center mb-4"
              >
                <svg [appIcon]="Sparkles" class="w-7 h-7 text-white"></svg>
              </div>
            }
            <p
              class="relative z-10 text-[11px] font-bold tracking-[0.18em] uppercase text-brand-100/80"
            >
              {{ kind() === 'offer' ? 'Your free hours are over' : 'New on SAT Ecosystem' }}
            </p>
            <h2 id="whats-new-title" class="relative z-10 mt-1.5 text-2xl font-bold tracking-tight">
              @if (kind() === 'offer') {
                Standard for {{ offerPrice() }} so'm
              } @else {
                24 hours of Standard, free
              }
            </h2>
            <p class="relative z-10 mt-1.5 text-sm text-white/75">
              @if (kind() === 'offer') {
                {{ offer()?.discount_percent }}% off with your code
              } @else {
                It started when you signed in &#8212; {{ hoursLeft() }} left
              }
            </p>
          </div>

          <!-- ── The 24-hour video: there to watch, never started for them ── -->
          @if (kind() === 'trial') {
            <video
              class="block w-full aspect-video bg-black"
              [src]="trialVideo"
              controls
              playsinline
              preload="metadata"
              aria-label="What the 24 free hours include"
            ></video>
          }

          <!-- ── Body ── -->
          <div class="bg-card px-6 pt-5 pb-6" [class]="kind() === 'offer' ? 'space-y-5' : 'space-y-4'">
            @if (kind() === 'offer') {
              <button
                type="button"
                (click)="copy()"
                class="w-full flex items-center justify-center gap-2 rounded-xl border-2 border-dashed border-brand-600/40 bg-brand-100/40 px-4 py-3 font-mono text-lg font-bold tracking-widest text-brand-800 transition hover:bg-brand-100 dark:text-brand-100 dark:bg-white/5 dark:hover:bg-white/10"
              >
                {{ offer()?.code }}
                <svg [appIcon]="Copy" class="h-4 w-4 opacity-60"></svg>
              </button>
              <p class="text-center text-sm text-muted-foreground">
                @if (offer()?.personal) {
                  The code is yours alone.
                } @else {
                  Enter it at checkout, or press the button below and it is filled in for you.
                }
                @if (offerDeadline(); as by) {
                  Use it by {{ by }}.
                }
              </p>
            } @else {
              <ul class="space-y-2.5">
                <li class="flex items-start gap-3 text-sm">
                  <svg [appIcon]="PlayCircle" class="mt-0.5 h-5 w-5 shrink-0 text-brand-600"></svg>
                  <span class="text-foreground/80">Every video course is open</span>
                </li>
                <li class="flex items-start gap-3 text-sm">
                  <svg [appIcon]="GraduationCap" class="mt-0.5 h-5 w-5 shrink-0 text-brand-600"></svg>
                  <span class="text-foreground/80">Full practice tests and mocks, with your score</span>
                </li>
                <li class="flex items-start gap-3 text-sm">
                  <svg [appIcon]="Clock" class="mt-0.5 h-5 w-5 shrink-0 text-brand-600"></svg>
                  <span class="text-foreground/80">
                    When the hours run out, your dashboard shows a discount code for Standard
                  </span>
                </li>
              </ul>
            }

            <button
              type="button"
              (click)="primary()"
              class="w-full flex items-center justify-center gap-2 rounded-2xl bg-brand-800 py-3.5 font-semibold text-white transition-all hover:bg-brand-700 active:scale-95"
            >
              @if (kind() === 'offer') {
                Get Standard for {{ offerPrice() }} so'm
              } @else {
                <svg [appIcon]="PlayCircle" class="w-4 h-4"></svg>
                Start with the courses
              }
            </button>

            <button
              type="button"
              (click)="dismiss()"
              class="w-full text-sm text-muted-foreground hover:text-foreground py-1 transition-colors"
            >
              {{ kind() === 'offer' ? 'Maybe later' : 'Continue' }}
            </button>
          </div>
        </div>
      </div>
    </ng-template>
  `,
  styles: [
    `
      .wn-overlay {
        position: fixed;
        inset: 0;
        z-index: 99999;
        background-color: rgba(0, 18, 38, 0.65);
        backdrop-filter: blur(8px);
        -webkit-backdrop-filter: blur(8px);
        animation: wn-bg 0.25s ease forwards;
      }
      .wn-centering {
        position: fixed;
        inset: 0;
        z-index: 99999;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 16px;
        pointer-events: none;
      }
      .wn-card {
        width: 100%;
        max-width: 420px;
        /* The video makes the trial's card tall: a short phone scrolls it rather than clip it. */
        max-height: calc(100dvh - 32px);
        border-radius: 24px;
        overflow-x: hidden;
        overflow-y: auto;
        overscroll-behavior: contain;
        box-shadow: 0 25px 60px rgba(0, 0, 0, 0.4);
        pointer-events: auto;
        animation: wn-in 0.35s cubic-bezier(0.34, 1.3, 0.64, 1) forwards;
      }
      @keyframes wn-in {
        from {
          opacity: 0;
          transform: scale(0.9) translateY(16px);
        }
        to {
          opacity: 1;
          transform: scale(1) translateY(0);
        }
      }
      @keyframes wn-bg {
        from {
          opacity: 0;
        }
        to {
          opacity: 1;
        }
      }
      @media (prefers-reduced-motion: reduce) {
        .wn-overlay,
        .wn-card {
          animation: none;
        }
      }
    `,
  ],
  host: { class: 'contents' },
})
export class WhatsNewPopup {
  /** The dashboard's post-trial offer, already loaded there; null when there is none. */
  readonly offer = input<PostTrialOffer | null>(null);
  /** "Get Standard": the dashboard opens its upgrade modal, which fills the code in. */
  readonly upgrade = output<void>();

  private readonly auth = inject(AuthStore);
  private readonly router = inject(Router);
  private readonly toasts = inject(ToastService);
  private readonly injector = inject(Injector);
  private readonly vcr = inject(ViewContainerRef);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly Clock = Clock;
  protected readonly Copy = Copy;
  protected readonly GraduationCap = GraduationCap;
  protected readonly PlayCircle = PlayCircle;
  protected readonly Sparkles = Sparkles;
  protected readonly X = X;

  /**
   * web/public/videos/. The `#t=0.1` makes iOS draw the first frame instead of a black box, as
   * it otherwise does for a video with no poster that has not been played yet.
   */
  protected readonly trialVideo = '/videos/entry-trial-24h.mp4#t=0.1';

  private readonly trialEnd = computed(() => entryTrialEnd(this.auth.user()));

  /** The offer wins: it only exists once the hours are over. */
  protected readonly kind = computed<WhatsNewKind | null>(() => {
    const deal = this.offer();
    if (deal && !deal.used_at) return 'offer';
    if (this.trialEnd()) return 'trial';
    return null;
  });

  /** Per user, and per code for an offer, so a new code is announced again. */
  private readonly seenKey = computed(() => {
    const user = this.auth.user();
    const kind = this.kind();
    if (!user || kind === null) return null;
    return kind === 'offer'
      ? `whats_new_${user.id}_offer_${this.offer()?.code}`
      : `whats_new_${user.id}_trial_${user.entry_trial_at}`;
  });

  private readonly visible = signal(false);
  private readonly tpl = viewChild<TemplateRef<unknown>>('tpl');
  private ref: OverlayRef | null = null;
  /** Set when the site tour took this visit; the news waits for the next one, unseen. */
  private yieldedToTour = false;

  constructor() {
    // The same 1.2 s the Telegram popup waits, so it lands after the dashboard has settled.
    // A staff answer to the pupil's own report goes first; this one follows once it is read.
    // A new account's site tour also goes first, and this one keeps for the next visit.
    effect((onCleanup) => {
      if (this.yieldedToTour || tourPending() || untracked(() => tourDue(this.auth.user()))) {
        this.yieldedToTour = true;
        this.visible.set(false);
        whatsNewPending.set(false);
        return;
      }
      const key = this.seenKey();
      if (key === null || readSeen(key)) {
        this.visible.set(false);
        whatsNewPending.set(false);
        return;
      }
      whatsNewPending.set(true);
      if (untracked(this.visible)) return;
      const other = popupOnScreen();
      if (replyWaiting() || (other !== null && other !== WHATS_NEW_POPUP)) return;
      const timer = setTimeout(() => {
        const up = popupOnScreen();
        if (this.yieldedToTour || tourPending() || replyWaiting() || (up !== null && up !== WHATS_NEW_POPUP)) return;
        claimPopup(WHATS_NEW_POPUP);
        this.visible.set(true);
      }, 1200);
      onCleanup(() => clearTimeout(timer));
    });
    effect(() => {
      if (!this.visible()) releasePopup(WHATS_NEW_POPUP);
    });
    inject(DestroyRef).onDestroy(() => {
      whatsNewPending.set(false);
      releasePopup(WHATS_NEW_POPUP);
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

    this.destroyRef.onDestroy(() => this.detach());
  }

  /** "3 hours", or "less than an hour" in the last one. */
  protected hoursLeft(): string {
    const end = this.trialEnd();
    if (!end) return '';
    const hours = Math.floor((end.getTime() - Date.now()) / 3_600_000);
    if (hours < 1) return 'less than an hour';
    return hours === 1 ? '1 hour' : `${hours} hours`;
  }

  protected offerPrice(): string {
    return som(this.offer()?.price_uzs ?? 0);
  }

  protected offerDeadline(): string {
    const at = this.offer()?.expires_at;
    if (!at) return '';
    return new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  }

  protected copy(): void {
    const code = this.offer()?.code;
    if (!code) return;
    void navigator.clipboard.writeText(code);
    this.toasts.toast({ title: 'Copied', description: 'Your discount code is on the clipboard.' });
  }

  protected primary(): void {
    const kind = this.kind();
    this.dismiss();
    if (kind === 'offer') this.upgrade.emit();
    else void this.router.navigate(['/courses']);
  }

  protected dismiss(): void {
    const key = this.seenKey();
    if (key !== null) {
      try {
        localStorage.setItem(key, String(Date.now()));
      } catch {
        // A private window: the popup simply comes back next time.
      }
    }
    this.visible.set(false);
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

function readSeen(key: string): boolean {
  try {
    return localStorage.getItem(key) !== null;
  } catch {
    return false;
  }
}

interface CountdownBox {
  value: string;
  label: string;
  colon: boolean;
}

/** The live "next SAT is in …" strip. Renders nothing once the last known date has passed. */
@Component({
  selector: 'app-sat-countdown',
  imports: [Icon],
  template: `
    @if (next(); as next) {
      <div
        class="rounded-xl border bg-card flex flex-col sm:flex-row items-start sm:items-center gap-4 px-5 py-4"
      >
        <div class="flex items-center gap-3">
          <div
            class="w-9 h-9 rounded-lg bg-primary/10 flex items-center justify-center text-primary shrink-0"
          >
            <svg [appIcon]="Clock" class="w-5 h-5"></svg>
          </div>
          <div>
            <p class="text-[11px] font-semibold uppercase tracking-widest text-muted-foreground">
              Next SAT Test
            </p>
            <p class="text-sm font-semibold">{{ dateLabel() }}</p>
          </div>
        </div>
        <div class="sm:ml-auto flex items-center gap-1 font-mono">
          @for (box of boxes(); track box.label) {
            <div class="flex items-center">
              <div class="text-center w-14 bg-muted rounded-lg py-2 overflow-hidden">
                <!-- Keyed on the value, so a digit that changes is a new element and rolls in. -->
                @for (value of [box.value]; track value) {
                  <p class="digit-roll text-xl font-bold tabular-nums">{{ value }}</p>
                }
                <p class="text-[9px] text-muted-foreground uppercase tracking-widest">
                  {{ box.label }}
                </p>
              </div>
              @if (box.colon) {
                <span class="text-muted-foreground font-bold mx-0.5 mb-3">:</span>
              }
            </div>
          }
        </div>
      </div>
    }
  `,
  host: { class: 'contents' },
})
export class SatCountdown {
  protected readonly Clock = Clock;

  private readonly now = signal(new Date());

  /**
   * A string, so it stays Object.is-equal from one tick to the next and stops propagation
   * here. `next` below allocates a fresh Date, which would otherwise make `dateLabel`
   * re-run toLocaleDateString and re-render the strip once a second, forever.
   */
  protected readonly nextIso = computed(() => nextSatDate(this.now().getTime()));

  protected readonly next = computed(() => {
    const iso = this.nextIso();
    return iso ? new Date(satDateValue(iso)) : null;
  });

  protected readonly dateLabel = computed(() => {
    const iso = this.nextIso();
    return iso ? satDateLabel(iso, 'long') : undefined;
  });

  protected readonly boxes = computed<CountdownBox[]>(() => {
    const next = this.next();
    if (!next) return [];
    const diff = next.getTime() - this.now().getTime();
    const days = Math.floor(diff / 86_400_000);
    const hours = Math.floor((diff % 86_400_000) / 3_600_000);
    const minutes = Math.floor((diff % 3_600_000) / 60_000);
    const seconds = Math.floor((diff % 60_000) / 1000);
    return [
      { value: String(days), label: 'Days', colon: true },
      { value: pad(hours), label: 'Hrs', colon: true },
      { value: pad(minutes), label: 'Min', colon: true },
      { value: pad(seconds), label: 'Sec', colon: false },
    ];
  });

  constructor() {
    const id = setInterval(() => this.now.set(new Date()), 1000);
    inject(DestroyRef).onDestroy(() => clearInterval(id));
  }
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/** One number in the navy hero: best score, or average, in the colour its size earns. */
@Component({
  selector: 'app-score-display',
  imports: [CountUp],
  template: `
    <div class="text-center">
      <div [class]="classes()" [appCountUp]="score() || null"></div>
      <div class="text-xs sm:text-sm text-white/80 mt-1">{{ label() }}</div>
    </div>
  `,
  host: { class: 'contents' },
})
export class ScoreDisplay {
  readonly score = input.required<number | null>();
  readonly label = input.required<string>();

  protected readonly classes = computed(() => {
    const score = this.score();
    const base = 'text-2xl sm:text-4xl font-bold tracking-tight font-mono tabular-nums';
    if (!score) return `${base} text-muted-foreground`;
    if (score >= 1400) return `${base} text-green-400`;
    if (score >= 1200) return `${base} text-blue-400`;
    if (score >= 1000) return `${base} text-amber-400`;
    return `${base} text-white`;
  });
}

/** The strip that either shows how far through the active AI plan the student is, or sells one. */
@Component({
  selector: 'app-ai-plan-card',
  imports: [Icon],
  template: `
    <div
      class="rounded-xl border bg-card px-5 py-4 flex flex-col sm:flex-row items-start sm:items-center gap-4 cursor-pointer hover:shadow-sm transition-shadow"
      (click)="open()"
    >
      <div
        class="w-9 h-9 rounded-lg bg-primary/10 flex items-center justify-center text-primary shrink-0"
      >
        <svg [appIcon]="Sparkles" class="w-5 h-5"></svg>
      </div>
      <div class="flex-1 min-w-0">
        <p class="text-[11px] font-semibold uppercase tracking-widest text-muted-foreground">
          AI Study Plan
        </p>
        @if (active(); as active) {
          <div class="mt-1 space-y-1">
            <p class="text-sm font-semibold truncate">{{ active.title }}</p>
            <div class="flex items-center gap-2">
              <div class="h-1.5 flex-1 rounded-full bg-muted overflow-hidden">
                <div class="h-full rounded-full bg-primary" [style.width.%]="progress()"></div>
              </div>
              <span class="text-xs text-muted-foreground tabular-nums">{{ progress() }}%</span>
            </div>
          </div>
        } @else {
          <p class="text-sm font-medium mt-0.5">Create your personalized plan</p>
        }
      </div>
      <div class="flex items-center gap-1 text-sm text-primary font-medium shrink-0">
        {{ active() ? 'View plan' : 'Get started' }}
        <svg [appIcon]="ChevronRight" class="w-4 h-4"></svg>
      </div>
    </div>
  `,
  host: { class: 'contents' },
})
export class AiPlanCard {
  private readonly plans = inject(StudyPlanService);
  private readonly router = inject(Router);

  protected readonly Sparkles = Sparkles;
  protected readonly ChevronRight = ChevronRight;

  protected readonly active = signal<StudyPlan | null>(null);
  protected readonly progress = computed(() => {
    const active = this.active();
    return active && active.total_tasks > 0
      ? Math.round((active.completed_tasks / active.total_tasks) * 100)
      : 0;
  });

  constructor() {
    this.plans
      .getPlans()
      .pipe(takeUntilDestroyed())
      .subscribe({
        next: (res) => this.active.set(res.plans?.find((plan) => plan.is_active) ?? null),
        error: () => {},
      });
  }

  protected open(): void {
    void this.router.navigate(['/study-plan']);
  }
}

/** Twelve quotes, one per day of the month modulo twelve — the same rotation React used. */
const DAILY_QUOTES = [
  { text: 'The secret of getting ahead is getting started.', author: 'Mark Twain' },
  { text: 'An investment in knowledge pays the best interest.', author: 'Benjamin Franklin' },
  { text: "Believe you can and you're halfway there.", author: 'Theodore Roosevelt' },
  {
    text: 'It does not matter how slowly you go as long as you do not stop.',
    author: 'Confucius',
  },
  {
    text: 'The beautiful thing about learning is that no one can take it away from you.',
    author: 'B.B. King',
  },
  {
    text: "You don't have to be great to start, but you have to start to be great.",
    author: 'Zig Ziglar',
  },
  {
    text: 'Success is the sum of small efforts, repeated day in and day out.',
    author: 'Robert Collier',
  },
  { text: 'The expert in anything was once a beginner.', author: 'Helen Hayes' },
  { text: "Don't watch the clock; do what it does. Keep going.", author: 'Sam Levenson' },
  {
    text: 'Education is not preparation for life; education is life itself.',
    author: 'John Dewey',
  },
  { text: "Nothing is impossible. The word itself says 'I'm possible!'", author: 'Audrey Hepburn' },
  {
    text: 'Genius is one percent inspiration and ninety-nine percent perspiration.',
    author: 'Thomas Edison',
  },
];

@Component({
  selector: 'app-motivational-card',
  imports: [Icon],
  template: `
    <div class="relative rounded-2xl border bg-card overflow-hidden">
      <!-- Decorative large quote mark — positioned in top-right corner -->
      <span
        class="absolute top-2 right-5 select-none pointer-events-none text-foreground/[0.04]"
        style="font-family: Georgia, serif; font-size: 160px; line-height: 1"
        aria-hidden="true"
        >"</span
      >

      <div class="relative z-10 p-7 md:p-8 flex flex-col gap-5">
        <!-- Opening mark + text -->
        <div class="space-y-3">
          <span
            class="block text-primary leading-none select-none"
            style="font-family: Georgia, serif; font-size: 48px; line-height: 1; opacity: 0.5"
            aria-hidden="true"
            >"</span
          >
          <p class="text-lg md:text-xl font-semibold text-foreground leading-snug -mt-1 max-w-2xl">
            {{ quote.text }}
          </p>
        </div>

        <!-- Attribution -->
        <div class="flex items-center gap-2.5">
          <div class="w-6 h-px bg-muted-foreground/40"></div>
          <span class="text-sm text-muted-foreground font-medium tracking-wide">
            {{ quote.author }}
          </span>
        </div>

        <!-- Divider + stats -->
        <div class="flex flex-wrap items-center gap-2 pt-4 border-t border-border/60">
          <span
            class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-muted text-xs font-semibold text-muted-foreground"
          >
            <svg [appIcon]="Target" class="w-3 h-3 shrink-0"></svg>
            Target: <span class="text-foreground ml-0.5">{{ targetScore() }}</span>
          </span>
          @if (gap() !== null) {
            <span [class]="gapClasses()">
              <svg [appIcon]="TrendingUp" class="w-3 h-3 shrink-0"></svg>
              {{ gapLabel() }}
            </span>
          }
        </div>
      </div>
    </div>
  `,
  host: { class: 'contents' },
})
export class MotivationalCard {
  readonly targetScore = input.required<number>();
  readonly highestScore = input.required<number | null>();

  protected readonly Target = Target;
  protected readonly TrendingUp = TrendingUp;

  protected readonly quote = DAILY_QUOTES[new Date().getDate() % DAILY_QUOTES.length];

  protected readonly gap = computed(() => {
    const highest = this.highestScore();
    return highest != null ? Math.max(0, this.targetScore() - highest) : null;
  });

  protected readonly gapLabel = computed(() => {
    const gap = this.gap();
    return gap === 0 ? 'Target reached!' : `${gap} pts to go`;
  });

  protected readonly gapClasses = computed(() =>
    this.gap() === 0
      ? 'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700 dark:bg-emerald-900/20 dark:text-emerald-400'
      : 'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold bg-muted text-muted-foreground',
  );
}

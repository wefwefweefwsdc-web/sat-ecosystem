import { Component, DestroyRef, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { Router, RouterLink } from '@angular/router';
import { Check, CircleAlert, Copy, LoaderCircle, Send } from 'lucide';
import { Icon, ToastService } from '@ui';
import { apiErrorMessage } from '@core/api/api-error';
import { AuthService, AuthStore } from '@core/auth';
import {
  GuestCheckoutService,
  PaymentService,
  TIER_LABELS,
  TIER_PRICES,
  readGuestClaim,
  telegramAdminUrl,
  writeGuestClaim,
  type GuestOrderStatus,
} from '@core/payments';

/** Payme usually confirms within seconds; past this the page stops asking and offers a button. */
const POLL_MS = 3000;
const POLL_FOR_MS = 15 * 60_000;

type View = GuestOrderStatus['status'] | 'loading' | 'missing' | 'entry';

/**
 * `/claim/:code` — where Payme sends a landing-page guest back to, and where they come back to
 * on their own with the code from the checkout screen. `/claim` alone asks for the code.
 *
 * Paid and signed out, it hands them to the registration form with the code; paid and signed
 * in, it puts the month on the account they are in. Pending, it waits on Payme's callback.
 */
@Component({
  selector: 'app-claim-page',
  imports: [Icon, RouterLink],
  template: `
    <div class="min-h-dvh flex items-center justify-center bg-background px-4 py-10">
      <div class="w-full max-w-md overflow-hidden rounded-3xl border bg-card shadow-xl">
        <div
          class="px-6 pt-7 pb-5 text-white"
          style="background: linear-gradient(135deg,#0B4A8F 0%,#00356B 55%,#001F3F 100%)"
        >
          <a routerLink="/" class="text-[11px] font-bold tracking-[0.18em] uppercase text-brand-100/80 hover:text-white">
            SAT Ecosystem
          </a>
          <h1 class="mt-1.5 text-2xl font-bold tracking-tight">{{ title() }}</h1>
          @if (order(); as o) {
            <p class="mt-1 text-sm text-white/75">
              {{ planLabel() }} &#183; {{ o.days }} kun &#183; {{ fmt(o.amount_som) }} so'm
            </p>
          }
        </div>

        <div class="px-6 pt-5 pb-6 space-y-4">
          @switch (view()) {
            @case ('loading') {
              <div class="flex justify-center py-6">
                <svg [appIcon]="LoaderCircle" class="h-6 w-6 animate-spin text-muted-foreground"></svg>
              </div>
            }
            @case ('pending') {
              <div class="flex items-start gap-3">
                <svg [appIcon]="LoaderCircle" class="mt-0.5 h-5 w-5 shrink-0 animate-spin text-brand-700"></svg>
                <p class="text-sm leading-relaxed text-muted-foreground">
                  Payme sahifasida to'lovni yakunlagan bo'lsangiz, u bir necha soniyada
                  tasdiqlanadi va bu sahifa o'zi yangilanadi.
                  @if (!polling()) {
                    Hali tasdiqlanmadi.
                  }
                </p>
              </div>
              @if (!polling()) {
                <button type="button" (click)="refresh()" [class]="secondaryBtn">Qayta tekshirish</button>
              }
              <p class="text-xs text-muted-foreground">
                To'lamasdan chiqib ketgan bo'lsangiz,
                <a routerLink="/" fragment="pricing" class="font-medium underline">tariflar</a>
                bo'limidan qaytadan boshlang.
              </p>
            }
            @case ('paid') {
              <div class="flex items-start gap-3">
                <span class="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-emerald-600 text-white">
                  <svg [appIcon]="Check" class="h-3.5 w-3.5"></svg>
                </span>
                <p class="text-sm leading-relaxed">
                  To'lov qabul qilindi.
                  @if (signedIn()) {
                    Tarifni hozirgi akkauntingizga ulang.
                  } @else {
                    Endi ro'yxatdan o'ting &#8212; tarif yangi akkauntingizga darhol ulanadi.
                  }
                </p>
              </div>
              @if (signedIn()) {
                <button type="button" (click)="claim()" [disabled]="busy()" [class]="primaryBtn">
                  {{ busy() ? 'Ulanmoqda…' : 'Shu akkauntga ulash' }}
                </button>
                <p class="text-center text-xs text-muted-foreground">{{ email() }}</p>
              } @else {
                <a routerLink="/register" [queryParams]="registerParams()" [class]="primaryBtn">
                  Ro'yxatdan o'tish
                </a>
                <a routerLink="/login" [queryParams]="loginParams()" [class]="secondaryBtn">
                  Akkauntim bor &#8212; kirish
                </a>
              }
            }
            @case ('claimed') {
              <p class="text-sm leading-relaxed text-muted-foreground">
                Bu to'lov allaqachon akkauntga ulangan. Shu akkauntga kiring.
              </p>
              @if (signedIn()) {
                <a routerLink="/dashboard" [class]="primaryBtn">Dashboardga o'tish</a>
              } @else {
                <a routerLink="/login" [class]="primaryBtn">Kirish</a>
              }
            }
            @case ('cancelled') {
              <p class="text-sm leading-relaxed text-muted-foreground">
                Bu to'lov bekor qilingan. Savollar bo'lsa, admin bilan bog'laning.
              </p>
              <a [href]="adminUrl()" target="_blank" rel="noopener noreferrer" [class]="secondaryBtn">
                <svg [appIcon]="Send" class="h-4 w-4"></svg>
                Admin bilan bog'lanish
              </a>
            }
            @default {
              <!-- 'entry' and 'missing': ask for the code -->
              @if (view() === 'missing') {
                <p class="flex items-start gap-2 text-sm text-destructive">
                  <svg [appIcon]="CircleAlert" class="mt-0.5 h-4 w-4 shrink-0"></svg>
                  Bu kod topilmadi. Tekshirib, qaytadan kiriting.
                </p>
              }
              <label class="block">
                <span class="text-sm font-medium">To'lov kodi</span>
                <input
                  type="text"
                  autocomplete="off"
                  autocapitalize="characters"
                  spellcheck="false"
                  [value]="typed()"
                  (input)="typed.set($any($event.target).value)"
                  (keydown.enter)="go()"
                  placeholder="XXXX-XXXX-XXXX"
                  class="mt-1.5 w-full rounded-xl border border-input bg-background px-3.5 py-2.5 font-mono text-base uppercase tracking-widest outline-none focus:border-brand-600 focus:ring-2 focus:ring-brand-600/20"
                />
              </label>
              <button type="button" (click)="go()" [disabled]="!typed().trim()" [class]="primaryBtn">
                Davom etish
              </button>
            }
          }

          @if (order() && view() !== 'claimed') {
            <button
              type="button"
              (click)="copy()"
              class="w-full flex items-center justify-center gap-2 rounded-xl border border-dashed px-4 py-2 font-mono text-sm font-semibold tracking-widest text-muted-foreground transition hover:text-foreground"
            >
              {{ code() }}
              <svg [appIcon]="Copy" class="h-3.5 w-3.5 opacity-60"></svg>
            </button>
          }
        </div>
      </div>
    </div>
  `,
})
export class ClaimPage {
  private readonly payments = inject(GuestCheckoutService);
  private readonly store = inject(AuthStore);
  private readonly authApi = inject(AuthService);
  private readonly router = inject(Router);
  private readonly toasts = inject(ToastService);

  /** `:code`, bound by `withComponentInputBinding()`; empty on `/claim`. */
  readonly code = input('');

  protected readonly Check = Check;
  protected readonly CircleAlert = CircleAlert;
  protected readonly Copy = Copy;
  protected readonly LoaderCircle = LoaderCircle;
  protected readonly Send = Send;
  protected readonly primaryBtn =
    'w-full flex items-center justify-center gap-2 rounded-2xl bg-brand-800 py-3.5 font-semibold text-white transition-all hover:bg-brand-700 active:scale-95 disabled:opacity-50 disabled:pointer-events-none';
  protected readonly secondaryBtn =
    'w-full flex items-center justify-center gap-2 rounded-2xl border py-3 text-sm font-semibold transition-colors hover:bg-muted';
  protected readonly fmt = (n: number) => n.toLocaleString('en-US').replace(/,/g, ' ');

  protected readonly order = signal<GuestOrderStatus | null>(null);
  private readonly lookup = signal<'loading' | 'missing' | 'done'>('loading');
  protected readonly polling = signal(false);
  protected readonly busy = signal(false);
  protected readonly typed = signal(readGuestClaim()?.code ?? '');

  protected readonly signedIn = this.store.isAuthenticated;
  protected readonly email = computed(() => this.store.user()?.email ?? '');
  protected readonly view = computed<View>(() => {
    if (!this.code()) return 'entry';
    const state = this.lookup();
    if (state !== 'done') return state;
    return this.order()?.status ?? 'missing';
  });
  protected readonly planLabel = computed(() => TIER_LABELS[this.order()?.tier ?? 'basic']);
  protected readonly title = computed(() => {
    switch (this.view()) {
      case 'pending':
        return "To'lov kutilmoqda";
      case 'paid':
        return "To'lov qabul qilindi";
      case 'claimed':
        return 'Kod ishlatilgan';
      case 'cancelled':
        return "To'lov bekor qilingan";
      case 'loading':
        return 'Tekshirilmoqda…';
      default:
        return "To'lov kodi bilan davom etish";
    }
  });
  protected readonly registerParams = computed(() => ({ claim: this.code() }));
  protected readonly loginParams = computed(() => ({ next: '/claim/' + this.code() }));
  protected readonly adminUrl = computed(() => {
    const tier = this.order()?.tier ?? 'basic';
    return telegramAdminUrl(tier, TIER_PRICES[tier]);
  });

  private timer: ReturnType<typeof setInterval> | null = null;
  private pollUntil = 0;

  constructor() {
    inject(PaymentService).loadPrices();
    effect(() => {
      const code = this.code();
      untracked(() => this.load(code));
    });
    inject(DestroyRef).onDestroy(() => this.stopPolling());
  }

  private load(code: string): void {
    this.stopPolling();
    this.order.set(null);
    if (!code) return;
    this.lookup.set('loading');
    this.fetch(code, () => {
      if (this.order()?.status === 'pending') this.startPolling(code);
    });
  }

  private fetch(code: string, then?: () => void): void {
    this.payments.guestStatus(code).subscribe({
      next: (status) => {
        this.order.set(status);
        this.lookup.set('done');
        // A spent or refunded code is no use to keep; one that names nothing was never ours.
        if (status.status === 'claimed' || status.status === 'cancelled') this.forget(code);
        if (status.status !== 'pending') this.stopPolling();
        then?.();
      },
      error: (err: unknown) => {
        if (err instanceof HttpErrorResponse && err.status === 404) {
          this.lookup.set('missing');
          this.forget(code);
          this.stopPolling();
        } else if (!this.timer) {
          // A network blip, not an answer: keep what is on screen and ask again shortly.
          this.startPolling(code);
        }
      },
    });
  }

  private startPolling(code: string): void {
    this.stopPolling();
    this.pollUntil = Date.now() + POLL_FOR_MS;
    this.polling.set(true);
    this.timer = setInterval(() => {
      if (Date.now() > this.pollUntil) return this.stopPolling();
      this.fetch(code);
    }, POLL_MS);
  }

  private stopPolling(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.polling.set(false);
  }

  private forget(code: string): void {
    const kept = readGuestClaim();
    if (kept && kept.code.replace(/[^0-9A-Z]/gi, '').toUpperCase() === code.replace(/[^0-9A-Z]/gi, '').toUpperCase())
      writeGuestClaim(null);
  }

  protected refresh(): void {
    const code = this.code();
    if (!code) return;
    this.fetch(code, () => {
      if (this.order()?.status === 'pending') this.startPolling(code);
    });
  }

  protected go(): void {
    const code = this.typed().trim().toUpperCase();
    if (code) void this.router.navigate(['/claim', code]);
  }

  protected claim(): void {
    const code = this.code();
    if (!code || this.busy()) return;
    this.busy.set(true);
    this.payments.claimGuest(code).subscribe({
      next: () => {
        this.forget(code);
        this.toasts.toast({ title: 'Tarif ulandi', description: `${this.planLabel()} akkauntingizda.` });
        // The plan is on the server now; the stored user still says the old one until re-read.
        this.authApi.getMe().subscribe({
          next: (user) => {
            this.store.setUser(user);
            void this.router.navigateByUrl('/dashboard');
          },
          error: () => void this.router.navigateByUrl('/dashboard'),
        });
      },
      error: (err: unknown) => {
        this.busy.set(false);
        this.toasts.toast({
          variant: 'destructive',
          title: "Ulab bo'lmadi",
          description: apiErrorMessage(err, "Xatolik yuz berdi. Qaytadan urinib ko'ring."),
        });
        this.refresh();
      },
    });
  }

  protected copy(): void {
    void navigator.clipboard?.writeText(this.code()).then(
      () => this.toasts.toast({ title: 'Nusxa olindi', description: this.code() }),
      () => {},
    );
  }
}

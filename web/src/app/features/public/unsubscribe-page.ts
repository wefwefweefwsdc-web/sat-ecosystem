import { Component, OnInit, inject, input, signal } from '@angular/core';
import { HttpContext } from '@angular/common/http';
import { RouterLink } from '@angular/router';
import { CircleAlert, LoaderCircle, MailCheck, MailX } from 'lucide';
import { Icon } from '@ui';
import { ApiClient } from '@core/api/api-client';
import { apiErrorMessage } from '@core/api/api-error';
import { PUBLIC_REQUEST } from '@core/auth';

/** api/src/modules/email/routes.ts; packages/contracts/src/email.ts (the web never imports it). */
interface EmailSubscriptionStatus {
  email_hint: string;
  unsubscribed: boolean;
}

type View = 'loading' | 'ask' | 'done' | 'back' | 'invalid';

const TITLES: Record<View, string> = {
  loading: 'Email xabarnomalari',
  ask: 'Obunadan chiqasizmi?',
  done: 'Obunadan chiqdingiz',
  back: "Qayta obuna bo'ldingiz",
  invalid: 'Havola yaroqsiz',
};

/**
 * `/unsubscribe?t=` — where the footer link of a bulk email (the discount offer, the free-week
 * reminder, the admin broadcast) lands. It asks before it acts: mail scanners open every link
 * in an email, and opening this one must never unsubscribe anybody. The mail client's own
 * one-click button skips this page and POSTs to the API directly.
 *
 * No sign-in: the signed token in the link is the credential, so every call is PUBLIC_REQUEST.
 * Not in the Meta Pixel's PIXEL_PATHS, so the token never leaves for Meta.
 */
@Component({
  selector: 'app-unsubscribe-page',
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
          <h1 class="mt-1.5 text-2xl font-bold tracking-tight">{{ titles[view()] }}</h1>
          @if (hint()) {
            <p class="mt-1 text-sm text-white/75">{{ hint() }}</p>
          }
        </div>

        <div class="px-6 pt-5 pb-6 space-y-4">
          @switch (view()) {
            @case ('loading') {
              <div class="flex justify-center py-6">
                <svg [appIcon]="LoaderCircle" class="h-6 w-6 animate-spin text-muted-foreground"></svg>
              </div>
            }
            @case ('ask') {
              <div class="flex items-start gap-3">
                <svg [appIcon]="MailX" class="mt-0.5 h-5 w-5 shrink-0 text-brand-700"></svg>
                <p class="text-sm leading-relaxed text-muted-foreground">
                  Chegirmalar, eslatmalar va yangiliklar haqidagi xatlar bu manzilga boshqa
                  yuborilmaydi. Parolni tiklash va natija hisoboti kabi muhim xatlar kelaveradi.
                </p>
              </div>
              <button type="button" (click)="unsubscribe()" [disabled]="busy()" [class]="primaryBtn">
                @if (busy()) {
                  <svg [appIcon]="LoaderCircle" class="h-4 w-4 animate-spin"></svg>
                }
                Obunadan chiqish
              </button>
              <a routerLink="/" [class]="secondaryBtn">Qolaman</a>
            }
            @case ('done') {
              <div class="flex items-start gap-3">
                <svg [appIcon]="MailCheck" class="mt-0.5 h-5 w-5 shrink-0 text-emerald-600"></svg>
                <p class="text-sm leading-relaxed text-muted-foreground">
                  Bunday xatlar bu manzilga boshqa kelmaydi. Fikringiz o'zgarsa, shu yerda qayta
                  obuna bo'lishingiz mumkin.
                </p>
              </div>
              <button type="button" (click)="resubscribe()" [disabled]="busy()" [class]="secondaryBtn">
                @if (busy()) {
                  <svg [appIcon]="LoaderCircle" class="h-4 w-4 animate-spin"></svg>
                }
                Qayta obuna bo'lish
              </button>
              <a routerLink="/" class="block text-center text-sm font-medium text-brand-700 hover:underline">
                Bosh sahifaga
              </a>
            }
            @case ('back') {
              <div class="flex items-start gap-3">
                <svg [appIcon]="MailCheck" class="mt-0.5 h-5 w-5 shrink-0 text-emerald-600"></svg>
                <p class="text-sm leading-relaxed text-muted-foreground">
                  Chegirmalar va yangiliklar haqidagi xatlar yana shu manzilga keladi.
                </p>
              </div>
              <a routerLink="/" [class]="primaryBtn">Bosh sahifaga</a>
              <button
                type="button"
                (click)="unsubscribe()"
                [disabled]="busy()"
                class="block w-full text-center text-xs text-muted-foreground hover:underline disabled:opacity-50"
              >
                Baribir obunadan chiqish
              </button>
            }
            @case ('invalid') {
              <div class="flex items-start gap-3">
                <svg [appIcon]="CircleAlert" class="mt-0.5 h-5 w-5 shrink-0 text-amber-600"></svg>
                <p class="text-sm leading-relaxed text-muted-foreground">
                  Bu havola ishlamadi. Xatdagi «Obunadan chiqish» havolasini qaytadan oching —
                  u to'liq ochilishi kerak.
                </p>
              </div>
              <a routerLink="/" [class]="secondaryBtn">Bosh sahifaga</a>
            }
          }

          @if (error()) {
            <p class="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/30 dark:text-red-200">
              {{ error() }}
            </p>
          }
        </div>
      </div>
    </div>
  `,
})
export class UnsubscribePage implements OnInit {
  private readonly api = inject(ApiClient);
  private readonly context = new HttpContext().set(PUBLIC_REQUEST, true);

  /** `?t=`, bound by withComponentInputBinding. */
  readonly t = input<string | undefined>();

  protected readonly titles = TITLES;
  protected readonly CircleAlert = CircleAlert;
  protected readonly LoaderCircle = LoaderCircle;
  protected readonly MailCheck = MailCheck;
  protected readonly MailX = MailX;
  protected readonly primaryBtn =
    'w-full flex items-center justify-center gap-2 rounded-2xl bg-brand-800 py-3.5 font-semibold text-white transition-all hover:bg-brand-700 active:scale-95 disabled:opacity-50 disabled:pointer-events-none';
  protected readonly secondaryBtn =
    'w-full flex items-center justify-center gap-2 rounded-2xl border py-3 text-sm font-semibold transition-colors hover:bg-muted disabled:opacity-50 disabled:pointer-events-none';

  protected readonly view = signal<View>('loading');
  protected readonly hint = signal<string | null>(null);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);

  ngOnInit(): void {
    const token = this.t();
    if (!token) {
      this.view.set('invalid');
      return;
    }
    this.api.get<EmailSubscriptionStatus>('/email/status', { t: token }, this.context).subscribe({
      next: (s) => {
        this.hint.set(s.email_hint);
        this.view.set(s.unsubscribed ? 'done' : 'ask');
      },
      error: () => this.view.set('invalid'),
    });
  }

  protected unsubscribe(): void {
    this.act('/email/unsubscribe', 'done');
  }

  protected resubscribe(): void {
    this.act('/email/resubscribe', 'back');
  }

  /** The token goes in the body, not `?t=`: the API reads a query token as a mail client's one-click. */
  private act(path: string, next: View): void {
    const token = this.t();
    if (!token || this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    this.api.post<EmailSubscriptionStatus>(path, { token }, undefined, this.context).subscribe({
      next: (s) => {
        this.busy.set(false);
        this.hint.set(s.email_hint);
        this.view.set(next);
      },
      error: (err: unknown) => {
        this.busy.set(false);
        this.error.set(apiErrorMessage(err, "Ulanib bo'lmadi. Birozdan keyin qayta urinib ko'ring."));
      },
    });
  }
}

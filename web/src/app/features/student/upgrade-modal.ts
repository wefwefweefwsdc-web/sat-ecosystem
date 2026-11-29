import { Component, DestroyRef, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import type { Observable, Subscription } from 'rxjs';
import { Check, CreditCard, Gift, Send, Tag, Trophy, X, Zap } from 'lucide';
import { Icon, ToastService } from '@ui';
import { ModalBase } from '../../ui/modal-base';
import { apiErrorMessage } from '@core/api/api-error';
import { AuthService, AuthStore } from '@core/auth';
import {
  PaymentService,
  TIER_LABELS,
  TIER_PRICES,
  applyPromo,
  telegramAdminUrl,
  type CreatePaymentResponse,
  type SubscriptionTier,
  type ValidatePromoResponse,
} from '@core/payments';
import { STUDENT_RESULTS } from '../../data/student-results';
import { TESTIMONIALS } from '../../data/testimonials';

/**
 * Port of frontend/src/components/features/student/UpgradeModal.tsx.
 *
 * React portalled into document.body and locked <html> scroll by hand; here ModalBase does
 * both through a CDK overlay. Deviation: that overlay also closes on Escape, which the React
 * modal did not — a modal that traps the page should be escapable, and the backdrop already
 * closed it.
 */

// Standard and Pro unlock exactly the same *platform* content — there is still no
// extra backend gating between the tiers. Pro's difference is a real off-platform
// service: we contact the buyer and put them in the live online classes.
// Keep in step with PRO_EXTRAS in the landing page.
/**
 * The "Admin orqali" card (a Telegram message to the admin) is off while Payme takes the payments
 * (since 30 Oct 2026). It still shows when Payme is switched off, so the pop-up always has a way
 * to pay. `true` brings it back for everyone.
 */
const ADMIN_PAYMENT_ON = false;

const PRO_PERKS = [
  'Ustozlar bilan jonli online darslar',
  "Sotib olgandan so'ng siz bilan bog'lanamiz",
  "Jonli darslarda to'g'ridan-to'g'ri savol-javob",
];

/**
 * Derived, never typed in by hand: the badge is a public claim, so it has to
 * track the actual score reports. Add a higher one to STUDENT_RESULTS and this
 * follows automatically.
 */
const TOP_SCORE = Math.max(...STUDENT_RESULTS.map((r) => r.score));

/**
 * Our own students sitting a digital SAT, behind the header's navy scrim.
 *
 * The scrim is 0.85 because the header carries white text over the centre of the frame, and
 * that centre is a bright monitor: below ~0.8 the headline starts to lose contrast against
 * it. `center 42%` keeps the screens and the students in shot rather than the ceiling.
 *
 * The trailing #00294F is the final layer's background-color, so a header that never gets
 * the image still paints solid navy instead of letting the 85% gradient composite over the
 * blurred page behind the modal.
 */
const HEADER_BACKDROP = [
  'linear-gradient(135deg, rgba(11,74,143,0.85) 0%, rgba(0,53,107,0.85) 55%, rgba(0,31,63,0.85) 100%)',
  "url('/students-exam.webp') center 42% / cover no-repeat #00294F",
].join(', ');

interface TierCard {
  tier: SubscriptionTier;
  tagline: string;
  popular: boolean;
}

const TIERS: TierCard[] = [
  { tier: 'basic', tagline: 'Barcha darslar, mock testlar va materiallar', popular: true },
  { tier: 'premium', tagline: "Standard'dagi hammasi + jonli online darslar", popular: false },
];

function fmt(n: number): string {
  return n.toLocaleString('uz-UZ');
}

@Component({
  selector: 'app-upgrade-modal',
  imports: [Icon],
  providers: [{ provide: ModalBase, useExisting: UpgradeModal }],
  template: `
    <ng-template #tpl>
      <!-- Overlay -->
      <div class="upg-overlay" (click)="close()"></div>

      <!-- Centering wrapper -->
      <div class="upg-wrap">
        <div class="upg-card" role="dialog" aria-modal="true">
          <!-- ── Header ── -->
          <div
            class="upg-header relative flex flex-col items-center overflow-hidden px-6 pb-5 pt-7 text-white"
            [style.background]="headerBackdrop"
          >
            <div class="absolute -right-8 -top-8 h-36 w-36 rounded-full bg-white/10"></div>
            <div class="absolute -bottom-10 -left-6 h-28 w-28 rounded-full bg-white/10"></div>

            <button
              type="button"
              class="absolute right-3.5 top-3.5 rounded-full bg-white/20 p-1.5 text-white transition-colors hover:bg-white/30"
              (click)="close()"
            >
              <svg [appIcon]="X" class="h-4 w-4"></svg>
            </button>

            <div
              class="upg-float relative z-10 mb-3 flex h-14 w-14 items-center justify-center rounded-2xl bg-white/20 shadow-lg backdrop-blur-sm"
            >
              <svg [appIcon]="Zap" class="h-7 w-7 text-white"></svg>
            </div>

            <h2 class="relative z-10 text-xl font-bold tracking-tight">Rejangizni tanlang</h2>
            <p class="relative z-10 mt-1 text-center text-sm text-white/80">
              Standard yoki Pro — bir oylik to'liq kirish
            </p>
          </div>

          <!-- ── Body ── (the only scrolling region) -->
          <div class="upg-body bg-card px-5 pb-6 pt-5">
            <!--
              The same quotes the landing page hero scrolls, and the same top score as the
              published College Board reports. A bare row of numbers read as a spec sheet;
              what a buyer weighs on this screen is other students.
            -->
            <div class="mb-2 flex items-center gap-2">
              <svg [appIcon]="Trophy" class="h-3.5 w-3.5 shrink-0 text-amber-700"></svg>
              <p class="text-xs font-bold text-foreground">O'quvchilarimiz fikri</p>
              <span
                class="ml-auto whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-bold text-amber-700"
                style="background: rgba(245,158,11,0.14)"
              >
                Eng yuqori {{ topScore }} ball
              </span>
            </div>

            <div class="upg-marq mb-4">
              <div class="upg-marq-track">
                <!-- Two passes so the loop is seamless. The copy is hidden from assistive
                     tech — otherwise every quote is announced twice. -->
                @for (row of marquee; track $index) {
                  <div class="upg-marq-card" [attr.aria-hidden]="row.duplicate ? true : null">
                    <span class="upg-marq-av" [style.background]="row.color">{{
                      row.initials
                    }}</span>
                    <span class="upg-marq-txt">
                      <span class="upg-marq-name">{{ row.name }}</span>
                      <span class="upg-marq-msg">{{ row.msg }}</span>
                    </span>
                  </div>
                }
              </div>
            </div>

            <!-- Tier cards -->
            <div class="mb-4 space-y-2.5">
              @for (card of tiers; track card.tier) {
                <button
                  type="button"
                  class="w-full rounded-2xl px-4 py-3.5 text-left transition-all active:scale-[0.99]"
                  [style.border]="
                    selectedTier() === card.tier
                      ? '2px solid hsl(var(--primary))'
                      : '2px solid hsl(var(--border))'
                  "
                  [style.background]="
                    selectedTier() === card.tier ? 'hsl(var(--primary) / 0.06)' : 'transparent'
                  "
                  (click)="selectedTier.set(card.tier)"
                >
                  <div class="flex items-center justify-between">
                    <div class="flex items-center gap-2">
                      <span class="font-bold text-foreground">{{ label(card.tier) }}</span>
                      @if (card.popular) {
                        <span
                          class="whitespace-nowrap rounded-full px-1.5 py-px text-[10px] font-bold"
                          style="background: linear-gradient(135deg,#f59e0b,#fbbf24); color: #000"
                        >
                          Ommabop
                        </span>
                      }
                    </div>
                    <div class="text-right">
                      <span class="font-black text-foreground">{{ price(card.tier) }}</span>
                      <span class="text-xs text-muted-foreground"> so'm/oy</span>
                    </div>
                  </div>
                  <p class="mt-1 text-xs text-muted-foreground">{{ card.tagline }}</p>
                  @if (card.tier === 'premium') {
                    <ul class="mt-2 space-y-1">
                      @for (perk of proPerks; track perk) {
                        <li class="flex items-center gap-1.5 text-xs text-foreground">
                          <svg
                            [appIcon]="Check"
                            class="h-3.5 w-3.5 shrink-0 text-primary"
                          ></svg>
                          {{ perk }}
                        </li>
                      }
                    </ul>
                  }
                </button>
              }
            </div>

            <!-- Price breakdown -->
            <div
              class="mb-4 rounded-2xl px-5 py-4"
              style="background: linear-gradient(135deg, rgba(11,74,143,0.08), rgba(0,53,107,0.08))"
            >
              <div class="flex items-end justify-between">
                <div>
                  @if (discounted()) {
                    <p class="text-sm text-muted-foreground line-through">
                      {{ basePriceLabel() }} so'm
                    </p>
                  }
                  <p class="text-3xl font-black text-foreground">
                    {{ priceLabel() }}
                    <span class="ml-1 text-base font-semibold text-muted-foreground">so'm/oy</span>
                  </p>
                  <p class="mt-0.5 text-sm text-muted-foreground">
                    {{ label(selectedTier()) }} — 30 kunlik to'liq kirish
                  </p>
                </div>
                @if (discounted()) {
                  <span
                    class="rounded-full px-3 py-1 text-sm font-bold"
                    style="background: rgba(16,185,129,0.12); color: #059669"
                  >
                    {{ savingsLabel() }} tejaysiz
                  </span>
                }
              </div>
            </div>

            <!-- ── Promo code ── -->
            @if (!promoOpen()) {
              <button
                type="button"
                class="mb-4 flex w-full items-center justify-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
                (click)="promoOpen.set(true)"
              >
                <svg [appIcon]="Tag" class="h-3.5 w-3.5"></svg>
                Promo kod bormi?
              </button>
            } @else {
              <div class="mb-4">
                <div class="flex gap-2">
                  <input
                    placeholder="PROMO KOD"
                    maxlength="64"
                    class="flex-1 rounded-lg border border-border bg-muted/30 px-3 py-2 font-mono text-sm uppercase tracking-widest outline-none transition-colors focus:border-primary"
                    [value]="promoInput()"
                    (input)="onPromoInput($event)"
                    (keydown.enter)="validatePromo()"
                  />
                  <button
                    type="button"
                    class="rounded-lg px-3 py-2 text-xs font-semibold transition-colors"
                    style="background: linear-gradient(135deg,#0B4A8F,#00356B); color: #fff"
                    [style.opacity]="promoLoading() || !promoInput().trim() ? 0.55 : 1"
                    [disabled]="promoLoading() || !promoInput().trim()"
                    (click)="validatePromo()"
                  >
                    {{ promoLoading() ? '…' : 'Tekshir' }}
                  </button>
                </div>
                @if (promoMsg()) {
                  <p class="mt-1.5 text-xs" [style.color]="promo()?.valid ? '#059669' : '#dc2626'">
                    {{ promoMsg() }}
                  </p>
                }
                @if (promoFromOffer()) {
                  <p class="mt-1 text-xs text-muted-foreground">
                    Bu kod faqat sizniki — boshqa hech kim undan foydalana olmaydi.
                  </p>
                }
              </div>
            }

            <!-- ── Payment methods ── -->
            <p class="mb-2.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              To'lov usulini tanlang
            </p>

            <div class="space-y-2.5">
              @if (trialPromo()) {
                <!-- Free days are spent here and now, never through Payme, which cannot bill 0 -->
                <button
                  type="button"
                  class="flex w-full items-center gap-3 rounded-xl px-4 py-3.5 text-left transition-all"
                  style="border: 2px solid #059669; background: rgba(16,185,129,0.08)"
                  [style.opacity]="payLoading() ? 0.55 : 1"
                  [disabled]="payLoading()"
                  (click)="activateTrial()"
                >
                  <div
                    class="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg"
                    style="background: #059669"
                  >
                    <svg [appIcon]="Gift" class="h-4 w-4 text-white"></svg>
                  </div>
                  <div class="min-w-0 flex-1">
                    <p class="text-sm font-semibold text-foreground">Faollashtirish</p>
                    <p class="text-xs text-muted-foreground">
                      {{ trialDays() }} kunlik bepul kirish
                    </p>
                  </div>
                  <span class="shrink-0 text-xs font-bold" style="color: #059669">
                    {{ payLoading() ? '...' : 'Bepul →' }}
                  </span>
                </button>
              } @else {
                <!-- Payme card -->
                <button
                  type="button"
                  class="flex w-full items-center gap-3 rounded-xl px-4 py-3.5 text-left transition-all"
                  [style.border]="
                    paymeAvailable() ? '2px solid #00AAFF' : '2px solid hsl(var(--border))'
                  "
                  [style.background]="
                    paymeAvailable() ? 'rgba(0,170,255,0.06)' : 'hsl(var(--muted)/0.4)'
                  "
                  [style.opacity]="paymeAvailable() ? 1 : 0.55"
                  [style.cursor]="paymeAvailable() ? 'pointer' : 'not-allowed'"
                  [disabled]="!paymeAvailable() || payLoading()"
                  (click)="payWithPayme()"
                >
                  <svg width="28" height="28" viewBox="0 0 40 40" fill="none">
                    <rect
                      width="40"
                      height="40"
                      rx="10"
                      [attr.fill]="paymeAvailable() ? '#00AAFF' : '#94a3b8'"
                    />
                    <text
                      x="20"
                      y="28"
                      text-anchor="middle"
                      font-size="22"
                      font-weight="800"
                      font-family="Arial, sans-serif"
                      fill="white"
                    >
                      P
                    </text>
                  </svg>
                  <div class="min-w-0 flex-1">
                    <p class="text-sm font-semibold text-foreground">Uzcard / Humo karta</p>
                    <p class="text-xs text-muted-foreground">
                      {{ paymeAvailable() ? "Payme orqali · Payme ilovasi shart emas" : 'Tez kunda faollashadi' }}
                    </p>
                  </div>
                  @if (!paymeAvailable()) {
                    <span
                      class="shrink-0 rounded-full px-2.5 py-1 text-[11px] font-bold"
                      style="background: linear-gradient(135deg,#fef3c7,#fde68a); color: #92400e"
                    >
                      Tez kunda
                    </span>
                  } @else {
                    <span class="shrink-0 text-xs font-bold text-[#00AAFF]">
                      {{ payLoading() ? '...' : priceLabel() + " so'm →" }}
                    </span>
                  }
                </button>

                @if (multicardAvailable()) {
                  <!-- Rahmat (Multicard): every card and wallet, for the pupils without Payme -->
                  <button
                    type="button"
                    class="flex w-full items-center gap-3 rounded-xl border-2 border-primary bg-primary/5 px-4 py-3.5 text-left transition-all"
                    [style.opacity]="payLoading() ? 0.55 : 1"
                    [disabled]="payLoading()"
                    (click)="payWithMulticard()"
                  >
                    <div
                      class="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-primary"
                    >
                      <svg [appIcon]="CreditCard" class="h-4 w-4 text-primary-foreground"></svg>
                    </div>
                    <div class="min-w-0 flex-1">
                      <p class="text-sm font-semibold text-foreground">Click, Uzum, Visa va boshqalar</p>
                      <p class="text-xs text-muted-foreground">
                        Rahmat orqali · istalgan karta yoki ilova
                      </p>
                    </div>
                    <span class="shrink-0 text-xs font-bold text-primary">
                      {{ payLoading() ? '...' : priceLabel() + " so'm →" }}
                    </span>
                  </button>
                }
              }

              <!-- Telegram / Admin card: see ADMIN_PAYMENT_ON -->
              @if (adminPayment()) {
                <a
                  [href]="telegramUrl()"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="flex w-full items-center gap-3 rounded-xl px-4 py-3.5 no-underline transition-all active:scale-[0.98]"
                  style="border: 2px solid #2AABEE; background: rgba(42,171,238,0.06)"
                >
                  <div
                    class="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg"
                    style="background: #2AABEE"
                  >
                    <svg [appIcon]="Send" class="h-4 w-4 text-white"></svg>
                  </div>
                  <div class="min-w-0 flex-1">
                    <p class="text-sm font-semibold text-foreground">Admin orqali</p>
                    <p class="truncate text-xs text-muted-foreground">
                      {{ label(selectedTier()) }} • {{ priceLabel() }} so'm/oy — &#64;satislomxonadmin
                    </p>
                  </div>
                  <span class="shrink-0 text-xs font-bold" style="color: #2AABEE">Yozish →</span>
                </a>
              }
            </div>

            <button
              type="button"
              class="mt-3 w-full py-2 text-sm text-muted-foreground transition-colors hover:text-foreground"
              (click)="close()"
            >
              Keyinroq
            </button>
          </div>
        </div>
      </div>
    </ng-template>
  `,
  styles: [
    `
      @keyframes upg-bg {
        from {
          opacity: 0;
        }
        to {
          opacity: 1;
        }
      }
      @keyframes upg-in {
        from {
          opacity: 0;
          transform: scale(0.88) translateY(20px);
        }
        to {
          opacity: 1;
          transform: scale(1) translateY(0);
        }
      }
      @keyframes upg-float {
        0%,
        100% {
          transform: translateY(0);
        }
        50% {
          transform: translateY(-6px);
        }
      }

      .upg-overlay {
        position: fixed;
        inset: 0;
        z-index: 99999;
        background-color: rgba(0, 0, 0, 0.65);
        backdrop-filter: blur(8px);
        -webkit-backdrop-filter: blur(8px);
        animation: upg-bg 0.25s ease forwards;
      }
      .upg-wrap {
        position: fixed;
        inset: 0;
        z-index: 99999;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 20px;
        pointer-events: none;
      }
      /*
       * The card is a centred flex item, so without a height cap it overflows the viewport
       * in BOTH directions — and the half above the top is unreachable, because the modal
       * also locks page scroll. On a short window that hid the header and the pay buttons
       * at once. Cap the card and let only its body scroll. dvh where supported, so mobile
       * browser chrome is excluded.
       */
      .upg-card {
        width: 100%;
        max-width: 440px;
        max-height: calc(100vh - 40px);
        border-radius: 24px;
        overflow: hidden;
        display: flex;
        flex-direction: column;
        box-shadow: 0 25px 60px rgba(0, 0, 0, 0.4);
        pointer-events: auto;
        animation: upg-in 0.35s cubic-bezier(0.34, 1.3, 0.64, 1) forwards;
      }
      @supports (height: 100dvh) {
        .upg-card {
          max-height: calc(100dvh - 40px);
        }
      }
      /* pinned: the close button must stay reachable */
      .upg-header {
        flex-shrink: 0;
      }
      /* minHeight 0 or the flex child refuses to shrink below its content and the overflow
         never engages */
      .upg-body {
        overflow-y: auto;
        min-height: 0;
      }
      .upg-float {
        animation: upg-float 3s ease-in-out infinite;
      }

      /* ── Testimonial marquee ──
       * Cards use margin-right, NOT the track's gap. With gap the track measures 2N cards +
       * (2N-1) gaps, so translateX(-50%) lands half a gap off and the loop visibly jumps
       * every pass. A per-card margin makes each half exactly N*(card+margin).
       */
      .upg-marq {
        position: relative;
        overflow: hidden;
      }
      .upg-marq-track {
        display: flex;
        width: max-content;
        /* One copy is 10 x 290px, so 60s is ~48px/s — slow enough to finish a quote before
           it leaves the frame. */
        animation: upg-marq 60s linear infinite;
      }
      @keyframes upg-marq {
        from {
          transform: translateX(0);
        }
        to {
          transform: translateX(-50%);
        }
      }
      /* Reading one card should not require chasing it. */
      .upg-marq:hover .upg-marq-track {
        animation-play-state: paused;
      }
      /* 280px, not 240: at 11px the text column is then ~224px wide, about 40 characters a
         line. Three lines clears the longest quote (111 chars) so nothing is cut
         mid-sentence — a testimonial ending in an ellipsis reads as hidden fine print.
         Cards stretch to the tallest, so the row stays even. */
      .upg-marq-card {
        flex: 0 0 280px;
        display: flex;
        align-items: center;
        gap: 8px;
        margin-right: 10px;
        padding: 8px 10px;
        border-radius: 14px;
        border: 1px solid hsl(var(--border));
        background: hsl(var(--muted) / 0.5);
      }
      .upg-marq-av {
        width: 28px;
        height: 28px;
        border-radius: 999px;
        flex-shrink: 0;
        display: flex;
        align-items: center;
        justify-content: center;
        color: #fff;
        font-size: 10px;
        font-weight: 800;
      }
      /* Without this the clamp below never engages: a flex child's default min-width is
         auto, so the text refuses to shrink. */
      .upg-marq-txt {
        min-width: 0;
      }
      .upg-marq-name {
        display: block;
        font-size: 11px;
        font-weight: 700;
        line-height: 1.3;
        color: hsl(var(--foreground));
      }
      .upg-marq-msg {
        display: -webkit-box;
        -webkit-line-clamp: 3;
        -webkit-box-orient: vertical;
        overflow: hidden;
        font-size: 11px;
        line-height: 1.35;
        color: hsl(var(--muted-foreground));
      }
      /* Motion off: the strip becomes a normal swipeable row rather than a static one, so
         the other nine stay reachable. */
      @media (prefers-reduced-motion: reduce) {
        .upg-marq {
          overflow-x: auto;
        }
        .upg-marq-track {
          animation: none;
        }
      }
    `,
  ],
})
export class UpgradeModal extends ModalBase {
  private readonly payments = inject(PaymentService);
  private readonly auth = inject(AuthStore);
  private readonly authApi = inject(AuthService);
  private readonly toast = inject(ToastService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly X = X;
  protected readonly Zap = Zap;
  protected readonly Send = Send;
  protected readonly Tag = Tag;
  protected readonly Check = Check;
  protected readonly Trophy = Trophy;
  protected readonly Gift = Gift;
  protected readonly CreditCard = CreditCard;

  protected readonly headerBackdrop = HEADER_BACKDROP;
  protected readonly topScore = TOP_SCORE;
  protected readonly tiers = TIERS;
  protected readonly proPerks = PRO_PERKS;
  /** Two passes of the quotes; the second is decorative, so screen readers skip it. */
  protected readonly marquee = [...TESTIMONIALS, ...TESTIMONIALS].map((t, i) => ({
    ...t,
    duplicate: i >= TESTIMONIALS.length,
  }));

  /** The plan to open on, for a caller that already knows which one was asked for. */
  readonly tier = input<SubscriptionTier | null>(null);
  protected readonly selectedTier = signal<SubscriptionTier>('basic');
  protected readonly paymeAvailable = signal(false);
  protected readonly multicardAvailable = signal(false);
  private readonly statusLoaded = signal(false);
  protected readonly adminPayment = computed(
    () =>
      ADMIN_PAYMENT_ON ||
      (this.statusLoaded() && !this.paymeAvailable() && !this.multicardAvailable()),
  );
  protected readonly payLoading = signal(false);
  protected readonly promoOpen = signal(false);
  protected readonly promoInput = signal('');
  /** The server's answer for the code in the box; null until one lands, and again after typing. */
  protected readonly promo = signal<ValidatePromoResponse | null>(null);
  protected readonly promoMsg = signal('');
  protected readonly promoLoading = signal(false);
  /** True while the code in the box came from the pupil's own offer rather than their typing. */
  protected readonly promoFromOffer = signal(false);
  /** A check has been asked for the code in the box, so a plan switch asks again. */
  private readonly promoChecked = signal(false);
  private promoRequest: Subscription | null = null;
  private readonly offerLoaded = signal(false);

  private readonly basePrice = computed(() => TIER_PRICES[this.selectedTier()]);
  /**
   * The valid discount that covers the selected plan. The scope is checked here as well as by
   * the re-check a plan switch sends, so the price is right in the moment before that answers.
   */
  private readonly discountPromo = computed(() => {
    const p = this.promo();
    if (!p?.valid || p.discount_type === 'trial') return null;
    return !p.scope || p.scope === 'all' || p.scope === this.selectedTier() ? p : null;
  });
  /** A valid trial code: free days to activate rather than a price to pay. */
  protected readonly trialPromo = computed(() => {
    const p = this.promo();
    return p?.valid && p.discount_type === 'trial' ? p : null;
  });
  protected readonly trialDays = computed(() => this.trialPromo()?.duration_days ?? 7);
  private readonly finalPrice = computed(() => applyPromo(this.basePrice(), this.discountPromo()));
  protected readonly discounted = computed(() => this.finalPrice() < this.basePrice());
  protected readonly savingsLabel = computed(() => {
    const p = this.discountPromo();
    if (!p) return '';
    return p.discount_type === 'fixed'
      ? `-${fmt(this.basePrice() - this.finalPrice())} so'm`
      : `-${p.discount_percent}%`;
  });

  protected readonly basePriceLabel = computed(() => fmt(this.basePrice()));
  protected readonly priceLabel = computed(() => fmt(this.finalPrice()));
  protected readonly telegramUrl = computed(() =>
    telegramAdminUrl(this.selectedTier(), this.finalPrice()),
  );

  constructor() {
    super();
    this.payments.loadPrices();
    // Each opening starts on the plan the caller named, if it named one.
    effect(() => {
      const tier = this.tier();
      if (this.open() && tier) untracked(() => this.selectedTier.set(tier));
    });
    // Asked once, the first time the modal is opened — exactly as React did.
    effect(() => {
      if (!this.open() || this.statusLoaded()) return;
      this.payments
        .getStatus()
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe({
          next: (status) => {
            this.paymeAvailable.set(status.payme_available);
            this.multicardAvailable.set(status.multicard_available === true);
            this.statusLoaded.set(true);
          },
          error: () => this.statusLoaded.set(true),
        });
    });

    /**
     * The pupil's own half-price code, filled in and checked for them.
     *
     * Asked for on the same terms as the payment status above — once, the first time the modal
     * is opened — because this is the only paid funnel in the app and there is nowhere else the
     * code is worth having. A pupil who has never taken a free week gets null and never notices
     * that anything was asked.
     *
     * It does not overwrite a code the pupil has already typed. The code is then checked like a
     * typed one, against the selected plan, so the price and the re-check on a plan switch run
     * through one path rather than trusting a discount the offer states.
     */
    effect(() => {
      if (!this.open() || this.offerLoaded()) return;
      this.offerLoaded.set(true);
      this.payments
        .getMyOffer()
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe({
          next: (offer) => {
            if (!offer || offer.used_at) return;
            if (this.promoInput().trim()) return;
            this.promoInput.set(offer.code);
            this.promoOpen.set(true);
            this.promoFromOffer.set(true);
            this.validatePromo();
          },
          // Null, not an error, is how "no offer" arrives: one is minted for testers always and
          // for everyone else only while the post-trial rule is On. A failure just shows nothing.
          error: () => undefined,
        });
    });

    // A code's answer depends on the plan (its scope, what a fixed amount comes off), so a plan
    // switch asks again about a code already checked. Untracked, or typing would re-ask too.
    effect(() => {
      this.selectedTier();
      untracked(() => {
        if (this.promoChecked()) this.validatePromo();
      });
    });
  }

  protected label(tier: SubscriptionTier): string {
    return TIER_LABELS[tier];
  }

  protected price(tier: SubscriptionTier): string {
    return fmt(TIER_PRICES[tier]);
  }

  /** Typing a new code invalidates whatever discount the last one earned. */
  protected onPromoInput(event: Event): void {
    this.promoInput.set((event.target as HTMLInputElement).value.toUpperCase());
    this.clearPromo();
  }

  /**
   * The previous answer stays on screen until the new one lands, so a plan switch does not
   * flash the full price. A request still in flight is dropped: its answer is for another code
   * or another plan.
   */
  protected validatePromo(): void {
    const code = this.promoInput().trim();
    if (!code) return;
    this.promoRequest?.unsubscribe();
    this.promoChecked.set(true);
    this.promoLoading.set(true);
    this.promoRequest = this.payments
      .validatePromo(code, this.selectedTier())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (res) => {
          // The offer keeps its own wording while it still validates.
          const fromOffer = this.promoFromOffer() && res.valid;
          this.promo.set(res);
          this.promoFromOffer.set(fromOffer);
          this.promoMsg.set(
            fromOffer && res.discount_type === 'percent'
              ? `Shaxsiy ${res.discount_percent}% chegirmangiz qo'llandi`
              : res.message,
          );
          this.promoLoading.set(false);
        },
        error: () => {
          this.promo.set(null);
          this.promoMsg.set('Promo kod yaroqsiz yoki muddati tugagan');
          this.promoLoading.set(false);
        },
      });
  }

  private clearPromo(): void {
    this.promoRequest?.unsubscribe();
    this.promoRequest = null;
    this.promo.set(null);
    this.promoMsg.set('');
    this.promoLoading.set(false);
    this.promoFromOffer.set(false);
    this.promoChecked.set(false);
  }

  /**
   * Only a discount the selected plan can take is sent; a trial code is never sent, because it
   * is activated below rather than bought, and anything else is charged at the price shown.
   */
  protected payWithPayme(): void {
    if (!this.paymeAvailable()) return;
    this.startCheckout((tier, code) => this.payments.createPayment(tier, code));
  }

  /** The same checkout through Rahmat: Click, Uzum, Visa, Humo/Uzcard — whatever the pupil has. */
  protected payWithMulticard(): void {
    if (!this.multicardAvailable()) return;
    this.startCheckout((tier, code) => this.payments.createMulticardPayment(tier, code));
  }

  private startCheckout(
    create: (tier: SubscriptionTier, promoCode?: string) => Observable<CreatePaymentResponse>,
  ): void {
    if (this.payLoading()) return;
    this.payLoading.set(true);
    create(this.selectedTier(), this.discountPromo() ? this.promoInput().trim() : undefined)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (resp) => {
          window.location.href = resp.redirect_url;
        },
        // A code checked a minute ago can still be refused here: its last use taken by someone
        // else, or its window closed. Say so, rather than leave a button that did nothing.
        error: (err: unknown) => {
          this.payLoading.set(false);
          this.toast.toast({
            variant: 'destructive',
            title: "To'lovni boshlab bo'lmadi",
            description: apiErrorMessage(err, "Qaytadan urinib ko'ring"),
          });
        },
      });
  }

  /**
   * Spend a trial code on the spot. The server grants the days itself and answers with a
   * message in the pupil's language, which is what the toast shows.
   *
   * The plan badge in the avatar menu reads AuthStore, which still holds the subscription as it
   * was at page load, so the signed-in user is fetched again. A failure there is ignored: the
   * days are already granted, and the badge catches up on the next load either way.
   */
  protected activateTrial(): void {
    const code = this.promoInput().trim();
    if (!this.trialPromo() || !code || this.payLoading()) return;
    this.payLoading.set(true);
    this.payments
      .activateTrial(code)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (res) => {
          this.payLoading.set(false);
          if (!res.activated) {
            // Nothing was spent: the account already has unlimited access, and the code keeps.
            this.toast.toast({ description: res.message });
            this.close();
            return;
          }
          this.toast.toast({ title: 'Faollashtirildi', description: res.message });
          this.authApi
            .getMe()
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe({ next: (user) => this.auth.setUser(user), error: () => {} });
          // Spent, so the box must not offer it again the next time the modal opens.
          this.promoInput.set('');
          this.clearPromo();
          this.promoOpen.set(false);
          this.close();
        },
        error: (err: unknown) => {
          this.payLoading.set(false);
          // The server's own words: the week is once per pupil, and a Pro code waits for live
          // Standard time to run out. Retrying cannot help with either.
          this.toast.toast({
            variant: 'destructive',
            title: "Faollashtirib bo'lmadi",
            description: apiErrorMessage(err, 'Promo kod yaroqsiz yoki muddati tugagan'),
          });
        },
      });
  }
}

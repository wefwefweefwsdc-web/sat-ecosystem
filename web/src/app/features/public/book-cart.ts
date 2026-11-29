import { HttpErrorResponse } from '@angular/common/http';
import {
  Component,
  DestroyRef,
  Injectable,
  computed,
  effect,
  inject,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { A11yModule } from '@angular/cdk/a11y';
import { ArrowLeft, CheckCircle2, Minus, Plus, ShoppingCart, Trash2, X } from 'lucide';
import { Icon } from '@ui';
import { AuthStore } from '@core/auth';
import { OrdersService } from '@core/orders';
import { BOOKS, BOOKS_BY_ID, isBookId, type Book, type BookId } from '../../data/books';

/**
 * The landing page's book cart.
 *
 * Before this, "Buyurtma" on a cover opened a form for that one book, so a pupil who wanted the
 * whole Math series sent four orders and the Kassa got four cards for one phone call. Now the
 * covers add to a cart, the cart is checked out once, and `POST /orders/book` carries
 * `items: [{book_id, qty}]` — the server prices the lines and writes the readable
 * `book_title` from them, so the Telegram card and the Kassa inbox list every book.
 *
 * The cart lives in localStorage (`book_cart_v1`) so a reload, or opening a PDF preview in the
 * same tab and coming back, does not empty it. Only book ids and counts are stored there,
 * never the name or phone.
 */

/** Same cap the API enforces per title (`BOOK_ORDER_MAX_QTY`). */
export const CART_MAX_QTY = 20;
const STORAGE_KEY = 'book_cart_v1';

export interface CartLine {
  book_id: BookId;
  qty: number;
}

function readCart(): CartLine[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const lines: CartLine[] = [];
    for (const row of parsed) {
      const id = (row as { book_id?: unknown })?.book_id;
      const qty = Number((row as { qty?: unknown })?.qty);
      if (typeof id !== 'string' || !isBookId(id) || seen.has(id)) continue;
      if (!Number.isFinite(qty) || qty < 1) continue;
      seen.add(id);
      lines.push({ book_id: id, qty: Math.min(CART_MAX_QTY, Math.floor(qty)) });
    }
    return lines;
  } catch {
    return [];
  }
}

function writeCart(lines: CartLine[]): void {
  try {
    if (lines.length) localStorage.setItem(STORAGE_KEY, JSON.stringify(lines));
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* private window: the cart still works, it just does not survive a reload */
  }
}

export function som(n: number): string {
  return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + " so'm";
}

@Injectable({ providedIn: 'root' })
export class BookCart {
  readonly lines = signal<CartLine[]>(readCart());
  readonly open = signal(false);
  /** Bumped on every add so the floating pill can pulse. */
  readonly pulse = signal(0);

  readonly count = computed(() => this.lines().reduce((n, l) => n + l.qty, 0));
  readonly total = computed(() =>
    this.lines().reduce((n, l) => n + l.qty * BOOKS_BY_ID[l.book_id].price_uzs, 0),
  );

  qtyOf(id: BookId): number {
    return this.lines().find((l) => l.book_id === id)?.qty ?? 0;
  }

  add(id: BookId): void {
    const has = this.lines().some((l) => l.book_id === id);
    this.commit(
      has
        ? this.lines().map((l) => (l.book_id === id ? { ...l, qty: Math.min(CART_MAX_QTY, l.qty + 1) } : l))
        : [...this.lines(), { book_id: id, qty: 1 }],
    );
    this.pulse.update((n) => n + 1);
  }

  setQty(id: BookId, qty: number): void {
    if (qty < 1) return this.remove(id);
    const n = Math.min(CART_MAX_QTY, Math.floor(qty));
    this.commit(this.lines().map((l) => (l.book_id === id ? { ...l, qty: n } : l)));
  }

  remove(id: BookId): void {
    this.commit(this.lines().filter((l) => l.book_id !== id));
  }

  clear(): void {
    this.commit([]);
  }

  private commit(lines: CartLine[]): void {
    this.lines.set(lines);
    writeCart(lines);
  }
}

type Step = 'cart' | 'form' | 'done';

interface DoneLine {
  book: Book;
  qty: number;
}

/**
 * `<app-book-cart />` — the floating "Savat" pill and the cart drawer (a right-hand panel on
 * a desktop, a bottom sheet on a phone). It reads the landing page's CSS variables, which it
 * inherits from `.lp-container`.
 */
@Component({
  selector: 'app-book-cart',
  imports: [A11yModule, Icon],
  host: { '(document:keydown.escape)': 'close()' },
  template: `
    @if (cart.count() > 0 && !cart.open()) {
      <button
        type="button"
        class="bc-pill"
        [class.bc-pulse]="pulsing()"
        (click)="openCart()"
        [attr.aria-label]="'Savatni ochish: ' + cart.count() + ' ta kitob, ' + som(cart.total())"
      >
        <span class="bc-pillIcon">
          <svg [appIcon]="ShoppingCart"></svg>
          <span class="bc-pillCount">{{ cart.count() }}</span>
        </span>
        <span class="bc-pillText">
          <strong>Savat</strong>
          <span>{{ som(cart.total()) }}</span>
        </span>
        <span class="bc-pillGo">Rasmiylashtirish</span>
      </button>
    }

    @if (cart.open()) {
      <div class="bc-backdrop" (click)="close()" aria-hidden="true"></div>
      <aside
        class="bc-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="bc-title"
        cdkTrapFocus
        [cdkTrapFocusAutoCapture]="true"
      >
        <header class="bc-head">
          @if (step() === 'form') {
            <button type="button" class="bc-icon" (click)="step.set('cart')" aria-label="Savatga qaytish">
              <svg [appIcon]="ArrowLeft"></svg>
            </button>
          }
          <div class="bc-headText">
            <h2 id="bc-title">
              @switch (step()) {
                @case ('cart') { Savat }
                @case ('form') { Buyurtmani rasmiylashtirish }
                @case ('done') { Buyurtma qabul qilindi }
              }
            </h2>
            @if (step() !== 'done') {
              <p>
                @if (cart.count()) {
                  {{ cart.count() }} ta kitob · {{ som(cart.total()) }}
                } @else {
                  Hali kitob tanlanmagan
                }
              </p>
            }
          </div>
          <button type="button" class="bc-icon" (click)="close()" aria-label="Yopish">
            <svg [appIcon]="X"></svg>
          </button>
        </header>

        @switch (step()) {
          @case ('cart') {
            <div class="bc-body">
              @if (!cart.lines().length) {
                <div class="bc-empty">
                  <svg [appIcon]="ShoppingCart"></svg>
                  <p>Savat bo'sh. Quyidagi kitoblardan birini qo'shing.</p>
                </div>
              }

              <ul class="bc-lines">
                @for (l of cart.lines(); track l.book_id) {
                  <li class="bc-line">
                    <div class="bc-cover" [style.background]="book(l.book_id).accent">
                      <img [src]="book(l.book_id).cover" [alt]="book(l.book_id).label" (error)="hide($event)" />
                    </div>
                    <div class="bc-lineMain">
                      <span class="bc-badge" [style.background]="book(l.book_id).accent">{{ book(l.book_id).label }}</span>
                      <p class="bc-lineTitle">{{ book(l.book_id).title }}</p>
                      <div class="bc-lineRow">
                        <div class="bc-stepper" role="group" [attr.aria-label]="book(l.book_id).label + ' soni'">
                          <button
                            type="button"
                            (click)="cart.setQty(l.book_id, l.qty - 1)"
                            [attr.aria-label]="l.qty === 1 ? 'Savatdan olib tashlash' : 'Bittaga kamaytirish'"
                          >
                            <svg [appIcon]="l.qty === 1 ? Trash2 : Minus"></svg>
                          </button>
                          <span aria-live="polite">{{ l.qty }}</span>
                          <button
                            type="button"
                            (click)="cart.setQty(l.book_id, l.qty + 1)"
                            [disabled]="l.qty >= max"
                            aria-label="Bittaga ko'paytirish"
                          >
                            <svg [appIcon]="Plus"></svg>
                          </button>
                        </div>
                        <strong class="bc-sum">{{ som(l.qty * book(l.book_id).price_uzs) }}</strong>
                      </div>
                    </div>
                  </li>
                }
              </ul>

              @if (others().length) {
                <section class="bc-more" aria-labelledby="bc-more-title">
                  <h3 id="bc-more-title">Boshqa kitoblar</h3>
                  <div class="bc-moreRow">
                    @for (b of others(); track b.id) {
                      <button type="button" class="bc-moreItem" (click)="cart.add(b.id)" [attr.aria-label]="addLabel(b)">
                        <span class="bc-moreCover" [style.background]="b.accent">
                          <img [src]="b.cover" alt="" (error)="hide($event)" />
                          <span class="bc-moreAdd"><svg [appIcon]="Plus"></svg></span>
                        </span>
                        <span class="bc-moreLabel">{{ b.label }}</span>
                      </button>
                    }
                  </div>
                </section>
              }

              <ol class="bc-how" aria-label="Qanday ishlaydi">
                <li><b>1</b> Kitoblarni tanlang va sonini belgilang</li>
                <li><b>2</b> Ism, telefon va manzilingizni qoldiring</li>
                <li><b>3</b> Menejerimiz qo'ng'iroq qilib, yetkazib berish va to'lovni kelishadi</li>
              </ol>
            </div>

            <footer class="bc-foot">
              <div class="bc-total">
                <span>Jami</span>
                <strong>{{ som(cart.total()) }}</strong>
              </div>
              <button type="button" class="bc-cta" [disabled]="!cart.count()" (click)="step.set('form')">
                Rasmiylashtirish
              </button>
            </footer>
          }

          @case ('form') {
            <form class="bc-body bc-form" (submit)="submit($event)" novalidate>
              <div class="bc-mini">
                @for (l of cart.lines(); track l.book_id) {
                  <span class="bc-miniItem">
                    <img [src]="book(l.book_id).cover" alt="" (error)="hide($event)" />
                    <span>{{ book(l.book_id).label }}</span>
                    @if (l.qty > 1) {
                      <b>×{{ l.qty }}</b>
                    }
                  </span>
                }
              </div>

              <div class="bc-grid">
                <label class="bc-field">
                  <span>Ism</span>
                  <input
                    name="first_name"
                    autocomplete="given-name"
                    maxlength="80"
                    [value]="firstName()"
                    (input)="firstName.set(val($event))"
                    [class.bc-bad]="tried() && !firstName().trim()"
                  />
                </label>
                <label class="bc-field">
                  <span>Familiya</span>
                  <input
                    name="last_name"
                    autocomplete="family-name"
                    maxlength="80"
                    [value]="lastName()"
                    (input)="lastName.set(val($event))"
                    [class.bc-bad]="tried() && !lastName().trim()"
                  />
                </label>
              </div>
              <label class="bc-field">
                <span>Telefon</span>
                <input
                  name="phone"
                  type="tel"
                  inputmode="tel"
                  autocomplete="tel"
                  maxlength="25"
                  placeholder="+998 90 123 45 67"
                  [value]="phone()"
                  (input)="phone.set(val($event))"
                  [class.bc-bad]="tried() && !phoneOk()"
                />
                @if (tried() && !phoneOk()) {
                  <small class="bc-hint bc-hintBad">Kamida 9 ta raqam: masalan, 90 123 45 67</small>
                } @else {
                  <small class="bc-hint">Shu raqamga qo'ng'iroq qilamiz</small>
                }
              </label>
              <label class="bc-field">
                <span>Manzil</span>
                <input
                  name="address"
                  autocomplete="street-address"
                  maxlength="300"
                  placeholder="Shahar, tuman, ko'cha"
                  [value]="address()"
                  (input)="address.set(val($event))"
                  [class.bc-bad]="tried() && !address().trim()"
                />
                <small class="bc-hint">Kitobni qayerga yetkazib berish kerak</small>
              </label>
              <label class="bc-field">
                <span>Izoh <em>(ixtiyoriy)</em></span>
                <textarea
                  name="notes"
                  rows="2"
                  maxlength="500"
                  placeholder="Masalan: qo'ng'iroq qilish uchun qulay vaqt"
                  [value]="notes()"
                  (input)="notes.set(val($event))"
                ></textarea>
              </label>

              @if (error()) {
                <p class="bc-error" role="alert">{{ error() }}</p>
              }

              <footer class="bc-foot bc-footForm">
                <button type="submit" class="bc-cta bc-ctaGo" [disabled]="sending()">
                  @if (sending()) {
                    Yuborilmoqda…
                  } @else {
                    Buyurtma berish · {{ som(cart.total()) }}
                  }
                </button>
                <p class="bc-small">Hozir to'lov olinmaydi. Menejer qo'ng'iroq qilib, buyurtmani tasdiqlaydi.</p>
              </footer>
            </form>
          }

          @case ('done') {
            <div class="bc-body bc-done">
              <span class="bc-doneIcon"><svg [appIcon]="CheckCircle2"></svg></span>
              <p class="bc-doneLead">Rahmat, {{ doneName() }}! Menejerimiz tez orada <b>{{ donePhone() }}</b> raqamiga qo'ng'iroq qiladi.</p>
              <ul class="bc-doneList">
                @for (d of doneLines(); track d.book.id) {
                  <li>
                    <img [src]="d.book.cover" alt="" (error)="hide($event)" />
                    <span>{{ d.book.title }}</span>
                    <b>×{{ d.qty }}</b>
                  </li>
                }
              </ul>
              <div class="bc-total bc-doneTotal">
                <span>Jami</span>
                <strong>{{ som(doneTotal()) }}</strong>
              </div>
              <button type="button" class="bc-cta" (click)="close()">Yopish</button>
            </div>
          }
        }
      </aside>
    }
  `,
  styles: `
    :host {
      --bc-ink: var(--text-primary, #001f3f);
      --bc-mu: var(--text-secondary, #64748b);
      --bc-line: var(--card-border, #e2e8f0);
      --bc-soft: var(--bg-secondary, #f8fafc);
      --bc-navy: #00356b;
      --bc-green: #16a34a;
      --bc-red: #dc2626;
      color: var(--bc-ink);
    }
    svg { width: 18px; height: 18px; flex: none; }

    .bc-pill {
      position: fixed; right: 20px; bottom: 20px; z-index: 210;
      display: flex; align-items: center; gap: 12px;
      padding: 8px 8px 8px 10px; border: 0; border-radius: 999px;
      background: var(--bc-navy); color: #fff; cursor: pointer;
      box-shadow: 0 10px 30px rgba(0, 31, 63, .28);
      font: inherit; animation: bc-rise .25s ease-out;
    }
    .bc-pill:focus-visible { outline: 3px solid #93c5fd; outline-offset: 2px; }
    .bc-pulse { animation: bc-pulse .5s ease-out; }
    .bc-pillIcon { position: relative; display: grid; place-items: center; width: 38px; height: 38px; border-radius: 50%; background: rgba(255,255,255,.14); }
    .bc-pillCount {
      position: absolute; top: -4px; right: -4px; min-width: 20px; height: 20px; padding: 0 5px;
      border-radius: 10px; background: var(--bc-green); color: #fff; font-size: 11px; font-weight: 800;
      display: grid; place-items: center; border: 2px solid var(--bc-navy);
    }
    .bc-pillText { display: grid; text-align: left; line-height: 1.15; }
    .bc-pillText strong { font-size: 14px; }
    .bc-pillText span { font-size: 12px; opacity: .8; font-variant-numeric: tabular-nums; }
    .bc-pillGo { padding: 10px 16px; border-radius: 999px; background: #fff; color: var(--bc-navy); font-weight: 800; font-size: 13px; }

    .bc-backdrop { position: fixed; inset: 0; z-index: 1000; background: rgba(0, 20, 45, .45); animation: bc-fade .2s ease-out; }
    .bc-panel {
      position: fixed; z-index: 1001; top: 0; right: 0; bottom: 0; width: min(440px, 100vw);
      display: flex; flex-direction: column; background: #fff;
      box-shadow: -20px 0 60px rgba(0, 20, 45, .25); animation: bc-in .28s cubic-bezier(.2,.8,.2,1);
    }
    .bc-head { display: flex; align-items: flex-start; gap: 10px; padding: 18px 18px 14px; border-bottom: 1px solid var(--bc-line); }
    .bc-headText { flex: 1; min-width: 0; }
    .bc-head h2 { margin: 0; font-size: 19px; font-weight: 800; letter-spacing: -.01em; }
    .bc-head p { margin: 2px 0 0; font-size: 13px; color: var(--bc-mu); font-variant-numeric: tabular-nums; }
    .bc-icon {
      display: grid; place-items: center; width: 36px; height: 36px; flex: none;
      border: 1px solid var(--bc-line); border-radius: 10px; background: #fff; color: var(--bc-ink); cursor: pointer;
    }
    .bc-icon:hover { background: var(--bc-soft); }

    .bc-body { flex: 1; overflow-y: auto; padding: 16px 18px; display: flex; flex-direction: column; gap: 16px; }
    .bc-empty { display: grid; justify-items: center; gap: 8px; padding: 22px 8px; text-align: center; color: var(--bc-mu); }
    .bc-empty svg { width: 36px; height: 36px; opacity: .5; }
    .bc-empty p { margin: 0; font-size: 14px; }

    .bc-lines { list-style: none; margin: 0; padding: 0; display: grid; gap: 12px; }
    .bc-line { display: flex; gap: 12px; padding: 10px; border: 1px solid var(--bc-line); border-radius: 14px; }
    .bc-cover { width: 64px; height: 90px; flex: none; border-radius: 8px; overflow: hidden; box-shadow: 0 4px 12px rgba(0,0,0,.12); }
    .bc-cover img { width: 100%; height: 100%; object-fit: cover; display: block; }
    .bc-lineMain { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 4px; }
    .bc-badge { align-self: flex-start; padding: 2px 8px; border-radius: 6px; color: #fff; font-size: 11px; font-weight: 800; letter-spacing: .02em; }
    .bc-lineTitle { margin: 0; font-size: 13px; line-height: 1.3; color: var(--bc-ink); font-weight: 600; }
    .bc-lineRow { margin-top: auto; display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    .bc-stepper { display: inline-flex; align-items: center; border: 1px solid var(--bc-line); border-radius: 10px; overflow: hidden; }
    .bc-stepper button { display: grid; place-items: center; width: 34px; height: 32px; border: 0; background: var(--bc-soft); color: var(--bc-ink); cursor: pointer; }
    .bc-stepper button:hover:not(:disabled) { background: #e8eef6; }
    .bc-stepper button:disabled { opacity: .35; cursor: not-allowed; }
    .bc-stepper svg { width: 15px; height: 15px; }
    .bc-stepper span { min-width: 34px; text-align: center; font-weight: 800; font-size: 14px; font-variant-numeric: tabular-nums; }
    .bc-sum { font-size: 14px; color: var(--bc-green); font-variant-numeric: tabular-nums; white-space: nowrap; }

    .bc-more h3 { margin: 0 0 8px; font-size: 13px; font-weight: 700; color: var(--bc-mu); text-transform: uppercase; letter-spacing: .06em; }
    .bc-moreRow { display: flex; gap: 10px; overflow-x: auto; padding-bottom: 4px; }
    .bc-moreItem { flex: none; display: grid; justify-items: center; gap: 4px; padding: 0; border: 0; background: none; cursor: pointer; color: var(--bc-ink); font: inherit; }
    .bc-moreCover { position: relative; width: 52px; height: 72px; border-radius: 7px; overflow: hidden; box-shadow: 0 3px 10px rgba(0,0,0,.12); }
    .bc-moreCover img { width: 100%; height: 100%; object-fit: cover; display: block; }
    .bc-moreAdd {
      position: absolute; right: 3px; bottom: 3px; width: 22px; height: 22px; border-radius: 50%;
      display: grid; place-items: center; background: var(--bc-green); color: #fff; box-shadow: 0 2px 6px rgba(0,0,0,.25);
    }
    .bc-moreAdd svg { width: 14px; height: 14px; stroke-width: 3; }
    .bc-moreItem:hover .bc-moreCover { transform: translateY(-2px); transition: transform .15s; }
    .bc-moreLabel { font-size: 11px; font-weight: 700; }

    .bc-how { list-style: none; margin: 0; padding: 12px 14px; border-radius: 12px; background: var(--bc-soft); display: grid; gap: 8px; }
    .bc-how li { display: flex; gap: 10px; align-items: flex-start; font-size: 13px; line-height: 1.35; color: var(--bc-ink); }
    .bc-how b { flex: none; display: grid; place-items: center; width: 20px; height: 20px; border-radius: 50%; background: var(--bc-navy); color: #fff; font-size: 11px; }

    .bc-foot { padding: 14px 18px calc(14px + env(safe-area-inset-bottom)); border-top: 1px solid var(--bc-line); display: grid; gap: 10px; background: #fff; }
    .bc-footForm { margin: auto -18px -16px; position: sticky; bottom: -16px; }
    .bc-total { display: flex; align-items: baseline; justify-content: space-between; }
    .bc-total span { font-size: 14px; color: var(--bc-mu); }
    .bc-total strong { font-size: 20px; color: var(--bc-ink); font-variant-numeric: tabular-nums; }
    .bc-cta {
      width: 100%; padding: 14px 18px; border: 0; border-radius: 12px; cursor: pointer;
      background: var(--bc-navy); color: #fff; font: inherit; font-weight: 800; font-size: 15px;
    }
    .bc-cta:hover:not(:disabled) { filter: brightness(1.12); }
    .bc-cta:disabled { background: #94a3b8; cursor: not-allowed; }
    .bc-cta:focus-visible, .bc-icon:focus-visible, .bc-stepper button:focus-visible, .bc-moreItem:focus-visible {
      outline: 3px solid #93c5fd; outline-offset: 2px;
    }
    .bc-ctaGo { background: var(--bc-green); font-variant-numeric: tabular-nums; }
    .bc-small { margin: 0; font-size: 12px; color: var(--bc-mu); text-align: center; }

    .bc-form { gap: 12px; }
    .bc-mini { display: flex; flex-wrap: wrap; gap: 6px; }
    .bc-miniItem { display: inline-flex; align-items: center; gap: 6px; padding: 3px 9px 3px 3px; border: 1px solid var(--bc-line); border-radius: 999px; font-size: 12px; font-weight: 700; }
    .bc-miniItem img { width: 20px; height: 28px; border-radius: 4px; object-fit: cover; }
    .bc-miniItem b { color: var(--bc-green); }
    .bc-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
    .bc-field { display: grid; gap: 5px; }
    .bc-field > span { font-size: 13px; font-weight: 700; }
    .bc-field em { font-style: normal; font-weight: 500; color: var(--bc-mu); }
    .bc-field input, .bc-field textarea {
      width: 100%; box-sizing: border-box; padding: 11px 12px; border: 1.5px solid var(--bc-line); border-radius: 10px;
      font: inherit; font-size: 15px; color: var(--bc-ink); background: #fff; resize: vertical;
    }
    .bc-field input:focus, .bc-field textarea:focus { outline: none; border-color: var(--bc-navy); box-shadow: 0 0 0 3px rgba(0, 53, 107, .12); }
    .bc-field input.bc-bad { border-color: var(--bc-red); }
    .bc-hint { font-size: 12px; color: var(--bc-mu); }
    .bc-hintBad { color: var(--bc-red); }
    .bc-error { margin: 0; padding: 10px 12px; border-radius: 10px; background: #fef2f2; color: #991b1b; font-size: 13px; }

    .bc-done { align-items: center; text-align: center; padding-top: 28px; }
    .bc-doneIcon { display: grid; place-items: center; width: 64px; height: 64px; border-radius: 50%; background: #dcfce7; color: var(--bc-green); }
    .bc-doneIcon svg { width: 34px; height: 34px; }
    .bc-doneLead { margin: 0; font-size: 15px; line-height: 1.45; max-width: 34ch; }
    .bc-doneList { list-style: none; margin: 0; padding: 0; width: 100%; display: grid; gap: 8px; text-align: left; }
    .bc-doneList li { display: flex; align-items: center; gap: 10px; padding: 8px; border: 1px solid var(--bc-line); border-radius: 10px; font-size: 13px; }
    .bc-doneList img { width: 30px; height: 42px; border-radius: 5px; object-fit: cover; flex: none; }
    .bc-doneList span { flex: 1; min-width: 0; }
    .bc-doneList b { color: var(--bc-green); }
    .bc-doneTotal { width: 100%; }

    @media (max-width: 640px) {
      .bc-pill { left: 12px; right: 12px; bottom: calc(12px + env(safe-area-inset-bottom)); justify-content: space-between; }
      .bc-pillGo { padding: 10px 14px; }
      .bc-panel {
        top: auto; left: 0; width: 100vw; max-height: 92dvh; border-radius: 20px 20px 0 0;
        box-shadow: 0 -20px 60px rgba(0, 20, 45, .25); animation: bc-up .28s cubic-bezier(.2,.8,.2,1);
      }
      .bc-head { padding: 14px 16px 12px; }
      .bc-body { padding: 14px 16px; }
      .bc-foot { padding: 12px 16px calc(12px + env(safe-area-inset-bottom)); }
      .bc-footForm { margin: auto -16px -14px; bottom: -14px; }
    }

    @keyframes bc-in { from { transform: translateX(100%); } }
    @keyframes bc-up { from { transform: translateY(100%); } }
    @keyframes bc-fade { from { opacity: 0; } }
    @keyframes bc-rise { from { transform: translateY(20px); opacity: 0; } }
    @keyframes bc-pulse { 40% { transform: scale(1.06); } }
    @media (prefers-reduced-motion: reduce) {
      .bc-pill, .bc-pulse, .bc-panel, .bc-backdrop { animation: none; }
    }
  `,
})
export class BookCartPanel {
  protected readonly cart = inject(BookCart);
  private readonly orders = inject(OrdersService);
  private readonly auth = inject(AuthStore);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly ArrowLeft = ArrowLeft;
  protected readonly CheckCircle2 = CheckCircle2;
  protected readonly Minus = Minus;
  protected readonly Plus = Plus;
  protected readonly ShoppingCart = ShoppingCart;
  protected readonly Trash2 = Trash2;
  protected readonly X = X;
  protected readonly max = CART_MAX_QTY;
  protected readonly som = som;

  protected readonly step = signal<Step>('cart');
  protected readonly firstName = signal('');
  protected readonly lastName = signal('');
  protected readonly phone = signal('');
  protected readonly address = signal('');
  protected readonly notes = signal('');
  protected readonly tried = signal(false);
  protected readonly sending = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly doneLines = signal<DoneLine[]>([]);
  protected readonly doneName = signal('');
  protected readonly donePhone = signal('');
  protected readonly doneTotal = computed(() =>
    this.doneLines().reduce((n, d) => n + d.qty * d.book.price_uzs, 0),
  );
  protected readonly pulsing = signal(false);

  protected readonly phoneOk = computed(() => this.phone().replace(/\D/g, '').length >= 9);
  protected readonly others = computed(() => {
    const inCart = new Set(this.cart.lines().map((l) => l.book_id));
    return BOOKS.filter((b) => !inCart.has(b.id));
  });

  constructor() {
    // A signed-in pupil already told us their name.
    const full = this.auth.user()?.full_name?.trim() ?? '';
    if (full) {
      const [first, ...rest] = full.split(/\s+/);
      this.firstName.set(first ?? '');
      this.lastName.set(rest.join(' '));
    }

    let pulseTimer: ReturnType<typeof setTimeout> | undefined;
    let firstRun = true;
    effect(() => {
      this.cart.pulse();
      if (firstRun) {
        firstRun = false;
        return;
      }
      this.pulsing.set(false);
      clearTimeout(pulseTimer);
      // Re-adding the class on the next frame restarts the animation.
      requestAnimationFrame(() => this.pulsing.set(true));
      pulseTimer = setTimeout(() => this.pulsing.set(false), 600);
    });

    // The page behind a sheet should not scroll under the pupil's thumb.
    effect(() => {
      document.body.style.overflow = this.cart.open() ? 'hidden' : '';
    });
    this.destroyRef.onDestroy(() => {
      clearTimeout(pulseTimer);
      document.body.style.overflow = '';
    });
  }

  protected addLabel(b: Book): string {
    return b.label + " savatga qo'shish";
  }

  protected book(id: BookId): Book {
    return BOOKS_BY_ID[id];
  }

  protected openCart(): void {
    this.step.set('cart');
    this.cart.open.set(true);
  }

  protected close(): void {
    if (!this.cart.open()) return;
    this.cart.open.set(false);
    if (this.step() === 'done') {
      this.step.set('cart');
      this.doneLines.set([]);
    }
  }

  protected val(e: Event): string {
    return (e.target as HTMLInputElement | HTMLTextAreaElement).value;
  }

  protected hide(e: Event): void {
    (e.target as HTMLImageElement).style.visibility = 'hidden';
  }

  protected submit(e: Event): void {
    e.preventDefault();
    if (this.sending()) return;
    this.tried.set(true);
    this.error.set(null);
    const first = this.firstName().trim();
    const last = this.lastName().trim();
    const address = this.address().trim();
    const phone = this.phone().trim();
    if (!first || !last || !address || !this.phoneOk()) {
      this.error.set("Ism, familiya, telefon va manzilni to'ldiring.");
      return;
    }
    const lines = this.cart.lines();
    if (!lines.length) {
      this.step.set('cart');
      return;
    }
    const summary = lines
      .map((l) => BOOKS_BY_ID[l.book_id].title + (l.qty > 1 ? ' × ' + l.qty : ''))
      .join(', ');
    const notes = this.notes().trim();

    this.sending.set(true);
    this.orders
      .orderBook({
        first_name: first,
        last_name: last,
        phone,
        address,
        book_title: summary,
        items: lines.map((l) => ({ book_id: l.book_id, qty: l.qty })),
        notes: notes || null,
      })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.sending.set(false);
          this.doneLines.set(lines.map((l) => ({ book: BOOKS_BY_ID[l.book_id], qty: l.qty })));
          this.doneName.set(first);
          this.donePhone.set(phone);
          this.cart.clear();
          this.notes.set('');
          this.tried.set(false);
          this.step.set('done');
        },
        error: (err: unknown) => {
          this.sending.set(false);
          const status = err instanceof HttpErrorResponse ? err.status : 0;
          this.error.set(
            status === 429
              ? "Juda ko'p urinish. Bir daqiqadan so'ng qayta yuboring."
              : status === 422
                ? "Ma'lumotlarda xato bor. Telefon va manzilni tekshirib, qayta yuboring."
                : "Buyurtma yuborilmadi. Internet aloqasini tekshirib, qayta urinib ko'ring.",
          );
        },
      });
  }
}

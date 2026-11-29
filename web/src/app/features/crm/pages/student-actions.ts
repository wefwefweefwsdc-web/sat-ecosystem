import { ApiClient } from '@core/api/api-client';
/**
 * The three things a manager does to a pupil from the profile: put money on the balance, sell a
 * product from it, book a free trial lesson. Each is a modal that emits what the server answered.
 *
 * A money form keeps one request id for as long as it is open, so a retried save after a dropped
 * connection is the same payment, never a second one.
 */
import { Component, type OnInit, computed, inject, input, output, signal } from '@angular/core';
import {
  CRM_PAY_METHODS,
  type CrmMoneyResult,
  type CrmPayMethod,
  type CrmProduct,
  CrmService,
  type CrmStudent,
  type CrmTrial,
} from '@core/crm/crm.service';
import { fromTashkentLocal, nowTashkentLocal } from '@lib/tashkent-time';
import { CrmRoles, CrmText, crmError, fmtNum, newRequestId, parseSom } from '../crm-common';
import { CrmModal } from '../crm-ui';

function val(e: Event): string {
  return (e.target as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement).value;
}

@Component({
  selector: 'crm-topup-modal',
  imports: [CrmModal],
  template: `
    <crm-modal [title]="x.t('topup_title') + ' — ' + student().full_name" (closed)="closed.emit()">
      <form (submit)="$event.preventDefault(); save()" novalidate>
        <label class="f">
          {{ x.t('f_amount') }}
          <input
            [value]="amount()"
            (input)="amount.set(val($event))"
            (blur)="tidy()"
            inputmode="numeric"
            autocomplete="off"
            placeholder="500 000"
          />
        </label>
        <label class="f">
          {{ x.t('f_method') }}
          <select (change)="method.set($any(val($event)))">
            @for (m of methods; track m) {
              <option [value]="m" [selected]="method() === m">{{ x.method(m) }}</option>
            }
          </select>
        </label>
        @if (roles.isBoss()) {
          <label class="chk">
            <input type="checkbox" [checked]="bonus()" (change)="bonus.set($any($event.target).checked)" />
            {{ x.t('f_bonus') }}
          </label>
        }
        <label class="f">
          {{ x.t('f_note') }}
          <textarea rows="2" maxlength="2000" [value]="note()" (input)="note.set(val($event))"></textarea>
        </label>
        @if (error()) {
          <p class="err" role="alert">{{ error() }}</p>
        }
        <div class="row">
          <button type="button" class="btn ghost" (click)="closed.emit()">{{ x.t('cancel') }}</button>
          <button type="submit" class="btn" [disabled]="busy()">{{ x.t('topup_btn') }}</button>
        </div>
      </form>
    </crm-modal>
  `,
})
export class CrmTopupModal {
  protected readonly x = inject(CrmText);
  protected readonly roles = inject(CrmRoles);
  private readonly crm = inject(CrmService);
  readonly student = input.required<CrmStudent>();
  readonly done = output<CrmMoneyResult>();
  readonly closed = output<void>();

  protected readonly methods = CRM_PAY_METHODS;
  protected readonly val = val;
  protected readonly amount = signal('');
  protected readonly method = signal<CrmPayMethod>('cash');
  protected readonly bonus = signal(false);
  protected readonly note = signal('');
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  private readonly requestId = newRequestId();

  protected tidy(): void {
    const n = parseSom(this.amount());
    if (n !== null) this.amount.set(fmtNum(n));
  }

  protected save(): void {
    const n = parseSom(this.amount());
    if (n === null) {
      this.error.set(this.x.t('amount_invalid'));
      return;
    }
    this.busy.set(true);
    this.error.set(null);
    this.crm
      .topup(this.student().id, {
        request_id: this.requestId,
        amount_uzs: n,
        method: this.method(),
        bonus: this.bonus() || undefined,
        note: this.note().trim() || null,
      })
      .subscribe({
        next: (r) => {
          this.busy.set(false);
          this.done.emit(r);
        },
        error: (err) => {
          this.busy.set(false);
          this.error.set(crmError(err, this.x.t('err_generic')));
        },
      });
  }
}

@Component({
  selector: 'crm-buy-modal',
  imports: [CrmModal],
  template: `
    <crm-modal [title]="x.t('buy_title') + ' — ' + student().full_name" [wide]="true" (closed)="finish()">
      @if (result(); as r) {
        <p class="note block">
          {{ x.t('bought', product()?.name ?? '') }}
          @if (r.access) {
            <br />{{ x.access(r.access) }}
          }
        </p>
        <div class="kv">
          <span>{{ x.t('balance') }}</span><b>{{ x.som(r.balance_uzs) }}</b>
        </div>
        @if (r.telegram_link) {
          <h4>{{ x.t('telegram_h') }}</h4>
          <p class="muted">{{ x.t('telegram_note') }}</p>
          <div class="row start">
            <span class="secret">{{ r.telegram_link }}</span>
            <button type="button" class="btn sm ghost" (click)="copy(r.telegram_link)">{{ x.t('copy') }}</button>
          </div>
        }
        <div class="row">
          <button type="button" class="btn" (click)="finish()">{{ x.t('close') }}</button>
        </div>
      } @else if (!active().length) {
        <p class="empty">{{ x.t('no_products') }}</p>
      } @else {
        <form (submit)="$event.preventDefault(); save()" novalidate>
          @if (orderSummary()) {
            <p class="note block">{{ orderSummary() }}</p>
          }
          <label class="f">
            {{ x.t('f_product') }}
            <select (change)="pick(val($event))">
              @for (p of active(); track p.id) {
                <option [value]="'' + p.id" [selected]="productId() === p.id">
                  {{ p.name }} — {{ x.som(p.price_uzs) }}
                </option>
              }
            </select>
          </label>
          @if (product(); as p) {
            @if (timesFor(p) > 1) {
              <p class="note block">
                {{ x.lang() === 'ru' ? 'Экземпляров в заказе' : 'Buyurtmadagi kitoblar' }}:
                <b>{{ timesFor(p) }}</b> &times; {{ x.som(p.price_uzs) }} = <b>{{ x.som(listOf(p)) }}</b>
              </p>
            }
            <p class="muted">
              {{ p.grants_plan ? x.t('grants', x.plan(p.grants_plan), p.months) : x.t('grants_none') }}
              @if (p.description) {
                <br />{{ p.description }}
              }
            </p>
            @if (p.grants_plan && !student().user_id) {
              <p class="note warn block">{{ x.t('needs_account') }}</p>
            }
          }
          <label class="f">
            {{ x.t('f_price') }}
            <input
              [value]="price()"
              (input)="price.set(val($event))"
              (blur)="tidy()"
              inputmode="numeric"
              autocomplete="off"
              [readonly]="!roles.seesAll()"
            />
          </label>
          @if (product(); as p) {
            @if (priceN() !== null && priceN() !== listOf(p)) {
              <p class="muted xs">{{ x.t('list_price', x.som(listOf(p))) }}</p>
            }
          }
          <div class="kv">
            <span>{{ x.t('balance') }}</span><b>{{ x.som(student().balance_uzs) }}</b>
          </div>
          @if (shortfall() > 0) {
            <p class="err">{{ x.t('buy_short', x.som(shortfall())) }}</p>
            <label class="chk">
              <input type="checkbox" [checked]="payNow()" (change)="payNow.set($any($event.target).checked)" />
              {{ x.t('buy_pay_now') }} ({{ x.som(shortfall()) }})
            </label>
            @if (payNow()) {
              <label class="f">
                {{ x.t('f_method') }}
                <select (change)="method.set($any(val($event)))">
                  @for (m of methods; track m) {
                    <option [value]="m" [selected]="method() === m">{{ x.method(m) }}</option>
                  }
                </select>
              </label>
            }
          }
          <label class="f">
            {{ x.t('f_note') }}
            <textarea rows="2" maxlength="2000" [value]="note()" (input)="note.set(val($event))"></textarea>
          </label>
          <p class="muted xs">{{ x.t('buy_hint') }}</p>
          @if (error()) {
            <p class="err" role="alert">{{ error() }}</p>
          }
          <div class="row">
            <button type="button" class="btn ghost" (click)="closed.emit()">{{ x.t('cancel') }}</button>
            <button type="submit" class="btn alt" [disabled]="busy() || !canSubmit()">
              {{ shortfall() > 0 ? x.t('buy_pay_btn') : x.t('buy_btn') }}
            </button>
          </div>
        </form>
      }
    </crm-modal>
  `,
})
export class CrmBuyModal implements OnInit {
  protected readonly x = inject(CrmText);
  protected readonly roles = inject(CrmRoles);
  private readonly crm = inject(CrmService);
  private readonly api = inject(ApiClient);
  readonly orderId = input<number | null>(null);
  readonly orderRequestId = input<string | null>(null);
  /** A website order being sold: one line saying what was ordered, shown above the form. */
  readonly orderSummary = input<string | null>(null);
  /** The product to start on (a book order picks the matching book product). */
  readonly suggestProductId = input<number | null>(null);
  /** Books in the order; a `books` product is priced × this many, as the server does. */
  readonly copies = input(1);
  /** The note to start with, e.g. which titles a cart held. */
  readonly presetNote = input('');
  readonly student = input.required<CrmStudent>();
  readonly products = input.required<CrmProduct[]>();
  /** Emitted once the pupil has seen the result and closes it. */
  readonly done = output<CrmMoneyResult>();
  readonly closed = output<void>();

  protected readonly methods = CRM_PAY_METHODS;
  protected readonly val = val;
  protected readonly active = computed(() => this.products().filter((p) => p.is_active));
  protected readonly productId = signal<number | null>(null);
  protected readonly product = computed<CrmProduct | null>(() => {
    const list = this.active();
    return list.find((p) => p.id === this.productId()) ?? list[0] ?? null;
  });
  protected readonly price = signal('');
  protected readonly priceN = computed(() => parseSom(this.price()));
  protected readonly payNow = signal(false);
  protected readonly method = signal<CrmPayMethod>('cash');
  protected readonly note = signal('');
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly result = signal<CrmMoneyResult | null>(null);
  private readonly requestId = newRequestId();

  /** How many copies this product is sold as here: the order's count for a book, else 1. */
  protected timesFor(p: CrmProduct): number {
    const n = this.copies();
    return p.channel === 'books' && Number.isInteger(n) && n > 1 ? n : 1;
  }

  protected listOf(p: CrmProduct): number {
    return p.price_uzs * this.timesFor(p);
  }

  protected readonly shortfall = computed(() => {
    const cur = this.product();
    const p = this.priceN() ?? (cur ? this.listOf(cur) : 0);
    return Math.max(0, p - this.student().balance_uzs);
  });
  protected readonly canSubmit = computed(() => {
    const p = this.product();
    if (!p || this.priceN() === null) return false;
    if (p.grants_plan && !this.student().user_id) return false;
    return this.shortfall() === 0 || this.payNow();
  });

  ngOnInit(): void {
    const start = this.active().find((p) => p.id === this.suggestProductId()) ?? this.active()[0];
    if (start) this.pick(String(start.id));
    if (this.presetNote()) this.note.set(this.presetNote());
  }

  protected pick(id: string): void {
    const p = this.active().find((x) => x.id === Number(id));
    if (!p) return;
    this.productId.set(p.id);
    this.price.set(fmtNum(this.listOf(p)));
    this.error.set(null);
  }

  protected tidy(): void {
    const n = this.priceN();
    if (n !== null) this.price.set(fmtNum(n));
  }

  protected save(): void {
    const p = this.product();
    const price = this.priceN();
    if (!p || price === null) {
      this.error.set(this.x.t('amount_invalid'));
      return;
    }
    this.busy.set(true);
    this.error.set(null);
    const body = {
        request_id: this.orderRequestId() ?? this.requestId,
        product_id: p.id,
        price_uzs: price === this.listOf(p) ? null : price,
        pay_method: this.shortfall() > 0 && this.payNow() ? this.method() : null,
        note: this.note().trim() || null,
    };
    const request = this.orderId() !== null
      ? this.api.post<CrmMoneyResult>('/orders/inbox/' + this.orderId() + '/sell', { student_id: this.student().id, purchase: body })
      : this.crm.purchase(this.student().id, body);
    request
      .subscribe({
        next: (r) => {
          this.busy.set(false);
          this.result.set(r);
        },
        error: (err) => {
          this.busy.set(false);
          this.error.set(crmError(err, this.x.t('err_generic')));
        },
      });
  }

  protected finish(): void {
    const r = this.result();
    if (r) this.done.emit(r);
    else this.closed.emit();
  }

  protected copy(text: string): void {
    void navigator.clipboard?.writeText(text);
  }
}

@Component({
  selector: 'crm-trial-modal',
  imports: [CrmModal],
  template: `
    <crm-modal [title]="x.t('trial_title') + ' — ' + student().full_name" (closed)="closed.emit()">
      <form (submit)="$event.preventDefault(); save()" novalidate>
        <label class="f">
          {{ x.t('f_subject') }} *
          <input [value]="subject()" (input)="subject.set(val($event))" maxlength="60" placeholder="SAT Math, SAT English…" />
        </label>
        <label class="f">
          {{ x.t('f_when') }} *
          <input type="datetime-local" [value]="when()" (input)="when.set(val($event))" [min]="min" />
        </label>
        <label class="f">
          {{ x.t('f_teacher') }}
          <input [value]="teacher()" (input)="teacher.set(val($event))" maxlength="120" />
        </label>
        <label class="f">
          {{ x.t('f_note') }}
          <textarea rows="2" maxlength="2000" [value]="note()" (input)="note.set(val($event))"></textarea>
        </label>
        <p class="muted xs">{{ x.t('trial_free') }}</p>
        @if (error()) {
          <p class="err" role="alert">{{ error() }}</p>
        }
        <div class="row">
          <button type="button" class="btn ghost" (click)="closed.emit()">{{ x.t('cancel') }}</button>
          <button type="submit" class="btn" [disabled]="busy()">{{ x.t('trial_btn') }}</button>
        </div>
      </form>
    </crm-modal>
  `,
})
export class CrmTrialModal {
  protected readonly x = inject(CrmText);
  private readonly crm = inject(CrmService);
  readonly student = input.required<CrmStudent>();
  readonly done = output<CrmTrial>();
  readonly closed = output<void>();

  protected readonly val = val;
  protected readonly min = nowTashkentLocal();
  protected readonly subject = signal('');
  protected readonly when = signal('');
  protected readonly teacher = signal('');
  protected readonly note = signal('');
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);

  protected save(): void {
    if (!this.subject().trim()) {
      this.error.set(this.x.t('subject_required'));
      return;
    }
    const at = fromTashkentLocal(this.when());
    if (!at) {
      this.error.set(this.x.t('when_required'));
      return;
    }
    this.busy.set(true);
    this.error.set(null);
    this.crm
      .createTrial(this.student().id, {
        subject: this.subject().trim(),
        scheduled_at: at,
        teacher_name: this.teacher().trim() || null,
        note: this.note().trim() || null,
      })
      .subscribe({
        next: (t) => {
          this.busy.set(false);
          this.done.emit(t);
        },
        error: (err) => {
          this.busy.set(false);
          this.error.set(crmError(err, this.x.t('err_generic')));
        },
      });
  }
}

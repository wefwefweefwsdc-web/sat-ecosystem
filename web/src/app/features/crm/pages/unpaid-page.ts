/**
 * "To'lamaganlar" — pupils who opened a checkout (pressed "Get Standard / Pro" and went to Payme)
 * and have not paid since: how far they got on Payme, and what they answered when the site asked
 * them why. Counted per pupil, so four presses of the button are one pupil with four tries.
 */
import { Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import {
  UNPAID_REASON_STAFF,
  UNPAID_STAGES,
  UNPAID_STAGE_STAFF,
  type CrmUnpaidReport,
  type CrmUnpaidRow,
  type UnpaidAnswer,
  type UnpaidStage,
} from '@core/payments/unpaid.types';
import { ApiClient } from '@core/api/api-client';
import { addDaysDate, todayTashkentDate } from '@lib/tashkent-time';
import { CrmRoles, CrmText, crmError, fmtPhone, fmtTs } from '../crm-common';
import { CrmStat } from '../crm-ui';

type Period = 'week' | 'month' | 'custom';
type ReasonKey = UnpaidAnswer | 'none';
type Filter = { kind: 'reason'; key: ReasonKey } | { kind: 'stage'; key: UnpaidStage } | null;

/** Answers first, then the two "no answer" buckets, so what pupils said reads at the top. */
const REASONS: readonly ReasonKey[] = [
  'too_expensive', 'no_card', 'payment_failed', 'pay_cash', 'just_looking', 'other', 'skipped', 'none',
];

const L = {
  uz: {
    week: '7 kun',
    month: '30 kun',
    custom: 'Boshqa davr',
    from: 'Dan',
    to: 'Gacha',
    show: "Ko'rsatish",
    intro:
      "Bu yerda «Standard / Pro olish»ni bosib, Payme'ga o'tgan, lekin to'lamagan o'quvchilar. Bunday har bir bosish Payme'da buyurtma bo'lib ko'rinadi, pul esa faqat to'langanlaridan tushadi. Sayt o'quvchidan bir marta «Nega to'lamadingiz?» deb so'raydi (30 daqiqadan keyin, haftasiga ko'pi bilan bir marta); javoblar shu yerda va Telegram guruhida.",
    started: 'Checkout ochdi',
    started_sub: '%1 ta urinish',
    paid: "To'ladi",
    paid_sub: '%1% konversiya',
    didnt: "To'lamadi",
    didnt_sub: '%1% ochganlardan',
    answered: 'Sabab aytdi',
    answered_sub: '%1 ta hali so‘ralmagan',
    reasons: 'Sabablar',
    stages: 'Payme’da qayergacha bordi',
    pupils: "O'quvchilar",
    filtered: 'Filtr: %1',
    clear: 'Filtrni olib tashlash',
    none_rows: "Bu davrda to'lamagan o'quvchi yo'q.",
    none_match: "Bu filtrga mos o'quvchi yo'q.",
    c_pupil: "O'quvchi",
    c_phone: 'Telefon',
    c_manager: 'Menejer',
    c_checkout: 'Oxirgi checkout',
    c_stage: 'Bosqich',
    c_tries: 'Urinish',
    c_reason: 'Sabab',
    c_now: 'Hozir',
    no_manager: 'Biriktirilmagan',
    no_access: 'Free',
    via: 'orqali',
    promo: 'promo',
    off: 'chegirma',
    load_err: "Ma'lumotni yuklab bo'lmadi.",
    retry: 'Qayta urinish',
    loading: 'Yuklanmoqda…',
    range_err: "Ikkala sanani ham tanlang.",
    scope: "Siz o'zingizning va hali biriktirilmagan o'quvchilarni ko'rasiz.",
  },
  ru: {
    week: '7 дней',
    month: '30 дней',
    custom: 'Другой период',
    from: 'С',
    to: 'По',
    show: 'Показать',
    intro:
      'Здесь ученики, которые нажали «Купить Standard / Pro», перешли в Payme, но не оплатили. Каждое такое нажатие видно в Payme как заказ, а деньги приходят только с оплаченных. Сайт один раз спрашивает ученика «Почему не оплатили?» (через 30 минут, не чаще раза в неделю); ответы — здесь и в Telegram-группе.',
    started: 'Открыли оплату',
    started_sub: 'попыток: %1',
    paid: 'Оплатили',
    paid_sub: 'конверсия %1%',
    didnt: 'Не оплатили',
    didnt_sub: '%1% от открывших',
    answered: 'Назвали причину',
    answered_sub: 'ещё не спрошены: %1',
    reasons: 'Причины',
    stages: 'Докуда дошли в Payme',
    pupils: 'Ученики',
    filtered: 'Фильтр: %1',
    clear: 'Сбросить фильтр',
    none_rows: 'За этот период неоплативших учеников нет.',
    none_match: 'Под этот фильтр никто не подходит.',
    c_pupil: 'Ученик',
    c_phone: 'Телефон',
    c_manager: 'Менеджер',
    c_checkout: 'Последняя оплата',
    c_stage: 'Этап',
    c_tries: 'Попыток',
    c_reason: 'Причина',
    c_now: 'Сейчас',
    no_manager: 'Не закреплён',
    no_access: 'Free',
    via: 'через',
    promo: 'промо',
    off: 'скидка',
    load_err: 'Не удалось загрузить данные.',
    retry: 'Повторить',
    loading: 'Загрузка…',
    range_err: 'Выберите обе даты.',
    scope: 'Вы видите своих учеников и тех, кто ещё не закреплён.',
  },
} as const;
type Word = keyof (typeof L)['uz'];

/** Where a plan they hold today came from, in staff words. */
const SOURCE: Record<string, { uz: string; ru: string }> = {
  payme: { uz: 'Payme', ru: 'Payme' },
  crm: { uz: 'kassa', ru: 'касса' },
  trial: { uz: 'sinov', ru: 'пробный' },
  staff: { uz: 'xodim', ru: 'сотрудник' },
  revenuecat: { uz: 'ilova', ru: 'приложение' },
  promo: { uz: 'promo', ru: 'промо' },
};

@Component({
  selector: 'app-crm-unpaid',
  imports: [RouterLink, CrmStat],
  template: `
    <div class="filters">
      <div class="up-seg" role="group" [attr.aria-label]="w('custom')">
        @for (p of periods; track p) {
          <button type="button" [class.on]="period() === p" [attr.aria-pressed]="period() === p" (click)="setPeriod(p)">
            {{ w(p) }}
          </button>
        }
      </div>
      @if (period() === 'custom') {
        <label>
          {{ w('from') }}
          <input type="date" [value]="from()" [max]="to() || today" (change)="from.set($any($event.target).value)" />
        </label>
        <label>
          {{ w('to') }}
          <input type="date" [value]="to()" [min]="from()" [max]="today" (change)="to.set($any($event.target).value)" />
        </label>
        <button type="button" class="btn" (click)="load()">{{ w('show') }}</button>
      }
    </div>

    <p class="note block">{{ w('intro') }}</p>
    @if (!roles.seesAll()) {
      <p class="note block">{{ w('scope') }}</p>
    }

    @if (error(); as e) {
      <div class="card">
        <p class="err">{{ e }}</p>
        <button type="button" class="btn ghost" (click)="load()">{{ w('retry') }}</button>
      </div>
    } @else if (!report()) {
      <p class="muted">{{ w('loading') }}</p>
    } @else {
      @let r = report()!;
      <div class="stats">
        <crm-stat [label]="w('started')" [value]="r.started" [sub]="w('started_sub', r.checkouts)" />
        <crm-stat [label]="w('paid')" [value]="r.paid" [sub]="w('paid_sub', pct(r.paid, r.started))" />
        <crm-stat [label]="w('didnt')" [value]="r.didnt_pay" [sub]="w('didnt_sub', pct(r.didnt_pay, r.started))" />
        <crm-stat [label]="w('answered')" [value]="answered()" [sub]="w('answered_sub', r.by_reason.none)" />
      </div>

      <div class="two">
        <div class="card">
          <h3>{{ w('reasons') }}</h3>
          <ul class="up-list">
            @for (k of reasonKeys; track k) {
              <li>
                <button
                  type="button"
                  class="up-item"
                  [class.on]="isFilter('reason', k)"
                  [class.quiet]="k === 'none' || k === 'skipped'"
                  [disabled]="!r.by_reason[k]"
                  (click)="toggle('reason', k)"
                >
                  <span class="up-name">{{ reasonLabel(k) }}</span>
                  <span class="up-n num">{{ r.by_reason[k] }}</span>
                  <span class="up-track" aria-hidden="true">
                    <span class="up-fill" [style.width.%]="share(r.by_reason[k], r.didnt_pay)"></span>
                  </span>
                </button>
              </li>
            }
          </ul>
        </div>
        <div class="card">
          <h3>{{ w('stages') }}</h3>
          <ul class="up-list">
            @for (s of stageKeys; track s) {
              <li>
                <button
                  type="button"
                  class="up-item"
                  [class.on]="isFilter('stage', s)"
                  [disabled]="!r.by_stage[s]"
                  (click)="toggle('stage', s)"
                >
                  <span class="up-name">{{ stageLabel(s) }}</span>
                  <span class="up-n num">{{ r.by_stage[s] }}</span>
                  <span class="up-track" aria-hidden="true">
                    <span class="up-fill" [style.width.%]="share(r.by_stage[s], r.didnt_pay)"></span>
                  </span>
                </button>
              </li>
            }
          </ul>
        </div>
      </div>

      <div class="card">
        <div class="up-head">
          <h3>{{ w('pupils') }} · {{ shown().length }}</h3>
          @if (filterLabel(); as f) {
            <button type="button" class="tag ac up-clear" [attr.aria-label]="w('clear')" (click)="filter.set(null)">
              {{ w('filtered', f) }} ×
            </button>
          }
        </div>
        @if (!r.rows.length) {
          <p class="empty">{{ w('none_rows') }}</p>
        } @else if (!shown().length) {
          <p class="empty">{{ w('none_match') }}</p>
        } @else {
          <div class="tw">
            <table>
              <thead>
                <tr>
                  <th>{{ w('c_pupil') }}</th>
                  <th>{{ w('c_phone') }}</th>
                  <th>{{ w('c_manager') }}</th>
                  <th>{{ w('c_checkout') }}</th>
                  <th>{{ w('c_stage') }}</th>
                  <th class="r">{{ w('c_tries') }}</th>
                  <th>{{ w('c_reason') }}</th>
                  <th>{{ w('c_now') }}</th>
                </tr>
              </thead>
              <tbody>
                @for (row of shown(); track row.user_id) {
                  <tr>
                    <td>
                      @if (row.crm_student_id) {
                        <a class="link" [routerLink]="['/kassa/students', row.crm_student_id]">{{ row.full_name }}</a>
                      } @else {
                        <span>{{ row.full_name }}</span>
                      }
                      <br /><a class="muted up-mail" [href]="'mailto:' + row.email">{{ row.email }}</a>
                    </td>
                    <td class="nw">
                      @if (row.phone) {
                        <a class="link" [href]="'tel:+' + digits(row.phone)">{{ phone(row.phone) }}</a>
                      } @else {
                        <span class="muted">—</span>
                      }
                    </td>
                    <td>
                      @if (row.manager_name) {
                        {{ row.manager_name }}
                      } @else {
                        <span class="muted">{{ w('no_manager') }}</span>
                      }
                    </td>
                    <td class="nw">
                      {{ x.plan(row.plan) }} · {{ x.som(row.amount_som) }}
                      @if (row.promo_code) {
                        <br /><small class="muted">{{ w('promo') }} {{ row.promo_code }}</small>
                      }
                      @if (row.discount_som > 0) {
                        <small class="muted"> · {{ w('off') }} {{ x.som(row.discount_som) }}</small>
                      }
                      <br /><small class="muted">{{ ts(row.last_try_at) }}</small>
                    </td>
                    <td>
                      <span class="tag" [class.bad]="row.stage === 'failed'" [class.ac]="row.stage === 'card_step'">
                        {{ stageLabel(row.stage) }}
                      </span>
                    </td>
                    <td class="r num">{{ row.tries }}</td>
                    <td class="up-reason">
                      @if (row.reason) {
                        <b [class.muted]="row.reason === 'skipped'">{{ reasonLabel(row.reason) }}</b>
                        @if (row.note) {
                          <br /><span class="up-note">«{{ row.note }}»</span>
                        }
                        @if (row.answered_at) {
                          <br /><small class="muted">{{ ts(row.answered_at) }}</small>
                        }
                      } @else {
                        <span class="muted">{{ reasonLabel('none') }}</span>
                      }
                    </td>
                    <td class="nw">
                      @if (row.current_plan) {
                        <span class="tag ok">{{ x.plan(row.current_plan) }}</span>
                        <br /><small class="muted">
                          {{ source(row.current_plan_source) }}
                          {{ row.current_plan_until ? '· ' + day(row.current_plan_until) : '' }}
                        </small>
                      } @else {
                        <span class="muted">{{ w('no_access') }}</span>
                      }
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        }
      </div>
    }
  `,
  styles: `
    .up-seg {
      display: inline-flex;
      padding: 2px;
      gap: 2px;
      border-radius: 10px;
      background: var(--fill);
    }
    .up-seg button {
      min-height: 34px;
      padding: 0 14px;
      border-radius: 8px;
      font-size: 14px;
      font-weight: 500;
      color: var(--tx2);
      white-space: nowrap;
    }
    .up-seg button.on {
      background: var(--card);
      color: var(--tx);
      font-weight: 600;
      box-shadow: 0 1px 3px rgba(0, 0, 0, 0.12);
    }
    .up-seg button:focus-visible,
    .up-item:focus-visible,
    .up-clear:focus-visible {
      outline: 2px solid var(--ac);
      outline-offset: 2px;
    }
    .up-list {
      list-style: none;
      margin: 0;
      padding: 0;
      display: grid;
      gap: 2px;
    }
    .up-item {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      gap: 4px 12px;
      width: 100%;
      padding: 8px 10px;
      border-radius: 10px;
      text-align: left;
      font-size: 14px;
      color: var(--tx);
      transition: background-color 0.15s;
    }
    .up-item:hover:not(:disabled) {
      background: var(--row);
    }
    .up-item:disabled {
      color: var(--mu);
      cursor: default;
    }
    .up-item.on {
      background: var(--ac-soft);
    }
    .up-item.quiet .up-name {
      color: var(--mu);
    }
    .up-n {
      font-weight: 600;
      font-variant-numeric: tabular-nums;
    }
    .up-track {
      grid-column: 1 / -1;
      height: 6px;
      border-radius: 999px;
      background: var(--fill);
      overflow: hidden;
    }
    .up-fill {
      display: block;
      height: 100%;
      min-width: 0;
      border-radius: 999px;
      background: var(--ink2);
    }
    .up-item.quiet .up-fill {
      background: var(--chev);
    }
    .up-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-wrap: wrap;
    }
    .up-clear {
      cursor: pointer;
    }
    .up-mail {
      font-size: 12px;
      word-break: break-all;
    }
    .up-reason {
      min-width: 160px;
    }
    .up-note {
      font-size: 13px;
      color: var(--tx2);
      white-space: pre-line;
    }
  `,
})
export class CrmUnpaidPage {
  private readonly api = inject(ApiClient);
  protected readonly x = inject(CrmText);
  protected readonly roles = inject(CrmRoles);

  protected readonly periods: readonly Period[] = ['week', 'month', 'custom'];
  protected readonly reasonKeys = REASONS;
  protected readonly stageKeys = UNPAID_STAGES;
  protected readonly today = todayTashkentDate();

  protected readonly period = signal<Period>('week');
  protected readonly from = signal(addDaysDate(this.today, -6));
  protected readonly to = signal(this.today);
  protected readonly report = signal<CrmUnpaidReport | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly filter = signal<Filter>(null);
  private seq = 0;

  protected readonly answered = computed(() => {
    const r = this.report();
    return r ? r.didnt_pay - r.by_reason.none - r.by_reason.skipped : 0;
  });

  protected readonly shown = computed<CrmUnpaidRow[]>(() => {
    const rows = this.report()?.rows ?? [];
    const f = this.filter();
    if (!f) return rows;
    return f.kind === 'stage'
      ? rows.filter((r) => r.stage === f.key)
      : rows.filter((r) => (r.reason ?? 'none') === f.key);
  });

  protected readonly filterLabel = computed(() => {
    const f = this.filter();
    if (!f) return null;
    return f.kind === 'stage' ? this.stageLabel(f.key) : this.reasonLabel(f.key);
  });

  constructor() {
    this.load();
  }

  protected w(key: Word, ...args: (string | number)[]): string {
    let s: string = L[this.x.lang()][key];
    args.forEach((a, i) => (s = s.split('%' + (i + 1)).join(String(a))));
    return s;
  }

  protected setPeriod(p: Period): void {
    this.period.set(p);
    if (p === 'custom') return;
    this.to.set(this.today);
    this.from.set(addDaysDate(this.today, p === 'week' ? -6 : -29));
    this.load();
  }

  load(): void {
    const from = this.from();
    const to = this.to();
    if (!from || !to) {
      this.error.set(this.w('range_err'));
      return;
    }
    const mine = ++this.seq;
    this.error.set(null);
    this.report.set(null);
    this.filter.set(null);
    this.api.get<CrmUnpaidReport>('/crm/unpaid', { from, to }).subscribe({
      next: (r) => {
        if (mine === this.seq) this.report.set(r);
      },
      error: (err: unknown) => {
        if (mine === this.seq) this.error.set(crmError(err, this.w('load_err')));
      },
    });
  }

  protected toggle(kind: 'reason', key: ReasonKey): void;
  protected toggle(kind: 'stage', key: UnpaidStage): void;
  protected toggle(kind: 'reason' | 'stage', key: string): void {
    this.filter.set(this.isFilter(kind, key) ? null : ({ kind, key } as Filter));
  }

  protected isFilter(kind: 'reason' | 'stage', key: string): boolean {
    const f = this.filter();
    return !!f && f.kind === kind && f.key === key;
  }

  protected reasonLabel(k: ReasonKey): string {
    return UNPAID_REASON_STAFF[k][this.x.lang()];
  }

  protected stageLabel(s: UnpaidStage): string {
    return UNPAID_STAGE_STAFF[s][this.x.lang()];
  }

  protected source(s: string | null): string {
    if (!s) return '';
    const hit = SOURCE[s];
    return this.w('via') + ' ' + (hit ? hit[this.x.lang()] : s);
  }

  protected pct(n: number, of: number): number {
    return of > 0 ? Math.round((n / of) * 100) : 0;
  }

  protected share(n: number, of: number): number {
    return of > 0 ? Math.min(100, (n / of) * 100) : 0;
  }

  protected digits(p: string): string {
    return p.replace(/\D/g, '');
  }

  protected phone(p: string): string {
    return fmtPhone(this.digits(p));
  }

  protected ts(iso: string): string {
    return fmtTs(iso);
  }

  protected day(iso: string): string {
    return fmtTs(iso, false);
  }
}

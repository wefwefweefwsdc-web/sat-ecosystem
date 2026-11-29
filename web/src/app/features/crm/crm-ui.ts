/**
 * The CRM's small parts: a stat tile, a bar chart, a modal, the payments table and the
 * per-manager table. Their CSS is the shell's (crm-shell.ts), which is unencapsulated and scoped
 * under `.crm`, so these components carry none of their own.
 */
import {
  Component,
  ElementRef,
  afterNextRender,
  computed,
  inject,
  input,
  output,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import type { CrmLedgerRow, CrmManagerSum } from '@core/crm/crm.service';
import { CrmText, fmtDay, fmtPhone, fmtTs } from './crm-common';

@Component({
  selector: 'crm-stat',
  host: { class: 'stat' },
  template: `
    <div class="sl">{{ label() }}</div>
    <div class="sv">
      @if (money(); as m) {
        <span class="n">{{ m.n }}</span>&ngsp;<small>{{ m.unit }}</small>
      } @else {
        {{ value() }}
      }
    </div>
    @if (sub()) {
      <div class="ss">{{ sub() }}</div>
    }
  `,
})
export class CrmStat {
  private readonly x = inject(CrmText);
  readonly label = input.required<string>();
  readonly value = input.required<string | number>();
  readonly sub = input<string | null>(null);

  /** A sum is split so the digits stay on one line and the unit can sit smaller beside them. */
  protected readonly money = computed(() => {
    const value = String(this.value());
    const unit = this.x.t('som');
    return value.endsWith(' ' + unit) ? { n: value.slice(0, -unit.length - 1), unit } : null;
  });
}

export interface CrmBar {
  /** Under the column; may be empty where columns are too many to label each one. */
  label: string;
  value: number;
  /** The hover caption's name for the column; the label when absent. */
  tip?: string;
}

/** Columns from a zero baseline; hover or focus a column for its exact figure. */
@Component({
  selector: 'crm-bars',
  template: `
    @if (empty()) {
      <p class="empty">{{ x.t('ch_empty') }}</p>
    }
    <div class="bars" [class.is-empty]="empty()" role="img" [attr.aria-label]="summary()">
      @for (d of data(); track $index) {
        <div class="bcol">
          <div class="bar" [style.height.%]="pct(d.value)"></div>
          <span class="bl">{{ d.label }}</span>
          <span class="tip">{{ d.tip ?? d.label }}: {{ x.som(d.value) }}</span>
        </div>
      }
    </div>
  `,
})
export class CrmBars {
  protected readonly x = inject(CrmText);
  readonly data = input.required<CrmBar[]>();
  private readonly max = computed(() => Math.max(1, ...this.data().map((d) => d.value)));
  protected readonly empty = computed(() => this.data().every((d) => d.value === 0));
  protected readonly summary = computed(() =>
    this.data()
      .filter((d) => d.value > 0)
      .map((d) => (d.tip ?? d.label) + ': ' + this.x.som(d.value))
      .join('; '),
  );

  protected pct(v: number): number {
    if (v <= 0) return 0;
    return Math.max((v / this.max()) * 100, 3);
  }
}

/** Overlay + dialog. Esc, the ×, or a press on the backdrop closes it. */
@Component({
  selector: 'crm-modal',
  template: `
    <div class="ov" (mousedown)="onBackdrop($event)">
      <div class="modal" [class.wide]="wide()" role="dialog" aria-modal="true" [attr.aria-label]="title()">
        <div class="modal-head">
          <h3>{{ title() }}</h3>
          <button type="button" class="x" (click)="closed.emit()" [attr.aria-label]="x.t('close')">×</button>
        </div>
        <ng-content />
      </div>
    </div>
  `,
  host: { '(document:keydown.escape)': 'closed.emit()' },
})
export class CrmModal {
  protected readonly x = inject(CrmText);
  readonly title = input.required<string>();
  readonly wide = input(false);
  readonly closed = output<void>();
  private readonly el = inject<ElementRef<HTMLElement>>(ElementRef);

  constructor() {
    afterNextRender(() => {
      const first = this.el.nativeElement.querySelector<HTMLElement>(
        '.modal input:not([type=checkbox]):not([disabled]), .modal select, .modal textarea',
      );
      first?.focus();
    });
  }

  protected onBackdrop(e: MouseEvent): void {
    if (e.target === e.currentTarget) this.closed.emit();
  }
}

@Component({
  selector: 'crm-ledger-table',
  imports: [RouterLink],
  template: `
    @if (!rows().length) {
      <p class="empty">{{ x.t('no_payments') }}</p>
    } @else {
      <div class="tw">
        <table class="rows ledger" [class.no-student]="!showStudent()">
          <thead>
            <tr>
              <th>{{ x.t('col_date') }}</th>
              @if (showStudent()) {
                <th>{{ x.t('col_student') }}</th>
              }
              <th>{{ x.t('col_manager') }}</th>
              <th>{{ x.t('col_type') }}</th>
              <th>{{ x.t('col_method') }}</th>
              <th>{{ x.t('col_status') }}</th>
              <th class="r">{{ x.t('col_amount') }}</th>
              @if (canDelete()) {
                <th><span class="sr">{{ x.t('btn_delete') }}</span></th>
              }
            </tr>
          </thead>
          <tbody>
            @for (r of rows(); track r.id) {
              <tr>
                <td class="c-date">
                  {{ day(r.paid_on) }}
                  <div class="muted xs">{{ ts(r.created_at) }}</div>
                </td>
                @if (showStudent()) {
                  <td class="c-student">
                    <a class="cell-link" [routerLink]="['/kassa/students', r.student_id]">{{ r.student_name }}</a>
                    @if (r.student_phone) {
                      <div class="muted xs">{{ phone(r.student_phone) }}</div>
                    }
                  </td>
                }
                <td class="c-mgr">{{ r.manager_name ?? x.t('unassigned') }}</td>
                <td class="nw c-type">
                  {{ x.rowType(r) }}
                  @if (r.note) {
                    <div class="muted xs">{{ r.note }}</div>
                  }
                </td>
                <td class="c-method">{{ x.method(r.method) }}</td>
                <td class="c-status">
                  @if (r.kind === 'purchase') {
                    <span class="tag">{{ x.t('tag_sale') }}</span>
                  } @else if (r.is_income) {
                    <span class="tag ok">{{ x.t('tag_income') }}</span>
                  } @else {
                    <span class="tag gift">{{ x.t('tag_bonus') }}</span>
                  }
                  @if (r.legacy) {
                    <div class="muted xs">{{ x.t('tag_legacy') }}</div>
                  }
                </td>
                <td class="r num c-amount" [class.plus]="r.kind === 'topup'">
                  {{ r.kind === 'topup' ? '+' : '−' }}{{ x.som(r.amount_uzs) }}
                  @if (r.list_price_uzs !== null && r.list_price_uzs !== r.amount_uzs) {
                    <div class="muted xs strike">{{ x.som(r.list_price_uzs) }}</div>
                  }
                </td>
                @if (canDelete()) {
                  <td class="c-del">
                    <button type="button" class="btn sm ghost danger-text" (click)="remove.emit(r)">
                      {{ x.t('btn_delete') }}
                    </button>
                  </td>
                }
              </tr>
            }
          </tbody>
        </table>
      </div>
    }
  `,
})
export class CrmLedgerTable {
  protected readonly x = inject(CrmText);
  readonly rows = input.required<CrmLedgerRow[]>();
  readonly showStudent = input(true);
  readonly canDelete = input(false);
  readonly remove = output<CrmLedgerRow>();
  protected readonly day = fmtDay;
  protected readonly ts = (iso: string) => fmtTs(iso).split(', ')[1] ?? '';
  protected readonly phone = fmtPhone;
}

@Component({
  selector: 'crm-manager-table',
  template: `
    @if (!rows().length) {
      <p class="empty">{{ x.t('no_payments') }}</p>
    } @else {
      <div class="tw">
        <table class="rows mgrs" [class.ranked]="ranked()">
          <thead>
            <tr>
              @if (ranked()) {
                <th>#</th>
              }
              <th>{{ x.t('col_manager') }}</th>
              <th class="r">{{ x.t('col_payments') }}</th>
              <th class="r">{{ x.t('col_income') }}</th>
              <th class="r">{{ x.t('col_sales') }}</th>
            </tr>
          </thead>
          <tbody>
            @for (r of rows(); track r.manager_id; let i = $index) {
              <tr>
                @if (ranked()) {
                  <td class="muted c-rank">{{ i + 1 }}</td>
                }
                <td class="c-name">{{ r.manager_name ?? x.t('unassigned') }}</td>
                <td class="r num c-count" [attr.data-l]="x.t('col_payments')">{{ r.income_count }}</td>
                <td class="r num c-inc" [attr.data-l]="x.t('col_income')">{{ x.som(r.income_uzs) }}</td>
                <td class="r num c-sales" [attr.data-l]="x.t('col_sales')">{{ x.som(r.sales_uzs) }}</td>
              </tr>
            }
          </tbody>
        </table>
      </div>
    }
  `,
})
export class CrmManagerTable {
  protected readonly x = inject(CrmText);
  readonly rows = input.required<CrmManagerSum[]>();
  readonly ranked = input(false);
}

/** A day's income per Tashkent hour; every third hour is labelled. */
export function hourBars(byHour: number[]): CrmBar[] {
  return byHour.map((value, h) => ({
    label: h % 3 === 0 ? String(h) : '',
    tip: String(h).padStart(2, '0') + ':00',
    value,
  }));
}

/** One column per day; past sixteen of them only every other day is labelled. */
export function dayBars(byDay: { day: string; income_uzs: number }[]): CrmBar[] {
  const thin = byDay.length > 16;
  return byDay.map((d, i) => ({
    label: thin && i % 2 === 1 ? '' : String(Number(d.day.slice(8, 10))),
    tip: fmtDay(d.day),
    value: d.income_uzs,
  }));
}

/** `+12%` / `−8%`, or null when there is nothing to compare against. */
export function pctChange(now: number, before: number): string | null {
  if (before <= 0) return null;
  const p = Math.round(((now - before) / before) * 100);
  return (p > 0 ? '+' : p < 0 ? '−' : '') + Math.abs(p) + '%';
}

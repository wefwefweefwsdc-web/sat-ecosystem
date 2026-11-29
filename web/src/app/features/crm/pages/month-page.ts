/**
 * One calendar month's kassa against the month before. For the month in progress the comparison
 * is like for like: the first N days of last month against the first N days of this one.
 */
import { Component, computed, inject, signal } from '@angular/core';
import { type CrmReportBlock, CrmService } from '@core/crm/crm.service';
import { addDaysDate, addMonthsDate, daysBetweenDates, todayTashkentDate } from '@lib/tashkent-time';
import { CrmText } from '../crm-common';
import { CrmBars, CrmManagerTable, CrmStat, dayBars, pctChange } from '../crm-ui';

interface MonthOpt {
  /** `YYYY-MM-01`. */
  start: string;
  label: string;
}

@Component({
  selector: 'app-crm-month',
  imports: [CrmStat, CrmBars, CrmManagerTable],
  template: `
    <div class="filters">
      <label>
        {{ x.t('nav_month') }}
        <select (change)="pick($any($event.target).value)">
          @for (m of options(); track m.start) {
            <option [value]="m.start" [selected]="start() === m.start">{{ m.label }}</option>
          }
        </select>
      </label>
    </div>
    @if (error()) {
      <div class="card">
        <p class="err">{{ x.t('err_load') }}</p>
        <button type="button" class="btn ghost" (click)="load()">{{ x.t('retry') }}</button>
      </div>
    } @else if (!cur()) {
      <p class="muted">{{ x.t('loading') }}</p>
    } @else {
      @let c = cur()!;
      @if (scopeMine()) {
        <p class="note block">{{ x.t('scope_mine') }}</p>
      }
      <div class="stats">
        <crm-stat
          [label]="x.t('m_income', monthLabel())"
          [value]="x.som(c.income_uzs)"
          [sub]="x.t('count_n', c.income_count)"
        />
        <crm-stat [label]="x.t('m_prev')" [value]="prev() ? x.som(prev()!.income_uzs) : '—'" [sub]="compare()" />
        <crm-stat [label]="x.t('m_sales')" [value]="x.som(c.sales_uzs)" [sub]="x.t('st_sales_n', c.sales_count)" />
        @if (c.bonus_uzs > 0) {
          <crm-stat [label]="x.t('t_bonus')" [value]="x.som(c.bonus_uzs)" />
        }
      </div>
      <div class="card">
        <h3>{{ x.t('by_day') }}</h3>
        <crm-bars [data]="days()" />
      </div>
      <div class="two">
        <div class="card">
          <h3>{{ x.t('by_manager') }}</h3>
          <crm-manager-table [rows]="c.by_manager" [ranked]="true" />
        </div>
        <div>
          <div class="card">
            <h3>{{ x.t('by_method') }}</h3>
            <div class="tw">
              <table>
                <tbody>
                  @for (m of c.by_method; track m.method) {
                    <tr>
                      <td>{{ x.method(m.method) }}</td>
                      <td class="r num muted">{{ x.t('count_n', m.count) }}</td>
                      <td class="r num">{{ x.som(m.income_uzs) }}</td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
          </div>
          <div class="card">
            <h3>{{ x.t('by_product') }}</h3>
            @if (!c.by_product.length) {
              <p class="empty">{{ x.t('no_purchases') }}</p>
            } @else {
              <div class="tw">
                <table>
                  <tbody>
                    @for (p of c.by_product; track p.product_id ?? p.product_name) {
                      <tr>
                        <td class="nw">{{ p.product_name }}</td>
                        <td class="r num muted">{{ x.t('count_n', p.count) }}</td>
                        <td class="r num">{{ x.som(p.sales_uzs) }}</td>
                      </tr>
                    }
                  </tbody>
                </table>
              </div>
            }
          </div>
        </div>
      </div>
    }
  `,
})
export class CrmMonthPage {
  protected readonly x = inject(CrmText);
  private readonly crm = inject(CrmService);

  private readonly today = todayTashkentDate();
  private readonly thisMonth = this.today.slice(0, 8) + '01';
  protected readonly start = signal(this.thisMonth);
  protected readonly cur = signal<CrmReportBlock | null>(null);
  protected readonly prev = signal<CrmReportBlock | null>(null);
  protected readonly scopeMine = signal(false);
  protected readonly error = signal(false);
  private seq = 0;

  /** The last two years of months, newest first. */
  protected readonly options = computed<MonthOpt[]>(() =>
    Array.from({ length: 24 }, (_, i) => {
      const start = addMonthsDate(this.thisMonth, -i);
      return { start, label: this.x.monthName(Number(start.slice(5, 7)) - 1) + ' ' + start.slice(0, 4) };
    }),
  );
  protected readonly monthLabel = computed(() => this.x.monthName(Number(this.start().slice(5, 7)) - 1));
  protected readonly days = computed(() => dayBars(this.cur()?.by_day ?? []));
  protected readonly compare = computed(() => {
    const c = this.cur();
    const p = this.prev();
    if (!c || !p) return '';
    const pct = pctChange(c.income_uzs, p.income_uzs);
    return pct ? this.x.t('m_compare') + ': ' + pct : this.x.t('m_no_prev');
  });

  constructor() {
    this.load();
  }

  protected pick(start: string): void {
    this.start.set(start);
    this.load();
  }

  protected load(): void {
    const from = this.start();
    const lastDay = addDaysDate(addMonthsDate(from, 1), -1);
    const inProgress = from === this.thisMonth;
    const to = inProgress ? this.today : lastDay;
    const prevFrom = addMonthsDate(from, -1);
    const prevLast = addDaysDate(from, -1);
    let prevTo = prevLast;
    if (inProgress) {
      const n = daysBetweenDates(from, to) ?? 0;
      const sameDay = addDaysDate(prevFrom, n);
      prevTo = sameDay < prevLast ? sameDay : prevLast;
    }

    const seq = ++this.seq;
    this.error.set(false);
    this.cur.set(null);
    this.crm.report({ from, to }).subscribe({
      next: (r) => {
        if (seq !== this.seq) return;
        this.cur.set(r.current);
        this.scopeMine.set(r.scope === 'mine');
      },
      error: () => {
        if (seq === this.seq) this.error.set(true);
      },
    });
    this.crm.report({ from: prevFrom, to: prevTo }).subscribe({
      next: (r) => {
        if (seq === this.seq) this.prev.set(r.current);
      },
      error: () => {
        if (seq === this.seq) this.prev.set(null);
      },
    });
  }
}

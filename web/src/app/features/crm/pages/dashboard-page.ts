import { Component, computed, inject, signal } from '@angular/core';
import { type CrmDashboard, CrmService } from '@core/crm/crm.service';
import { CrmRoles, CrmText } from '../crm-common';
import { CrmBars, CrmLedgerTable, CrmManagerTable, CrmStat, dayBars, hourBars, pctChange } from '../crm-ui';

@Component({
  selector: 'app-crm-dashboard',
  imports: [CrmStat, CrmBars, CrmLedgerTable, CrmManagerTable],
  template: `
    @if (error()) {
      <div class="card">
        <p class="err">{{ x.t('err_load') }}</p>
        <button type="button" class="btn ghost" (click)="load()">{{ x.t('retry') }}</button>
      </div>
    } @else if (!d()) {
      <p class="muted">{{ x.t('loading') }}</p>
    } @else {
      @let v = d()!;
      @if (v.scope === 'mine') {
        <p class="note block">{{ x.t('scope_mine') }}</p>
      }
      <div class="stats">
        <crm-stat
          [label]="x.t('st_students_total')"
          [value]="v.students_total"
          [sub]="x.t('st_students_new', v.students_new_month)"
        />
        @if (roles.isSeller()) {
          <crm-stat [label]="x.t('st_mine')" [value]="v.students_mine" />
        }
        <crm-stat
          [label]="x.t('st_today_income')"
          [value]="x.som(v.today_block.income_uzs)"
          [sub]="x.t('count_n', v.today_block.income_count) + ' · ' + x.t('st_income_sub')"
        />
        <crm-stat [label]="x.t('st_month_income')" [value]="x.som(v.month.income_uzs)" [sub]="monthSub()" />
        <crm-stat
          [label]="x.t('st_today_sales')"
          [value]="x.som(v.today_block.sales_uzs)"
          [sub]="x.t('st_sales_n', v.today_block.sales_count)"
        />
        <crm-stat
          [label]="x.t('st_month_sales')"
          [value]="x.som(v.month.sales_uzs)"
          [sub]="x.t('st_sales_n', v.month.sales_count)"
        />
        <crm-stat [label]="x.t('st_balances')" [value]="x.som(v.balances_uzs)" />
        <crm-stat [label]="x.t('st_trials')" [value]="v.trials_planned" />
      </div>
      <div class="two">
        <div class="card">
          <h3>{{ x.t('ch_today_hours') }}</h3>
          <crm-bars [data]="hours()" />
        </div>
        <div class="card">
          <h3>{{ x.t('ch_month_days') }}</h3>
          <crm-bars [data]="days()" />
        </div>
      </div>
      <div class="two">
        <div class="card">
          <h3>{{ x.t('recent') }}</h3>
          <crm-ledger-table [rows]="v.recent" />
        </div>
        <div class="card">
          <h3>{{ x.t('rating') }}</h3>
          <crm-manager-table [rows]="v.month.by_manager" [ranked]="true" />
        </div>
      </div>
    }
  `,
})
export class CrmDashboardPage {
  protected readonly x = inject(CrmText);
  protected readonly roles = inject(CrmRoles);
  private readonly crm = inject(CrmService);

  protected readonly d = signal<CrmDashboard | null>(null);
  protected readonly error = signal(false);

  protected readonly hours = computed(() => hourBars(this.d()?.today_block.by_hour ?? []));
  protected readonly days = computed(() => dayBars(this.d()?.month.by_day ?? []));
  protected readonly monthSub = computed(() => {
    const v = this.d();
    if (!v) return '';
    const prev = v.previous_month.income_uzs;
    const pct = pctChange(v.month.income_uzs, prev);
    return this.x.t('st_prev_month', this.x.som(prev)) + (pct ? ' (' + pct + ')' : '');
  });

  constructor() {
    this.load();
  }

  protected load(): void {
    this.error.set(false);
    this.crm.dashboard().subscribe({
      next: (v) => this.d.set(v),
      error: () => this.error.set(true),
    });
  }
}

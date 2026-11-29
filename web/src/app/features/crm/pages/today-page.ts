/** Today's kassa: what came in, how, through whom, and every payment of the day. */
import { Component, computed, inject, signal } from '@angular/core';
import { type CrmLedgerRow, type CrmReport, CrmService } from '@core/crm/crm.service';
import { CrmRoles, CrmText } from '../crm-common';
import { CrmBars, CrmLedgerTable, CrmManagerTable, CrmStat, hourBars } from '../crm-ui';

@Component({
  selector: 'app-crm-today',
  imports: [CrmStat, CrmBars, CrmLedgerTable, CrmManagerTable],
  template: `
    @if (error()) {
      <div class="card">
        <p class="err">{{ x.t('err_load') }}</p>
        <button type="button" class="btn ghost" (click)="load()">{{ x.t('retry') }}</button>
      </div>
    } @else if (!r()) {
      <p class="muted">{{ x.t('loading') }}</p>
    } @else {
      @let c = r()!.current;
      <div class="bar2">
        <span class="muted">{{ day() }}</span>
        <button type="button" class="btn sm ghost" (click)="load()">{{ x.t('refresh') }}</button>
      </div>
      @if (r()!.scope === 'mine') {
        <p class="note block">{{ x.t('scope_mine') }}</p>
      }
      <div class="stats">
        <crm-stat [label]="x.t('t_income')" [value]="x.som(c.income_uzs)" [sub]="x.t('st_income_sub')" />
        <crm-stat [label]="x.t('t_count')" [value]="c.income_count" />
        <crm-stat [label]="x.t('t_cash')" [value]="x.som(cash())" />
        <crm-stat [label]="x.t('t_electronic')" [value]="x.som(c.income_uzs - cash())" />
        <crm-stat [label]="x.t('t_sales')" [value]="x.som(c.sales_uzs)" [sub]="x.t('st_sales_n', c.sales_count)" />
        @if (c.bonus_uzs > 0) {
          <crm-stat [label]="x.t('t_bonus')" [value]="x.som(c.bonus_uzs)" />
        }
      </div>
      <div class="card">
        <h3>{{ x.t('ch_today_hours') }}</h3>
        <crm-bars [data]="hours()" />
      </div>
      <div class="two">
        <div class="card">
          <h3>{{ x.t('by_manager') }}</h3>
          <crm-manager-table [rows]="c.by_manager" />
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
      <div class="card">
        <h3>{{ x.t('today_payments') }}</h3>
        <crm-ledger-table [rows]="rows()" />
        @if (more()) {
          <p class="muted xs">{{ x.t('total', more()) }}</p>
        }
      </div>
    }
  `,
})
export class CrmTodayPage {
  protected readonly x = inject(CrmText);
  protected readonly roles = inject(CrmRoles);
  private readonly crm = inject(CrmService);

  protected readonly r = signal<CrmReport | null>(null);
  protected readonly rows = signal<CrmLedgerRow[]>([]);
  /** The day's row count when it is more than one page shows. */
  protected readonly more = signal(0);
  protected readonly error = signal(false);

  protected readonly cash = computed(() => this.r()?.current.by_method.find((m) => m.method === 'cash')?.income_uzs ?? 0);
  protected readonly hours = computed(() => hourBars(this.r()?.current.by_hour ?? []));
  protected readonly day = computed(() => {
    const d = this.r()?.today;
    return d ? d.slice(8, 10) + '.' + d.slice(5, 7) + '.' + d.slice(0, 4) : '';
  });

  constructor() {
    this.load();
  }

  protected load(): void {
    this.error.set(false);
    this.crm.report({}).subscribe({
      next: (rep) => {
        this.r.set(rep);
        this.crm.ledger({ from: rep.today, to: rep.today, page_size: 200 }).subscribe({
          next: (p) => {
            this.rows.set(p.items);
            this.more.set(p.total > p.items.length ? p.total : 0);
          },
          error: () => this.rows.set([]),
        });
      },
      error: () => this.error.set(true),
    });
  }
}

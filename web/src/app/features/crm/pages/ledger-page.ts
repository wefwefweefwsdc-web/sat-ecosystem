/**
 * Every top-up and purchase, newest first, filterable and exportable. A manager sees only their
 * own rows (the server scopes it); `?manager=<id>` arrives from the managers page.
 */
import { Component, DestroyRef, type OnInit, inject, input, signal } from '@angular/core';
import {
  CRM_PAY_METHODS,
  type CrmLedgerKind,
  type CrmLedgerQuery,
  type CrmLedgerRow,
  type CrmLegacyPreview,
  type CrmManager,
  type CrmMethod,
  type CrmPage,
  CrmService,
} from '@core/crm/crm.service';
import { CrmRoles, CrmText, CrmToast, crmError } from '../crm-common';
import { CrmLedgerTable } from '../crm-ui';

const PAGE_SIZE = 50;
const METHODS: readonly CrmMethod[] = [...CRM_PAY_METHODS, 'balance'];

@Component({
  selector: 'app-crm-ledger',
  imports: [CrmLedgerTable],
  template: `
    <div class="card">
      <div class="filters">
        <label>
          {{ x.t('f_from') }}
          <input type="date" [value]="from()" [attr.max]="to() || null" (change)="set(from, $any($event.target).value)" />
        </label>
        <label>
          {{ x.t('f_to') }}
          <input type="date" [value]="to()" [attr.min]="from() || null" (change)="set(to, $any($event.target).value)" />
        </label>
        @if (roles.seesAll()) {
          <label>
            {{ x.t('col_manager') }}
            <select (change)="set(managerId, $any($event.target).value)">
              <option value="">{{ x.t('all_managers') }}</option>
              @for (m of managers(); track m.id) {
                <option [value]="'' + m.id" [selected]="managerId() === '' + m.id">{{ m.full_name || m.email }}</option>
              }
            </select>
          </label>
        }
        <label>
          {{ x.t('f_kind') }}
          <select (change)="set(kind, $any($event.target).value)">
            <option value="">{{ x.t('all') }}</option>
            <option value="topup" [selected]="kind() === 'topup'">{{ x.t('kind_topup') }}</option>
            <option value="purchase" [selected]="kind() === 'purchase'">{{ x.t('kind_purchase_f') }}</option>
          </select>
        </label>
        <label>
          {{ x.t('col_method') }}
          <select (change)="set(method, $any($event.target).value)">
            <option value="">{{ x.t('all') }}</option>
            @for (m of methods; track m) {
              <option [value]="m" [selected]="method() === m">{{ x.method(m) }}</option>
            }
          </select>
        </label>
        <input
          type="search"
          class="search"
          [value]="q()"
          (input)="onSearch($any($event.target).value)"
          [placeholder]="x.t('ledger_search_ph')"
          [attr.aria-label]="x.t('ledger_search_ph')"
        />
        <button type="button" class="btn sm ghost" [disabled]="exporting()" (click)="exportCsv()">{{ x.t('export') }}</button>
      </div>
      @if (error()) {
        <p class="err">{{ x.t('err_load') }}</p>
        <button type="button" class="btn ghost" (click)="load()">{{ x.t('retry') }}</button>
      } @else if (!data()) {
        <p class="muted">{{ x.t('loading') }}</p>
      } @else if (!data()!.items.length) {
        <p class="empty">{{ x.t('ledger_empty') }}</p>
      } @else {
        @let p = data()!;
        <crm-ledger-table [rows]="p.items" [canDelete]="roles.isAdmin()" (remove)="removeRow($event)" />
        <div class="pager">
          <span class="muted">{{ x.t('total', p.total) }}</span>
          @if (p.total_pages > 1) {
            <button type="button" class="btn sm ghost" [disabled]="page() <= 1" (click)="go(page() - 1)">
              {{ x.t('prev') }}
            </button>
            <span class="muted">{{ x.t('page_of', p.page, p.total_pages) }}</span>
            <button type="button" class="btn sm ghost" [disabled]="page() >= p.total_pages" (click)="go(page() + 1)">
              {{ x.t('next') }}
            </button>
          }
        </div>
      }
    </div>

    @if (roles.isAdmin() && legacy(); as l) {
      <div class="card">
        <h3>{{ x.t('legacy_h') }}</h3>
        <p class="muted">{{ x.t('legacy_desc') }}</p>
        <p><b>{{ x.t('legacy_pending', l.pending_rows, x.som(l.pending_uzs)) }}</b></p>
        @if (l.usd_rows) {
          <p class="muted xs">{{ x.t('legacy_usd', l.usd_rows) }}</p>
        }
        @if (l.already_imported) {
          <p class="muted xs">{{ x.t('legacy_done', l.already_imported) }}</p>
        }
        <div class="row start">
          @if (l.pending_rows) {
            <button type="button" class="btn alt" [disabled]="importing()" (click)="importLegacy()">
              {{ x.t('legacy_btn') }}
            </button>
          } @else {
            <span class="muted xs">{{ x.t('legacy_nothing') }}</span>
          }
        </div>
      </div>
    }
  `,
})
export class CrmLedgerPage implements OnInit {
  protected readonly x = inject(CrmText);
  protected readonly roles = inject(CrmRoles);
  private readonly crm = inject(CrmService);
  private readonly toast = inject(CrmToast);

  /** `?manager=<id>` — the managers page's "see their payments". */
  readonly manager = input<string>();

  protected readonly methods = METHODS;
  protected readonly from = signal('');
  protected readonly to = signal('');
  protected readonly managerId = signal('');
  protected readonly kind = signal<CrmLedgerKind | ''>('');
  protected readonly method = signal<CrmMethod | ''>('');
  protected readonly q = signal('');
  protected readonly page = signal(1);
  protected readonly data = signal<CrmPage<CrmLedgerRow> | null>(null);
  protected readonly error = signal(false);
  protected readonly managers = signal<CrmManager[]>([]);
  protected readonly exporting = signal(false);
  protected readonly legacy = signal<CrmLegacyPreview | null>(null);
  protected readonly importing = signal(false);

  private timer: ReturnType<typeof setTimeout> | undefined;
  private seq = 0;

  constructor() {
    inject(DestroyRef).onDestroy(() => clearTimeout(this.timer));
  }

  ngOnInit(): void {
    const m = this.manager();
    if (m && /^\d+$/.test(m) && this.roles.seesAll()) this.managerId.set(m);
    if (this.roles.seesAll()) {
      this.crm.managers().subscribe({ next: (ms) => this.managers.set(ms), error: () => undefined });
    }
    if (this.roles.isAdmin()) this.loadLegacy();
    this.load();
  }

  protected set(field: { set(v: string): void }, value: string): void {
    field.set(value);
    this.page.set(1);
    this.load();
  }

  protected onSearch(v: string): void {
    this.q.set(v);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.page.set(1);
      this.load();
    }, 300);
  }

  protected go(page: number): void {
    this.page.set(page);
    this.load();
  }

  private query(): CrmLedgerQuery {
    const q: CrmLedgerQuery = {};
    if (this.from()) q.from = this.from();
    if (this.to()) q.to = this.to();
    if (this.managerId()) q.manager_id = Number(this.managerId());
    if (this.kind()) q.kind = this.kind() as CrmLedgerKind;
    if (this.method()) q.method = this.method() as CrmMethod;
    if (this.q().trim()) q.search = this.q().trim();
    return q;
  }

  protected load(): void {
    const seq = ++this.seq;
    this.error.set(false);
    this.crm.ledger({ ...this.query(), page: this.page(), page_size: PAGE_SIZE }).subscribe({
      next: (p) => {
        if (seq === this.seq) this.data.set(p);
      },
      error: () => {
        if (seq === this.seq) this.error.set(true);
      },
    });
  }

  protected exportCsv(): void {
    this.exporting.set(true);
    this.crm.ledgerCsv(this.query()).subscribe({
      next: (blob) => {
        this.exporting.set(false);
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'kassa-' + (this.from() || 'all') + (this.to() ? '_' + this.to() : '') + '.csv';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      },
      error: (err) => {
        this.exporting.set(false);
        this.toast.err(crmError(err, this.x.t('err_generic')));
      },
    });
  }

  protected removeRow(r: CrmLedgerRow): void {
    if (!confirm(this.x.t('delete_row_confirm'))) return;
    this.crm.deleteLedgerRow(r.id).subscribe({
      next: () => {
        this.toast.ok(this.x.t('row_deleted'));
        this.load();
      },
      error: (err) => this.toast.err(crmError(err, this.x.t('err_generic'))),
    });
  }

  private loadLegacy(): void {
    this.crm.legacyPreview().subscribe({ next: (l) => this.legacy.set(l), error: () => this.legacy.set(null) });
  }

  protected importLegacy(): void {
    this.importing.set(true);
    this.crm.legacyImport().subscribe({
      next: (r) => {
        this.importing.set(false);
        this.toast.ok(this.x.t('legacy_result', r.imported_rows, r.students_created));
        this.loadLegacy();
        this.load();
      },
      error: (err) => {
        this.importing.set(false);
        this.toast.err(crmError(err, this.x.t('err_generic')));
      },
    });
  }
}

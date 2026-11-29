/** One pupil: balance, what they bought, their account, trials, and the buttons that move money. */
import { HttpErrorResponse } from '@angular/common/http';
import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import {
  type CrmLedgerRow,
  type CrmManager,
  type CrmMoneyResult,
  type CrmProduct,
  CrmService,
  type CrmStudentProfile,
} from '@core/crm/crm.service';
import { CrmRoles, CrmText, CrmToast, crmConflict, crmError, fmtDay, fmtPhone, fmtTs } from '../crm-common';
import { CrmLedgerTable, CrmModal, CrmStat } from '../crm-ui';
import { CrmAccountCard } from './student-account';
import { CrmBuyModal, CrmTopupModal, CrmTrialModal } from './student-actions';
import { CrmStudentForm, type StudentFormValue, emptyStudentForm, studentFormBody } from './student-form';

type Dialog = 'topup' | 'buy' | 'trial' | 'edit' | null;

@Component({
  selector: 'app-crm-student',
  imports: [
    RouterLink,
    CrmStat,
    CrmLedgerTable,
    CrmModal,
    CrmAccountCard,
    CrmTopupModal,
    CrmBuyModal,
    CrmTrialModal,
    CrmStudentForm,
  ],
  template: `
    <a class="link back" routerLink="/kassa/students">{{ x.t('back') }}</a>
    @if (missing()) {
      <div class="card"><p class="empty">{{ x.t('not_found') }}</p></div>
    } @else if (error()) {
      <div class="card">
        <p class="err">{{ x.t('err_load') }}</p>
        <button type="button" class="btn ghost" (click)="load()">{{ x.t('retry') }}</button>
      </div>
    } @else if (!p()) {
      <p class="muted">{{ x.t('loading') }}</p>
    } @else {
      @let v = p()!;
      @let s = v.student;
      <div class="card">
        <div class="head">
          <div>
            <h2>{{ s.full_name }}</h2>
            <p class="muted">
              {{ contact() }}
            </p>
          </div>
          <div class="filters">
            <label>
              {{ x.t('f_manager') }}
              @if (roles.seesAll()) {
                <select (change)="setManager($any($event.target).value)" [disabled]="busy()">
                  <option value="">{{ x.t('unassigned') }}</option>
                  @for (m of managers(); track m.id) {
                    <option [value]="'' + m.id" [selected]="s.manager_id === m.id">{{ m.full_name || m.email }}</option>
                  }
                </select>
              } @else {
                <b>{{ s.manager_name ?? x.t('unassigned') }}</b>
              }
            </label>
            @if (!roles.seesAll() && roles.isSeller() && s.manager_id === null) {
              <button type="button" class="btn sm ghost" [disabled]="busy()" (click)="setManager('' + roles.userId())">
                {{ x.t('assign_me') }}
              </button>
            }
          </div>
        </div>
        @if (s.note) {
          <p class="note">{{ s.note }}</p>
        }
      </div>

      @if (!s.money_visible) {
        <p class="note warn block">{{ x.t('money_hidden') }}</p>
      } @else {
        <div class="stats with-hero">
          <crm-stat class="hero" [label]="x.t('balance')" [value]="x.som(s.balance_uzs)" />
          <crm-stat [label]="x.t('spent')" [value]="x.som(s.spent_uzs)" />
          <crm-stat [label]="x.t('col_access')" [value]="x.access(s.access)" />
          <crm-stat [label]="x.t('col_last_paid')" [value]="day(s.last_paid_on)" />
        </div>
      }

      <div class="acts">
        @if (canTouch()) {
          <button type="button" class="btn" (click)="dialog.set('topup')">{{ x.t('btn_topup') }}</button>
          <button type="button" class="btn alt" (click)="openBuy()">{{ x.t('btn_buy') }}</button>
          <button type="button" class="btn ghost" (click)="dialog.set('trial')">{{ x.t('btn_trial') }}</button>
          <button type="button" class="btn ghost" (click)="openEdit()">{{ x.t('btn_edit') }}</button>
        }
        @if (roles.isAdmin()) {
          <button type="button" class="btn ghost danger-text" (click)="remove()">{{ x.t('btn_delete') }}</button>
        }
      </div>

      <div class="two">
        <crm-account-card [student]="s" [account]="v.account" [canTouch]="canTouch()" (changed)="load()" />
        <div>
          <div class="card">
            <h3>{{ x.t('bought_h') }}</h3>
            @if (!purchases().length) {
              <p class="empty">{{ s.money_visible ? x.t('no_purchases') : '—' }}</p>
            } @else {
              <div class="tw">
                <table>
                  <tbody>
                    @for (r of purchases(); track r.id) {
                      <tr>
                        <td class="nw">
                          {{ r.product_name ?? '—' }}
                          @if (r.access_plan) {
                            <div class="muted xs">
                              {{ x.plan(r.access_plan) }}{{ r.access_until ? ' · ' + ts(r.access_until, false) : '' }}
                            </div>
                          }
                        </td>
                        <td>{{ day(r.paid_on) }}</td>
                        <td class="r num">{{ x.som(r.amount_uzs) }}</td>
                      </tr>
                    }
                  </tbody>
                </table>
              </div>
            }
          </div>
          <div class="card">
            <h3>{{ x.t('trials_h') }}</h3>
            @if (!v.trials.length) {
              <p class="empty">{{ x.t('no_trials') }}</p>
            } @else {
              <div class="tw">
                <table>
                  <tbody>
                    @for (t of v.trials; track t.id) {
                      <tr>
                        <td class="nw">
                          {{ t.subject }}
                          @if (t.teacher_name) {
                            <div class="muted xs">{{ t.teacher_name }}</div>
                          }
                        </td>
                        <td>{{ ts(t.scheduled_at) }}</td>
                        <td>
                          <span class="tag" [class.ok]="t.status === 'done'" [class.bad]="t.status === 'no_show'">{{
                            x.trialStatus(t.status)
                          }}</span>
                        </td>
                      </tr>
                    }
                  </tbody>
                </table>
              </div>
            }
          </div>
        </div>
      </div>

      @if (s.money_visible) {
        <div class="card">
          <h3>{{ x.t('history') }}</h3>
          <crm-ledger-table
            [rows]="v.ledger"
            [showStudent]="false"
            [canDelete]="roles.isAdmin()"
            (remove)="removeRow($event)"
          />
        </div>
      }

      @switch (dialog()) {
        @case ('topup') {
          <crm-topup-modal [student]="s" (done)="toppedUp($event)" (closed)="dialog.set(null)" />
        }
        @case ('buy') {
          @if (products(); as ps) {
            <crm-buy-modal [student]="s" [products]="ps" (done)="bought($event)" (closed)="dialog.set(null)" />
          }
        }
        @case ('trial') {
          <crm-trial-modal [student]="s" (done)="trialMade()" (closed)="dialog.set(null)" />
        }
        @case ('edit') {
          <crm-modal [title]="x.t('edit_title')" [wide]="true" (closed)="dialog.set(null)">
            <crm-student-form
              [(value)]="form"
              [busy]="busy()"
              [error]="formError()"
              [submitLabel]="x.t('save')"
              (submitted)="saveEdit()"
              (cancelled)="dialog.set(null)"
            />
          </crm-modal>
        }
      }
    }
  `,
})
export class CrmStudentPage {
  protected readonly x = inject(CrmText);
  protected readonly roles = inject(CrmRoles);
  private readonly crm = inject(CrmService);
  private readonly toast = inject(CrmToast);
  private readonly router = inject(Router);

  /** The route's `:id`. */
  readonly id = input.required<string>();

  protected readonly p = signal<CrmStudentProfile | null>(null);
  protected readonly missing = signal(false);
  protected readonly error = signal(false);
  protected readonly busy = signal(false);
  protected readonly dialog = signal<Dialog>(null);
  protected readonly managers = signal<CrmManager[]>([]);
  protected readonly products = signal<CrmProduct[] | null>(null);
  protected readonly form = signal<StudentFormValue>(emptyStudentForm());
  protected readonly formError = signal<string | null>(null);

  protected readonly day = fmtDay;
  protected readonly ts = fmtTs;

  protected readonly canTouch = computed(() => {
    const s = this.p()?.student;
    if (!s) return false;
    return this.roles.seesAll() || s.manager_id === null || s.manager_id === this.roles.userId();
  });
  protected readonly purchases = computed(() => (this.p()?.ledger ?? []).filter((r) => r.kind === 'purchase'));
  protected readonly contact = computed(() => {
    const s = this.p()?.student;
    if (!s) return '';
    return [
      fmtPhone(s.phone),
      s.parent_phone ? this.x.t('f_parent_phone') + ': ' + fmtPhone(s.parent_phone) : '',
      s.email ?? '',
      s.source ?? '',
      fmtTs(s.created_at, false),
    ]
      .filter(Boolean)
      .join(' · ');
  });

  constructor() {
    effect(() => {
      this.id();
      untracked(() => {
        this.p.set(null);
        this.load();
      });
    });
    if (this.roles.seesAll()) {
      this.crm.managers().subscribe({ next: (ms) => this.managers.set(ms), error: () => undefined });
    }
  }

  protected load(): void {
    const id = Number(this.id());
    this.error.set(false);
    this.missing.set(false);
    if (!Number.isInteger(id) || id <= 0) {
      this.missing.set(true);
      return;
    }
    this.crm.profile(id).subscribe({
      next: (v) => this.p.set(v),
      error: (err) => {
        if (err instanceof HttpErrorResponse && (err.status === 404 || err.status === 403)) this.missing.set(true);
        else this.error.set(true);
      },
    });
  }

  protected setManager(raw: string): void {
    const s = this.p()?.student;
    if (!s) return;
    const managerId = raw === '' ? null : Number(raw);
    if (managerId === s.manager_id) return;
    this.busy.set(true);
    this.crm.updateStudent(s.id, { manager_id: managerId }).subscribe({
      next: () => {
        this.busy.set(false);
        this.toast.ok(this.x.t('manager_updated'));
        this.load();
      },
      error: (err) => {
        this.busy.set(false);
        this.toast.err(crmError(err, this.x.t('err_generic')));
        this.load();
      },
    });
  }

  protected openBuy(): void {
    this.dialog.set('buy');
    if (this.products() === null) {
      this.crm.products().subscribe({
        next: (ps) => this.products.set(ps),
        error: (err) => {
          this.dialog.set(null);
          this.toast.err(crmError(err, this.x.t('err_load')));
        },
      });
    }
  }

  protected openEdit(): void {
    const s = this.p()?.student;
    if (!s) return;
    this.form.set({
      full_name: s.full_name,
      phone: s.phone ? fmtPhone(s.phone) : '',
      parent_phone: s.parent_phone ? fmtPhone(s.parent_phone) : '',
      email: s.email ?? '',
      source: s.source ?? '',
      note: s.note ?? '',
      manager_id: '',
    });
    this.formError.set(null);
    this.dialog.set('edit');
  }

  protected saveEdit(): void {
    const s = this.p()?.student;
    const v = this.form();
    if (!s) return;
    if (!v.full_name.trim()) {
      this.formError.set(this.x.t('name_required'));
      return;
    }
    this.busy.set(true);
    this.formError.set(null);
    this.crm.updateStudent(s.id, studentFormBody(v, false)).subscribe({
      next: () => {
        this.busy.set(false);
        this.dialog.set(null);
        this.toast.ok(this.x.t('saved'));
        this.load();
      },
      error: (err) => {
        this.busy.set(false);
        const c = crmConflict(err);
        this.formError.set(c ? c.message : crmError(err, this.x.t('err_generic')));
      },
    });
  }

  protected toppedUp(r: CrmMoneyResult): void {
    this.dialog.set(null);
    const total = r.entries.reduce((sum, e) => sum + e.amount_uzs, 0);
    this.toast.ok(this.x.t('topped', this.x.som(total)));
    this.load();
  }

  protected bought(r: CrmMoneyResult): void {
    this.dialog.set(null);
    const sale = r.entries.find((e) => e.kind === 'purchase');
    this.toast.ok(this.x.t('bought', sale?.product_name ?? ''));
    this.load();
  }

  protected trialMade(): void {
    this.dialog.set(null);
    this.toast.ok(this.x.t('trial_created'));
    this.load();
  }

  protected remove(): void {
    const s = this.p()?.student;
    if (!s || !confirm(this.x.t('delete_student_confirm'))) return;
    this.crm.deleteStudent(s.id).subscribe({
      next: () => {
        this.toast.ok(this.x.t('deleted'));
        void this.router.navigate(['/kassa/students']);
      },
      error: (err) => this.toast.err(crmError(err, this.x.t('err_generic'))),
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
}

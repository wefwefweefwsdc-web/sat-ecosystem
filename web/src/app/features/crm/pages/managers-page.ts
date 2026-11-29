/**
 * The sales team: each manager's pupils and takings, moving pupils between them, and (for the
 * head manager and admin) adding and switching off managers.
 */
import { Component, DestroyRef, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { type CrmManager, type CrmManagerCreateResult, CrmService, type CrmStudent } from '@core/crm/crm.service';
import { CrmRoles, CrmText, CrmToast, crmError, fmtPhone } from '../crm-common';
import { CrmModal } from '../crm-ui';

@Component({
  selector: 'app-crm-managers',
  imports: [RouterLink, CrmModal],
  template: `
    <div class="bar2">
      <span class="muted">{{ managers() ? x.t('total', managers()!.length) : '' }}</span>
      @if (roles.isBoss()) {
        <button type="button" class="btn" (click)="openCreate()">{{ x.t('m_add') }}</button>
      }
    </div>

    @if (error()) {
      <div class="card">
        <p class="err">{{ x.t('err_load') }}</p>
        <button type="button" class="btn ghost" (click)="load()">{{ x.t('retry') }}</button>
      </div>
    } @else if (!managers()) {
      <p class="muted">{{ x.t('loading') }}</p>
    } @else if (!managers()!.length) {
      <div class="card"><p class="empty">{{ x.t('m_empty') }}</p></div>
    } @else {
      <div class="cards">
        @for (m of managers(); track m.id) {
          <div class="card" [class.off]="!m.is_active">
            <h3>{{ m.full_name || m.email }}</h3>
            <p class="muted xs">
              {{ m.email }} · {{ x.t(m.role === 'head_manager' ? 'role_head_manager' : 'role_manager') }}
              @if (!m.is_active) {
                <span class="tag bad">{{ x.t('m_inactive') }}</span>
              }
            </p>
            <div class="kv">
              <span>{{ x.t('m_students') }}</span><b>{{ m.students_count }}</b>
              <span>{{ x.t('m_today') }}</span><b>{{ money(m.today_income_uzs) }}</b>
              <span>{{ x.t('m_month') }}</span><b>{{ money(m.month_income_uzs) }}</b>
              <span>{{ x.t('m_month_sales') }}</span><b>{{ money(m.month_sales_uzs) }}</b>
            </div>
            <div class="row start">
              @if (m.month_income_uzs !== null) {
                <a class="link" routerLink="/kassa/ledger" [queryParams]="{ manager: m.id }">{{ x.t('m_payments') }}</a>
              }
              @if (canToggle(m)) {
                <button
                  type="button"
                  class="btn sm ghost"
                  [class.danger-text]="m.is_active"
                  [disabled]="busyId() === m.id"
                  (click)="toggle(m)"
                >
                  {{ m.is_active ? x.t('m_deactivate') : x.t('m_activate') }}
                </button>
              }
            </div>
          </div>
        }
      </div>
    }

    @if (roles.seesAll()) {
      <div class="card">
        <h3>{{ x.t('assign_h') }}</h3>
        <label class="f">
          {{ x.t('assign_search') }}
          <input
            type="search"
            [value]="q()"
            (input)="onSearch($any($event.target).value)"
            [placeholder]="x.t('search_ph')"
          />
        </label>
        @if (hits(); as hs) {
          @if (!hs.length) {
            <p class="empty">{{ x.t('empty_search', q()) }}</p>
          } @else {
            <div class="tw">
              <table>
                <tbody>
                  @for (s of hs; track s.id) {
                    <tr class="click" [class.on]="picked()?.id === s.id" (click)="pick(s)">
                      <td class="nw">
                        {{ s.full_name }}
                        @if (s.phone) {
                          <div class="muted xs">{{ phone(s.phone) }}</div>
                        }
                      </td>
                      <td class="muted">{{ s.manager_name ?? x.t('unassigned') }}</td>
                      <td class="r">
                        @if (picked()?.id === s.id) {
                          <span class="tag ac">✓</span>
                        }
                      </td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
          }
        }
        @if (picked(); as s) {
          <form class="row start" (submit)="$event.preventDefault(); assign()" novalidate>
            <b>{{ s.full_name }}</b>
            <span class="muted">→</span>
            <select [attr.aria-label]="x.t('f_manager')" (change)="target.set($any($event.target).value)">
              <option value="" [selected]="target() === ''">{{ x.t('unassigned') }}</option>
              @for (m of activeManagers(); track m.id) {
                <option [value]="'' + m.id" [selected]="target() === '' + m.id">{{ m.full_name || m.email }}</option>
              }
            </select>
            <button type="submit" class="btn" [disabled]="assigning()">{{ x.t('assign_btn') }}</button>
          </form>
        } @else if (hits()?.length) {
          <p class="muted xs">{{ x.t('pick_student') }}</p>
        }
      </div>
    }

    @if (creating()) {
      <crm-modal [title]="x.t('m_create_title')" (closed)="closeCreate()">
        @if (created(); as c) {
          <div class="note warn block">
            <b>{{ x.t('creds_h') }}</b>
            <p class="xs">{{ x.t('creds_note') }}</p>
            <div class="kv">
              <span>{{ x.t('creds_login') }}</span><b class="secret">{{ c.credentials.email }}</b>
              <span>{{ x.t('creds_password') }}</span><b class="secret">{{ c.credentials.temporary_password }}</b>
            </div>
          </div>
          <div class="acts">
            <button type="button" class="btn ghost" (click)="copy(c.credentials.email + ' / ' + c.credentials.temporary_password)">
              {{ copied() ? x.t('copied') : x.t('copy') }}
            </button>
            <button type="button" class="btn" (click)="closeCreate()">{{ x.t('close') }}</button>
          </div>
        } @else {
          <form (submit)="$event.preventDefault(); create()" novalidate>
            <label class="f">
              {{ x.t('f_full_name') }}
              <input type="text" [value]="fName()" (input)="fName.set($any($event.target).value)" autocomplete="off" />
            </label>
            <label class="f">
              {{ x.t('f_email') }}
              <input type="email" [value]="fEmail()" (input)="fEmail.set($any($event.target).value)" autocomplete="off" />
            </label>
            <label class="f">
              {{ x.t('f_phone') }}
              <input type="tel" [value]="fPhone()" (input)="fPhone.set($any($event.target).value)" autocomplete="off" />
            </label>
            @if (formError()) {
              <p class="err" role="alert">{{ formError() }}</p>
            }
            <div class="acts">
              <button type="button" class="btn ghost" (click)="closeCreate()">{{ x.t('cancel') }}</button>
              <button type="submit" class="btn" [disabled]="saving()">{{ x.t('save') }}</button>
            </div>
          </form>
        }
      </crm-modal>
    }
  `,
})
export class CrmManagersPage {
  protected readonly x = inject(CrmText);
  protected readonly roles = inject(CrmRoles);
  private readonly crm = inject(CrmService);
  private readonly toast = inject(CrmToast);

  protected readonly managers = signal<CrmManager[] | null>(null);
  protected readonly activeManagers = signal<CrmManager[]>([]);
  protected readonly error = signal(false);
  protected readonly busyId = signal<number | null>(null);
  protected readonly phone = fmtPhone;

  protected readonly q = signal('');
  protected readonly hits = signal<CrmStudent[] | null>(null);
  protected readonly picked = signal<CrmStudent | null>(null);
  protected readonly target = signal('');
  protected readonly assigning = signal(false);

  protected readonly creating = signal(false);
  protected readonly fName = signal('');
  protected readonly fEmail = signal('');
  protected readonly fPhone = signal('');
  protected readonly saving = signal(false);
  protected readonly formError = signal<string | null>(null);
  protected readonly created = signal<CrmManagerCreateResult | null>(null);
  protected readonly copied = signal(false);

  private timer: ReturnType<typeof setTimeout> | undefined;
  private seq = 0;

  constructor() {
    inject(DestroyRef).onDestroy(() => clearTimeout(this.timer));
    this.load();
  }

  protected load(): void {
    this.error.set(false);
    this.crm.managers().subscribe({
      next: (ms) => {
        this.managers.set(ms);
        this.activeManagers.set(ms.filter((m) => m.is_active));
      },
      error: () => this.error.set(true),
    });
  }

  /** `null` is another manager's money: the server does not say it. */
  protected money(n: number | null): string {
    return n === null ? '—' : this.x.som(n);
  }

  protected canToggle(m: CrmManager): boolean {
    if (!this.roles.isBoss() || m.id === this.roles.userId()) return false;
    return m.role === 'manager' || this.roles.isAdmin();
  }

  protected toggle(m: CrmManager): void {
    if (m.is_active && !confirm(this.x.t('m_deactivate_confirm', m.full_name || m.email))) return;
    this.busyId.set(m.id);
    this.crm.setManagerActive(m.id, !m.is_active).subscribe({
      next: () => {
        this.busyId.set(null);
        this.toast.ok(this.x.t('m_updated'));
        this.load();
      },
      error: (err) => {
        this.busyId.set(null);
        this.toast.err(crmError(err, this.x.t('err_generic')));
      },
    });
  }

  protected onSearch(v: string): void {
    this.q.set(v);
    clearTimeout(this.timer);
    if (v.trim().length < 2) {
      this.hits.set(null);
      return;
    }
    this.timer = setTimeout(() => {
      const seq = ++this.seq;
      this.crm.students({ search: v.trim(), page_size: 10 }).subscribe({
        next: (p) => {
          if (seq === this.seq) this.hits.set(p.items);
        },
        error: () => {
          if (seq === this.seq) this.hits.set([]);
        },
      });
    }, 300);
  }

  protected pick(s: CrmStudent): void {
    this.picked.set(s);
    this.target.set(s.manager_id === null ? '' : String(s.manager_id));
  }

  protected assign(): void {
    const s = this.picked();
    if (!s) return;
    this.assigning.set(true);
    this.crm.assign([s.id], this.target() ? Number(this.target()) : null).subscribe({
      next: () => {
        this.assigning.set(false);
        this.toast.ok(this.x.t('assigned'));
        this.picked.set(null);
        this.hits.set(null);
        this.q.set('');
        this.load();
      },
      error: (err) => {
        this.assigning.set(false);
        this.toast.err(crmError(err, this.x.t('err_generic')));
      },
    });
  }

  protected openCreate(): void {
    this.fName.set('');
    this.fEmail.set('');
    this.fPhone.set('');
    this.formError.set(null);
    this.created.set(null);
    this.copied.set(false);
    this.creating.set(true);
  }

  protected closeCreate(): void {
    this.creating.set(false);
    this.created.set(null);
  }

  protected create(): void {
    const full_name = this.fName().trim();
    const email = this.fEmail().trim();
    if (!full_name) return this.formError.set(this.x.t('name_required'));
    if (!email) return this.formError.set(this.x.t('email_required'));
    this.saving.set(true);
    this.formError.set(null);
    this.crm.createManager({ full_name, email, phone: this.fPhone().trim() || null }).subscribe({
      next: (r) => {
        this.saving.set(false);
        this.created.set(r);
        this.toast.ok(this.x.t('m_created'));
        this.load();
      },
      error: (err) => {
        this.saving.set(false);
        this.formError.set(crmError(err, this.x.t('err_generic')));
      },
    });
  }

  protected copy(text: string): void {
    void navigator.clipboard?.writeText(text).then(() => {
      this.copied.set(true);
      setTimeout(() => this.copied.set(false), 2000);
    });
  }
}

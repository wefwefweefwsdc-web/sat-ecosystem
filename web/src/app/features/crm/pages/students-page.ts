/** Every pupil, or (route data `mine`) only the signed-in manager's. Click a row for the profile. */
import { Component, DestroyRef, OnInit, computed, inject, input, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { type CrmManager, type CrmPage, CrmService, type CrmStudent } from '@core/crm/crm.service';
import {
  CrmRoles,
  CrmText,
  CrmToast,
  crmConflict,
  crmError,
  fmtDay,
  fmtPhone,
  newRequestId,
} from '../crm-common';
import { CrmModal } from '../crm-ui';
import { CrmStudentForm, type StudentFormValue, emptyStudentForm, studentFormBody } from './student-form';

const PAGE_SIZE = 30;

@Component({
  selector: 'app-crm-students',
  imports: [RouterLink, CrmModal, CrmStudentForm],
  template: `
    <div class="card">
      <div class="bar2">
        <input
          class="search"
          type="search"
          [value]="search()"
          (input)="onSearch($event)"
          [placeholder]="x.t('search_ph')"
          [attr.aria-label]="x.t('search_ph')"
        />
        <button type="button" class="btn" (click)="openNew()">{{ x.t('add_student') }}</button>
      </div>
      @if (roles.seesAll() && !mine()) {
        <div class="filters">
          <label>
            {{ x.t('f_manager') }}
            <select (change)="onManager($event)" [disabled]="unassigned()">
              <option value="">{{ x.t('all_managers') }}</option>
              @for (m of managers(); track m.id) {
                <option [value]="'' + m.id" [selected]="managerId() === m.id">{{ m.full_name || m.email }}</option>
              }
            </select>
          </label>
          <label class="chk">
            <input type="checkbox" [checked]="unassigned()" (change)="onUnassigned($event)" />
            {{ x.t('only_unassigned') }}
          </label>
        </div>
      }

      @if (error()) {
        <p class="err">{{ x.t('err_load') }}</p>
        <button type="button" class="btn ghost" (click)="load()">{{ x.t('retry') }}</button>
      } @else if (!data()) {
        <p class="muted">{{ x.t('loading') }}</p>
      } @else if (!data()!.items.length) {
        <p class="empty">{{ emptyText() }}</p>
      } @else {
        @let p = data()!;
        <div class="tw">
          <table class="rows pupils">
            <thead>
              <tr>
                <th>{{ x.t('col_name') }}</th>
                <th>{{ x.t('col_phone') }}</th>
                <th>{{ x.t('col_manager') }}</th>
                <th class="r">{{ x.t('col_balance') }}</th>
                <th>{{ x.t('col_access') }}</th>
                <th>{{ x.t('col_last_paid') }}</th>
              </tr>
            </thead>
            <tbody>
              @for (s of p.items; track s.id) {
                <tr class="click" (click)="open(s)">
                  <td class="c-name">
                    <a class="cell-link" [routerLink]="['/kassa/students', s.id]" (click)="$event.stopPropagation()">{{
                      s.full_name
                    }}</a>
                  </td>
                  <td class="num c-phone">{{ phone(s.phone) || '—' }}</td>
                  <td class="c-mgr">{{ s.manager_name ?? x.t('unassigned') }}</td>
                  <td class="r num c-bal">
                    @if (s.money_visible) {
                      {{ x.som(s.balance_uzs) }}
                    } @else {
                      <span class="muted">{{ x.t('hidden') }}</span>
                    }
                  </td>
                  <td class="c-access">
                    @if (s.access) {
                      <span class="tag ok">{{ x.access(s.access) }}</span>
                    } @else {
                      <span class="muted">—</span>
                    }
                  </td>
                  <td class="c-paid">{{ s.money_visible ? day(s.last_paid_on) : '—' }}</td>
                </tr>
              }
            </tbody>
          </table>
        </div>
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

    @if (creating()) {
      <crm-modal [title]="x.t('new_student')" [wide]="true" (closed)="creating.set(false)">
        <crm-student-form
          [(value)]="form"
          [managers]="roles.seesAll() ? managers() : null"
          [busy]="busy()"
          [error]="formError()"
          [submitLabel]="x.t('save')"
          (submitted)="create()"
          (cancelled)="creating.set(false)"
        >
          @if (existingId(); as id) {
            <p>
              <a class="link" [routerLink]="['/kassa/students', id]">{{ x.t('open_existing') }} →</a>
            </p>
          }
        </crm-student-form>
      </crm-modal>
    }
  `,
})
export class CrmStudentsPage implements OnInit {
  protected readonly x = inject(CrmText);
  protected readonly roles = inject(CrmRoles);
  private readonly crm = inject(CrmService);
  private readonly toast = inject(CrmToast);
  private readonly router = inject(Router);

  /** Route data: the "my pupils" page. */
  readonly mine = input(false);

  protected readonly search = signal('');
  protected readonly managerId = signal<number | null>(null);
  protected readonly unassigned = signal(false);
  protected readonly page = signal(1);
  protected readonly data = signal<CrmPage<CrmStudent> | null>(null);
  protected readonly error = signal(false);
  protected readonly managers = signal<CrmManager[]>([]);

  protected readonly creating = signal(false);
  protected readonly form = signal<StudentFormValue>(emptyStudentForm());
  protected readonly busy = signal(false);
  protected readonly formError = signal<string | null>(null);
  protected readonly existingId = signal<number | null>(null);
  private requestId = newRequestId();

  protected readonly emptyText = computed(() => {
    const q = this.search().trim();
    if (q) return this.x.t('empty_search', q);
    return this.mine() ? this.x.t('empty_mine') : this.x.t('empty_all');
  });

  protected readonly day = fmtDay;
  protected readonly phone = fmtPhone;

  private timer: ReturnType<typeof setTimeout> | undefined;
  private seq = 0;

  constructor() {
    inject(DestroyRef).onDestroy(() => clearTimeout(this.timer));
  }

  ngOnInit(): void {
    this.load();
    this.crm.managers().subscribe({ next: (ms) => this.managers.set(ms), error: () => undefined });
  }

  protected load(): void {
    const seq = ++this.seq;
    this.error.set(false);
    this.crm
      .students({
        search: this.search().trim() || undefined,
        mine: this.mine(),
        manager_id: this.managerId() ?? undefined,
        unassigned: this.unassigned(),
        page: this.page(),
        page_size: PAGE_SIZE,
      })
      .subscribe({
        next: (p) => {
          if (seq === this.seq) this.data.set(p);
        },
        error: () => {
          if (seq === this.seq) this.error.set(true);
        },
      });
  }

  protected onSearch(e: Event): void {
    this.search.set((e.target as HTMLInputElement).value);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.page.set(1);
      this.load();
    }, 300);
  }

  protected onManager(e: Event): void {
    const v = (e.target as HTMLSelectElement).value;
    this.managerId.set(v === '' ? null : Number(v));
    this.page.set(1);
    this.load();
  }

  protected onUnassigned(e: Event): void {
    this.unassigned.set((e.target as HTMLInputElement).checked);
    this.page.set(1);
    this.load();
  }

  protected go(p: number): void {
    this.page.set(p);
    this.load();
  }

  protected open(s: CrmStudent): void {
    void this.router.navigate(['/kassa/students', s.id]);
  }

  protected openNew(): void {
    this.form.set(emptyStudentForm());
    this.formError.set(null);
    this.existingId.set(null);
    this.requestId = newRequestId();
    this.creating.set(true);
  }

  protected create(): void {
    const v = this.form();
    if (!v.full_name.trim()) {
      this.formError.set(this.x.t('name_required'));
      return;
    }
    this.busy.set(true);
    this.formError.set(null);
    this.existingId.set(null);
    const body = { request_id: this.requestId, ...studentFormBody(v, this.roles.seesAll() && v.manager_id !== '') };
    this.crm.createStudent(body).subscribe({
      next: ({ student }) => {
        this.busy.set(false);
        this.creating.set(false);
        this.toast.ok(this.x.t('student_created'));
        void this.router.navigate(['/kassa/students', student.id]);
      },
      error: (err) => {
        this.busy.set(false);
        const c = crmConflict(err);
        this.formError.set(c ? c.message : crmError(err, this.x.t('err_generic')));
        this.existingId.set(c?.existing_student_id ?? null);
        // A clash is not a save: the next try, with the phone fixed, is a new pupil.
        if (c) this.requestId = newRequestId();
      },
    });
  }
}

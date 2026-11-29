/** Free trial lessons across pupils. Booked from a profile; their status is moved on here. */
import { Component, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { CRM_TRIAL_STATUSES, CrmService, type CrmTrial, type CrmTrialStatus } from '@core/crm/crm.service';
import { CrmRoles, CrmText, CrmToast, crmError, fmtPhone, fmtTs } from '../crm-common';

@Component({
  selector: 'app-crm-trials',
  imports: [RouterLink],
  template: `
    <div class="card">
      <div class="filters">
        <label>
          {{ x.t('col_status') }}
          <select (change)="onStatus($event)">
            <option value="">{{ x.t('all') }}</option>
            @for (s of statuses; track s) {
              <option [value]="s" [selected]="status() === s">{{ x.trialStatus(s) }}</option>
            }
          </select>
        </label>
        @if (roles.isSeller()) {
          <label class="chk">
            <input type="checkbox" [checked]="mine()" (change)="onMine($event)" />
            {{ x.t('only_mine') }}
          </label>
        }
      </div>
      @if (error()) {
        <p class="err">{{ x.t('err_load') }}</p>
        <button type="button" class="btn ghost" (click)="load()">{{ x.t('retry') }}</button>
      } @else if (!items()) {
        <p class="muted">{{ x.t('loading') }}</p>
      } @else if (!items()!.length) {
        <p class="empty">{{ x.t('trials_empty') }}</p>
      } @else {
        <div class="tw">
          <table class="rows trial-list">
            <thead>
              <tr>
                <th>{{ x.t('col_when') }}</th>
                <th>{{ x.t('col_student') }}</th>
                <th>{{ x.t('col_subject') }}</th>
                <th>{{ x.t('col_teacher') }}</th>
                <th>{{ x.t('col_manager') }}</th>
                <th>{{ x.t('col_status') }}</th>
                <th>{{ x.t('set_status') }}</th>
              </tr>
            </thead>
            <tbody>
              @for (t of items(); track t.id) {
                <tr>
                  <td class="c-when">{{ ts(t.scheduled_at) }}</td>
                  <td class="c-student">
                    <a class="cell-link" [routerLink]="['/kassa/students', t.student_id]">{{ t.student_name }}</a>
                    @if (t.student_phone) {
                      <div class="muted xs">{{ phone(t.student_phone) }}</div>
                    }
                  </td>
                  <td class="nw c-subject">
                    {{ t.subject }}
                    @if (t.note) {
                      <div class="muted xs">{{ t.note }}</div>
                    }
                  </td>
                  <td class="c-teacher">{{ t.teacher_name || '—' }}</td>
                  <td class="c-mgr">{{ t.manager_name ?? x.t('unassigned') }}</td>
                  <td class="c-status">
                    <span class="tag" [class.ok]="t.status === 'done'" [class.bad]="t.status === 'no_show'" [class.ac]="t.status === 'planned'">{{
                      x.trialStatus(t.status)
                    }}</span>
                    <div class="muted xs">{{ x.t('free') }}</div>
                  </td>
                  <td class="c-set">
                    <select
                      [attr.aria-label]="x.t('set_status')"
                      [disabled]="busyId() === t.id"
                      (change)="setStatus(t, $any($event.target).value)"
                    >
                      @for (s of statuses; track s) {
                        <option [value]="s" [selected]="t.status === s">{{ x.trialStatus(s) }}</option>
                      }
                    </select>
                  </td>
                </tr>
              }
            </tbody>
          </table>
        </div>
      }
    </div>
  `,
})
export class CrmTrialsPage {
  protected readonly x = inject(CrmText);
  protected readonly roles = inject(CrmRoles);
  private readonly crm = inject(CrmService);
  private readonly toast = inject(CrmToast);

  protected readonly statuses = CRM_TRIAL_STATUSES;
  protected readonly status = signal<CrmTrialStatus | ''>('planned');
  protected readonly mine = signal(false);
  protected readonly items = signal<CrmTrial[] | null>(null);
  protected readonly error = signal(false);
  protected readonly busyId = signal<number | null>(null);
  protected readonly ts = fmtTs;
  protected readonly phone = fmtPhone;

  constructor() {
    this.load();
  }

  protected load(): void {
    this.error.set(false);
    this.crm.trials({ status: this.status() || undefined, mine: this.mine() }).subscribe({
      next: (v) => this.items.set(v),
      error: () => this.error.set(true),
    });
  }

  protected onStatus(e: Event): void {
    this.status.set((e.target as HTMLSelectElement).value as CrmTrialStatus | '');
    this.load();
  }

  protected onMine(e: Event): void {
    this.mine.set((e.target as HTMLInputElement).checked);
    this.load();
  }

  protected setStatus(t: CrmTrial, status: CrmTrialStatus): void {
    if (status === t.status) return;
    this.busyId.set(t.id);
    this.crm.updateTrial(t.id, { status }).subscribe({
      next: () => {
        this.busyId.set(null);
        this.toast.ok(this.x.t('status_updated'));
        this.load();
      },
      error: (err) => {
        this.busyId.set(null);
        this.toast.err(crmError(err, this.x.t('err_generic')));
        this.load();
      },
    });
  }
}

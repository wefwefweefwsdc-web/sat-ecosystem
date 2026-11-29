/** The pupil's fields, shared by "new pupil" and "edit" so the two cannot drift. */
import { Component, inject, input, model, output } from '@angular/core';
import type { CrmManager } from '@core/crm/crm.service';
import { CrmText } from '../crm-common';

export interface StudentFormValue {
  full_name: string;
  phone: string;
  parent_phone: string;
  email: string;
  source: string;
  note: string;
  /** '' = nobody. Only offered to those who may give a pupil to someone else. */
  manager_id: string;
}

export function emptyStudentForm(): StudentFormValue {
  return { full_name: '', phone: '', parent_phone: '', email: '', source: '', note: '', manager_id: '' };
}

/** Empty strings go as null: the API reads null as "not given" and "clear it". */
export function studentFormBody(v: StudentFormValue, withManager: boolean) {
  const t = (s: string) => (s.trim() === '' ? null : s.trim());
  return {
    full_name: v.full_name.trim(),
    phone: t(v.phone),
    parent_phone: t(v.parent_phone),
    email: t(v.email),
    source: t(v.source),
    note: t(v.note),
    ...(withManager ? { manager_id: v.manager_id === '' ? null : Number(v.manager_id) } : {}),
  };
}

@Component({
  selector: 'crm-student-form',
  template: `
    <form (submit)="$event.preventDefault(); submitted.emit()" novalidate>
      <label class="f">
        {{ x.t('f_full_name') }} *
        <input [value]="value().full_name" (input)="set('full_name', $event)" maxlength="255" autocomplete="off" required />
      </label>
      <div class="grid2">
        <label class="f">
          {{ x.t('f_phone') }}
          <input [value]="value().phone" (input)="set('phone', $event)" inputmode="tel" placeholder="+998 90 123 45 67" />
        </label>
        <label class="f">
          {{ x.t('f_parent_phone') }}
          <input [value]="value().parent_phone" (input)="set('parent_phone', $event)" inputmode="tel" />
        </label>
        <label class="f">
          {{ x.t('f_email') }}
          <input [value]="value().email" (input)="set('email', $event)" type="email" autocomplete="off" />
        </label>
        <label class="f">
          {{ x.t('f_source') }}
          <input [value]="value().source" (input)="set('source', $event)" maxlength="40" placeholder="Instagram, Telegram…" />
        </label>
      </div>
      @if (managers(); as ms) {
        <label class="f">
          {{ x.t('f_manager') }}
          <select [value]="value().manager_id" (change)="set('manager_id', $event)">
            <option value="">{{ x.t('unassigned') }}</option>
            @for (m of ms; track m.id) {
              <option [value]="'' + m.id" [selected]="value().manager_id === '' + m.id">
                {{ m.full_name || m.email }}{{ m.is_active ? '' : ' (' + x.t('m_inactive') + ')' }}
              </option>
            }
          </select>
        </label>
      }
      <label class="f">
        {{ x.t('f_note') }}
        <textarea rows="3" [value]="value().note" (input)="set('note', $event)" maxlength="2000"></textarea>
      </label>
      @if (error()) {
        <p class="err" role="alert">{{ error() }}</p>
      }
      <ng-content />
      <div class="row">
        <button type="button" class="btn ghost" (click)="cancelled.emit()">{{ x.t('cancel') }}</button>
        <button type="submit" class="btn" [disabled]="busy()">{{ submitLabel() }}</button>
      </div>
    </form>
  `,
})
export class CrmStudentForm {
  protected readonly x = inject(CrmText);
  readonly value = model.required<StudentFormValue>();
  /** Null hides the manager picker. */
  readonly managers = input<CrmManager[] | null>(null);
  readonly busy = input(false);
  readonly error = input<string | null>(null);
  readonly submitLabel = input.required<string>();
  readonly submitted = output<void>();
  readonly cancelled = output<void>();

  protected set(field: keyof StudentFormValue, e: Event): void {
    const v = (e.target as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement).value;
    this.value.update((cur) => ({ ...cur, [field]: v }));
  }
}

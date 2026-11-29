import { ApiClient } from '@core/api/api-client';
/**
 * The pupil's account on the website: link an existing one or create it, see what they have done
 * there. A purchase can only open a plan on a linked account.
 */
import { Component, DestroyRef, effect, inject, input, output, signal } from '@angular/core';
import { type CrmAccount, type CrmAccountHit, CrmService, type CrmStudent } from '@core/crm/crm.service';
import { CrmRoles, CrmText, CrmToast, crmConflict, crmError, fmtPhone, fmtTs } from '../crm-common';

@Component({
  selector: 'crm-account-card',
  template: `
    <div class="card">
      <h3>{{ x.t('account_h') }}</h3>
      @if (creds(); as c) {
        <div class="note warn block">
          <b>{{ x.t('creds_h') }}</b>
          <p class="xs">{{ x.t('creds_note') }}</p>
          <div class="kv">
            <span>{{ x.t('creds_login') }}</span><b class="secret">{{ c.email }}</b>
            <span>{{ x.t('creds_password') }}</span><b class="secret">{{ c.temporary_password }}</b>
          </div>
          <div class="row start">
            <button type="button" class="btn sm ghost" (click)="copy(c.email + ' / ' + c.temporary_password)">
              {{ copied() ? x.t('copied') : x.t('copy') }}
            </button>
          </div>
        </div>
      }
      @if (account(); as a) {
        <div class="kv">
          <span>{{ x.t('f_email') }}</span><b>{{ a.email }}</b>
          @if (a.phone) {
            <span>{{ x.t('f_phone') }}</span><b>{{ phone(a.phone) }}</b>
          }
          <span>{{ x.t('acc_code') }}</span><b>{{ a.personal_code }}</b>
          <span>{{ x.t('acc_last_login') }}</span><b>{{ a.last_login_at ? ts(a.last_login_at) : x.t('acc_never') }}</b>
          <span>{{ x.t('acc_sub') }}</span>
          <b>
            @if (a.subscription; as s) {
              {{ x.plan(s.plan) }}{{ s.expires_at ? ' · ' + ts(s.expires_at, false) : '' }}
              <span class="muted xs">({{ s.status }})</span>
            } @else {
              {{ x.t('no_access') }}
            }
          </b>
        </div>
        @if (!a.is_active) {
          <p><span class="tag bad">{{ x.t('acc_inactive') }}</span></p>
        }
        <h4>Enrolled subjects &amp; courses</h4>
        @for (s of subjects(); track $index) { <p>{{ s.title }} <span class="muted">{{ s.group_name ? ' ? ' + s.group_name : '' }}</span></p> }
        @if (!subjects().length) { <p class="muted">No direct or active group enrollments.</p> }
        @if (canTouch()) { <button type="button" class="btn sm ghost" [disabled]="trialBusy()" (click)="giveTrial()">Grant 3-day Standard trial</button>
          <p class="muted xs">One per account. Free access; does not count as income.</p> }
        @if (trialMessage()) { <p role="status">{{ trialMessage() }}</p> }
        <h4>{{ x.t('progress_h') }}</h4>
        <div class="kv">
          <span>{{ x.t('p_tests') }}</span><b>{{ a.progress.tests_completed }}</b>
          <span>{{ x.t('p_best') }}</span><b>{{ a.progress.best_total_score ?? '—' }}</b>
          <span>{{ x.t('p_last') }}</span><b>{{ a.progress.last_total_score ?? '—' }}</b>
          @if (a.progress.last_test_at) {
            <span>{{ x.t('p_last_test') }}</span><b>{{ ts(a.progress.last_test_at, false) }}</b>
          }
          <span>{{ x.t('p_hw') }}</span><b>{{ a.progress.homework_done }}</b>
          <span>{{ x.t('p_lessons') }}</span><b>{{ a.progress.lessons_done }}</b>
        </div>
        @if (roles.isBoss()) {
          <div class="row start">
            <button type="button" class="btn sm ghost danger-text" [disabled]="busy()" (click)="unlink()">
              {{ x.t('acc_unlink') }}
            </button>
          </div>
        }
      } @else {
        <p class="muted">{{ x.t('no_account') }}</p>
        @if (canTouch()) {
          <label class="f">
            {{ x.t('acc_search') }}
            <input type="search" [value]="q()" (input)="onSearch($event)" [placeholder]="x.t('acc_search_ph')" />
          </label>
          @if (hits(); as hs) {
            @if (!hs.length) {
              <p class="empty">{{ x.t('acc_no_hits') }}</p>
            } @else {
              <div class="tw">
                <table>
                  <tbody>
                    @for (h of hs; track h.user_id) {
                      <tr>
                        <td class="nw">
                          {{ h.full_name || '—' }}
                          <div class="muted xs">{{ h.email }}{{ h.phone ? ' · ' + phone(h.phone) : '' }}</div>
                        </td>
                        <td class="r">
                          @if (h.linked_student_id !== null && h.linked_student_id !== student().id) {
                            <span class="muted xs">{{ x.t('acc_linked_other') }}</span>
                          } @else {
                            <button type="button" class="btn sm" [disabled]="busy()" (click)="link(h)">
                              {{ x.t('acc_link') }}
                            </button>
                          }
                        </td>
                      </tr>
                    }
                  </tbody>
                </table>
              </div>
            }
          }
          <h4>{{ x.t('acc_create') }}</h4>
          <form class="row start" (submit)="$event.preventDefault(); create()" novalidate>
            <input
              type="email"
              class="search"
              [value]="email()"
              (input)="email.set($any($event.target).value)"
              [placeholder]="x.t('f_email')"
              [attr.aria-label]="x.t('f_email')"
              autocomplete="off"
            />
            <button type="submit" class="btn alt" [disabled]="busy() || !email().trim()">{{ x.t('acc_create_btn') }}</button>
          </form>
        }
        @if (error()) {
          <p class="err" role="alert">{{ error() }}</p>
        }
      }
    </div>
  `,
})
export class CrmAccountCard {
  protected readonly x = inject(CrmText);
  protected readonly roles = inject(CrmRoles);
  private readonly crm = inject(CrmService);
  private readonly api = inject(ApiClient);
  readonly subjects = signal<Array<{ title: string; group_name: string | null }>>([]);
  readonly trialBusy = signal(false); readonly trialMessage = signal('');
  giveTrial() {
    if (this.trialBusy()) return; this.trialBusy.set(true); this.trialMessage.set('');
    this.api.post('/crm/students/' + this.student().id + '/platform-trial').subscribe({
      next: () => { this.trialBusy.set(false); this.trialMessage.set('Standard trial granted for 3 days.'); this.changed.emit(); },
      error: e => { this.trialBusy.set(false); this.trialMessage.set(typeof e.error?.detail === 'string' ? e.error.detail : 'Could not grant trial.'); },
    });
  }
  private readonly toast = inject(CrmToast);

  readonly student = input.required<CrmStudent>();
  readonly account = input.required<CrmAccount | null>();
  readonly canTouch = input(false);
  readonly changed = output<void>();

  protected readonly q = signal('');
  protected readonly hits = signal<CrmAccountHit[] | null>(null);
  protected readonly email = signal('');
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly creds = signal<{ email: string; temporary_password: string } | null>(null);
  protected readonly copied = signal(false);
  protected readonly phone = fmtPhone;
  protected readonly ts = fmtTs;

  private timer: ReturnType<typeof setTimeout> | undefined;
  private seq = 0;

  constructor() {
    inject(DestroyRef).onDestroy(() => clearTimeout(this.timer));
    effect(onCleanup => {
      const student = this.student();
      const subscription = this.api.get<Array<{ title: string; group_name: string | null }>>('/crm/students/' + student.id + '/subjects').subscribe({ next: subjects => this.subjects.set(subjects), error: () => this.subjects.set([]) });
      onCleanup(() => subscription.unsubscribe());
    });
  }

  ngOnInit(): void {
    this.email.set(this.student().email ?? '');

  }

  protected onSearch(e: Event): void {
    const v = (e.target as HTMLInputElement).value;
    this.q.set(v);
    clearTimeout(this.timer);
    if (v.trim().length < 2) {
      this.hits.set(null);
      return;
    }
    this.timer = setTimeout(() => {
      const seq = ++this.seq;
      this.crm.searchAccounts(v.trim()).subscribe({
        next: (hs) => {
          if (seq === this.seq) this.hits.set(hs);
        },
        error: () => {
          if (seq === this.seq) this.hits.set([]);
        },
      });
    }, 300);
  }

  protected link(h: CrmAccountHit): void {
    this.run(this.crm.linkAccount(this.student().id, { mode: 'link', user_id: h.user_id }));
  }

  protected create(): void {
    this.run(this.crm.linkAccount(this.student().id, { mode: 'create', email: this.email().trim() }));
  }

  private run(obs: ReturnType<CrmService['linkAccount']>): void {
    this.busy.set(true);
    this.error.set(null);
    obs.subscribe({
      next: (r) => {
        this.busy.set(false);
        this.creds.set(r.credentials);
        this.hits.set(null);
        this.q.set('');
        this.toast.ok(this.x.t('acc_linked'));
        this.changed.emit();
      },
      error: (err) => {
        this.busy.set(false);
        const c = crmConflict(err);
        this.error.set(c ? c.message : crmError(err, this.x.t('err_generic')));
      },
    });
  }

  protected unlink(): void {
    if (!confirm(this.x.t('acc_unlink_confirm'))) return;
    this.busy.set(true);
    this.crm.unlinkAccount(this.student().id).subscribe({
      next: () => {
        this.busy.set(false);
        this.creds.set(null);
        this.toast.ok(this.x.t('acc_unlinked'));
        this.changed.emit();
      },
      error: (err) => {
        this.busy.set(false);
        this.toast.err(crmError(err, this.x.t('err_generic')));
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

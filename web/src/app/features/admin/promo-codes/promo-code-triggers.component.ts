import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { Copy, FlaskConical, Gift, Percent, RefreshCw, Timer } from 'lucide';
import { ALERT_DIALOG, Button, CARD, Icon, Input, Label, Switch, TABLE, ToastService } from '@ui';
import { AdminService } from '@core/admin/admin.service';
import { apiErrorMessage } from '@core/api/api-error';
import { AuthStore } from '@core/auth/auth.store';
import { formatTashkent } from '@lib/tashkent-time';
import { PROMO_LIMITS, PromoCodesService } from './promo-codes.service';
import { OfferEmailCardComponent } from './offer-email-card.component';
import { TrialReminderCardComponent } from './trial-reminder-card.component';
import type {
  AdminPersonalOffer,
  AdminTrialCode,
  PromoRules,
  PromoRulesUpdateBody,
} from './promo-codes.types';

/**
 * The Automatic Rules tab: the free time and the codes the platform hands out by itself, the
 * emails that announce them, and the tables of every code it has handed out so far.
 *
 * Each switch is the whole release. Off, only the `trial-promo` testers get the code; On, every
 * pupil does, from their next request. So a switch saves the moment it is flipped rather than
 * waiting on a Save button, and turning one *on* asks first — that direction starts handing out
 * free weeks and discounts to the whole school. Turning one off is always safe: it stops new
 * codes and never touches the ones already issued, so it goes straight through.
 *
 * PUT /promo-codes/rules takes all four settings every time. The body is always built from the
 * last answer the server gave plus the one change being made, never from the other controls'
 * on-screen state, so an unsaved percent cannot ride along with a switch.
 *
 * Self-loading, with no inputs: the shell creates it only while its tab is showing, so it is
 * created afresh — and re-reads both endpoints — each time the tab is opened.
 */

type RuleKey = 'mock' | 'post' | 'entry';
type SaveTarget = RuleKey | 'percent' | 'code';

const TRIAL_STATUS_LABELS: Record<AdminTrialCode['status'], string> = {
  unclaimed: 'Not claimed',
  running: 'Week running',
  ended: 'Week over',
  lapsed: 'Never claimed',
};

const OFFER_STATUS_LABELS: Record<AdminPersonalOffer['status'], string> = {
  unused: 'Unused',
  used: 'Used',
  expired: 'Expired',
};

const PILL = 'rounded-full px-2 py-0.5 text-xs';
const PILL_GREEN =
  PILL + ' bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400';
const PILL_RED = PILL + ' bg-red-100 text-red-600 dark:bg-red-900/30 dark:text-red-400';
const PILL_BLUE = PILL + ' bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400';
const PILL_MUTED = PILL + ' bg-muted text-muted-foreground';

@Component({
  selector: 'app-promo-code-triggers',
  imports: [
    RouterLink,
    Button,
    Icon,
    Input,
    Label,
    Switch,
    OfferEmailCardComponent,
    TrialReminderCardComponent,
    ...ALERT_DIALOG,
    ...CARD,
    ...TABLE,
  ],
  host: { class: 'block space-y-6' },
  template: `
    <!-- What a switch does, said once for all of them, before anybody touches one -->
    <div appCard class="border-dashed">
      <div appCardContent class="flex gap-3 pt-6 text-sm text-muted-foreground">
        <svg [appIcon]="FlaskConical" class="mt-0.5 h-4 w-4 shrink-0 text-primary"></svg>
        <div class="space-y-1.5">
          <p>
            <span class="font-semibold text-foreground">Off</span> means testers only: the accounts
            marked on the
            <a routerLink="/admin/testers" class="font-medium text-primary hover:underline"
              >Testers page</a
            >
            always get all three, so the flow can be tried in production.
            <span class="font-semibold text-foreground">On</span> means every student, from their
            very next request — there is no deploy in between.
          </p>
          <p>
            Switching a rule off only stops new codes and new free time. It never takes back what
            was already given: codes stay usable until they run out.
          </p>
          @if (lastChanged(); as changed) {
            <p class="text-xs">{{ changed }}</p>
          }
        </div>
      </div>
    </div>

    @if (rulesLoading()) {
      <div class="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div class="h-52 animate-pulse rounded-xl bg-muted"></div>
        <div class="h-52 animate-pulse rounded-xl bg-muted"></div>
      </div>
    } @else if (rules(); as r) {
      <div class="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <!-- The entry trial: free time on arrival, before either code -->
        <div appCard class="flex flex-col lg:col-span-2">
          <div appCardHeader class="flex-row items-start justify-between gap-4 space-y-0">
            <div class="flex min-w-0 items-start gap-3">
              <div
                class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-amber-100 dark:bg-amber-900/30"
              >
                <svg [appIcon]="Timer" class="h-5 w-5 text-amber-600 dark:text-amber-400"></svg>
              </div>
              <div class="min-w-0 space-y-1.5">
                <label appLabel [for]="entrySwitchId" class="text-base font-semibold">
                  {{ r.entry_trial_hours }}-hour free trial on entry
                </label>
                <p appCardDescription>
                  Every student, new or old, gets {{ r.entry_trial_hours }} hours of Standard — all
                  video courses and mocks — the first time they open the platform. Once per student,
                  ever, separate from the mock free week. Students with a plan running get it when
                  that plan ends. When the hours run out, the post-trial discount below is offered.
                </p>
              </div>
            </div>
            <app-switch
              [id]="entrySwitchId"
              [checked]="entryOn()"
              [disabled]="busy()"
              (checkedChange)="switched('entry', $event)"
            />
          </div>
          <div appCardContent class="mt-auto">
            <span [class]="stateClass(entryOn())">{{ stateLabel(entryOn()) }}</span>
          </div>
        </div>

        <!-- Rule 1 -->
        <div appCard class="flex flex-col">
          <div appCardHeader class="flex-row items-start justify-between gap-4 space-y-0">
            <div class="flex min-w-0 items-start gap-3">
              <div
                class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-emerald-100 dark:bg-emerald-900/30"
              >
                <svg [appIcon]="Gift" class="h-5 w-5 text-emerald-600 dark:text-emerald-400"></svg>
              </div>
              <div class="min-w-0 space-y-1.5">
                <label appLabel [for]="mockSwitchId" class="text-base font-semibold">
                  Mock → free week
                </label>
                <p appCardDescription>
                  A student who finishes a mock exam is given a personal code worth
                  {{ r.trial_days }} free days, which they redeem from their results page. One free
                  week per student for life, however many codes they hold.
                </p>
              </div>
            </div>
            <app-switch
              [id]="mockSwitchId"
              [checked]="mockOn()"
              [disabled]="busy()"
              (checkedChange)="switched('mock', $event)"
            />
          </div>
          <div appCardContent class="mt-auto">
            <span [class]="stateClass(mockOn())">{{ stateLabel(mockOn()) }}</span>
          </div>
        </div>

        <!-- Rule 2 -->
        <div appCard class="flex flex-col">
          <div appCardHeader class="flex-row items-start justify-between gap-4 space-y-0">
            <div class="flex min-w-0 items-start gap-3">
              <div
                class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-blue-100 dark:bg-blue-900/30"
              >
                <svg [appIcon]="Percent" class="h-5 w-5 text-blue-600 dark:text-blue-400"></svg>
              </div>
              <div class="min-w-0 space-y-1.5">
                <label appLabel [for]="postSwitchId" class="text-base font-semibold">
                  Post-trial discount
                </label>
                <p appCardDescription>
                  A student whose free week or {{ r.entry_trial_hours }}-hour trial has run out is
                  @if (r.post_trial_code) {
                    shown the code
                    <span class="font-mono font-semibold">{{ r.post_trial_code }}</span>: Standard
                    for {{ som(r.post_trial_price_uzs) }} so'm.
                  } @else {
                    offered one personal code for {{ r.post_trial_percent }}% off Standard.
                  }
                </p>
              </div>
            </div>
            <app-switch
              [id]="postSwitchId"
              [checked]="postOn()"
              [disabled]="busy()"
              (checkedChange)="switched('post', $event)"
            />
          </div>
          <div appCardContent class="mt-auto space-y-3">
            <span [class]="stateClass(postOn())">{{ stateLabel(postOn()) }}</span>
            <div class="space-y-1.5">
              <label appLabel [for]="percentInputId">Discount</label>
              <div class="flex items-center gap-2">
                <input
                  appInput
                  type="number"
                  inputmode="numeric"
                  class="w-24"
                  [id]="percentInputId"
                  [attr.min]="percentMin"
                  [attr.max]="percentMax"
                  step="1"
                  [value]="percentDraft()"
                  [disabled]="busy()"
                  (input)="percentDraft.set($any($event.target).value)"
                  (keydown.enter)="savePercent()"
                />
                <span class="text-sm text-muted-foreground">%</span>
                <button appButton size="sm" [disabled]="!canSavePercent()" (click)="savePercent()">
                  {{ saving() === 'percent' ? 'Saving…' : 'Save' }}
                </button>
              </div>
              @if (percentChanged() && percentValue() === null) {
                <p class="text-xs text-destructive">{{ percentError }}</p>
              } @else {
                <p class="text-xs text-muted-foreground">
                  Raising it also raises the unspent offers students already hold, and gives them
                  another 30 days; lowering it never takes an offer back. End free week on the
                  Testers page issues the offer at this percent too, whether the rule is on or off.
                  @if (r.post_trial_code) {
                    While a code is set below, students are shown that code instead.
                  }
                </p>
              }
            </div>
            <div class="space-y-1.5">
              <label appLabel [for]="codeInputId">Promo code students get</label>
              <div class="flex items-center gap-2">
                <input
                  appInput
                  type="text"
                  class="w-44 font-mono uppercase"
                  maxlength="64"
                  autocomplete="off"
                  placeholder="Personal codes"
                  [id]="codeInputId"
                  [value]="codeDraft()"
                  [disabled]="busy()"
                  (input)="codeDraft.set($any($event.target).value)"
                  (keydown.enter)="saveCode()"
                />
                <button appButton size="sm" [disabled]="!canSaveCode()" (click)="saveCode()">
                  {{ saving() === 'code' ? 'Saving…' : 'Save' }}
                </button>
              </div>
              <p class="text-xs text-muted-foreground">
                @if (r.post_trial_code) {
                  Every student is shown {{ r.post_trial_code }}, and the email prints it. Clear
                  the box and save to go back to personal codes.
                } @else {
                  Empty: each student gets their own code at the percent above. For an exact price,
                  make a fixed-amount code on the Codes tab (Standard, for everybody, Max uses set
                  to the number of students) and enter it here.
                }
              </p>
            </div>
          </div>
        </div>
      </div>
    } @else {
      <div class="rounded-2xl border-2 border-dashed border-destructive/30 py-10 text-center">
        <p class="font-semibold text-destructive">Could not load the rules.</p>
        <button appButton variant="outline" size="sm" class="mt-3 gap-1.5" (click)="loadRules()">
          <svg [appIcon]="RefreshCw" class="h-3.5 w-3.5"></svg>
          Try again
        </button>
      </div>
    }

    <!-- The email that tells every pupil about the discount, and the free hours before it -->
    <app-offer-email-card />

    <!-- The pupils in the table below who never pressed Activate, and the email that reminds them -->
    <app-trial-reminder-card (remindersSent)="loadTrials()" />

    @if (trialsLoading()) {
      <div class="space-y-2">
        @for (i of skeletons; track i) {
          <div class="h-16 animate-pulse rounded-xl bg-muted"></div>
        }
      </div>
    } @else if (trialsFailed()) {
      <div class="rounded-2xl border-2 border-dashed border-destructive/30 py-10 text-center">
        <p class="font-semibold text-destructive">Could not load the codes issued so far.</p>
        <button appButton variant="outline" size="sm" class="mt-3 gap-1.5" (click)="loadTrials()">
          <svg [appIcon]="RefreshCw" class="h-3.5 w-3.5"></svg>
          Try again
        </button>
      </div>
    } @else {
      <!-- The free week -->
      <div>
        <div class="mb-2 flex flex-wrap items-end justify-between gap-2">
          <h3 class="flex items-center gap-2 font-semibold">
            <svg [appIcon]="Gift" class="h-4 w-4 text-primary"></svg>
            Free week codes
          </h3>
          <p class="text-xs text-muted-foreground">{{ trials().length }} of {{ trialTotal() }}</p>
        </div>
        @if (trials().length === 0) {
          <div
            class="rounded-2xl border-2 border-dashed border-muted-foreground/20 py-12 text-center"
          >
            <p class="font-semibold text-muted-foreground">Nobody has been given a free week yet</p>
            <p class="mt-1 text-sm text-muted-foreground">
              One is minted when a pupil opens the result of a mock exam.
            </p>
          </div>
        } @else {
          <div appTableWrapper class="rounded-xl border">
            <table appTable>
              <thead appTableHeader class="bg-muted/50">
                <tr appTableRow class="hover:bg-transparent">
                  <th appTableHead class="px-4 font-semibold text-foreground">Code</th>
                  <th appTableHead class="px-4 font-semibold text-foreground">Pupil</th>
                  <th appTableHead class="px-4 font-semibold text-foreground">Minted</th>
                  <th appTableHead class="px-4 font-semibold text-foreground">Claim by</th>
                  <th appTableHead class="px-4 font-semibold text-foreground">Claimed</th>
                  <th appTableHead class="px-4 font-semibold text-foreground">Access ends</th>
                  <th appTableHead class="px-4 font-semibold text-foreground">Emailed</th>
                  <th appTableHead class="px-4 font-semibold text-foreground">Status</th>
                </tr>
              </thead>
              <tbody appTableBody>
                @for (t of trials(); track t.id) {
                  <tr appTableRow class="hover:bg-muted/30">
                    <td appTableCell class="px-4 py-3">
                      <div class="flex items-center gap-2">
                        <span class="font-mono font-bold tracking-wider">{{ t.code }}</span>
                        <button
                          type="button"
                          class="text-muted-foreground transition-colors hover:text-foreground"
                          aria-label="Copy code"
                          (click)="copyCode(t.code)"
                        >
                          <svg [appIcon]="Copy" class="h-3.5 w-3.5"></svg>
                        </button>
                      </div>
                    </td>
                    <td appTableCell class="px-4 py-3">
                      <p class="font-medium">{{ t.full_name || '—' }}</p>
                      <p class="text-xs text-muted-foreground">{{ t.email || '—' }}</p>
                    </td>
                    <td
                      appTableCell
                      class="px-4 py-3 text-muted-foreground"
                      [title]="at(t.created_at)"
                    >
                      {{ day(t.created_at) }}
                    </td>
                    <td
                      appTableCell
                      class="px-4 py-3 text-muted-foreground"
                      [title]="at(t.expires_at)"
                    >
                      {{ day(t.expires_at) }}
                    </td>
                    <td
                      appTableCell
                      class="px-4 py-3 text-muted-foreground"
                      [title]="at(t.used_at)"
                    >
                      {{ day(t.used_at) }}
                    </td>
                    <td
                      appTableCell
                      class="px-4 py-3 text-muted-foreground"
                      [title]="at(t.access_ends_at)"
                    >
                      {{ day(t.access_ends_at) }}
                    </td>
                    <td
                      appTableCell
                      class="px-4 py-3 text-muted-foreground"
                      [title]="at(t.reminded_at)"
                    >
                      {{ day(t.reminded_at) }}
                    </td>
                    <td appTableCell class="px-4 py-3">
                      <span [class]="pillClass(t.status)">{{ trialStatus(t.status) }}</span>
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        }
      </div>

      <!-- The follow-up discount -->
      <div>
        <div class="mb-2 flex flex-wrap items-end justify-between gap-2">
          <h3 class="flex items-center gap-2 font-semibold">
            <svg [appIcon]="Percent" class="h-4 w-4 text-primary"></svg>
            Post-trial offers
          </h3>
          <p class="text-xs text-muted-foreground">{{ offers().length }} of {{ offerTotal() }}</p>
        </div>
        @if (offers().length === 0) {
          <div
            class="rounded-2xl border-2 border-dashed border-muted-foreground/20 py-12 text-center"
          >
            <p class="font-semibold text-muted-foreground">No offers have been issued yet</p>
            <p class="mt-1 text-sm text-muted-foreground">
              One is issued the first time a pupil looks at the platform after their free week has
              run out.
            </p>
          </div>
        } @else {
          <div appTableWrapper class="rounded-xl border">
            <table appTable>
              <thead appTableHeader class="bg-muted/50">
                <tr appTableRow class="hover:bg-transparent">
                  <th appTableHead class="px-4 font-semibold text-foreground">Code</th>
                  <th appTableHead class="px-4 font-semibold text-foreground">Pupil</th>
                  <th appTableHead class="px-4 font-semibold text-foreground">Discount</th>
                  <th appTableHead class="px-4 font-semibold text-foreground">Issued</th>
                  <th appTableHead class="px-4 font-semibold text-foreground">Use by</th>
                  <th appTableHead class="px-4 font-semibold text-foreground">Used</th>
                  <th appTableHead class="px-4 font-semibold text-foreground">Status</th>
                </tr>
              </thead>
              <tbody appTableBody>
                @for (o of offers(); track o.id) {
                  <tr appTableRow class="hover:bg-muted/30">
                    <td appTableCell class="px-4 py-3">
                      <div class="flex items-center gap-2">
                        <span class="font-mono font-bold tracking-wider">{{ o.code }}</span>
                        <button
                          type="button"
                          class="text-muted-foreground transition-colors hover:text-foreground"
                          aria-label="Copy code"
                          (click)="copyCode(o.code)"
                        >
                          <svg [appIcon]="Copy" class="h-3.5 w-3.5"></svg>
                        </button>
                      </div>
                    </td>
                    <td appTableCell class="px-4 py-3">
                      <p class="font-medium">{{ o.full_name || '—' }}</p>
                      <p class="text-xs text-muted-foreground">{{ o.email || '—' }}</p>
                    </td>
                    <td appTableCell class="px-4 py-3 font-semibold text-primary">
                      {{ o.discount_percent }}%
                    </td>
                    <td
                      appTableCell
                      class="px-4 py-3 text-muted-foreground"
                      [title]="at(o.created_at)"
                    >
                      {{ day(o.created_at) }}
                    </td>
                    <td
                      appTableCell
                      class="px-4 py-3 text-muted-foreground"
                      [title]="at(o.expires_at)"
                    >
                      {{ day(o.expires_at) }}
                    </td>
                    <td
                      appTableCell
                      class="px-4 py-3 text-muted-foreground"
                      [title]="at(o.used_at)"
                    >
                      {{ day(o.used_at) }}
                    </td>
                    <td appTableCell class="px-4 py-3">
                      <div class="flex items-center gap-1.5">
                        <span [class]="pillClass(o.status)">{{ offerStatus(o.status) }}</span>
                        @if (o.paid) {
                          <span [class]="paidClass">Paid</span>
                        }
                      </div>
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        }
      </div>

      <!-- What these two tables actually mean -->
      <div appCard class="border-dashed">
        <div appCardContent class="space-y-2 pt-6 text-sm text-muted-foreground">
          <p>
            <span class="font-semibold text-foreground">Claim by is not the end of access.</span>
            A free week code stops being claimable after a fortnight; the free days only start once
            somebody presses Activate, which is what Access ends reports.
            <span class="font-medium">Never claimed</span> means the code was not claimed in time
            and no longer can be.
          </p>
          <p>
            <span class="font-semibold text-foreground">These codes belong to one pupil.</span>
            Nobody else can spend them, which is why neither family appears under All Codes — there
            is nothing an admin can do with a row there. A free-trial code an admin makes is a
            different thing and is listed there. A pupil gets one free week for life however many
            codes they hold, and exactly one post-trial offer after it.
          </p>
          <p>
            <span class="font-semibold text-foreground">The offers are counted twice.</span>
            They are discount codes spent through the ordinary checkout, so they are in the
            Analytics tab's totals and retention figures as well as here.
          </p>
          <p>
            To end somebody's free week early and see what they get next, use
            <span class="font-medium text-foreground">End free week</span> on the
            <a routerLink="/admin/testers" class="font-medium text-primary hover:underline"
              >Testers page</a
            >.
          </p>
        </div>
      </div>
    }

    <!-- Turning a rule on reaches every student at once, so it is asked twice -->
    <app-alert-dialog [open]="confirming() !== null" (openChange)="confirmOpenChanged($event)">
      @if (confirming(); as rule) {
        <div appAlertDialogHeader>
          <h2 appAlertDialogTitle>{{ confirmTitle() }}</h2>
          <p appAlertDialogDescription>{{ confirmBody() }}</p>
          <p appAlertDialogDescription>
            Switching it off later stops new codes, but never takes back the ones already issued.
          </p>
          @if (rule === 'post' && unsavedPercentNote(); as note) {
            <p appAlertDialogDescription class="text-amber-700 dark:text-amber-400">{{ note }}</p>
          }
        </div>
        <div appAlertDialogFooter>
          <button appAlertDialogCancel type="button" (click)="cancelConfirm()">Cancel</button>
          <button appAlertDialogAction type="button" (click)="confirmOn()">Turn on</button>
        </div>
      }
    </app-alert-dialog>
  `,
})
export class PromoCodeTriggersComponent {
  private readonly promo = inject(PromoCodesService);
  private readonly admin = inject(AdminService);
  private readonly auth = inject(AuthStore);
  private readonly toast = inject(ToastService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly Copy = Copy;
  protected readonly FlaskConical = FlaskConical;
  protected readonly Gift = Gift;
  protected readonly Percent = Percent;
  protected readonly RefreshCw = RefreshCw;
  protected readonly Timer = Timer;

  protected readonly skeletons = [1, 2, 3];
  protected readonly mockSwitchId = 'promo-rule-mock-trial';
  protected readonly postSwitchId = 'promo-rule-post-trial';
  protected readonly entrySwitchId = 'promo-rule-entry-trial';
  protected readonly percentInputId = 'promo-rule-post-trial-percent';
  protected readonly codeInputId = 'promo-rule-post-trial-code';
  protected readonly percentMin = PROMO_LIMITS.percent.min;
  protected readonly percentMax = PROMO_LIMITS.percent.max;
  protected readonly percentError =
    'Enter a whole number from ' +
    PROMO_LIMITS.percent.min +
    ' to ' +
    PROMO_LIMITS.percent.max +
    '.';
  protected readonly paidClass = PILL_GREEN;

  // ── The rules ──────────────────────────────────────────────────────────────────────────────

  /** The last answer from the server: what is actually in force. */
  protected readonly rules = signal<PromoRules | null>(null);
  protected readonly rulesLoading = signal(true);

  /**
   * What the switches show. Separate from `rules` because a switch moves the moment it is
   * clicked, before the confirmation or the save; setting these back is what reverts it.
   */
  protected readonly mockOn = signal(false);
  protected readonly postOn = signal(false);
  protected readonly entryOn = signal(false);
  /** The percent box's text, kept as typed so a half-edited value is not rewritten under it. */
  protected readonly percentDraft = signal('');
  /** The shared-code box's text, as typed. */
  protected readonly codeDraft = signal('');

  protected readonly saving = signal<SaveTarget | null>(null);
  /** The rule waiting on "Turn on", or null when no confirmation is showing. */
  protected readonly confirming = signal<RuleKey | null>(null);
  protected readonly busy = computed(() => this.saving() !== null || this.confirming() !== null);

  /** The name behind `updated_by_user_id` once it has been looked up. */
  private readonly updater = signal<{ id: number; name: string } | null>(null);

  protected readonly percentValue = computed(() => {
    const raw = this.percentDraft().trim();
    if (!/^\d+$/.test(raw)) return null;
    const n = Number(raw);
    return n >= PROMO_LIMITS.percent.min && n <= PROMO_LIMITS.percent.max ? n : null;
  });

  protected readonly percentChanged = computed(() => {
    const r = this.rules();
    return !!r && this.percentDraft().trim() !== String(r.post_trial_percent);
  });

  protected readonly canSavePercent = computed(
    () => this.percentChanged() && this.percentValue() !== null && !this.busy(),
  );

  protected readonly canSaveCode = computed(() => {
    const r = this.rules();
    return !!r && !this.busy() && this.codeDraft().trim().toUpperCase() !== (r.post_trial_code ?? '');
  });

  /** "Last changed 24 Oct 2026, 23:59 (Tashkent) by you". Null until somebody has saved. */
  protected readonly lastChanged = computed(() => {
    const r = this.rules();
    if (!r?.updated_at) return null;
    const text = 'Last changed ' + formatTashkent(r.updated_at) + ' (Tashkent time)';
    const id = r.updated_by_user_id;
    if (id === null) return text;
    if (id === this.auth.user()?.id) return text + ' by you';
    const known = this.updater();
    return text + ' by ' + (known && known.id === id ? known.name : 'admin #' + id);
  });

  protected readonly confirmTitle = computed(() => {
    const rule = this.confirming();
    if (rule === 'mock') return 'Give every student the free week?';
    if (rule === 'entry') return 'Give every student ' + (this.rules()?.entry_trial_hours ?? 24) + ' free hours?';
    return 'Offer every student the post-trial discount?';
  });

  protected readonly confirmBody = computed(() => {
    const r = this.rules();
    if (!r) return '';
    if (this.confirming() === 'mock') {
      return (
        'From their next request, every student who finishes a mock exam is given a ' +
        r.trial_days +
        '-day free-week code — not just the testers. No deploy is involved.'
      );
    }
    if (this.confirming() === 'entry') {
      return (
        'The next time each student opens the platform — every account, old or new, not just the ' +
        'testers — they get ' +
        r.entry_trial_hours +
        ' hours of Standard, once. Students with a plan running get it when the plan ends.'
      );
    }
    return (
      'From their next request, every student whose free week or ' +
      r.entry_trial_hours +
      '-hour trial has run out is offered ' +
      r.post_trial_percent +
      '% off Standard — not just the testers. No deploy is involved.'
    );
  });

  /** Turning the offer on uses the saved percent; say so if the box holds something else. */
  protected readonly unsavedPercentNote = computed(() => {
    const r = this.rules();
    const typed = this.percentValue();
    if (!r || !this.percentChanged() || typed === null) return null;
    return (
      'The ' +
      typed +
      '% in the box has not been saved. Offers use ' +
      r.post_trial_percent +
      '% until you save it.'
    );
  });

  // ── The tables ─────────────────────────────────────────────────────────────────────────────

  protected readonly trials = signal<AdminTrialCode[]>([]);
  protected readonly trialTotal = signal(0);
  protected readonly offers = signal<AdminPersonalOffer[]>([]);
  protected readonly offerTotal = signal(0);
  protected readonly trialsLoading = signal(true);
  /** Kept apart from "empty": a failed load must not read as "nobody has had a free week". */
  protected readonly trialsFailed = signal(false);

  constructor() {
    this.loadRules();
    this.loadTrials();
  }

  protected loadRules(): void {
    this.rulesLoading.set(true);
    this.promo
      .rules()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (rules) => {
          this.rulesLoading.set(false);
          this.apply(rules, true, true);
        },
        error: () => this.rulesLoading.set(false),
      });
  }

  protected loadTrials(): void {
    this.trialsLoading.set(true);
    this.trialsFailed.set(false);
    this.promo
      .trials()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (data) => {
          this.trials.set(data.trials);
          this.trialTotal.set(data.trial_total);
          this.offers.set(data.offers);
          this.offerTotal.set(data.offer_total);
          this.trialsLoading.set(false);
        },
        error: () => {
          this.trialsLoading.set(false);
          this.trialsFailed.set(true);
        },
      });
  }

  /**
   * A switch was clicked. Off saves at once; On waits for the confirmation. The on-screen value
   * follows the click either way, so that setting it back later is a change the switch sees.
   */
  protected switched(rule: RuleKey, on: boolean): void {
    this.shown(rule).set(on);
    if (this.busy()) {
      this.revert();
      return;
    }
    if (on) this.confirming.set(rule);
    else this.save(rule, switchChange(rule, false));
  }

  protected confirmOn(): void {
    const rule = this.confirming();
    if (rule === null) return;
    this.confirming.set(null);
    this.save(rule, switchChange(rule, true));
  }

  protected cancelConfirm(): void {
    this.confirming.set(null);
    this.revert();
  }

  /** Escape closes the dialog from the inside; that is a Cancel. */
  protected confirmOpenChanged(open: boolean): void {
    if (!open && this.confirming() !== null) this.cancelConfirm();
  }

  protected savePercent(): void {
    const percent = this.percentValue();
    if (!this.canSavePercent() || percent === null) return;
    this.save('percent', { post_trial_percent: percent });
  }

  protected saveCode(): void {
    if (!this.canSaveCode()) return;
    this.save('code', { post_trial_code: this.codeDraft().trim() || null });
  }

  /** 9900 as "9 900". */
  protected som(n: number): string {
    return n.toLocaleString('en-US').replace(/,/g, '\u00a0');
  }

  private save(target: SaveTarget, change: Partial<PromoRulesUpdateBody>): void {
    const base = this.rules();
    if (!base || this.saving() !== null) return;
    const body: PromoRulesUpdateBody = {
      mock_trial_enabled: base.mock_trial_enabled,
      post_trial_enabled: base.post_trial_enabled,
      post_trial_percent: base.post_trial_percent,
      entry_trial_enabled: base.entry_trial_enabled,
      ...change,
    };
    this.saving.set(target);
    this.promo
      .saveRules(body)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (saved) => {
          this.saving.set(null);
          this.apply(saved, target === 'percent', target === 'code');
          this.toast.toast(savedToast(target, saved));
        },
        error: (err: unknown) => {
          this.saving.set(null);
          this.revert(target === 'percent');
          if (target === 'code') this.codeDraft.set(this.rules()?.post_trial_code ?? '');
          this.toast.toast({
            variant: 'destructive',
            title: 'Could not save the rule',
            description: apiErrorMessage(err, '') || undefined,
          });
        },
      });
  }

  /**
   * Take the server's answer as the truth. The percent box is only overwritten on the first load
   * and after its own save, so flipping a switch does not wipe a percent still being typed.
   */
  private apply(rules: PromoRules, resetPercent: boolean, resetCode = false): void {
    this.rules.set(rules);
    this.mockOn.set(rules.mock_trial_enabled);
    this.postOn.set(rules.post_trial_enabled);
    this.entryOn.set(rules.entry_trial_enabled);
    if (resetPercent) this.percentDraft.set(String(rules.post_trial_percent));
    if (resetCode) this.codeDraft.set(rules.post_trial_code ?? '');
    this.lookUpUpdater(rules.updated_by_user_id);
  }

  /** Put the controls back to what the server last said is in force. */
  private revert(percent = false): void {
    const r = this.rules();
    if (!r) return;
    this.mockOn.set(r.mock_trial_enabled);
    this.postOn.set(r.post_trial_enabled);
    this.entryOn.set(r.entry_trial_enabled);
    if (percent) this.percentDraft.set(String(r.post_trial_percent));
  }

  private shown(rule: RuleKey) {
    return rule === 'mock' ? this.mockOn : rule === 'entry' ? this.entryOn : this.postOn;
  }

  /**
   * The rules row stores an id, not a name. Another admin's name is worth one request; failing
   * that, "admin #12" still says it was not you.
   */
  private lookUpUpdater(id: number | null): void {
    if (id === null || id === this.auth.user()?.id || this.updater()?.id === id) return;
    this.admin
      .getUser(id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (u) => this.updater.set({ id, name: u.full_name || u.email }),
        error: () => undefined,
      });
  }

  protected stateLabel(on: boolean): string {
    return on ? 'On · every student' : 'Off · testers only';
  }

  protected stateClass(on: boolean): string {
    return on ? PILL_GREEN : PILL_MUTED;
  }

  protected copyCode(code: string): void {
    this.promo.copyCode(code);
  }

  /** The date alone in the cell, as the old tables showed it; the hover title has the time. */
  protected day(value: string | null): string {
    return formatTashkent(value, { time: false });
  }

  protected at(value: string | null): string {
    return value ? formatTashkent(value) + ' (Tashkent)' : '';
  }

  protected trialStatus(status: AdminTrialCode['status']): string {
    return TRIAL_STATUS_LABELS[status];
  }

  protected offerStatus(status: AdminPersonalOffer['status']): string {
    return OFFER_STATUS_LABELS[status];
  }

  /** One pill for both tables: what the state means is the same in either. */
  protected pillClass(status: AdminTrialCode['status'] | AdminPersonalOffer['status']): string {
    if (status === 'running') return PILL_GREEN;
    if (status === 'lapsed' || status === 'expired') return PILL_RED;
    if (status === 'unclaimed' || status === 'unused') return PILL_BLUE;
    return PILL_MUTED;
  }
}

/** The one field a switch writes. */
function switchChange(rule: RuleKey, on: boolean): Partial<PromoRulesUpdateBody> {
  if (rule === 'mock') return { mock_trial_enabled: on };
  if (rule === 'entry') return { entry_trial_enabled: on };
  return { post_trial_enabled: on };
}

/** What a save changed, said in the words of the card it came from. */
function savedToast(target: SaveTarget, r: PromoRules): { title: string; description: string } {
  if (target === 'code') {
    return r.post_trial_code
      ? {
          title: 'Students now get ' + r.post_trial_code,
          description:
            'Standard for ' + r.post_trial_price_uzs.toLocaleString('en-US').replace(/,/g, '\u00a0') + " so'm, shown on the dashboard and printed in the email.",
        }
      : {
          title: 'Back to personal codes',
          description: 'Each student is minted their own code at ' + r.post_trial_percent + '% off Standard.',
        };
  }
  if (target === 'percent') {
    return {
      title: 'Post-trial discount set to ' + r.post_trial_percent + '%',
      description: 'New offers use it, and unspent offers below it are raised the next time they are shown.',
    };
  }
  if (target === 'entry') {
    return r.entry_trial_enabled
      ? {
          title: r.entry_trial_hours + '-hour trial is on',
          description: 'Every student gets it the next time they open the platform.',
        }
      : {
          title: r.entry_trial_hours + '-hour trial is off',
          description: 'Only testers get it now. Hours already given still run out as normal.',
        };
  }
  if (target === 'mock') {
    return r.mock_trial_enabled
      ? {
          title: 'Mock → free week is on',
          description: 'Every student who finishes a mock now gets the free-week code.',
        }
      : {
          title: 'Mock → free week is off',
          description: 'Only testers get it now. Codes already issued still work.',
        };
  }
  return r.post_trial_enabled
    ? {
        title: 'Post-trial discount is on',
        description:
          'Every student whose free time has ended is now offered ' +
          r.post_trial_percent +
          '% off Standard.',
      }
    : {
        title: 'Post-trial discount is off',
        description: 'Only testers are offered it now. Offers already made still work.',
      };
}

import { Component, computed, effect, inject, input, model, signal } from '@angular/core';
import { AlertTriangle, Copy, Loader2, Lock, Tag } from 'lucide';
import { Badge, Button, DIALOG, Icon, Progress, TABLE } from '@ui';
import { apiErrorMessage } from '@core/api/api-error';
import { TIER_LABELS, type SubscriptionTier } from '@core/payments/payment.service';
import { formatTashkent } from '@lib/tashkent-time';
import {
  PromoCodesService,
  SCOPE_LABELS,
  STATUS_LABELS,
  audienceLabel,
  daysLeftLabel,
  formatTiyin,
  statusClass,
  targetDeleted,
  typeBadge,
  usesLabel,
  usesPercent,
} from './promo-codes.service';
import type { PromoCodeDetail, PromoCodeRedemptionRow } from './promo-codes.types';

const ORDER_STATUS: Record<string, { label: string; tone: string }> = {
  paid: {
    label: 'Paid',
    tone: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400',
  },
  pending: {
    label: 'Pending',
    tone: 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400',
  },
  cancelled: {
    label: 'Cancelled',
    tone: 'bg-red-100 text-red-600 dark:bg-red-900/30 dark:text-red-400',
  },
};

function orderPill(status: string | null): { label: string; class: string } {
  const known = status ? ORDER_STATUS[status] : undefined;
  return {
    label: known?.label ?? status ?? 'Unknown',
    class: 'rounded-full px-2 py-0.5 text-xs ' + (known?.tone ?? 'bg-muted text-muted-foreground'),
  };
}

/**
 * One admin code in full: every field the list abbreviates, then who spent it.
 *
 * The list row already has the fields, but not the redemptions ledger, so this fetches
 * GET /promo-codes/:id every time it opens rather than trusting a copy the shell may have
 * loaded before the last spend. A pupil's own minted code answers 404; the shell only opens
 * this on admin codes, and the error box covers the rest.
 *
 *   <app-promo-code-details [codeId]="detailsId()" [(open)]="detailsOpen" />
 */
@Component({
  selector: 'app-promo-code-details',
  imports: [Badge, Button, Icon, Progress, ...DIALOG, ...TABLE],
  template: `
    <app-dialog [(open)]="open" class="flex max-h-[90vh] max-w-3xl flex-col overflow-hidden">
      <div appDialogHeader>
        <h2 appDialogTitle class="flex items-center gap-2">
          <svg [appIcon]="Tag" class="h-5 w-5 text-primary"></svg>
          Code details
        </h2>
        <p appDialogDescription>Every date and time here is Tashkent time.</p>
      </div>

      <div class="-mx-6 min-h-0 flex-1 space-y-5 overflow-y-auto px-6">
        @if (error(); as e) {
          <div
            class="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive"
          >
            <svg [appIcon]="AlertTriangle" class="mt-0.5 h-4 w-4 shrink-0"></svg>
            <span>{{ e }}</span>
          </div>
        }

        @if (view(); as v) {
          <div class="flex flex-wrap items-center gap-3">
            <span class="break-all font-mono text-2xl font-bold tracking-widest">
              {{ v.d.code }}
            </span>
            <button
              appButton
              type="button"
              variant="ghost"
              size="icon"
              class="h-8 w-8"
              title="Copy the code"
              (click)="copy(v.d.code)"
            >
              <svg [appIcon]="Copy" class="h-4 w-4"></svg>
              <span class="sr-only">Copy the code</span>
            </button>
            <span [class]="v.statusClass">{{ v.status }}</span>
            @if (loading()) {
              <svg [appIcon]="Loader2" class="h-4 w-4 animate-spin text-muted-foreground"></svg>
            }
          </div>

          @if (v.d.description) {
            <p class="text-sm text-muted-foreground">{{ v.d.description }}</p>
          }

          @if (v.d.in_use) {
            <p class="flex items-start gap-2 rounded-lg bg-muted p-3 text-xs text-muted-foreground">
              <svg [appIcon]="Lock" class="mt-0.5 h-3.5 w-3.5 shrink-0"></svg>
              This code has been used, so its name, type, value, plan and audience are fixed. It
              cannot be deleted, only switched off.
            </p>
          }

          @if (v.targetDeleted) {
            <p
              class="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-900/60 dark:bg-amber-900/20 dark:text-amber-300"
            >
              <svg [appIcon]="AlertTriangle" class="mt-0.5 h-3.5 w-3.5 shrink-0"></svg>
              The pupil, group or learning centre this code was for has been deleted, so nobody can
              use it now.
            </p>
          }

          <dl class="grid grid-cols-1 gap-x-6 gap-y-4 text-sm sm:grid-cols-2">
            <div>
              <dt class="text-xs text-muted-foreground">Type</dt>
              <dd class="mt-1">
                <span appBadge variant="outline" [class]="v.badge.class">{{ v.badge.label }}</span>
              </dd>
            </div>
            <div>
              <dt class="text-xs text-muted-foreground">Audience</dt>
              <dd class="mt-1 font-medium">{{ v.audience }}</dd>
            </div>
            <div>
              <dt class="text-xs text-muted-foreground">Plan</dt>
              <dd class="mt-1 font-medium">{{ v.plan }}</dd>
            </div>
            <div>
              <dt class="text-xs text-muted-foreground">Uses</dt>
              <dd class="mt-1 space-y-1.5">
                <p class="font-medium tabular-nums">{{ v.uses }}</p>
                <app-progress [value]="v.usesPercent" class="h-1.5" />
              </dd>
            </div>
            <div>
              <dt class="text-xs text-muted-foreground">Per pupil</dt>
              <dd class="mt-1 font-medium">{{ v.perPupil }}</dd>
            </div>
            <div>
              <dt class="text-xs text-muted-foreground">Switch</dt>
              <dd class="mt-1 font-medium">{{ v.d.is_active ? 'On' : 'Off' }}</dd>
            </div>
            <div>
              <dt class="text-xs text-muted-foreground">Starts</dt>
              <dd class="mt-1 font-medium">{{ v.starts }}</dd>
            </div>
            <div>
              <dt class="text-xs text-muted-foreground">Ends</dt>
              <dd class="mt-1 font-medium">{{ v.ends }}</dd>
            </div>
            <div>
              <dt class="text-xs text-muted-foreground">Created</dt>
              <dd class="mt-1 font-medium">{{ v.created }}</dd>
            </div>
            <div>
              <dt class="text-xs text-muted-foreground">Last used</dt>
              <dd class="mt-1 font-medium">{{ v.lastUsed }}</dd>
            </div>
          </dl>

          <section class="space-y-2">
            <div>
              <h3 class="font-semibold">Redemptions</h3>
              <p class="text-xs text-muted-foreground">
                {{ v.countLabel }} A use a cancelled payment gave back keeps its row, greyed, with
                the date it was released.
              </p>
            </div>

            @if (v.rows.length === 0) {
              <p class="rounded-xl border py-8 text-center text-sm text-muted-foreground">
                Nobody has used this code yet.
              </p>
            } @else {
              <div appTableWrapper class="rounded-xl border">
                <table appTable>
                  <thead appTableHeader class="bg-muted/50">
                    <tr appTableRow>
                      <th appTableHead class="px-3">Pupil</th>
                      <th appTableHead class="px-3">Redeemed</th>
                      <th appTableHead class="px-3">Released</th>
                      <th appTableHead class="px-3">Order</th>
                      <th appTableHead class="px-3 text-right">Amount</th>
                    </tr>
                  </thead>
                  <tbody appTableBody>
                    @for (row of v.rows; track row.r.id) {
                      <tr
                        appTableRow
                        [class]="row.released ? 'opacity-60' : ''"
                        [attr.title]="row.released ? 'Given back by a cancelled payment' : null"
                      >
                        <td appTableCell class="px-3 py-2.5">
                          <p class="font-medium" [class.italic]="row.r.user_id === null">
                            {{ row.pupil }}
                          </p>
                          @if (row.email) {
                            <p class="text-xs text-muted-foreground">{{ row.email }}</p>
                          }
                        </td>
                        <td appTableCell class="whitespace-nowrap px-3 py-2.5">
                          {{ row.redeemedAt }}
                        </td>
                        <td
                          appTableCell
                          class="whitespace-nowrap px-3 py-2.5 text-muted-foreground"
                        >
                          {{ row.releasedAt }}
                        </td>
                        <td appTableCell class="whitespace-nowrap px-3 py-2.5">
                          @if (row.order; as o) {
                            <span class="mr-2 font-mono text-xs">#{{ row.r.order_id }}</span>
                            <span [class]="o.class">{{ o.label }}</span>
                          } @else {
                            <span class="text-muted-foreground">{{ row.noOrder }}</span>
                          }
                        </td>
                        <td appTableCell class="whitespace-nowrap px-3 py-2.5 text-right">
                          @if (row.amount) {
                            <p class="font-medium tabular-nums">{{ row.amount }}</p>
                            <p class="text-xs text-muted-foreground">{{ row.amountNote }}</p>
                          } @else {
                            <span class="text-muted-foreground">—</span>
                          }
                        </td>
                      </tr>
                    }
                  </tbody>
                </table>
              </div>
            }
          </section>
        } @else if (loading()) {
          <div class="flex h-48 items-center justify-center text-muted-foreground">
            <svg [appIcon]="Loader2" class="h-6 w-6 animate-spin"></svg>
            <span class="sr-only">Loading…</span>
          </div>
        }
      </div>

      <div appDialogFooter>
        <button appButton type="button" variant="outline" appDialogClose>Close</button>
      </div>
    </app-dialog>
  `,
})
export class PromoCodeDetailsComponent {
  private readonly promo = inject(PromoCodesService);

  /** Two-way: the shell opens it, the dialog's own close button and Escape shut it. */
  readonly open = model(false);
  /** The admin code to show. Read only while open, so the shell may leave it set after closing. */
  readonly codeId = input<number | null>(null);

  protected readonly AlertTriangle = AlertTriangle;
  protected readonly Copy = Copy;
  protected readonly Loader2 = Loader2;
  protected readonly Lock = Lock;
  protected readonly Tag = Tag;

  private readonly detail = signal<PromoCodeDetail | null>(null);
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);

  /**
   * The last answer, but only while it is for the code asked about: reopening on the same code
   * shows it at once while the fresh copy loads, and a different code never flashes the old one.
   */
  private readonly current = computed(() => {
    const d = this.detail();
    return d && d.id === this.codeId() ? d : null;
  });

  /** Every cell spelled once, here, rather than by template calls on each change detection. */
  protected readonly view = computed(() => {
    const d = this.current();
    if (!d) return null;
    const shown = d.redemptions.length;
    return {
      d,
      status: STATUS_LABELS[d.status],
      statusClass: statusClass(d.status),
      badge: typeBadge(d),
      audience: audienceLabel(d),
      targetDeleted: targetDeleted(d),
      plan: SCOPE_LABELS[d.scope],
      // An uncapped code is the original single-use kind; "0 / 1" alone reads like a typo.
      uses: usesLabel(d) + (d.max_uses === null ? ' · single-use' : ''),
      usesPercent: usesPercent(d),
      perPupil:
        d.per_user_limit === 1
          ? 'Once per pupil'
          : 'Up to ' + d.per_user_limit + ' times per pupil',
      starts: d.starts_at ? formatTashkent(d.starts_at) : 'From the moment it was created',
      ends: d.expires_at
        ? formatTashkent(d.expires_at) + ' · ' + daysLeftLabel(d.expires_at)
        : 'No end date',
      created: formatTashkent(d.created_at),
      lastUsed: d.used_at ? formatTashkent(d.used_at) : 'Never',
      countLabel:
        d.redemption_total > shown
          ? 'Showing the ' + shown + ' most recent of ' + d.redemption_total + '.'
          : 'Every redemption, newest first.',
      rows: d.redemptions.map((r) => this.row(r, d)),
    };
  });

  constructor() {
    // Fetch on every open, not once: the point of the dialog is who has spent the code, and
    // that changes while the list sits there. Closing (or switching code) drops the request.
    effect((onCleanup) => {
      const id = this.codeId();
      if (!this.open() || id === null) return;
      this.loading.set(true);
      this.error.set(null);
      const sub = this.promo.detail(id).subscribe({
        next: (d) => {
          this.detail.set(d);
          this.loading.set(false);
        },
        error: (err: unknown) => {
          this.error.set(apiErrorMessage(err, 'Could not load this code.'));
          this.loading.set(false);
        },
      });
      onCleanup(() => sub.unsubscribe());
    });
  }

  private row(r: PromoCodeRedemptionRow, d: PromoCodeDetail) {
    const plan = r.plan ? TIER_LABELS[r.plan as SubscriptionTier] : undefined;
    const discount = r.discount_tiyin ? '−' + formatTiyin(r.discount_tiyin) : '';
    return {
      r,
      released: r.released_at !== null,
      // The ledger row outlives the account; the spend still happened.
      pupil:
        r.user_id === null ? 'Deleted account' : r.full_name || r.email || 'Pupil #' + r.user_id,
      email: r.user_id !== null && r.full_name ? r.email : null,
      redeemedAt: formatTashkent(r.redeemed_at),
      releasedAt: formatTashkent(r.released_at),
      order: r.order_id !== null ? orderPill(r.order_status) : null,
      // A trial code never makes an order: redeeming it is the free days themselves.
      noOrder: d.discount_type === 'trial' ? 'Free days, no payment' : '—',
      amount: r.amount_tiyin !== null ? formatTiyin(r.amount_tiyin) : null,
      amountNote: [plan, discount].filter(Boolean).join(' · '),
    };
  }

  protected copy(code: string): void {
    this.promo.copyCode(code);
  }
}

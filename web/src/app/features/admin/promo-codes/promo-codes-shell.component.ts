import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import type { Subscription } from 'rxjs';
import { CircleCheck, RefreshCw, Repeat, Tag, Wallet } from 'lucide';
import { Button, CARD, Icon, TABS } from '@ui';
import { apiErrorMessage } from '@core/api/api-error';
import { PromoCodeCreateModalComponent } from './promo-code-create-modal.component';
import { PromoCodeDetailsComponent } from './promo-code-details.component';
import { PromoCodeTriggersComponent } from './promo-code-triggers.component';
import { PromoCodesAnalyticsComponent } from './promo-codes-analytics.component';
import { PromoCodesListComponent } from './promo-codes-list.component';
import { PromoCodesService, formatTiyin } from './promo-codes.service';
import type { AdminPromoCode, PromoCodeStats } from './promo-codes.types';

function count(n: number): string {
  return n.toLocaleString('en-US');
}

/**
 * `/admin/promo-codes`: the KPI cards, then three tabs — All Codes, Automatic Rules, Analytics.
 *
 * The shell holds the only copy of the codes and of GET /promo-codes/stats. The list, the modal
 * and the analytics tab draw from it and hand back what the server answered, so after any write
 * the row is upserted here and the cards are re-read, and no two parts of the page can disagree.
 * The Automatic Rules tab shares none of this state and loads its own.
 *
 * `app-tabs-content` projects its content, and projected components are created with the shell
 * whether or not their tab is showing. The list is left that way on purpose — its filters survive
 * a tab switch — but the rules tab and the charts sit behind an `@if` on the tab: the rules are
 * re-read each time they are opened (another admin may have flipped a switch), and Chart.js
 * measures its canvas when the chart is built, which a hidden tab cannot give it.
 */
@Component({
  selector: 'app-promo-codes-shell',
  imports: [
    Button,
    Icon,
    ...CARD,
    ...TABS,
    PromoCodeCreateModalComponent,
    PromoCodeDetailsComponent,
    PromoCodeTriggersComponent,
    PromoCodesAnalyticsComponent,
    PromoCodesListComponent,
  ],
  host: { class: 'block space-y-6' },
  template: `
    <div>
      <h1 class="flex items-center gap-2 text-2xl font-bold">
        <svg [appIcon]="Tag" class="h-6 w-6 text-primary"></svg>
        Promo Codes
      </h1>
      <p class="mt-1 text-muted-foreground">
        Discount and free-trial codes, the rules that hand them out, and what they earned
      </p>
    </div>

    <!-- KPI cards: always visible, so the page is worth something before any click -->
    @if (kpi(); as k) {
      <div class="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <div appCard>
          <div appCardHeader class="flex flex-row items-center justify-between pb-2">
            <h3 appCardTitle class="text-sm font-medium text-muted-foreground">Codes created</h3>
            <div
              class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-blue-100 dark:bg-blue-900/30"
            >
              <svg [appIcon]="Tag" class="h-5 w-5 text-blue-600 dark:text-blue-400"></svg>
            </div>
          </div>
          <div appCardContent>
            <p class="text-3xl font-bold">{{ k.total }}</p>
            <p class="mt-1 text-xs text-muted-foreground">{{ k.totalNote }}</p>
          </div>
        </div>

        <div appCard>
          <div appCardHeader class="flex flex-row items-center justify-between pb-2">
            <h3 appCardTitle class="text-sm font-medium text-muted-foreground">Used up</h3>
            <div
              class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-emerald-100 dark:bg-emerald-900/30"
            >
              <svg
                [appIcon]="CircleCheck"
                class="h-5 w-5 text-emerald-600 dark:text-emerald-400"
              ></svg>
            </div>
          </div>
          <div appCardContent>
            <p class="text-3xl font-bold">{{ k.used }}</p>
            <p class="mt-1 text-xs text-muted-foreground">{{ k.usedNote }}</p>
          </div>
        </div>

        <div appCard>
          <div appCardHeader class="flex flex-row items-center justify-between pb-2">
            <h3 appCardTitle class="text-sm font-medium text-muted-foreground">
              Earned with a code
            </h3>
            <div
              class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-orange-100 dark:bg-orange-900/30"
            >
              <svg [appIcon]="Wallet" class="h-5 w-5 text-orange-600 dark:text-orange-400"></svg>
            </div>
          </div>
          <div appCardContent>
            <p class="break-all text-xl font-bold leading-tight">{{ k.revenue }}</p>
            <p class="mt-1 text-xs text-muted-foreground">{{ k.revenueNote }}</p>
          </div>
        </div>

        <div appCard>
          <div appCardHeader class="flex flex-row items-center justify-between pb-2">
            <h3 appCardTitle class="text-sm font-medium text-muted-foreground">
              Paid again afterwards
            </h3>
            <div
              class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-purple-100 dark:bg-purple-900/30"
            >
              <svg [appIcon]="Repeat" class="h-5 w-5 text-purple-600 dark:text-purple-400"></svg>
            </div>
          </div>
          <div appCardContent>
            <p class="text-3xl font-bold">
              {{ k.returned
              }}<span class="text-lg font-medium text-muted-foreground"
                >/{{ k.redeemedUsers }}</span
              >
            </p>
            <p class="mt-1 text-xs text-muted-foreground">{{ k.gapNote }}</p>
          </div>
        </div>
      </div>
    } @else if (statsLoading()) {
      <div class="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        @for (i of kpiSkeletons; track i) {
          <div class="h-[7.5rem] animate-pulse rounded-xl bg-muted"></div>
        }
      </div>
    } @else {
      <div
        class="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed px-4 py-3 text-sm text-muted-foreground"
      >
        <span>The figures could not be loaded.</span>
        <button appButton variant="outline" size="sm" class="gap-2" (click)="loadStats()">
          <svg [appIcon]="RefreshCw" class="h-4 w-4"></svg>
          Retry
        </button>
      </div>
    }

    <app-tabs [(value)]="tab">
      <div appTabsList>
        <button appTabsTrigger value="codes">All Codes</button>
        <button appTabsTrigger value="rules">Automatic Rules</button>
        <button appTabsTrigger value="analytics">Analytics</button>
      </div>

      <app-tabs-content value="codes" class="mt-4">
        @if (codesError(); as message) {
          <div
            class="rounded-2xl border-2 border-dashed border-muted-foreground/20 py-12 text-center"
          >
            <p class="font-semibold text-muted-foreground">Could not load the promo codes</p>
            <p class="mt-1 text-sm text-muted-foreground">{{ message }}</p>
            <button appButton variant="outline" class="mt-4 gap-2" (click)="loadCodes()">
              <svg [appIcon]="RefreshCw" class="h-4 w-4"></svg>
              Retry
            </button>
          </div>
        } @else {
          <app-promo-codes-list
            [codes]="codes()"
            [loading]="codesLoading()"
            (create)="openCreate()"
            (edit)="openEdit($event)"
            (details)="openDetails($event)"
            (changed)="upsert($event)"
            (removed)="drop($event)"
          />
        }
      </app-tabs-content>

      <app-tabs-content value="rules" class="mt-4">
        @if (tab() === 'rules') {
          <app-promo-code-triggers />
        }
      </app-tabs-content>

      <app-tabs-content value="analytics" class="mt-4">
        @if (tab() === 'analytics') {
          <app-promo-codes-analytics
            [stats]="stats()"
            [loading]="statsLoading()"
            (details)="openDetails($event)"
          />
        }
      </app-tabs-content>
    </app-tabs>

    <app-promo-code-create-modal [(open)]="modalOpen" [code]="editing()" (saved)="upsert($event)" />
    <app-promo-code-details [codeId]="detailsId()" [(open)]="detailsOpen" />
  `,
})
export class PromoCodesShellComponent {
  private readonly promo = inject(PromoCodesService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly CircleCheck = CircleCheck;
  protected readonly RefreshCw = RefreshCw;
  protected readonly Repeat = Repeat;
  protected readonly Tag = Tag;
  protected readonly Wallet = Wallet;

  protected readonly kpiSkeletons = [1, 2, 3, 4];

  /** `codes`, `rules` or `analytics`; typed string because `app-tabs` binds a `model<string>`. */
  protected readonly tab = signal<string>('codes');

  protected readonly codes = signal<AdminPromoCode[]>([]);
  protected readonly codesLoading = signal(true);
  protected readonly codesError = signal<string | null>(null);

  protected readonly stats = signal<PromoCodeStats | null>(null);
  protected readonly statsLoading = signal(true);

  /** The code the modal edits, or null for a new one. Read by the modal only as it opens. */
  protected readonly editing = signal<AdminPromoCode | null>(null);
  protected readonly modalOpen = signal(false);

  /** Left set after the dialog closes; the dialog only reads it while open. */
  protected readonly detailsId = signal<number | null>(null);
  protected readonly detailsOpen = signal(false);

  /** A write refreshes the figures; a newer refresh supersedes the one still in flight. */
  private statsRequest: Subscription | null = null;

  /** Every card's strings, spelled once per answer rather than on each change detection. */
  protected readonly kpi = computed(() => {
    const s = this.stats();
    if (!s) return null;
    const { codes, money, retention } = s;
    const gap = retention.avg_gap_days;
    return {
      total: count(codes.total),
      totalNote:
        count(codes.active) +
        ' redeemable now · ' +
        count(codes.expired) +
        ' expired with uses left',
      used: count(codes.used),
      usedNote:
        (codes.total === 0 ? '0%' : Math.round((codes.used / codes.total) * 100) + '%') +
        ' of every code made here',
      revenue: formatTiyin(money.revenue_tiyin),
      revenueNote:
        count(money.paid_orders) +
        ' paid orders · ' +
        formatTiyin(money.discount_tiyin) +
        ' given away',
      returned: count(retention.paid_again_after_expiry),
      redeemedUsers: count(retention.redeemed_users),
      gapNote:
        gap === null
          ? 'Renewed once the discount ran out'
          : 'On average ' + gap + ' days after it ended',
    };
  });

  constructor() {
    this.loadCodes();
    this.loadStats();
  }

  protected loadCodes(): void {
    this.codesLoading.set(true);
    this.codesError.set(null);
    this.promo
      .list()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (codes) => {
          this.codes.set(codes);
          this.codesLoading.set(false);
        },
        error: (err: unknown) => {
          this.codesError.set(apiErrorMessage(err, 'Please try again in a moment.'));
          this.codesLoading.set(false);
        },
      });
  }

  /** The figures on screen stay put while a refresh is out, so the cards never blink empty. */
  protected loadStats(): void {
    this.statsRequest?.unsubscribe();
    this.statsLoading.set(true);
    this.statsRequest = this.promo
      .stats()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (data) => {
          this.stats.set(data);
          this.statsLoading.set(false);
        },
        error: () => this.statsLoading.set(false),
      });
  }

  protected openCreate(): void {
    this.editing.set(null);
    this.modalOpen.set(true);
  }

  protected openEdit(code: AdminPromoCode): void {
    this.editing.set(code);
    this.modalOpen.set(true);
  }

  protected openDetails(id: number): void {
    this.detailsId.set(id);
    this.detailsOpen.set(true);
  }

  /**
   * The server's row after a create, an edit or a switch. A new code goes to the top, where the
   * newest-first list would have put it; an existing one is replaced where it stands.
   */
  protected upsert(row: AdminPromoCode): void {
    this.codes.update((list) => {
      const at = list.findIndex((c) => c.id === row.id);
      if (at === -1) return [row, ...list];
      const next = list.slice();
      next[at] = row;
      return next;
    });
    this.loadStats();
  }

  protected drop(id: number): void {
    this.codes.update((list) => list.filter((c) => c.id !== id));
    this.loadStats();
  }
}

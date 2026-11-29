import { Component, DestroyRef, computed, inject, input, output, signal } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  Copy,
  Eye,
  FilterX,
  MoreHorizontal,
  Pencil,
  Plus,
  PowerOff,
  Search,
  Tag,
  Trash2,
  TriangleAlert,
  type IconNode,
} from 'lucide';
import {
  ALERT_DIALOG,
  Badge,
  Button,
  DROPDOWN_MENU,
  Icon,
  Input,
  Progress,
  Select,
  Switch,
  TABLE,
  ToastService,
  type SelectOption,
} from '@ui';
import { apiErrorMessage } from '@core/api/api-error';
import { formatTashkent, isPast } from '@lib/tashkent-time';
import {
  PromoCodesService,
  SCOPE_LABELS,
  STATUS_LABELS,
  audienceLabel,
  daysLeftLabel,
  matchesAudience,
  matchesStatus,
  statusClass,
  targetDeleted,
  typeBadge,
  usesLabel,
  usesPercent,
  type AudienceFilter,
  type PromoTypeBadge,
  type StatusFilter,
} from './promo-codes.service';
import type { AdminPromoCode } from './promo-codes.types';

const STATUS_OPTIONS: SelectOption[] = [
  { value: 'all', label: 'All statuses' },
  { value: 'active', label: 'Active' },
  { value: 'expired', label: 'Expired' },
];

const AUDIENCE_OPTIONS: SelectOption[] = [
  { value: 'all', label: 'All audiences' },
  { value: 'public', label: 'Public' },
  { value: 'individual', label: 'Individual' },
  { value: 'group', label: 'Group' },
];

const EXPIRED_BADGE =
  'border-transparent bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400';

/** A spent-out code's bar turns amber, the same colour as its Exhausted pill. */
const FULL_BAR = 'h-1.5 bg-amber-500/20 [&>div]:bg-amber-500';
const BAR = 'h-1.5';

/** Every string a row shows, worked out once per list change rather than per change detection. */
interface CodeRow {
  code: AdminPromoCode;
  badge: PromoTypeBadge;
  /** `Pro only`, `Standard only`, or empty for a code that fits either plan. */
  scopeNote: string;
  audience: string;
  audienceDeleted: boolean;
  uses: string;
  usesPercent: number;
  barClass: string;
  /** `Up to 3 per pupil`, or empty for the usual once each. */
  perUserNote: string;
  expired: boolean;
  endsLabel: string;
  endsDate: string;
  /** `Starts 24 Oct 2026, 09:00` while the window has not opened. */
  startsNote: string;
  /** What the switch shows: the admin's click while it is in flight, the server's row after. */
  active: boolean;
  busy: boolean;
  statusLabel: string;
  statusClass: string;
  removeLabel: string;
  removeIcon: IconNode;
  /** In use and already off: there is nothing left for the menu's last item to do. */
  removeDisabled: boolean;
}

function httpStatus(err: unknown): number | null {
  return err instanceof HttpErrorResponse ? err.status : null;
}

/**
 * The All Codes tab: filters, then one row per admin code.
 *
 * The list itself belongs to the shell, which also refreshes the KPI cards. This component only
 * sends the switch and delete requests and hands back what the server answered — `changed` with
 * the row as it now is, `removed` with the id of a code that no longer exists — so the shell's
 * copy is the only one and the table can never disagree with the cards.
 */
@Component({
  selector: 'app-promo-codes-list',
  imports: [
    Badge,
    Button,
    Icon,
    Input,
    Progress,
    Select,
    Switch,
    ...TABLE,
    ...DROPDOWN_MENU,
    ...ALERT_DIALOG,
  ],
  host: { class: 'block space-y-4' },
  template: `
    <!-- Filters -->
    <div class="flex flex-col gap-3 sm:flex-row sm:items-center">
      <div class="relative flex-1">
        <svg
          [appIcon]="Search"
          class="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
        ></svg>
        <input
          appInput
          type="search"
          class="pl-9 font-mono uppercase placeholder:font-sans placeholder:normal-case"
          placeholder="Search by code"
          aria-label="Search by code"
          [value]="search()"
          (input)="search.set($any($event.target).value)"
        />
      </div>
      <!-- Bound ids, so they land on the comboboxes and not on the app-select hosts too. -->
      <label class="sr-only" for="promo-status-filter">Filter by status</label>
      <app-select
        class="w-full sm:w-40"
        [id]="'promo-status-filter'"
        [options]="statusOptions"
        [value]="statusFilter()"
        (valueChange)="setStatusFilter($event)"
      />
      <label class="sr-only" for="promo-audience-filter">Filter by audience</label>
      <app-select
        class="w-full sm:w-44"
        [id]="'promo-audience-filter'"
        [options]="audienceOptions"
        [value]="audienceFilter()"
        (valueChange)="setAudienceFilter($event)"
      />
      <button appButton type="button" class="gap-2" (click)="create.emit()">
        <svg [appIcon]="Plus" class="h-4 w-4"></svg>
        New code
      </button>
    </div>

    @if (loading() && codes().length === 0) {
      <div class="space-y-2">
        @for (i of skeletons; track i) {
          <div class="h-14 animate-pulse rounded-xl bg-muted"></div>
        }
      </div>
    } @else if (codes().length === 0) {
      <div class="rounded-2xl border-2 border-dashed border-muted-foreground/20 py-16 text-center">
        <svg [appIcon]="Tag" class="mx-auto mb-3 h-10 w-10 text-muted-foreground/40"></svg>
        <p class="font-semibold text-muted-foreground">No promo codes yet</p>
        <p class="mt-1 text-sm text-muted-foreground">
          A code can be for everybody, one class, a learning centre or a single pupil.
        </p>
        <button
          appButton
          type="button"
          variant="outline"
          class="mt-4 gap-2"
          (click)="create.emit()"
        >
          <svg [appIcon]="Plus" class="h-4 w-4"></svg>
          Create the first code
        </button>
      </div>
    } @else {
      <p class="text-xs text-muted-foreground">{{ countLabel() }}</p>

      <div appTableWrapper class="rounded-xl border">
        <table appTable>
          <thead appTableHeader class="bg-muted/50">
            <tr appTableRow class="hover:bg-transparent">
              <th appTableHead class="px-4">Code</th>
              <th appTableHead class="px-4">Type</th>
              <th appTableHead class="px-4">Audience</th>
              <th appTableHead class="px-4">Used / limit</th>
              <th appTableHead class="px-4">Ends</th>
              <th appTableHead class="px-4">Active</th>
              <th appTableHead class="px-4">Status</th>
              <th appTableHead class="w-12 px-4"><span class="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody appTableBody>
            @for (r of rows(); track r.code.id) {
              <tr appTableRow>
                <td appTableCell class="px-4 py-3">
                  <div class="flex items-center gap-2">
                    <span class="font-mono font-bold tracking-widest">{{ r.code.code }}</span>
                    <button
                      type="button"
                      class="text-muted-foreground transition-colors hover:text-foreground"
                      title="Copy"
                      aria-label="Copy code"
                      (click)="copy(r.code.code)"
                    >
                      <svg [appIcon]="Copy" class="h-3.5 w-3.5"></svg>
                    </button>
                  </div>
                  @if (r.code.description) {
                    <p
                      class="mt-0.5 max-w-[16rem] truncate text-xs text-muted-foreground"
                      [title]="r.code.description"
                    >
                      {{ r.code.description }}
                    </p>
                  }
                </td>

                <td appTableCell class="whitespace-nowrap px-4 py-3">
                  <span appBadge variant="outline" [class]="r.badge.class">{{
                    r.badge.label
                  }}</span>
                  @if (r.scopeNote) {
                    <p class="mt-1 text-xs text-muted-foreground">{{ r.scopeNote }}</p>
                  }
                </td>

                <td appTableCell class="px-4 py-3">
                  @if (r.audienceDeleted) {
                    <span
                      class="flex items-center gap-1 text-amber-700 dark:text-amber-400"
                      title="Its target has been deleted, so nobody can use this code"
                    >
                      <svg [appIcon]="TriangleAlert" class="h-3.5 w-3.5 shrink-0"></svg>
                      {{ r.audience }}
                    </span>
                  } @else {
                    {{ r.audience }}
                  }
                </td>

                <td appTableCell class="px-4 py-3">
                  <div class="w-28 space-y-1">
                    <p class="text-xs font-medium tabular-nums">{{ r.uses }}</p>
                    <app-progress [value]="r.usesPercent" [class]="r.barClass" />
                    @if (r.perUserNote) {
                      <p class="text-xs text-muted-foreground">{{ r.perUserNote }}</p>
                    }
                  </div>
                </td>

                <td appTableCell class="whitespace-nowrap px-4 py-3">
                  @if (r.expired) {
                    <span appBadge variant="outline" [class]="expiredBadge">{{ r.endsLabel }}</span>
                  } @else {
                    <span class="text-sm">{{ r.endsLabel }}</span>
                  }
                  @if (r.endsDate) {
                    <p class="mt-0.5 text-xs text-muted-foreground">{{ r.endsDate }}</p>
                  }
                  @if (r.startsNote) {
                    <p class="mt-0.5 text-xs text-blue-600 dark:text-blue-400">
                      {{ r.startsNote }}
                    </p>
                  }
                </td>

                <td appTableCell class="px-4 py-3">
                  <label class="inline-flex">
                    <span class="sr-only">Active</span>
                    <app-switch
                      [checked]="r.active"
                      [disabled]="r.busy"
                      (checkedChange)="setActive(r.code, $event)"
                    />
                  </label>
                </td>

                <td appTableCell class="whitespace-nowrap px-4 py-3">
                  <span [class]="r.statusClass">{{ r.statusLabel }}</span>
                </td>

                <td appTableCell class="px-4 py-3 text-right">
                  <app-dropdown-menu align="end" contentClass="w-44">
                    <button
                      appDropdownTrigger
                      appButton
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label="Code actions"
                    >
                      <svg [appIcon]="MoreHorizontal" class="h-4 w-4"></svg>
                    </button>
                    <button appDropdownMenuItem type="button" (click)="details.emit(r.code.id)">
                      <svg [appIcon]="Eye"></svg>
                      Details
                    </button>
                    <button appDropdownMenuItem type="button" (click)="edit.emit(r.code)">
                      <svg [appIcon]="Pencil"></svg>
                      Edit
                    </button>
                    <button appDropdownMenuItem type="button" (click)="copy(r.code.code)">
                      <svg [appIcon]="Copy"></svg>
                      Copy
                    </button>
                    <app-dropdown-menu-separator />
                    <button
                      appDropdownMenuItem
                      type="button"
                      class="text-destructive hover:text-destructive focus:text-destructive"
                      [disabled]="r.removeDisabled"
                      (click)="askRemove(r.code)"
                    >
                      <svg [appIcon]="r.removeIcon"></svg>
                      {{ r.removeLabel }}
                    </button>
                  </app-dropdown-menu>
                </td>
              </tr>
            } @empty {
              <tr appTableRow class="hover:bg-transparent">
                <td appTableCell colspan="8" class="px-4 py-12 text-center">
                  <p class="text-sm text-muted-foreground">No codes match these filters.</p>
                  <button
                    appButton
                    type="button"
                    variant="ghost"
                    size="sm"
                    class="mt-2 gap-2"
                    (click)="clearFilters()"
                  >
                    <svg [appIcon]="FilterX" class="h-4 w-4"></svg>
                    Clear filters
                  </button>
                </td>
              </tr>
            }
          </tbody>
        </table>
      </div>
    }

    <app-alert-dialog [(open)]="confirmOpen">
      @if (pending()) {
        <div appAlertDialogHeader>
          <h2 appAlertDialogTitle>{{ confirmTitle() }}</h2>
          @if (mode() === 'delete') {
            <p appAlertDialogDescription>
              Nobody has used this code, so deleting it loses no payment and no history. It cannot
              be undone.
            </p>
          } @else {
            <p appAlertDialogDescription>
              This code has already been used, so it cannot be deleted — the orders that carry it
              are the record of what pupils paid. Deactivating it stops anyone spending it from now
              on. It stays in the list with its history, and the Active switch turns it back on.
            </p>
            @if (raceNote(); as note) {
              <p
                class="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:bg-amber-900/20 dark:text-amber-300"
              >
                {{ note }}
              </p>
            }
          }
        </div>
        <div appAlertDialogFooter>
          <button
            appAlertDialogCancel
            type="button"
            [disabled]="working()"
            (click)="confirmOpen.set(false)"
          >
            Cancel
          </button>
          <button
            appAlertDialogAction
            type="button"
            [class]="confirmClass()"
            [disabled]="working()"
            (click)="confirm()"
          >
            {{ confirmLabel() }}
          </button>
        </div>
      }
    </app-alert-dialog>
  `,
})
export class PromoCodesListComponent {
  private readonly promos = inject(PromoCodesService);
  private readonly toast = inject(ToastService);
  private readonly destroyRef = inject(DestroyRef);

  /** Every admin code, as the shell holds it. */
  readonly codes = input.required<AdminPromoCode[]>();
  /** The first load is still running; shows skeletons instead of the empty state. */
  readonly loading = input(false);

  /** Open the create modal. */
  readonly create = output<void>();
  /** Open the edit modal on this code. */
  readonly edit = output<AdminPromoCode>();
  /** Open the details dialog on this code's id. */
  readonly details = output<number>();
  /** The server's row after a switch or a deactivation — upsert it by id. */
  readonly changed = output<AdminPromoCode>();
  /** This id is gone: deleted here, or found already deleted by somebody else. */
  readonly removed = output<number>();

  protected readonly Copy = Copy;
  protected readonly Eye = Eye;
  protected readonly FilterX = FilterX;
  protected readonly MoreHorizontal = MoreHorizontal;
  protected readonly Pencil = Pencil;
  protected readonly Plus = Plus;
  protected readonly Search = Search;
  protected readonly Tag = Tag;
  protected readonly TriangleAlert = TriangleAlert;

  protected readonly skeletons = [1, 2, 3];
  protected readonly statusOptions = STATUS_OPTIONS;
  protected readonly audienceOptions = AUDIENCE_OPTIONS;
  protected readonly expiredBadge = EXPIRED_BADGE;

  protected readonly search = signal('');
  protected readonly statusFilter = signal<StatusFilter>('all');
  protected readonly audienceFilter = signal<AudienceFilter>('all');

  /**
   * The value each switch was set to while its request is out. The switch flips itself the
   * moment it is clicked, so without this its `[checked]` binding would never change value and
   * Angular would have nothing to write back when a failed request needs the old state shown.
   */
  private readonly overrides = signal<ReadonlyMap<number, boolean>>(new Map());
  /** Ids with a toggle in flight; their switch waits, so two answers cannot land out of order. */
  private readonly busy = signal<ReadonlySet<number>>(new Set());

  protected readonly filtersActive = computed(
    () =>
      this.search().trim() !== '' ||
      this.statusFilter() !== 'all' ||
      this.audienceFilter() !== 'all',
  );

  private readonly filtered = computed(() => {
    // Codes are stored upper-case, so the box is matched the way the server would read it.
    const term = this.search().trim().toUpperCase();
    const status = this.statusFilter();
    const audience = this.audienceFilter();
    return this.codes().filter(
      (c) =>
        (!term || c.code.includes(term)) &&
        matchesStatus(c, status) &&
        matchesAudience(c, audience),
    );
  });

  protected readonly rows = computed<CodeRow[]>(() => {
    const overrides = this.overrides();
    const busy = this.busy();
    // Read once per recompute: a tab left open overnight is refreshed by the next list change.
    const now = Date.now();
    return this.filtered().map((c) => {
      const percent = usesPercent(c);
      const expired = isPast(c.expires_at, now);
      return {
        code: c,
        badge: typeBadge(c),
        scopeNote: c.scope === 'all' ? '' : SCOPE_LABELS[c.scope] + ' only',
        audience: audienceLabel(c),
        audienceDeleted: targetDeleted(c),
        uses: usesLabel(c),
        usesPercent: percent,
        barClass: percent >= 100 ? FULL_BAR : BAR,
        perUserNote: c.per_user_limit > 1 ? 'Up to ' + c.per_user_limit + ' per pupil' : '',
        expired,
        endsLabel: daysLeftLabel(c.expires_at, now),
        endsDate: c.expires_at ? formatTashkent(c.expires_at) : '',
        startsNote:
          c.starts_at && !isPast(c.starts_at, now) ? 'Starts ' + formatTashkent(c.starts_at) : '',
        active: overrides.get(c.id) ?? c.is_active,
        busy: busy.has(c.id),
        statusLabel: STATUS_LABELS[c.status],
        statusClass: statusClass(c.status),
        removeLabel: c.in_use ? 'Deactivate' : 'Delete',
        removeIcon: c.in_use ? PowerOff : Trash2,
        removeDisabled: c.in_use && !c.is_active,
      };
    });
  });

  protected readonly countLabel = computed(() => {
    const total = this.codes().length;
    const noun = total === 1 ? ' code' : ' codes';
    if (!this.filtersActive()) return total + noun;
    return 'Showing ' + this.rows().length + ' of ' + total + noun;
  });

  // ------------------------------------------------------------------------------------------
  // Delete / Deactivate confirmation
  // ------------------------------------------------------------------------------------------

  protected readonly pending = signal<AdminPromoCode | null>(null);
  protected readonly confirmOpen = signal(false);
  /** Decided when the dialog opens, and switched to Deactivate if the server says it is in use. */
  protected readonly mode = signal<'delete' | 'deactivate'>('delete');
  /** The server's refusal, when the code was spent between the list loading and the press. */
  protected readonly raceNote = signal<string | null>(null);
  protected readonly working = signal(false);

  protected readonly confirmTitle = computed(() => {
    const code = this.pending()?.code ?? '';
    return (this.mode() === 'delete' ? 'Delete ' : 'Deactivate ') + code + '?';
  });

  protected readonly confirmLabel = computed(() => {
    if (this.mode() === 'delete') return this.working() ? 'Deleting…' : 'Delete';
    return this.working() ? 'Deactivating…' : 'Deactivate';
  });

  protected readonly confirmClass = computed(() =>
    this.mode() === 'delete'
      ? 'bg-destructive text-destructive-foreground hover:bg-destructive/90'
      : '',
  );

  protected setStatusFilter(value: string | null): void {
    this.statusFilter.set(value === 'active' || value === 'expired' ? value : 'all');
  }

  protected setAudienceFilter(value: string | null): void {
    this.audienceFilter.set(
      value === 'public' || value === 'individual' || value === 'group' ? value : 'all',
    );
  }

  protected clearFilters(): void {
    this.search.set('');
    this.statusFilter.set('all');
    this.audienceFilter.set('all');
  }

  protected copy(code: string): void {
    this.promos.copyCode(code);
  }

  /** The switch: sends the value it now shows, so a stray second click cannot undo the first. */
  protected setActive(code: AdminPromoCode, active: boolean): void {
    this.sendToggle(code, active);
  }

  protected askRemove(code: AdminPromoCode): void {
    if (code.in_use && !code.is_active) return;
    this.pending.set(code);
    this.mode.set(code.in_use ? 'deactivate' : 'delete');
    this.raceNote.set(null);
    this.confirmOpen.set(true);
  }

  protected confirm(): void {
    const code = this.pending();
    if (!code || this.working()) return;
    if (this.mode() === 'delete') this.delete(code);
    else this.deactivate(code);
  }

  private delete(code: AdminPromoCode): void {
    this.working.set(true);
    this.promos
      .remove(code.id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.working.set(false);
          this.confirmOpen.set(false);
          this.removed.emit(code.id);
          this.toast.toast({ title: 'Promo code deleted', description: code.code });
        },
        error: (err: unknown) => {
          this.working.set(false);
          const status = httpStatus(err);
          if (status === 404) {
            this.confirmOpen.set(false);
            this.gone(code);
            return;
          }
          if (status === 400) {
            // The only 400 a delete gives is "in use": somebody spent it after the list loaded.
            // The dialog turns into the action that is still possible instead of dead-ending.
            this.mode.set('deactivate');
            this.raceNote.set(
              apiErrorMessage(err, 'This code has been used since the list loaded.'),
            );
            return;
          }
          this.confirmOpen.set(false);
          this.toast.toast({
            variant: 'destructive',
            title: 'Could not delete',
            description: apiErrorMessage(err, '') || undefined,
          });
        },
      });
  }

  private deactivate(code: AdminPromoCode): void {
    this.working.set(true);
    this.sendToggle(code, false, (row) => {
      this.working.set(false);
      this.confirmOpen.set(false);
      if (row) this.toast.toast({ title: 'Promo code deactivated', description: row.code });
    });
  }

  /**
   * One toggle request, shown optimistically. Success hands the server's row to the shell before
   * the override is dropped — both in the same tick, so the switch never flickers back — and the
   * row brings the recomputed status with it. Failure drops the override, which puts the switch
   * back where the server still has it.
   */
  private sendToggle(
    code: AdminPromoCode,
    active: boolean,
    after?: (row: AdminPromoCode | null) => void,
  ): void {
    if (this.busy().has(code.id)) {
      // The switch's own request is still out and will settle the row; just release the dialog.
      after?.(null);
      return;
    }
    this.busy.update((ids) => new Set(ids).add(code.id));
    this.overrides.update((map) => new Map(map).set(code.id, active));

    this.promos
      .toggle(code.id, active)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (row) => {
          this.changed.emit(row);
          this.settle(code.id);
          after?.(row);
        },
        error: (err: unknown) => {
          this.settle(code.id);
          after?.(null);
          if (httpStatus(err) === 404) {
            this.gone(code);
            return;
          }
          this.toast.toast({
            variant: 'destructive',
            title: active ? 'Could not switch the code on' : 'Could not switch the code off',
            description: apiErrorMessage(err, '') || undefined,
          });
        },
      });
  }

  private settle(id: number): void {
    this.overrides.update((map) => {
      const next = new Map(map);
      next.delete(id);
      return next;
    });
    this.busy.update((ids) => {
      const next = new Set(ids);
      next.delete(id);
      return next;
    });
  }

  /** Another admin deleted it first. The list is wrong, not the request, so drop the row. */
  private gone(code: AdminPromoCode): void {
    this.removed.emit(code.id);
    this.toast.toast({ title: 'That code no longer exists', description: code.code });
  }
}

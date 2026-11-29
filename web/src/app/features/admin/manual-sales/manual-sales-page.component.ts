import {
  Component,
  DestroyRef,
  type WritableSignal,
  computed,
  inject,
  signal,
} from '@angular/core';
import { takeUntilDestroyed, toObservable } from '@angular/core/rxjs-interop';
import { catchError, debounceTime, map, of, switchMap } from 'rxjs';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  Eye,
  EyeOff,
  FileSpreadsheet,
  MonitorSmartphone,
  Plus,
  Receipt,
  RefreshCw,
  Search,
  SlidersHorizontal,
  TriangleAlert,
  Wallet,
  X,
} from 'lucide';
import {
  Badge,
  Button,
  CARD,
  Icon,
  Input,
  Label,
  POPOVER,
  Select,
  type SelectOption,
  TABLE,
  ToastService,
} from '@ui';
import { AdminService } from '@core/admin';
import { apiErrorMessage } from '@core/api/api-error';
import { formatTashkent } from '@lib/tashkent-time';
import { ManualSaleCredentialsComponent } from './manual-sale-credentials.component';
import { ManualSaleFormComponent } from './manual-sale-form.component';
import {
  ManualSalesService,
  PLAN_CODE_LABELS,
  METHOD_CODE_LABELS,
  UZ_REGIONS,
  formatPhone,
  formatSom,
  maskPhone,
} from './manual-sales.service';
import type {
  ManualSaleCreateResult,
  ManualSaleDateField,
  ManualSaleList,
  ManualSaleListQuery,
  ManualSaleMethodCode,
  ManualSalePlanCode,
  ManualSaleRow,
  ManualSaleSort,
  ManualSaleSource,
} from './manual-sales.types';

const PAGE_SIZE = 25;
/** Every select's "no filter" value; the query drops it. */
const ALL = 'all';

/** The ledger's filters as the page holds them, before they become a query. */
interface Filters {
  source: ManualSaleSource;
  plan: ManualSalePlanCode | typeof ALL;
  method: ManualSaleMethodCode | typeof ALL;
  dateField: ManualSaleDateField;
  dateFrom: string;
  dateTo: string;
  operator: string;
}

const DEFAULT_FILTERS: Filters = {
  source: 'all',
  plan: ALL,
  method: ALL,
  dateField: 'recorded_on',
  dateFrom: '',
  dateTo: '',
  operator: ALL,
};

/** One settled request: the page it answered, or why there is none. */
interface Loaded {
  list: ManualSaleList | null;
  error: string | null;
}

/** The largest sum the ledger's `amount_uzs` column holds; the API refuses a bound past it. */
const INT4_MAX = 2_147_483_647;

/**
 * A whole number of so'm typed by hand, the ways a sum is written here: `450000`, `450 000`,
 * `450.000`, `450,000`, `450 000 so'm` - and so'm with whichever apostrophe the keyboard gave:
 * ' ’ ʼ ʻ ‘ or a backtick. A dot or comma counts only as a thousands separator, so
 * `1.5` is not quietly read as 15. Anything else, or a sum past what the column holds, is no
 * bound - and the hint under the boxes says so.
 */
function parseSom(raw: string): number | undefined {
  // `\s` takes the no-break spaces (U+00A0, U+202F) a copied, formatted sum carries too.
  const text = raw
    .trim()
    .replace(/\s*(so['’ʼʻ‘`]?m|сўм|сум)$/i, '')
    .replace(/\s/g, '');
  if (!/^\d+$/.test(text) && !/^\d{1,3}([,.'’]\d{3})+$/.test(text)) return undefined;
  const n = Number(text.replace(/\D/g, ''));
  return n <= INT4_MAX ? n : undefined;
}

/**
 * `/admin/manual-sales`: every sale made by hand, from the panel and from the imported
 * "Manual selling" sheet, in one table with every column the sheet had.
 *
 * The typed filters — search, region, district, school, status, the two amounts — wait 300 ms
 * after the last keystroke; the selects and dates apply at once. Every filter change goes back to
 * page 1. The search term lives in a signal and never in the URL: the path is what the crash
 * beacon reports, and a pupil's phone number must not ride along in it.
 *
 * Phones are masked until the row's eye is pressed — this page is a list of pupils' numbers, and
 * it gets read over shoulders and on projectors.
 */
@Component({
  selector: 'app-manual-sales-page',
  imports: [
    Badge,
    Button,
    Icon,
    Input,
    Label,
    Select,
    ...CARD,
    ...POPOVER,
    ...TABLE,
    ManualSaleFormComponent,
    ManualSaleCredentialsComponent,
  ],
  host: { class: 'block' },
  template: `
    <div class="mx-auto space-y-6 p-6">
      <!-- Header -->
      <div class="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 class="text-2xl font-bold tracking-tight">{{ text.title }}</h1>
          <p class="text-muted-foreground">{{ text.subtitle }}</p>
        </div>
        <button appButton class="gap-2" (click)="formOpen.set(true)">
          <svg [appIcon]="Plus" class="h-4 w-4"></svg>
          {{ text.newSale }}
        </button>
      </div>

      <!-- Totals: everything the filters match, not only this page -->
      <div class="grid gap-4 sm:grid-cols-3">
        <div appCard>
          <div appCardContent class="flex items-center gap-4 pt-6">
            <div class="rounded-lg bg-primary/10 p-2.5 text-primary">
              <svg [appIcon]="Wallet" class="h-5 w-5"></svg>
            </div>
            <div class="min-w-0">
              <p class="text-sm text-muted-foreground">{{ text.totalAll }}</p>
              <p class="truncate text-xl font-semibold tabular-nums">{{ totalAll() }}</p>
              <p class="text-xs text-muted-foreground">{{ countLine() }}</p>
            </div>
          </div>
        </div>
        <div appCard>
          <div appCardContent class="flex items-center gap-4 pt-6">
            <div class="rounded-lg bg-emerald-500/10 p-2.5 text-emerald-700 dark:text-emerald-400">
              <svg [appIcon]="MonitorSmartphone" class="h-5 w-5"></svg>
            </div>
            <div class="min-w-0">
              <p class="text-sm text-muted-foreground">{{ text.totalPanel }}</p>
              <p class="truncate text-xl font-semibold tabular-nums">{{ totalPanel() }}</p>
            </div>
          </div>
        </div>
        <div appCard>
          <div appCardContent class="flex items-center gap-4 pt-6">
            <div class="rounded-lg bg-amber-500/10 p-2.5 text-amber-700 dark:text-amber-400">
              <svg [appIcon]="FileSpreadsheet" class="h-5 w-5"></svg>
            </div>
            <div class="min-w-0">
              <p class="text-sm text-muted-foreground">{{ text.totalSheet }}</p>
              <p class="truncate text-xl font-semibold tabular-nums">{{ totalSheet() }}</p>
            </div>
          </div>
        </div>
      </div>

      <!-- Filters -->
      <div appCard>
        <div appCardContent class="space-y-4 pt-6">
          <div class="flex flex-col gap-3 sm:flex-row">
            <div class="relative flex-1">
              <svg
                [appIcon]="Search"
                class="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
              ></svg>
              <input
                appInput
                class="pl-10"
                autocomplete="off"
                [attr.aria-label]="text.searchLabel"
                [placeholder]="text.searchPlaceholder"
                [value]="searchDraft()"
                (input)="searchDraft.set($any($event.target).value)"
              />
            </div>
            <div class="flex gap-2">
              <app-popover [(open)]="moreOpen" align="end" contentClass="w-80 max-w-[calc(100vw-2rem)]">
                <button appPopoverTrigger appButton type="button" variant="outline" class="gap-2">
                  <svg [appIcon]="SlidersHorizontal" class="h-4 w-4"></svg>
                  {{ text.moreFilters }}
                  @if (moreCount() > 0) {
                    <span appBadge variant="secondary" class="px-1.5">{{ moreCount() }}</span>
                  }
                </button>

                <div class="space-y-3">
                  <div class="space-y-1.5">
                    <label appLabel for="ms-region">{{ text.region }}</label>
                    <input
                      appInput
                      id="ms-region"
                      list="ms-region-list"
                      autocomplete="off"
                      [value]="regionDraft()"
                      (input)="regionDraft.set($any($event.target).value)"
                    />
                    <datalist id="ms-region-list">
                      @for (r of regions; track r) {
                        <option [value]="r"></option>
                      }
                    </datalist>
                  </div>
                  <div class="space-y-1.5">
                    <label appLabel for="ms-district">{{ text.district }}</label>
                    <input
                      appInput
                      id="ms-district"
                      autocomplete="off"
                      [value]="districtDraft()"
                      (input)="districtDraft.set($any($event.target).value)"
                    />
                  </div>
                  <div class="space-y-1.5">
                    <label appLabel for="ms-school">{{ text.school }}</label>
                    <input
                      appInput
                      id="ms-school"
                      autocomplete="off"
                      [value]="schoolDraft()"
                      (input)="schoolDraft.set($any($event.target).value)"
                    />
                  </div>
                  <div class="space-y-1.5">
                    <label appLabel for="ms-status">{{ text.status }}</label>
                    <input
                      appInput
                      id="ms-status"
                      autocomplete="off"
                      [placeholder]="text.statusPlaceholder"
                      [value]="statusDraft()"
                      (input)="statusDraft.set($any($event.target).value)"
                    />
                  </div>
                  @if (adminOptions(); as options) {
                    <div class="space-y-1.5">
                      <label appLabel for="ms-operator">{{ text.operator }}</label>
                      <app-select
                        id="ms-operator"
                        [options]="options"
                        [value]="filters().operator"
                        (valueChange)="setFilter('operator', $event ?? ALL)"
                      />
                    </div>
                  }
                  <div class="space-y-1.5">
                    <span appLabel>{{ text.amount }}</span>
                    <div class="flex items-center gap-2">
                      <input
                        appInput
                        inputmode="numeric"
                        autocomplete="off"
                        class="tabular-nums"
                        [attr.aria-label]="text.amountMin"
                        [placeholder]="text.amountMin"
                        [value]="amountMinDraft()"
                        [attr.aria-invalid]="amountMinBad() || null"
                        (input)="amountMinDraft.set($any($event.target).value)"
                      />
                      <span class="text-muted-foreground">–</span>
                      <input
                        appInput
                        inputmode="numeric"
                        autocomplete="off"
                        class="tabular-nums"
                        [attr.aria-label]="text.amountMax"
                        [placeholder]="text.amountMax"
                        [value]="amountMaxDraft()"
                        [attr.aria-invalid]="amountMaxBad() || null"
                        (input)="amountMaxDraft.set($any($event.target).value)"
                      />
                    </div>
                    @if (amountMinBad() || amountMaxBad()) {
                      <p class="text-xs text-destructive">{{ text.amountInvalid }}</p>
                    }
                  </div>
                </div>
              </app-popover>
              @if (hasFilters()) {
                <button appButton type="button" variant="ghost" class="gap-2" (click)="clearFilters()">
                  <svg [appIcon]="X" class="h-4 w-4"></svg>
                  {{ text.clear }}
                </button>
              }
            </div>
          </div>

          <div class="flex flex-wrap items-end gap-3">
            <div class="space-y-1.5">
              <label appLabel for="ms-source" class="text-xs text-muted-foreground">{{ text.source }}</label>
              <app-select
                id="ms-source"
                class="w-40"
                [options]="sourceOptions"
                [value]="filters().source"
                (valueChange)="setFilter('source', $any($event ?? 'all'))"
              />
            </div>
            <div class="space-y-1.5">
              <label appLabel for="ms-plan" class="text-xs text-muted-foreground">{{ text.plan }}</label>
              <app-select
                id="ms-plan"
                class="w-36"
                [options]="planOptions"
                [value]="filters().plan"
                (valueChange)="setFilter('plan', $any($event ?? ALL))"
              />
            </div>
            <div class="space-y-1.5">
              <label appLabel for="ms-method" class="text-xs text-muted-foreground">{{ text.method }}</label>
              <app-select
                id="ms-method"
                class="w-44"
                [options]="methodOptions"
                [value]="filters().method"
                (valueChange)="setFilter('method', $any($event ?? ALL))"
              />
            </div>
            <div class="space-y-1.5">
              <label appLabel for="ms-date-field" class="text-xs text-muted-foreground">{{
                text.dateField
              }}</label>
              <app-select
                id="ms-date-field"
                class="w-44"
                [options]="dateFieldOptions"
                [value]="filters().dateField"
                (valueChange)="setFilter('dateField', $any($event ?? 'recorded_on'))"
              />
            </div>
            <div class="space-y-1.5">
              <label appLabel for="ms-date-from" class="text-xs text-muted-foreground">{{ text.from }}</label>
              <input
                appInput
                id="ms-date-from"
                type="date"
                class="w-40"
                [value]="filters().dateFrom"
                (change)="setFilter('dateFrom', $any($event.target).value)"
              />
            </div>
            <div class="space-y-1.5">
              <label appLabel for="ms-date-to" class="text-xs text-muted-foreground">{{ text.to }}</label>
              <input
                appInput
                id="ms-date-to"
                type="date"
                class="w-40"
                [value]="filters().dateTo"
                (change)="setFilter('dateTo', $any($event.target).value)"
              />
            </div>
          </div>
        </div>
      </div>

      <!-- Ledger -->
      <div appCard>
        <div appCardHeader>
          <h2 appCardTitle class="flex items-center gap-2">
            <svg [appIcon]="Receipt" class="h-5 w-5"></svg>
            {{ text.ledger }}
            @if (list(); as l) {
              <span appBadge variant="secondary">{{ l.total }}</span>
            }
          </h2>
        </div>
        <div appCardContent class="p-0">
          @if (error(); as message) {
            <div class="mx-6 mb-6 flex flex-col items-center gap-3 rounded-xl border border-destructive/40 bg-destructive/5 px-6 py-10 text-center">
              <svg [appIcon]="TriangleAlert" class="h-6 w-6 text-destructive"></svg>
              <div>
                <p class="font-medium">{{ text.loadFailed }}</p>
                <p class="text-sm text-muted-foreground">{{ message }}</p>
              </div>
              <button appButton type="button" variant="outline" class="gap-2" (click)="reload()">
                <svg [appIcon]="RefreshCw" class="h-4 w-4"></svg>
                {{ text.retry }}
              </button>
            </div>
          } @else if (!list()) {
            <div class="space-y-2 px-6 pb-6" aria-busy="true">
              @for (n of skeletonRows; track n) {
                <div class="h-14 animate-pulse rounded-xl bg-muted"></div>
              }
            </div>
          } @else if (rows().length === 0) {
            <div class="mx-6 mb-6 flex flex-col items-center gap-3 rounded-xl border border-dashed px-6 py-12 text-center">
              <svg [appIcon]="Receipt" class="h-8 w-8 text-muted-foreground"></svg>
              @if (hasFilters()) {
                <p class="font-medium">{{ text.noMatch }}</p>
                <button appButton type="button" variant="outline" (click)="clearFilters()">
                  {{ text.clearFilters }}
                </button>
              } @else {
                <div>
                  <p class="font-medium">{{ text.emptyTitle }}</p>
                  <p class="text-sm text-muted-foreground">{{ text.emptyBody }}</p>
                </div>
                <button appButton type="button" class="gap-2" (click)="formOpen.set(true)">
                  <svg [appIcon]="Plus" class="h-4 w-4"></svg>
                  {{ text.newSale }}
                </button>
              }
            </div>
          } @else {
            <div
              appTableWrapper
              class="overflow-x-auto border-t transition-opacity"
              [class.opacity-60]="loading()"
              [attr.aria-busy]="loading()"
            >
              <table appTable class="min-w-[2200px]">
                <thead appTableHeader class="bg-muted/50">
                  <tr appTableRow>
                    <th appTableHead class="w-28">ID</th>
                    <th appTableHead [attr.aria-sort]="ariaSort('full_name')">
                      <button type="button" [class]="sortButtonClass" (click)="sortBy('full_name')">
                        FIO
                        <svg [appIcon]="sortIcon('full_name')" class="h-3.5 w-3.5"></svg>
                      </button>
                    </th>
                    <th appTableHead>Telefon</th>
                    <th appTableHead>Email</th>
                    <th appTableHead>Ro'yxatdan o'tgan</th>
                    <th appTableHead>Viloyat</th>
                    <th appTableHead>Tuman</th>
                    <th appTableHead>Maktab</th>
                    <th appTableHead>Tarif</th>
                    <th appTableHead class="text-right" [attr.aria-sort]="ariaSort('amount_uzs')">
                      <button
                        type="button"
                        [class]="sortButtonClass + ' ml-auto'"
                        (click)="sortBy('amount_uzs')"
                      >
                        Summa
                        <svg [appIcon]="sortIcon('amount_uzs')" class="h-3.5 w-3.5"></svg>
                      </button>
                    </th>
                    <th appTableHead>To'lov usuli</th>
                    <th appTableHead>Holat</th>
                    <th appTableHead [attr.aria-sort]="ariaSort('starts_on')">
                      <button type="button" [class]="sortButtonClass" (click)="sortBy('starts_on')">
                        Boshlanish
                        <svg [appIcon]="sortIcon('starts_on')" class="h-3.5 w-3.5"></svg>
                      </button>
                    </th>
                    <th appTableHead [attr.aria-sort]="ariaSort('ends_on')">
                      <button type="button" [class]="sortButtonClass" (click)="sortBy('ends_on')">
                        Tugash
                        <svg [appIcon]="sortIcon('ends_on')" class="h-3.5 w-3.5"></svg>
                      </button>
                    </th>
                    <th appTableHead>Admin</th>
                    <th appTableHead>Promo kod</th>
                    <th appTableHead>Izoh / Chek</th>
                    <th appTableHead [attr.aria-sort]="ariaSort('recorded_on')">
                      <button type="button" [class]="sortButtonClass" (click)="sortBy('recorded_on')">
                        Kiritilgan
                        <svg [appIcon]="sortIcon('recorded_on')" class="h-3.5 w-3.5"></svg>
                      </button>
                    </th>
                  </tr>
                </thead>
                <tbody appTableBody>
                  @for (r of rows(); track r.id) {
                    <tr appTableRow class="align-top">
                      <td appTableCell class="whitespace-nowrap">
                        <div class="flex flex-col items-start gap-1">
                          <span class="font-mono text-xs">{{ r.label }}</span>
                          @if (r.is_panel) {
                            <span appBadge variant="outline" class="border-emerald-500/40 text-emerald-700 dark:text-emerald-400">
                              {{ text.panel }}
                            </span>
                          } @else {
                            <span appBadge variant="secondary">{{ text.sheet }}</span>
                          }
                        </div>
                      </td>
                      <td appTableCell class="min-w-44">
                        @if (r.personal_data_removed) {
                          <span class="italic text-muted-foreground">{{ text.removed }}</span>
                        } @else {
                          <p class="font-medium">{{ r.full_name || '—' }}</p>
                        }
                        @if (r.user_id !== null) {
                          <p class="font-mono text-xs text-muted-foreground">#{{ r.user_id }}</p>
                        }
                      </td>
                      <td appTableCell class="whitespace-nowrap">
                        @if (r.phone || r.phone_2) {
                          <div class="flex items-start gap-1">
                            <div class="font-mono text-xs tabular-nums leading-6">
                              @if (r.phone; as p) {
                                <p>{{ phoneText(r.id, p) }}</p>
                              }
                              @if (r.phone_2; as p2) {
                                <p class="text-muted-foreground">{{ phoneText(r.id, p2) }}</p>
                              }
                            </div>
                            <button
                              appButton
                              type="button"
                              variant="ghost"
                              size="icon"
                              class="h-6 w-6"
                              [attr.aria-label]="isRevealed(r.id) ? text.hidePhone : text.showPhone"
                              [attr.aria-pressed]="isRevealed(r.id)"
                              (click)="toggleReveal(r.id)"
                            >
                              <svg [appIcon]="isRevealed(r.id) ? EyeOff : Eye" class="h-3.5 w-3.5"></svg>
                            </button>
                          </div>
                        } @else {
                          <span class="text-muted-foreground">—</span>
                        }
                      </td>
                      <td appTableCell>
                        <span class="block max-w-56 truncate" [attr.title]="r.email">{{ r.email || '—' }}</span>
                      </td>
                      <td appTableCell class="whitespace-nowrap tabular-nums">{{ day(r.registered_on) }}</td>
                      <td appTableCell class="min-w-32">{{ r.region || '—' }}</td>
                      <td appTableCell class="min-w-32">{{ r.district || '—' }}</td>
                      <td appTableCell class="min-w-40">{{ r.school || '—' }}</td>
                      <td appTableCell class="whitespace-nowrap">
                        @if (r.plan_name) {
                          <span appBadge variant="outline" [class]="planClass(r.plan_code)">{{ r.plan_name }}</span>
                        } @else {
                          <span class="text-muted-foreground">—</span>
                        }
                      </td>
                      <td appTableCell class="whitespace-nowrap text-right font-medium tabular-nums">
                        {{ som(r.amount_uzs) }}
                      </td>
                      <td appTableCell class="whitespace-nowrap" [attr.title]="methodTitle(r)">
                        {{ r.payment_method || '—' }}
                      </td>
                      <td appTableCell class="whitespace-nowrap">{{ r.payment_status || '—' }}</td>
                      <td appTableCell class="whitespace-nowrap tabular-nums">{{ day(r.starts_on) }}</td>
                      <td appTableCell class="whitespace-nowrap tabular-nums">{{ day(r.ends_on) }}</td>
                      <td appTableCell class="whitespace-nowrap">{{ r.recorded_by_name || '—' }}</td>
                      <td appTableCell class="whitespace-nowrap font-mono text-xs">{{ r.promo_code || '—' }}</td>
                      <td appTableCell>
                        <span class="block max-w-60 truncate" [attr.title]="r.receipt">{{ r.receipt || '—' }}</span>
                      </td>
                      <td appTableCell class="whitespace-nowrap tabular-nums">{{ recordedDay(r) }}</td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>

            <div class="flex flex-wrap items-center justify-between gap-3 border-t px-6 py-4">
              <p class="text-sm text-muted-foreground">{{ rangeLine() }}</p>
              <div class="flex items-center gap-2">
                <button
                  appButton
                  type="button"
                  variant="outline"
                  size="sm"
                  [disabled]="page() <= 1 || loading()"
                  (click)="goTo(page() - 1)"
                >
                  <svg [appIcon]="ChevronLeft" class="mr-1 h-4 w-4"></svg>
                  {{ text.previous }}
                </button>
                <span class="text-sm tabular-nums text-muted-foreground">{{ pageLine() }}</span>
                <button
                  appButton
                  type="button"
                  variant="outline"
                  size="sm"
                  [disabled]="page() >= totalPages() || loading()"
                  (click)="goTo(page() + 1)"
                >
                  {{ text.next }}
                  <svg [appIcon]="ChevronRight" class="ml-1 h-4 w-4"></svg>
                </button>
              </div>
            </div>
          }
        </div>
      </div>
    </div>

    <app-manual-sale-form [(open)]="formOpen" (saved)="onSaved($event)" />
    <app-manual-sale-credentials
      [result]="shownCredentials()"
      [queued]="queuedCredentials()"
      (closed)="dropShownCredentials()"
    />
  `,
})
export class ManualSalesPageComponent {
  private readonly sales = inject(ManualSalesService);
  private readonly admin = inject(AdminService);
  private readonly toast = inject(ToastService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly Plus = Plus;
  protected readonly Wallet = Wallet;
  protected readonly MonitorSmartphone = MonitorSmartphone;
  protected readonly FileSpreadsheet = FileSpreadsheet;
  protected readonly Search = Search;
  protected readonly SlidersHorizontal = SlidersHorizontal;
  protected readonly X = X;
  protected readonly Receipt = Receipt;
  protected readonly TriangleAlert = TriangleAlert;
  protected readonly RefreshCw = RefreshCw;
  protected readonly Eye = Eye;
  protected readonly EyeOff = EyeOff;
  protected readonly ChevronLeft = ChevronLeft;
  protected readonly ChevronRight = ChevronRight;
  protected readonly ALL = ALL;

  /** The page's words, in the sheet's own Uzbek, kept out of the template. */
  protected readonly text = {
    title: "Qo'lda sotuvlar",
    subtitle: "Panelda kiritilgan va \"Manual selling\" jadvalidan olingan sotuvlar — bitta ro'yxatda.",
    newSale: 'Yangi sotuv',
    totalAll: "Jami summa (filtr bo'yicha)",
    totalPanel: 'Panel orqali',
    totalSheet: 'Jadvaldan',
    searchLabel: 'Qidiruv',
    searchPlaceholder: 'FIO, telefon, email, chek, promo kod yoki ID (W-12) bo\'yicha qidiring…',
    moreFilters: "Ko'proq filtrlar",
    clear: 'Tozalash',
    clearFilters: 'Filtrlarni tozalash',
    source: 'Manba',
    plan: 'Tarif',
    method: "To'lov usuli",
    dateField: 'Sana turi',
    from: 'Dan',
    to: 'Gacha',
    region: 'Viloyat',
    district: 'Tuman / shahar',
    school: 'Maktab / markaz',
    status: 'Holat',
    statusPlaceholder: "Masalan: To'langan",
    operator: 'Admin',
    amount: "Summa (so'm)",
    amountMin: 'Kamida',
    amountMax: "Ko'pi bilan",
    amountInvalid: "Summani raqamlarda kiriting, masalan 450 000. Bu qiymat filtrga qo'shilmadi",
    ledger: 'Sotuvlar',
    loadFailed: "Sotuvlarni yuklab bo'lmadi",
    retry: 'Qayta urinish',
    noMatch: 'Filtrga mos sotuv topilmadi',
    emptyTitle: "Hali sotuv yo'q",
    emptyBody: 'Birinchi sotuvni "Yangi sotuv" tugmasi orqali kiriting.',
    panel: 'Panel',
    sheet: 'Jadval',
    removed: "O'chirilgan",
    showPhone: "Telefonni ko'rsatish",
    hidePhone: 'Telefonni yashirish',
    previous: 'Oldingi',
    next: 'Keyingi',
    saved: 'Sotuv saqlandi',
    replayed: 'Sotuv avval saqlangan',
    replayedBody: 'Bu sotuv allaqachon yozilgan edi, ikkinchi marta yozilmadi.',
  } as const;

  protected readonly regions = UZ_REGIONS;
  protected readonly skeletonRows = [1, 2, 3, 4, 5, 6];

  protected readonly sourceOptions: SelectOption[] = [
    { value: 'all', label: 'Barchasi' },
    { value: 'admin_panel', label: 'Panel' },
    { value: 'sheet', label: 'Jadval' },
  ];
  protected readonly planOptions: SelectOption[] = [
    { value: ALL, label: 'Barcha tariflar' },
    ...(Object.entries(PLAN_CODE_LABELS) as [ManualSalePlanCode, string][]).map(([value, label]) => ({
      value,
      label,
    })),
  ];
  protected readonly methodOptions: SelectOption[] = [
    { value: ALL, label: 'Barcha usullar' },
    ...(Object.entries(METHOD_CODE_LABELS) as [ManualSaleMethodCode, string][]).map(
      ([value, label]) => ({ value, label }),
    ),
  ];
  protected readonly dateFieldOptions: SelectOption[] = [
    { value: 'recorded_on', label: 'Kiritilgan sana' },
    { value: 'starts_on', label: 'Boshlanish' },
    { value: 'ends_on', label: 'Tugash' },
    { value: 'registered_on', label: "Ro'yxatdan o'tgan" },
  ];
  protected readonly sortButtonClass =
    'inline-flex items-center gap-1 rounded-sm hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring';

  // --- filters ---------------------------------------------------------------------------------

  protected readonly filters = signal<Filters>({ ...DEFAULT_FILTERS });

  /** What the boxes show while being typed in… */
  protected readonly searchDraft = signal('');
  protected readonly regionDraft = signal('');
  protected readonly districtDraft = signal('');
  protected readonly schoolDraft = signal('');
  protected readonly statusDraft = signal('');
  protected readonly amountMinDraft = signal('');
  protected readonly amountMaxDraft = signal('');
  /** …and what the query uses, 300 ms after the typing stops. */
  private readonly search = signal('');
  private readonly region = signal('');
  private readonly district = signal('');
  private readonly school = signal('');
  private readonly status = signal('');
  private readonly amountMin = signal('');
  private readonly amountMax = signal('');

  protected readonly sort = signal<ManualSaleSort>('recorded_on');
  protected readonly order = signal<'asc' | 'desc'>('desc');
  protected readonly page = signal(1);
  /** Bumped by "Qayta urinish" and after a sale, to ask again for the same query. */
  private readonly tick = signal(0);

  protected readonly moreOpen = signal(false);
  protected readonly adminOptions = signal<SelectOption[] | null>(null);

  /** A bound that parses; typed text that does not is no filter, and is not counted as one. */
  private readonly amountMinBound = computed(() => parseSom(this.amountMin()));
  private readonly amountMaxBound = computed(() => parseSom(this.amountMax()));
  protected readonly amountMinBad = computed(
    () => this.amountMin().trim() !== '' && this.amountMinBound() === undefined,
  );
  protected readonly amountMaxBad = computed(
    () => this.amountMax().trim() !== '' && this.amountMaxBound() === undefined,
  );

  protected readonly moreCount = computed(() => {
    const f = this.filters();
    return [
      this.region(),
      this.district(),
      this.school(),
      this.status(),
      f.operator === ALL ? '' : f.operator,
    ].filter((v) => v !== '').length +
      (this.amountMinBound() === undefined ? 0 : 1) +
      (this.amountMaxBound() === undefined ? 0 : 1);
  });

  protected readonly hasFilters = computed(() => {
    const f = this.filters();
    return (
      this.search() !== '' ||
      this.moreCount() > 0 ||
      f.source !== DEFAULT_FILTERS.source ||
      f.plan !== ALL ||
      f.method !== ALL ||
      f.dateFrom !== '' ||
      f.dateTo !== ''
    );
  });

  private readonly query = computed<ManualSaleListQuery>(() => {
    const f = this.filters();
    const operator = f.operator === ALL ? undefined : Number(f.operator);
    const hasDate = f.dateFrom !== '' || f.dateTo !== '';
    return {
      source: f.source,
      plan: f.plan === ALL ? '' : f.plan,
      payment_method: f.method === ALL ? '' : f.method,
      date_field: hasDate ? f.dateField : undefined,
      date_from: f.dateFrom || undefined,
      date_to: f.dateTo || undefined,
      operator_id: operator && Number.isInteger(operator) ? operator : undefined,
      search: this.search() || undefined,
      region: this.region() || undefined,
      district: this.district() || undefined,
      school: this.school() || undefined,
      payment_status: this.status() || undefined,
      amount_min: this.amountMinBound(),
      amount_max: this.amountMaxBound(),
      sort: this.sort(),
      order: this.order(),
      page: this.page(),
      page_size: PAGE_SIZE,
    };
  });

  // --- the ledger ------------------------------------------------------------------------------

  protected readonly loading = signal(true);
  private readonly loaded = signal<Loaded>({ list: null, error: null });

  protected readonly list = computed(() => this.loaded().list);
  protected readonly error = computed(() => this.loaded().error);
  protected readonly rows = computed<ManualSaleRow[]>(() => this.list()?.items ?? []);
  protected readonly totalPages = computed(() => Math.max(1, this.list()?.total_pages ?? 1));

  protected readonly totalAll = computed(() => this.somOrDash(this.list()?.totals.amount_uzs));
  protected readonly totalPanel = computed(() => this.somOrDash(this.list()?.totals.admin_panel_uzs));
  protected readonly totalSheet = computed(() => this.somOrDash(this.list()?.totals.sheet_uzs));
  protected readonly countLine = computed(() => {
    const l = this.list();
    return l ? l.total + ' ta sotuv' : '';
  });
  protected readonly rangeLine = computed(() => {
    const l = this.list();
    if (!l || l.total === 0) return '';
    const from = (l.page - 1) * l.page_size + 1;
    const to = from + l.items.length - 1;
    return l.total + ' tadan ' + from + '–' + to + " ko'rsatilmoqda";
  });
  protected readonly pageLine = computed(() => this.page() + ' / ' + this.totalPages());

  /** Rows whose phones are shown in full. */
  private readonly revealed = signal<ReadonlySet<number>>(new Set());

  // --- dialogs ---------------------------------------------------------------------------------

  protected readonly formOpen = signal(false);
  /**
   * Sales whose login and password are still to be shown, oldest first. A queue, not one slot: a
   * save the admin walked away from can answer after the next one has, and its password must not
   * replace one still on screen. Each is dropped the moment its dialog closes.
   */
  private readonly created = signal<readonly ManualSaleCreateResult[]>([]);
  protected readonly shownCredentials = computed(() => this.created()[0] ?? null);
  protected readonly queuedCredentials = computed(() => Math.max(0, this.created().length - 1));

  constructor() {
    this.debounceInto(this.searchDraft, this.search);
    this.debounceInto(this.regionDraft, this.region);
    this.debounceInto(this.districtDraft, this.district);
    this.debounceInto(this.schoolDraft, this.school);
    this.debounceInto(this.statusDraft, this.status);
    this.debounceInto(this.amountMinDraft, this.amountMin);
    this.debounceInto(this.amountMaxDraft, this.amountMax);

    // One request per settled query; switchMap drops the answer to a query already moved past.
    toObservable(computed(() => ({ query: this.query(), tick: this.tick() })))
      .pipe(
        switchMap(({ query }) => {
          this.loading.set(true);
          return this.sales.list(query).pipe(
            map((list): Loaded => ({ list, error: null })),
            catchError((err: unknown) =>
              of<Loaded>({
                list: null,
                error: apiErrorMessage(err, "Tarmoq xatosi. Qayta urinib ko'ring."),
              }),
            ),
          );
        }),
        takeUntilDestroyed(),
      )
      .subscribe((result) => {
        this.loading.set(false);
        this.loaded.set(result);
        // A page past the end — the last row of the last page filtered away — steps back.
        const l = result.list;
        if (l && l.items.length === 0 && l.total > 0 && this.page() > 1) {
          this.page.set(Math.max(1, l.total_pages));
        }
      });

    // The Admin filter's names. If they cannot be had, the filter is simply not offered.
    this.admin
      .getUsers({ role: 'admin', page: 1, page_size: 100 })
      .pipe(takeUntilDestroyed())
      .subscribe({
        next: (res) =>
          this.adminOptions.set([
            { value: ALL, label: 'Barcha adminlar' },
            ...res.items.map((u) => ({ value: String(u.id), label: u.full_name || u.email })),
          ]),
        error: () => this.adminOptions.set(null),
      });
  }

  /** Copies a typed box into the query 300 ms after the last keystroke, back on page 1. */
  private debounceInto(draft: WritableSignal<string>, applied: WritableSignal<string>): void {
    toObservable(draft)
      .pipe(debounceTime(300), takeUntilDestroyed(this.destroyRef))
      .subscribe((value) => {
        const v = value.trim();
        if (v === applied()) return;
        applied.set(v);
        this.page.set(1);
      });
  }

  protected setFilter<K extends keyof Filters>(key: K, value: Filters[K]): void {
    if (this.filters()[key] === value) return;
    this.filters.update((f) => ({ ...f, [key]: value }));
    this.page.set(1);
  }

  protected clearFilters(): void {
    for (const s of [
      this.searchDraft,
      this.regionDraft,
      this.districtDraft,
      this.schoolDraft,
      this.statusDraft,
      this.amountMinDraft,
      this.amountMaxDraft,
      this.search,
      this.region,
      this.district,
      this.school,
      this.status,
      this.amountMin,
      this.amountMax,
    ]) {
      s.set('');
    }
    this.filters.set({ ...DEFAULT_FILTERS });
    this.page.set(1);
  }

  protected sortBy(column: ManualSaleSort): void {
    if (this.sort() === column) {
      this.order.update((o) => (o === 'asc' ? 'desc' : 'asc'));
    } else {
      this.sort.set(column);
      // A name reads A to Z; a date or an amount, newest or largest first.
      this.order.set(column === 'full_name' ? 'asc' : 'desc');
    }
    this.page.set(1);
  }

  protected sortIcon(column: ManualSaleSort) {
    if (this.sort() !== column) return ArrowUpDown;
    return this.order() === 'asc' ? ArrowUp : ArrowDown;
  }

  protected ariaSort(column: ManualSaleSort): 'ascending' | 'descending' | null {
    if (this.sort() !== column) return null;
    return this.order() === 'asc' ? 'ascending' : 'descending';
  }

  protected goTo(page: number): void {
    this.page.set(Math.min(Math.max(1, page), this.totalPages()));
  }

  protected reload(): void {
    this.tick.update((n) => n + 1);
  }

  protected isRevealed(id: number): boolean {
    return this.revealed().has(id);
  }

  protected toggleReveal(id: number): void {
    this.revealed.update((set) => {
      const next = new Set(set);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  protected phoneText(id: number, phone: string): string {
    return this.isRevealed(id) ? formatPhone(phone) : maskPhone(phone);
  }

  protected day(date: string | null): string {
    return formatTashkent(date, { time: false });
  }

  /** The sheet's own date when it had one; otherwise the day the row reached the database. */
  protected recordedDay(r: ManualSaleRow): string {
    return formatTashkent(r.recorded_on ?? r.created_at, { time: false });
  }

  protected som(amount: number | null): string {
    return formatSom(amount);
  }

  private somOrDash(amount: number | undefined): string {
    return amount === undefined ? '—' : formatSom(amount);
  }

  protected planClass(code: ManualSalePlanCode): string {
    if (code === 'premium') return 'border-violet-500/40 text-violet-700 dark:text-violet-300';
    if (code === 'basic') return 'border-sky-500/40 text-sky-700 dark:text-sky-300';
    return '';
  }

  /** The sheet's free text is shown as written; the hover says which filter it falls under. */
  protected methodTitle(r: ManualSaleRow): string | null {
    return r.payment_method ? 'Filtr: ' + METHOD_CODE_LABELS[r.payment_method_code] : null;
  }

  protected dropShownCredentials(): void {
    this.created.update((queue) => queue.slice(1));
  }

  protected onSaved(result: ManualSaleCreateResult): void {
    this.reload();
    if (result.credentials !== null || (result.replayed && result.sale.created_account)) {
      this.created.update((queue) => [...queue, result]);
      return;
    }
    this.toast.toast(
      result.replayed
        ? { title: this.text.replayed, description: this.text.replayedBody }
        : { title: this.text.saved, description: result.sale.full_name ?? result.sale.label },
    );
  }
}

import { Component, computed, input, signal } from '@angular/core';
import { ArrowDownLeft, ChevronDown, Gift, ShoppingBag, Wallet } from 'lucide';
import { Icon } from '@ui';
import { planLabel } from '@core/auth';
import type { CrmMethod, CrmMyAccount, CrmMyEntry } from '@core/crm/crm.service';

/** A pupil the CRM has linked to this account. */
export type CrmMyLinked = Extract<CrmMyAccount, { linked: true }>;

/** Rows shown before "Show more". */
const FIRST = 5;

const METHODS: Record<CrmMethod, string> = {
  cash: 'Cash',
  card: 'Card',
  transfer: 'Bank transfer',
  payme: 'Payme',
  balance: 'From balance',
};

const KINDS = [
  { id: 'all', label: 'All' },
  { id: 'topup', label: 'Top-ups' },
  { id: 'purchase', label: 'Purchases' },
] as const;
type Kind = (typeof KINDS)[number]['id'];

/** `359 000`, the way the centre writes it. */
function digits(n: number): string {
  return Math.round(Math.abs(n)).toLocaleString('en-US').replace(/,/g, ' ');
}

/** Tashkent's calendar day for an instant. Uzbekistan is UTC+5 all year, with no daylight saving. */
function tashkentDay(ms: number): string {
  return new Date(ms + 5 * 3_600_000).toISOString().slice(0, 10);
}

/** `8 Nov`, with the year only when it isn't this one. Reads the day as a day, never shifted. */
function shortDay(isoDay: string, today: string): string {
  return new Date(isoDay + 'T00:00:00Z').toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    ...(isoDay.slice(0, 4) === today.slice(0, 4) ? {} : { year: 'numeric' }),
    timeZone: 'UTC',
  });
}

/** One row, and whether "Show more" is what brought it onto the screen. */
interface Row {
  e: CrmMyEntry;
  extra: boolean;
}

interface DayGroup {
  day: string;
  label: string;
  rows: Row[];
}

/**
 * The pupil's side of the CRM: the balance a manager keeps for them at the centre, and what paid
 * into it and out of it. Read-only, and drawn only for an account a manager linked to a pupil
 * who has something on record (the dashboard decides that). Notes and managers never reach it.
 *
 * Laid out the way an iPhone would: a Wallet-style balance, a segmented control, one inset-grouped
 * list. The rows don't highlight when pressed, because pressing one does nothing.
 */
@Component({
  selector: 'app-centre-account-card',
  imports: [Icon],
  host: { class: 'block' },
  styles: `
    @media (prefers-reduced-motion: no-preference) {
      .reveal {
        overflow: hidden;
        animation: reveal 320ms cubic-bezier(0.32, 0.72, 0, 1) backwards;
      }
    }
    @keyframes reveal {
      from {
        opacity: 0;
        max-height: 0;
      }
      to {
        max-height: 6rem;
      }
    }
  `,
  template: `
    <div class="grid gap-3 xl:grid-cols-[minmax(0,21rem)_minmax(0,1fr)] xl:items-start xl:gap-4">
      <div
        class="relative overflow-hidden rounded-[1.375rem] p-5 text-white shadow-lg shadow-black/10 ring-1 ring-inset ring-white/10"
        style="background: linear-gradient(135deg, #0b4a8f 0%, #00356b 55%, #001f3f 100%)"
      >
        <div
          aria-hidden="true"
          class="pointer-events-none absolute -right-12 -top-16 h-44 w-44 rounded-full bg-sky-300/20 blur-3xl"
        ></div>

        <div class="relative flex items-center justify-between gap-3">
          <h3 class="text-[15px] font-semibold leading-5">Your account at the centre</h3>
          <span class="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-sky-100/15">
            <svg [appIcon]="Wallet" class="h-[18px] w-[18px]"></svg>
          </span>
        </div>

        <p class="relative mt-5 text-[13px] leading-4 text-sky-100/80">Balance</p>
        <p
          class="relative mt-1 flex items-baseline gap-1.5 whitespace-nowrap font-bold leading-none tracking-tight tabular-nums text-[clamp(1.875rem,9vw,2.5rem)]"
        >
          <span>{{ balanceDigits() }}</span>
          <span class="text-base font-semibold tracking-normal text-sky-100/80">so&#8217;m</span>
        </p>

        <p class="relative mt-4 text-[13px] leading-[1.125rem] text-sky-100/80">
          What you paid at the centre and what it bought. Ask your manager about any line.
        </p>
      </div>

      <div class="min-w-0 space-y-3">
        @if (canFilter()) {
          <div
            role="group"
            aria-label="Show in the history"
            class="relative grid h-9 grid-cols-3 rounded-[0.625rem] bg-muted p-0.5 sm:max-w-sm"
          >
            <span
              aria-hidden="true"
              class="absolute inset-y-0.5 left-0.5 w-[calc((100%-0.25rem)/3)] rounded-lg bg-card shadow-sm ring-1 ring-black/5 transition-transform duration-300 [transition-timing-function:cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none dark:bg-input dark:ring-border"
              [style.transform]="'translateX(' + kindIndex() * 100 + '%)'"
            ></span>
            @for (k of KINDS; track k.id) {
              <button
                type="button"
                class="relative z-10 touch-manipulation select-none rounded-lg text-[13px] font-medium transition-opacity [-webkit-tap-highlight-color:transparent] active:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                [class]="kind() === k.id ? 'text-foreground' : 'text-muted-foreground'"
                [attr.aria-pressed]="kind() === k.id"
                (click)="pick(k.id)"
              >
                {{ k.label }}
              </button>
            }
          </div>
        }

        <div class="overflow-hidden rounded-[1.125rem] border border-border/60 bg-card shadow-sm">
          @for (g of groups(); track g.day) {
            <h4
              class="px-4 pb-0.5 pt-3 text-[13px] font-semibold leading-4 text-muted-foreground"
              [class.reveal]="g.rows[0].extra"
            >
              {{ g.label }}
            </h4>
            <ul>
              @for (r of g.rows; track r.e.id; let isFirst = $first) {
                <li class="flex items-stretch pl-4" [class.reveal]="r.extra">
                  <div class="flex shrink-0 items-center py-2">
                    <div
                      class="flex h-9 w-9 items-center justify-center rounded-[0.625rem] text-white"
                      [class]="tone(r.e)"
                    >
                      <svg [appIcon]="icon(r.e)" class="h-[18px] w-[18px]"></svg>
                    </div>
                  </div>
                  <div
                    class="ml-3 flex min-h-[3.75rem] min-w-0 flex-1 items-center gap-3 py-2 pr-4"
                    [class]="isFirst ? '' : 'border-t-[0.5px] border-border'"
                  >
                    <div class="min-w-0 flex-1">
                      <p
                        class="line-clamp-2 break-words text-[15px] font-medium leading-5"
                        [attr.title]="title(r.e)"
                      >
                        {{ title(r.e) }}
                      </p>
                      <p class="truncate text-[13px] leading-[1.125rem] text-muted-foreground">
                        {{ detail(r.e) }}
                      </p>
                    </div>
                    <span
                      class="shrink-0 whitespace-nowrap text-[15px] font-semibold tabular-nums"
                      [class]="
                        r.e.kind === 'topup'
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-foreground'
                      "
                    >
                      {{ amount(r.e) }}
                      <span class="sr-only sm:not-sr-only sm:text-[13px] sm:font-medium sm:text-muted-foreground">so&#8217;m</span>
                    </span>
                  </div>
                </li>
              }
            </ul>
          }

          @if (rows().length > FIRST) {
            <button
              type="button"
              class="mt-1 flex min-h-11 w-full touch-manipulation select-none items-center justify-center gap-1 border-t-[0.5px] border-border text-[15px] font-medium text-primary transition-colors [-webkit-tap-highlight-color:transparent] hover:bg-muted/40 active:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              [attr.aria-expanded]="all()"
              (click)="all.set(!all())"
            >
              {{ all() ? 'Show less' : 'Show ' + (rows().length - FIRST) + ' more' }}
              <svg
                [appIcon]="ChevronDown"
                class="h-4 w-4 transition-transform duration-300 motion-reduce:transition-none"
                [class.rotate-180]="all()"
              ></svg>
            </button>
          }
        </div>

        @if (cutOff()) {
          <p class="px-4 text-[13px] leading-4 text-muted-foreground">
            From your {{ account().entries.length }} newest lines.
          </p>
        }
      </div>
    </div>
  `,
})
export class CentreAccountCard {
  readonly account = input.required<CrmMyLinked>();

  protected readonly FIRST = FIRST;
  protected readonly KINDS = KINDS;
  protected readonly Wallet = Wallet;
  protected readonly ChevronDown = ChevronDown;

  protected readonly kind = signal<Kind>('all');
  protected readonly all = signal(false);

  protected readonly kindIndex = computed(() => KINDS.findIndex((k) => k.id === this.kind()));

  /** A control with one thing to choose between isn't one. */
  protected readonly canFilter = computed(() => {
    const entries = this.account().entries;
    return entries.some((e) => e.kind === 'topup') && entries.some((e) => e.kind === 'purchase');
  });

  protected readonly rows = computed(() => {
    const entries = this.account().entries;
    const kind = this.kind();
    return kind === 'all' ? entries : entries.filter((e) => e.kind === kind);
  });

  /** Consecutive rows of one day. The API sends them newest first. */
  protected readonly groups = computed<DayGroup[]>(() => {
    const today = tashkentDay(Date.now());
    const yesterday = tashkentDay(Date.now() - 86_400_000);
    const shown = this.all() ? this.rows() : this.rows().slice(0, FIRST);
    const groups: DayGroup[] = [];
    shown.forEach((e, i) => {
      let group = groups.at(-1);
      if (group?.day !== e.paid_on) {
        const label =
          e.paid_on === today
            ? 'Today'
            : e.paid_on === yesterday
              ? 'Yesterday'
              : shortDay(e.paid_on, today);
        group = { day: e.paid_on, label, rows: [] };
        groups.push(group);
      }
      group.rows.push({ e, extra: i >= FIRST });
    });
    return groups;
  });

  /** The API stops at the newest lines; say so once the list on screen has reached that end. */
  protected readonly cutOff = computed(() => {
    const { entries, entries_total } = this.account();
    return entries_total > entries.length && (this.all() || this.rows().length <= FIRST);
  });

  protected readonly balanceDigits = computed(() => {
    const b = this.account().balance_uzs;
    return (b < 0 ? '−' : '') + digits(b);
  });

  protected pick(kind: Kind): void {
    this.kind.set(kind);
    this.all.set(false);
  }

  protected icon(e: CrmMyEntry) {
    if (e.kind === 'purchase') return ShoppingBag;
    return e.bonus ? Gift : ArrowDownLeft;
  }

  protected tone(e: CrmMyEntry): string {
    if (e.kind === 'purchase') return 'bg-brand-600 dark:bg-brand-500';
    return e.bonus ? 'bg-amber-500' : 'bg-emerald-500';
  }

  protected title(e: CrmMyEntry): string {
    if (e.kind === 'purchase') return e.product_name || 'Purchase';
    return e.bonus ? 'Bonus from the centre' : 'Top-up';
  }

  protected detail(e: CrmMyEntry): string {
    if (e.kind === 'topup') return e.bonus ? 'Added to balance' : METHODS[e.method];
    if (!e.access_plan) return METHODS.balance;
    const plan = planLabel(e.access_plan);
    // The centre's products are mostly named after their plan: never "Standard / Standard".
    const named = this.title(e).toLowerCase() === plan.toLowerCase();
    if (!e.access_until) return named ? 'On the website' : plan;
    const day = shortDay(tashkentDay(new Date(e.access_until).getTime()), tashkentDay(Date.now()));
    return named ? 'Until ' + day : plan + ' · until ' + day;
  }

  protected amount(e: CrmMyEntry): string {
    return (e.kind === 'topup' ? '+' : '−') + digits(e.amount_uzs);
  }
}

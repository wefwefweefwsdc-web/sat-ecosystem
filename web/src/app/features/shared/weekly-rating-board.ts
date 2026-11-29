import { Component, DestroyRef, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { firstValueFrom, type Observable } from 'rxjs';
import {
  BookOpen,
  CalendarDays,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ClipboardCheck,
  Copy,
  Download,
  Search,
  Trophy,
  Users,
} from 'lucide';
import { Icon, ToastService } from '@ui';
import { AdminService } from '@core/admin';
import { apiErrorMessage } from '@core/api/api-error';
import {
  RATING_MAX_RANGE_DAYS,
  WEEKLY_HOMEWORK_POINTS,
  WEEKLY_VOCAB_POINTS,
  WeeklyRatingService,
  type RatingPeriod,
  type RatingQuery,
  type RatingSpan,
  type WeeklyRatingEntry,
  type WeeklyRatingResponse,
} from '@core/weekly';
import { cn } from '@lib/utils';

export type WeeklySource = 'group' | 'class' | 'admin' | 'student';
type Filter = 'all' | 'active' | 'idle';

const ADMIN_PAGE_SIZE = 50;
const DAY_MS = 86_400_000;
/** The viewer's last period and custom range, so the board reopens the way they left it. */
const STORE_KEY = 'rating-board.period.v1';

const PERIODS: { key: RatingPeriod; label: string }[] = [
  { key: 'week', label: 'Week' },
  { key: 'month', label: 'Month' },
  { key: 'range', label: 'Custom' },
];
const PRESETS = [7, 30, 90];

const tashkentDay = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Tashkent',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** Today in Tashkent, YYYY-MM-DD — the clock the API counts days on. */
function todayStr(): string {
  return tashkentDay.format(new Date());
}

function addDays(day: string, n: number): string {
  return new Date(Date.parse(day + 'T00:00:00Z') + n * DAY_MS).toISOString().slice(0, 10);
}

function spanDays(from: string, to: string): number {
  return Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / DAY_MS) + 1;
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

function loadStored(): { period: RatingPeriod; range: RatingSpan | null } {
  try {
    const raw = JSON.parse(localStorage.getItem(STORE_KEY) ?? 'null') as {
      period?: unknown;
      from?: unknown;
      to?: unknown;
    } | null;
    const period = PERIODS.some((p) => p.key === raw?.period) ? (raw!.period as RatingPeriod) : 'week';
    const from = raw?.from;
    const to = raw?.to;
    const range =
      typeof from === 'string' && typeof to === 'string' && ISO_DAY.test(from) && ISO_DAY.test(to) && from <= to
        ? { from, to }
        : null;
    return { period, range };
  } catch {
    return { period: 'week', range: null };
  }
}

/** "13 – 19 Oct", "29 Sep – 5 Oct", "5 Jan", with the year only when it is not this year. */
function spanLabel(start: string, end: string): string {
  const s = new Date(start + 'T12:00:00Z');
  const e = new Date(end + 'T12:00:00Z');
  const fmt = (d: Date, o: Intl.DateTimeFormatOptions) => d.toLocaleDateString('en-GB', { timeZone: 'UTC', ...o });
  if (s.getUTCFullYear() !== e.getUTCFullYear()) {
    const full: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', year: 'numeric' };
    return fmt(s, full) + ' – ' + fmt(e, full);
  }
  const year = e.getUTCFullYear() !== new Date().getFullYear() ? ' ' + e.getUTCFullYear() : '';
  if (start === end) return fmt(e, { day: 'numeric', month: 'short' }) + year;
  if (s.getUTCMonth() === e.getUTCMonth()) {
    return fmt(s, { day: 'numeric' }) + ' – ' + fmt(e, { day: 'numeric', month: 'short' }) + year;
  }
  return fmt(s, { day: 'numeric', month: 'short' }) + ' – ' + fmt(e, { day: 'numeric', month: 'short' }) + year;
}

function monthLabel(start: string): string {
  return new Date(start + 'T12:00:00Z').toLocaleDateString('en-GB', { timeZone: 'UTC', month: 'long', year: 'numeric' });
}

const UZ_MONTHS = ['yanvar', 'fevral', 'mart', 'aprel', 'may', 'iyun', 'iyul', 'avgust', 'sentabr', 'oktabr', 'noyabr', 'dekabr'];

/** The same span in Uzbek, for the Telegram post: "6–12 yanvar 2020", "Noyabr 2026". */
function uzSpan(period: RatingPeriod, start: string, end: string): string {
  const [sy, sm, sd] = start.split('-').map(Number) as [number, number, number];
  const [ey, em, ed] = end.split('-').map(Number) as [number, number, number];
  const m = (i: number) => UZ_MONTHS[i - 1]!;
  if (period === 'month') return m(sm).charAt(0).toUpperCase() + m(sm).slice(1) + ' ' + sy;
  if (sy !== ey) return `${sd} ${m(sm)} ${sy} – ${ed} ${m(em)} ${ey}`;
  if (start === end) return `${sd} ${m(sm)} ${sy}`;
  if (sm === em) return `${sd}–${ed} ${m(em)} ${ey}`;
  return `${sd} ${m(sm)} – ${ed} ${m(em)} ${ey}`;
}

function csvCell(v: string | number | null): string {
  const s = v === null ? '' : String(v);
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function initialOf(name: string | null): string {
  return (name ?? '?').trim().charAt(0).toUpperCase() || '?';
}

/**
 * The homework rating: homeworks done and vocabulary quizzes passed in a week, a month or any
 * run of days, per pupil, ranked. One component for every audience — `source` picks the route:
 *   group   → a teacher group (`scopeId` = group id)
 *   class   → a head counselor's class (`scopeId` = class id)
 *   admin   → every pupil who did anything in the period, or one group from the picker
 *   student → the pupil's own group, with their own row highlighted
 */
@Component({
  selector: 'app-weekly-rating-board',
  imports: [Icon],
  host: { class: 'block' },
  styles: `
    .rb {
      container-type: inline-size;
    }
    .rb-sum {
      display: grid;
      gap: 0.75rem;
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
    .rb-sum > :last-child {
      grid-column: span 2;
    }
    .rb-table {
      display: none;
    }
    @container (min-width: 36rem) {
      .rb-sum {
        grid-template-columns: repeat(5, minmax(0, 1fr));
      }
      .rb-sum > :last-child {
        grid-column: auto;
      }
    }
    @container (min-width: 44rem) {
      .rb-table {
        display: block;
      }
      .rb-list {
        display: none;
      }
    }
  `,
  template: `
    <div class="rb space-y-5">
      <!-- Period, navigation, scope picker, export -->
      <div class="space-y-3">
        <div class="flex flex-wrap items-center gap-2 sm:gap-3">
          <div class="inline-flex rounded-lg bg-muted p-1" role="group" aria-label="Period">
            @for (p of periods; track p.key) {
              <button
                type="button"
                [class]="segClass(p.key)"
                [attr.aria-pressed]="period() === p.key"
                (click)="setPeriod(p.key)"
              >
                {{ p.label }}
              </button>
            }
          </div>

          <div class="inline-flex items-center rounded-lg border bg-card">
            <button
              type="button"
              class="rounded-l-lg px-2.5 py-2 hover:bg-muted disabled:opacity-40"
              [disabled]="!data()"
              (click)="step(data()?.prev ?? null)"
              [attr.aria-label]="'Previous ' + noun()"
            >
              <svg [appIcon]="ChevronLeft" class="h-4 w-4"></svg>
            </button>
            <div class="flex min-w-[9.5rem] items-center justify-center gap-1.5 border-x px-3 py-2 text-sm font-medium tabular-nums">
              <svg [appIcon]="CalendarDays" class="h-4 w-4 text-muted-foreground"></svg>
              {{ label() }}
            </div>
            <button
              type="button"
              class="rounded-r-lg px-2.5 py-2 hover:bg-muted disabled:opacity-40"
              [disabled]="!data()?.next"
              (click)="step(data()?.next ?? null)"
              [attr.aria-label]="'Next ' + noun()"
            >
              <svg [appIcon]="ChevronRight" class="h-4 w-4"></svg>
            </button>
          </div>
          @if (period() !== 'range' && anchor() !== null) {
            <button
              type="button"
              class="text-sm font-medium text-brand-700 hover:underline dark:text-brand-300"
              (click)="goCurrent()"
            >
              This {{ noun() }}
            </button>
          }

          <div class="ml-auto flex flex-wrap items-center gap-2">
            @if (pickerGroups().length > 0) {
              <select
                class="h-9 max-w-[min(24rem,calc(100vw-4rem))] rounded-md border bg-background px-3 text-sm"
                [title]="pickedGroupName()"
                [value]="pickedGroup() ?? ''"
                (change)="pickGroup($any($event.target).value)"
                aria-label="Group"
              >
                @if (source() === 'admin') {
                  <option value="">All pupils</option>
                }
                @for (g of pickerGroups(); track g.id) {
                  <option [value]="g.id" [selected]="g.id === pickedGroup()">{{ g.name }}</option>
                }
              </select>
            }
            @if (canExport()) {
              <button
                type="button"
                class="inline-flex h-9 items-center gap-1.5 rounded-md border bg-card px-3 text-sm font-medium hover:bg-muted disabled:opacity-40"
                [disabled]="!hasRanked()"
                (click)="copyForTelegram()"
                title="Copy a ranked list to paste into a Telegram group"
              >
                <svg [appIcon]="Copy" class="h-4 w-4"></svg>
                <span>Copy for Telegram</span>
              </button>
              <button
                type="button"
                class="inline-flex h-9 items-center gap-1.5 rounded-md border bg-card px-3 text-sm font-medium hover:bg-muted disabled:opacity-40"
                [disabled]="!data()?.entries.length || exporting()"
                (click)="exportCsv()"
                title="Download every row as a spreadsheet (CSV)"
              >
                <svg [appIcon]="Download" class="h-4 w-4"></svg>
                <span>{{ exporting() ? 'Preparing…' : 'CSV' }}</span>
              </button>
            }
          </div>
        </div>

        @if (period() === 'range') {
          <form
            class="flex flex-wrap items-end gap-x-3 gap-y-2 rounded-xl border bg-card px-3 py-2.5"
            (submit)="$event.preventDefault(); applyRange()"
            novalidate
          >
            <label class="flex flex-col gap-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
              From
              <input
                type="date"
                class="h-9 rounded-md border bg-background px-2 text-sm normal-case tracking-normal text-foreground tabular-nums"
                [value]="draftFrom()"
                [max]="today"
                (input)="draftFrom.set($any($event.target).value)"
              />
            </label>
            <label class="flex flex-col gap-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
              To
              <input
                type="date"
                class="h-9 rounded-md border bg-background px-2 text-sm normal-case tracking-normal text-foreground tabular-nums"
                [value]="draftTo()"
                [max]="today"
                (input)="draftTo.set($any($event.target).value)"
              />
            </label>
            <button
              type="submit"
              class="h-9 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-40"
              [disabled]="!draftChanged()"
            >
              Show
            </button>
            <div class="flex flex-wrap items-center gap-1.5 sm:ml-auto">
              @for (n of presets; track n) {
                <button
                  type="button"
                  class="h-8 rounded-full border px-3 text-xs font-medium hover:bg-muted"
                  [class.border-brand-500]="isPreset(n)"
                  [class.text-brand-700]="isPreset(n)"
                  (click)="preset(n)"
                >
                  Last {{ n }} days
                </button>
              }
            </div>
            @if (rangeError(); as err) {
              <p class="w-full text-xs text-red-600 dark:text-red-400" role="alert">{{ err }}</p>
            }
          </form>
        }
      </div>

      @if (isLoading() && !data()) {
        <div class="rb-sum">
          @for (i of [1, 2, 3, 4, 5]; track i) {
            <div class="h-[4.5rem] animate-pulse rounded-xl bg-muted"></div>
          }
        </div>
        <div class="space-y-2">
          @for (i of [1, 2, 3, 4]; track i) {
            <div class="h-14 animate-pulse rounded-xl bg-muted"></div>
          }
        </div>
      } @else if (loadError(); as err) {
        <div class="rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-500/40 dark:bg-red-500/10 dark:text-red-300">
          {{ err }}
          <button type="button" class="ml-2 font-medium underline" (click)="reload()">Try again</button>
        </div>
      } @else if (noGroups()) {
        <div class="rounded-xl border-2 border-dashed py-12 text-center text-sm text-muted-foreground">
          <svg [appIcon]="Users" class="mx-auto mb-2 h-8 w-8 opacity-40"></svg>
          The rating ranks you against your group. Join a group to see it.
        </div>
      } @else if (data(); as d) {
        <div [class]="isLoading() ? 'space-y-5 opacity-60 transition-opacity' : 'space-y-5 transition-opacity'">
          <!-- My row (student view) -->
          @if (me(); as m) {
            <div class="flex items-center justify-between gap-3 rounded-xl border border-brand-200 bg-brand-50/60 px-4 py-3 dark:border-brand-500/30 dark:bg-brand-500/10">
              <div class="text-sm">
                <p class="font-semibold">
                  @if (m.rank !== null) {
                    You are #{{ m.rank }} {{ phrase() }}
                  } @else {
                    You have no points yet {{ phrase() }}
                  }
                </p>
                <p class="text-xs text-muted-foreground">
                  {{ m.homeworks_done }} {{ m.homeworks_done === 1 ? 'homework' : 'homeworks' }} ·
                  {{ m.vocab_passed }} vocabulary {{ m.vocab_passed === 1 ? 'quiz' : 'quizzes' }} passed ·
                  active {{ m.active_days }} of {{ d.elapsed_days }} {{ d.elapsed_days === 1 ? 'day' : 'days' }}
                </p>
              </div>
              <div class="text-right">
                <p class="text-xl font-bold tabular-nums text-brand-800 dark:text-brand-200">{{ m.score }}</p>
                <p class="text-[11px] text-muted-foreground">points</p>
              </div>
            </div>
          }

          <!-- Summary -->
          <div class="rb-sum">
            <div class="rounded-xl border bg-card px-4 py-3">
              <p class="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{{ d.scope.kind === 'all' ? 'Pupils' : 'Members' }}</p>
              <p class="mt-1 text-xl font-semibold tabular-nums">{{ d.summary.members }}</p>
            </div>
            <div class="rounded-xl border bg-card px-4 py-3">
              <p class="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Active</p>
              <p class="mt-1 text-xl font-semibold tabular-nums">
                {{ d.summary.active }}
                @if (d.scope.kind !== 'all' && d.summary.members > 0) {
                  <span class="text-sm font-normal text-muted-foreground">/ {{ d.summary.members }}</span>
                }
              </p>
            </div>
            <div class="rounded-xl border bg-card px-4 py-3">
              <p class="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Homeworks done</p>
              <p class="mt-1 text-xl font-semibold tabular-nums">{{ d.summary.homeworks_done }}</p>
            </div>
            <div class="rounded-xl border bg-card px-4 py-3">
              <p class="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Vocab passed</p>
              <p class="mt-1 text-xl font-semibold tabular-nums">{{ d.summary.vocab_passed }}</p>
            </div>
            <div class="rounded-xl border bg-card px-4 py-3">
              <p class="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Avg homework</p>
              <p [class]="pctClass(d.summary.avg_homework_pct, 'mt-1 text-xl font-semibold tabular-nums')">
                {{ d.summary.avg_homework_pct === null ? '—' : d.summary.avg_homework_pct + '%' }}
              </p>
            </div>
          </div>

          @if (d.entries.length === 0) {
            <div class="rounded-xl border-2 border-dashed py-12 text-center text-sm text-muted-foreground">
              <svg [appIcon]="Trophy" class="mx-auto mb-2 h-8 w-8 opacity-40"></svg>
              {{ d.scope.kind === 'all' ? 'Nobody has done any homework or vocabulary ' + phrase() + ' yet.' : 'Nobody in this group yet.' }}
            </div>
          } @else {
            <!-- Podium -->
            @if (podium().length > 0) {
              <div class="flex items-end justify-center gap-2 sm:gap-3">
                @for (p of podium(); track p.entry.student_id) {
                  <div [class]="p.cardClass">
                    <span [class]="p.badgeClass">{{ p.entry.rank }}</span>
                    @if (p.entry.avatar_url) {
                      <img [src]="p.entry.avatar_url" alt="" class="h-11 w-11 rounded-full border-2 border-background object-cover sm:h-12 sm:w-12" />
                    } @else {
                      <div class="flex h-11 w-11 items-center justify-center rounded-full bg-background text-sm font-bold sm:h-12 sm:w-12">
                        {{ initial(p.entry.full_name) }}
                      </div>
                    }
                    <p class="line-clamp-2 text-center text-xs font-semibold sm:text-sm">{{ p.entry.full_name || 'Unnamed pupil' }}</p>
                    <p class="text-lg font-bold tabular-nums">{{ p.entry.score }}</p>
                  </div>
                }
              </div>
            }

            <!-- Filter + search -->
            @if (showFilters() || showSearch()) {
              <div class="flex flex-wrap items-center gap-2">
                @if (showFilters()) {
                  <div class="inline-flex rounded-lg bg-muted p-1" role="group" aria-label="Show">
                    <button type="button" [class]="filterClass('all')" [attr.aria-pressed]="filter() === 'all'" (click)="filter.set('all')">
                      All <span class="tabular-nums opacity-70">{{ counts().all }}</span>
                    </button>
                    <button type="button" [class]="filterClass('active')" [attr.aria-pressed]="filter() === 'active'" (click)="filter.set('active')">
                      Active <span class="tabular-nums opacity-70">{{ counts().active }}</span>
                    </button>
                    <button type="button" [class]="filterClass('idle')" [attr.aria-pressed]="filter() === 'idle'" (click)="filter.set('idle')">
                      No points <span class="tabular-nums opacity-70">{{ counts().idle }}</span>
                    </button>
                  </div>
                }
                @if (showSearch()) {
                  <label class="relative ml-auto w-full sm:w-56">
                    <svg [appIcon]="Search" class="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"></svg>
                    <input
                      type="search"
                      class="h-9 w-full rounded-md border bg-background pl-8 pr-3 text-sm"
                      placeholder="Find a pupil"
                      aria-label="Find a pupil"
                      [value]="search()"
                      (input)="search.set($any($event.target).value)"
                    />
                  </label>
                }
              </div>
            }

            @if (visible().length === 0) {
              <p class="rounded-xl border border-dashed py-8 text-center text-sm text-muted-foreground">
                {{ filter() === 'idle' && !search() ? 'Everyone scored ' + phrase() + '.' : 'No pupil matches.' }}
              </p>
            } @else {
              <!-- Narrow: one line per pupil -->
              <ul class="rb-list divide-y overflow-hidden rounded-xl border bg-card">
                @for (e of visible(); track e.student_id) {
                  <li [class]="rowClass(e, 'flex items-center gap-3 px-3 py-2.5')">
                    <div class="flex w-8 shrink-0 flex-col items-center">
                      <span class="text-sm font-semibold tabular-nums">{{ e.rank ?? '—' }}</span>
                      @if (e.rank_change !== null && e.rank_change > 0) {
                        <span class="inline-flex items-center text-[10px] font-medium text-emerald-600 dark:text-emerald-400">
                          <svg [appIcon]="ChevronUp" class="h-3 w-3"></svg>{{ e.rank_change }}
                        </span>
                      } @else if (e.rank_change !== null && e.rank_change < 0) {
                        <span class="inline-flex items-center text-[10px] font-medium text-red-600 dark:text-red-400">
                          <svg [appIcon]="ChevronDown" class="h-3 w-3"></svg>{{ -e.rank_change }}
                        </span>
                      }
                    </div>
                    @if (e.avatar_url) {
                      <img [src]="e.avatar_url" alt="" class="h-9 w-9 shrink-0 rounded-full object-cover" />
                    } @else {
                      <div class="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-bold text-muted-foreground">
                        {{ initial(e.full_name) }}
                      </div>
                    }
                    <div class="min-w-0 flex-1">
                      <p class="truncate text-sm font-medium">
                        {{ e.full_name || 'Unnamed pupil' }}
                        @if (isMe(e)) {
                          <span class="text-xs font-normal text-muted-foreground">(you)</span>
                        }
                      </p>
                      <p class="truncate text-[11px] tabular-nums text-muted-foreground">
                        {{ e.homeworks_done }} hw
                        @if (e.avg_homework_pct !== null) {
                          · <span [class]="pctClass(e.avg_homework_pct, 'font-medium')">{{ e.avg_homework_pct }}%</span>
                        }
                        · {{ e.vocab_passed }} vocab · {{ e.active_days }}/{{ d.elapsed_days }} days
                      </p>
                    </div>
                    <p class="shrink-0 text-base font-bold tabular-nums">{{ e.score }}</p>
                  </li>
                }
              </ul>

              <!-- Wide: the full table -->
              <div class="rb-table overflow-x-auto rounded-xl border bg-card">
                <table class="w-full text-sm">
                  <thead>
                    <tr class="border-b text-left text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                      <th class="w-20 px-4 py-2.5">Rank</th>
                      <th class="px-4 py-2.5">Pupil</th>
                      <th class="px-4 py-2.5 text-right">Homeworks</th>
                      <th class="px-4 py-2.5 text-right">Avg</th>
                      <th class="px-4 py-2.5 text-right">Vocab</th>
                      <th class="px-4 py-2.5 text-right" title="Days with a homework or a vocabulary quiz">Days</th>
                      <th class="px-4 py-2.5 text-right">Score</th>
                    </tr>
                  </thead>
                  <tbody class="divide-y">
                    @for (e of visible(); track e.student_id) {
                      <tr [class]="rowClass(e, '')">
                        <td class="px-4 py-2.5">
                          <div class="flex items-center gap-1.5">
                            <span class="w-6 font-semibold tabular-nums">{{ e.rank ?? '—' }}</span>
                            @if (e.rank_change !== null && e.rank_change > 0) {
                              <span class="inline-flex items-center text-[11px] font-medium text-emerald-600 dark:text-emerald-400" [title]="'Up ' + e.rank_change + ' since ' + since()">
                                <svg [appIcon]="ChevronUp" class="h-3.5 w-3.5"></svg>{{ e.rank_change }}
                              </span>
                            } @else if (e.rank_change !== null && e.rank_change < 0) {
                              <span class="inline-flex items-center text-[11px] font-medium text-red-600 dark:text-red-400" [title]="'Down ' + -e.rank_change + ' since ' + since()">
                                <svg [appIcon]="ChevronDown" class="h-3.5 w-3.5"></svg>{{ -e.rank_change }}
                              </span>
                            } @else if (e.rank !== null && e.previous_rank === null && hadPrevious()) {
                              <span class="rounded bg-brand-100 px-1 text-[10px] font-semibold uppercase text-brand-800 dark:bg-brand-500/20 dark:text-brand-200" [title]="'Not ranked ' + since()">new</span>
                            }
                          </div>
                        </td>
                        <td class="px-4 py-2.5">
                          <div class="flex min-w-0 items-center gap-2.5">
                            @if (e.avatar_url) {
                              <img [src]="e.avatar_url" alt="" class="h-8 w-8 shrink-0 rounded-full object-cover" />
                            } @else {
                              <div class="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-bold text-muted-foreground">
                                {{ initial(e.full_name) }}
                              </div>
                            }
                            <span class="truncate font-medium">
                              {{ e.full_name || 'Unnamed pupil' }}
                              @if (isMe(e)) {
                                <span class="text-xs font-normal text-muted-foreground">(you)</span>
                              }
                            </span>
                          </div>
                        </td>
                        <td class="px-4 py-2.5 text-right">
                          <span class="font-semibold tabular-nums">{{ e.homeworks_done }}</span>
                          @if (e.homeworks_done > 0) {
                            <span class="block text-[11px] text-muted-foreground">{{ e.homeworks_passed }} passed</span>
                          }
                        </td>
                        <td [class]="pctClass(e.avg_homework_pct, 'px-4 py-2.5 text-right font-semibold tabular-nums')">
                          {{ e.avg_homework_pct === null ? '—' : e.avg_homework_pct + '%' }}
                        </td>
                        <td class="px-4 py-2.5 text-right">
                          <span class="font-semibold tabular-nums">{{ e.vocab_passed }}</span>
                          @if (e.vocab_passed > 0) {
                            <span class="block text-[11px] text-muted-foreground">Math {{ e.math_vocab_passed }} · RW {{ e.rw_vocab_passed }}</span>
                          }
                        </td>
                        <td class="px-4 py-2.5 text-right">
                          <span class="font-semibold tabular-nums">{{ e.active_days }}</span>
                          <span class="text-[11px] tabular-nums text-muted-foreground">/{{ d.elapsed_days }}</span>
                          <span class="mt-1 block h-1 overflow-hidden rounded-full bg-muted">
                            <span class="block h-full rounded-full bg-brand-500" [style.width.%]="dayPct(e, d)"></span>
                          </span>
                        </td>
                        <td class="px-4 py-2.5 text-right text-base font-bold tabular-nums">{{ e.score }}</td>
                      </tr>
                    }
                  </tbody>
                </table>
              </div>
            }

            @if (pageCount() > 1) {
              <div class="flex items-center justify-between text-sm">
                <p class="text-muted-foreground tabular-nums">{{ rangeLabel() }}</p>
                <div class="flex gap-2">
                  <button type="button" class="rounded-md border px-3 py-1.5 hover:bg-muted disabled:opacity-40" [disabled]="page() <= 1" (click)="goPage(page() - 1)">
                    Previous
                  </button>
                  <button type="button" class="rounded-md border px-3 py-1.5 hover:bg-muted disabled:opacity-40" [disabled]="page() >= pageCount()" (click)="goPage(page() + 1)">
                    Next
                  </button>
                </div>
              </div>
            }
          }

          <p class="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <span class="inline-flex items-center gap-1">
              <svg [appIcon]="ClipboardCheck" class="h-3.5 w-3.5"></svg>
              Homework done: +{{ hwPoints }} each
            </span>
            <span class="inline-flex items-center gap-1">
              <svg [appIcon]="BookOpen" class="h-3.5 w-3.5"></svg>
              Vocabulary quiz passed (70%+): +{{ vocabPoints }} each
            </span>
            <span>Ties go to the higher homework average. {{ periodNote() }} Days: days with a homework or a vocabulary quiz.</span>
          </p>
        </div>
      }
    </div>
  `,
})
export class WeeklyRatingBoard {
  private readonly weekly = inject(WeeklyRatingService);
  private readonly admin = inject(AdminService);
  private readonly toast = inject(ToastService);
  private readonly destroyRef = inject(DestroyRef);

  readonly source = input.required<WeeklySource>();
  /** The group or class id for `group` / `class`; ignored by `admin` and `student`. */
  readonly scopeId = input<number | null>(null);

  protected readonly CalendarDays = CalendarDays;
  protected readonly ChevronLeft = ChevronLeft;
  protected readonly ChevronRight = ChevronRight;
  protected readonly ChevronUp = ChevronUp;
  protected readonly ChevronDown = ChevronDown;
  protected readonly Trophy = Trophy;
  protected readonly Users = Users;
  protected readonly BookOpen = BookOpen;
  protected readonly ClipboardCheck = ClipboardCheck;
  protected readonly Copy = Copy;
  protected readonly Download = Download;
  protected readonly Search = Search;
  protected readonly hwPoints = WEEKLY_HOMEWORK_POINTS;
  protected readonly vocabPoints = WEEKLY_VOCAB_POINTS;
  protected readonly periods = PERIODS;
  protected readonly presets = PRESETS;
  protected readonly today = todayStr();

  private readonly stored = loadStored();
  protected readonly period = signal<RatingPeriod>(this.stored.period);
  /** A day inside the shown week or month; null = the current one. */
  protected readonly anchor = signal<string | null>(null);
  /** The applied custom range. */
  protected readonly range = signal<RatingSpan>(this.stored.range ?? { from: addDays(this.today, -29), to: this.today });
  protected readonly draftFrom = signal(this.range().from);
  protected readonly draftTo = signal(this.range().to);
  protected readonly rangeError = signal<string | null>(null);

  protected readonly page = signal(1);
  /** The admin's or the student's chosen group; null = all pupils (admin) or the first group (student). */
  protected readonly pickedGroup = signal<number | null>(null);
  private readonly adminGroups = signal<{ id: number; name: string }[]>([]);
  protected readonly filter = signal<Filter>('all');
  protected readonly search = signal('');
  protected readonly exporting = signal(false);

  protected readonly data = signal<WeeklyRatingResponse | null>(null);
  protected readonly isLoading = signal(true);
  protected readonly loadError = signal<string | null>(null);
  private seq = 0;

  protected readonly query = computed<RatingQuery>(() => {
    const p = this.period();
    if (p === 'range') return { period: 'range', from: this.range().from, to: this.range().to };
    return { period: p, date: this.anchor() };
  });

  /** "week", "month", "period" — for the buttons and sentences around the board. */
  protected readonly noun = computed(() => (this.period() === 'range' ? 'period' : this.period()));

  /** "this week", "that month", "in these dates". */
  protected readonly phrase = computed(() => {
    const p = this.period();
    if (p === 'range') return 'in these dates';
    const current = !this.data() || this.data()!.next === null;
    return (current ? 'this ' : 'that ') + p;
  });

  /** What a rank change is measured against. */
  protected readonly since = computed(() => {
    const p = this.period();
    if (p === 'week') return 'the week before';
    if (p === 'month') return 'the month before';
    const days = this.data()?.days ?? 0;
    return 'the ' + days + ' ' + (days === 1 ? 'day' : 'days') + ' before';
  });

  protected readonly periodNote = computed(() => {
    const p = this.period();
    if (p === 'week') return 'Weeks run Monday to Sunday.';
    if (p === 'month') return 'Months are calendar months.';
    return 'Both dates count.';
  });

  protected readonly label = computed(() => {
    const d = this.data();
    if (!d) return this.period() === 'range' ? spanLabel(this.range().from, this.range().to) : 'This ' + this.noun();
    return d.period === 'month' ? monthLabel(d.start) : spanLabel(d.start, d.end);
  });

  protected readonly draftChanged = computed(
    () => this.draftFrom() !== this.range().from || this.draftTo() !== this.range().to,
  );

  protected readonly me = computed(() => (this.source() === 'student' ? this.data()?.me ?? null : null));

  protected readonly noGroups = computed(() => {
    const d = this.data();
    return this.source() === 'student' && !!d && (d.groups ?? []).length === 0;
  });

  protected readonly pickerGroups = computed(() => {
    const src = this.source();
    if (src === 'admin') return this.adminGroups();
    if (src === 'student') {
      const groups = this.data()?.groups ?? [];
      return groups.length > 1 ? groups : [];
    }
    return [];
  });

  /** Staff can take the list out: a Telegram post or a spreadsheet. Pupils only look. */
  protected readonly canExport = computed(() => this.source() !== 'student');
  protected readonly hasRanked = computed(() => (this.data()?.entries ?? []).some((e) => e.rank !== null));
  /** "new" means something only when the span before had a ranking to be new against. */
  protected readonly hadPrevious = computed(() => (this.data()?.entries ?? []).some((e) => e.previous_rank !== null));
  protected readonly pickedGroupName = computed(() => {
    const id = this.pickedGroup();
    return this.pickerGroups().find((g) => g.id === id)?.name ?? (this.source() === 'admin' ? 'All pupils' : '');
  });

  protected readonly counts = computed(() => {
    const entries = this.data()?.entries ?? [];
    const active = entries.filter((e) => e.score > 0).length;
    return { all: entries.length, active, idle: entries.length - active };
  });

  /** Staff only (a pupil should not get a list of who scored nothing), and only in a roster that has
   *  both kinds; the school-wide list is all active. */
  protected readonly showFilters = computed(() => {
    const d = this.data();
    const c = this.counts();
    return !!d && this.source() !== 'student' && d.scope.kind !== 'all' && c.active > 0 && c.idle > 0;
  });
  protected readonly showSearch = computed(() => (this.data()?.entries.length ?? 0) > 8);

  protected readonly visible = computed(() => {
    const entries = this.data()?.entries ?? [];
    const f = this.filter();
    const q = this.search().trim().toLowerCase();
    return entries.filter(
      (e) =>
        (f === 'all' || (f === 'active') === e.score > 0) &&
        (!q || (e.full_name ?? '').toLowerCase().includes(q)),
    );
  });

  /** Ranks 1–3 with points, laid out 2 · 1 · 3 so the winner stands in the middle. */
  protected readonly podium = computed(() => {
    if (this.page() > 1 || this.filter() === 'idle' || this.search().trim()) return [];
    const top = (this.data()?.entries ?? []).filter((e) => e.rank !== null && e.rank <= 3 && e.score > 0).slice(0, 3);
    if (top.length === 0) return [];
    const order = top.length === 3 ? [top[1]!, top[0]!, top[2]!] : top.length === 2 ? [top[1]!, top[0]!] : top;
    return order.map((entry) => {
      const r = entry.rank!;
      const tone =
        r === 1
          ? 'bg-amber-100 dark:bg-amber-500/15 pt-6 pb-4'
          : r === 2
            ? 'bg-slate-100 dark:bg-slate-500/15 pt-4 pb-3'
            : 'bg-orange-100/70 dark:bg-orange-500/10 pt-3 pb-3';
      const badge =
        r === 1 ? 'bg-amber-500 text-white' : r === 2 ? 'bg-slate-400 text-white' : 'bg-orange-400 text-white';
      return {
        entry,
        cardClass: cn('relative flex w-1/3 max-w-[13rem] flex-col items-center gap-1.5 rounded-xl px-2', tone),
        badgeClass: cn('absolute -top-2.5 flex h-6 w-6 items-center justify-center rounded-full text-xs font-bold shadow', badge),
      };
    });
  });

  protected readonly pageCount = computed(() => {
    const d = this.data();
    return d && d.page_size > 0 ? Math.max(1, Math.ceil(d.total / d.page_size)) : 1;
  });

  protected readonly rangeLabel = computed(() => {
    const d = this.data();
    if (!d) return '';
    const from = (d.page - 1) * d.page_size + 1;
    const to = Math.min(d.total, d.page * d.page_size);
    return from + '–' + to + ' of ' + d.total;
  });

  constructor() {
    // A new scope starts on the current week or month, page one, the default group.
    effect(() => {
      this.source();
      this.scopeId();
      untracked(() => {
        this.anchor.set(null);
        this.page.set(1);
        this.pickedGroup.set(null);
        this.filter.set('all');
        this.search.set('');
        this.data.set(null);
      });
    });

    effect(() => {
      const src = this.source();
      const scope = this.scopeId();
      const query = this.query();
      const group = this.pickedGroup();
      const page = this.page();
      untracked(() => this.load(src, scope, query, group, page));
    });

    effect(() => {
      const period = this.period();
      const range = this.range();
      try {
        localStorage.setItem(STORE_KEY, JSON.stringify({ period, from: range.from, to: range.to }));
      } catch {
        /* private window or blocked storage: the board just forgets */
      }
    });

    effect(() => {
      if (this.source() !== 'admin') return;
      untracked(() =>
        this.admin
          .listAllGroups()
          .pipe(takeUntilDestroyed(this.destroyRef))
          .subscribe({
            next: (groups) => this.adminGroups.set(groups.map((g) => ({ id: g.id, name: g.name }))),
            error: () => this.adminGroups.set([]),
          }),
      );
    });
  }

  private request(
    src: WeeklySource,
    scope: number | null,
    query: RatingQuery,
    group: number | null,
    page: number,
  ): Observable<WeeklyRatingResponse> | null {
    switch (src) {
      case 'group':
        return scope ? this.weekly.group(scope, query) : null;
      case 'class':
        return scope ? this.weekly.counselorClass(scope, query) : null;
      case 'admin':
        return this.weekly.admin({ ...query, group_id: group, page, page_size: ADMIN_PAGE_SIZE });
      case 'student':
        return this.weekly.student({ ...query, group_id: group });
    }
  }

  private load(src: WeeklySource, scope: number | null, query: RatingQuery, group: number | null, page: number): void {
    const req = this.request(src, scope, query, group, page);
    if (!req) return;
    const seq = ++this.seq;
    this.isLoading.set(true);
    this.loadError.set(null);
    req.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: (res) => {
        if (seq !== this.seq) return;
        this.data.set(res);
        // The student route picks their first group when none is asked for; show it as picked.
        if (src === 'student' && group === null && res.scope.id !== null) this.pickedGroup.set(res.scope.id);
        this.isLoading.set(false);
      },
      error: (err: unknown) => {
        if (seq !== this.seq) return;
        this.data.set(null);
        this.loadError.set(apiErrorMessage(err, 'Could not load the rating.'));
        this.isLoading.set(false);
      },
    });
  }

  protected reload(): void {
    this.load(this.source(), this.scopeId(), this.query(), this.pickedGroup(), this.page());
  }

  protected setPeriod(p: RatingPeriod): void {
    if (p === this.period()) return;
    this.page.set(1);
    this.anchor.set(null);
    this.rangeError.set(null);
    this.period.set(p);
  }

  /** One span back or forward; the response says which. */
  protected step(to: RatingSpan | null): void {
    if (!to) return;
    this.page.set(1);
    if (this.period() === 'range') this.setRange(to);
    else this.anchor.set(to.from);
  }

  protected goCurrent(): void {
    this.page.set(1);
    this.anchor.set(null);
  }

  private setRange(r: RatingSpan): void {
    this.rangeError.set(null);
    this.draftFrom.set(r.from);
    this.draftTo.set(r.to);
    this.range.set(r);
  }

  protected applyRange(): void {
    const from = this.draftFrom();
    const to = this.draftTo();
    if (!ISO_DAY.test(from) || !ISO_DAY.test(to)) return this.rangeError.set('Pick both dates.');
    if (to < from) return this.rangeError.set('The end date is before the start date.');
    if (spanDays(from, to) > RATING_MAX_RANGE_DAYS) {
      return this.rangeError.set('Pick at most ' + RATING_MAX_RANGE_DAYS + ' days.');
    }
    this.page.set(1);
    this.setRange({ from, to });
  }

  protected preset(days: number): void {
    this.page.set(1);
    this.setRange({ from: addDays(this.today, -(days - 1)), to: this.today });
  }

  protected isPreset(days: number): boolean {
    const r = this.range();
    return r.to === this.today && r.from === addDays(this.today, -(days - 1));
  }

  protected goPage(page: number): void {
    this.page.set(Math.max(1, Math.min(page, this.pageCount())));
  }

  protected pickGroup(value: string): void {
    const id = value ? Number(value) : null;
    this.page.set(1);
    this.pickedGroup.set(id && Number.isFinite(id) ? id : null);
  }

  // --- taking the list out --------------------------------------------------------------

  /** A ranked list in Uzbek with medals, ready to paste into the group's Telegram chat. */
  protected copyForTelegram(): void {
    const d = this.data();
    if (!d) return;
    const ranked = d.entries.filter((e) => e.rank !== null);
    const shown = ranked.slice(0, 30);
    const title = d.period === 'week' ? 'Haftalik reyting' : d.period === 'month' ? 'Oylik reyting' : 'Reyting';
    const medal = (rank: number) => (rank === 1 ? '🥇' : rank === 2 ? '🥈' : rank === 3 ? '🥉' : rank + '.');
    const lines = [
      '🏆 ' + title + (d.scope.name ? ' — ' + d.scope.name : ''),
      '📅 ' + uzSpan(d.period, d.start, d.end),
      '',
      ...shown.map((e) => {
        const parts = [e.homeworks_done + ' ta uy vazifasi', e.vocab_passed + " ta lug'at"];
        return medal(e.rank!) + ' ' + (e.full_name || "O'quvchi") + ' — ' + e.score + ' ball (' + parts.join(', ') + ')';
      }),
    ];
    if (ranked.length > shown.length) lines.push('… va yana ' + (ranked.length - shown.length) + ' kishi');
    lines.push('', "✅ Uy vazifasi: +" + this.hwPoints + " ball · 📖 Lug'at testi (70%+): +" + this.vocabPoints + ' ball');
    const text = lines.join('\n');
    const clipboard = typeof navigator === 'undefined' ? undefined : navigator.clipboard;
    if (!clipboard) {
      this.toast.toast({ title: 'Copying is blocked in this browser', variant: 'destructive' });
      return;
    }
    clipboard.writeText(text).then(
      () => this.toast.toast({ title: 'Copied', description: 'Paste it into the Telegram group.' }),
      () => this.toast.toast({ title: 'Could not copy', variant: 'destructive' }),
    );
  }

  /** Every row as a CSV; the school-wide list is fetched page by page so nothing is cut off. */
  protected async exportCsv(): Promise<void> {
    const d = this.data();
    if (!d || this.exporting()) return;
    this.exporting.set(true);
    try {
      let entries = d.entries;
      if (this.source() === 'admin' && d.total > d.entries.length) {
        entries = [];
        for (let page = 1; entries.length < d.total && page <= 100; page++) {
          const res = await firstValueFrom(
            this.weekly.admin({ ...this.query(), group_id: this.pickedGroup(), page, page_size: 200 }),
          );
          if (res.entries.length === 0) break;
          entries.push(...res.entries);
        }
      }
      const head = [
        'Rank',
        'Pupil',
        'Homeworks done',
        'Homeworks passed',
        'Avg homework %',
        'Math vocab passed',
        'RW vocab passed',
        'Vocab passed',
        'Active days',
        'Days so far',
        'Score',
        'Previous rank',
      ];
      const rows = entries.map((e) => [
        e.rank,
        e.full_name,
        e.homeworks_done,
        e.homeworks_passed,
        e.avg_homework_pct,
        e.math_vocab_passed,
        e.rw_vocab_passed,
        e.vocab_passed,
        e.active_days,
        d.elapsed_days,
        e.score,
        e.previous_rank,
      ]);
      const csv = [head, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');
      const scope = (d.scope.name ?? 'all-pupils').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') || 'rating';
      const url = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = 'rating-' + scope + '-' + d.start + '_' + d.end + '.csv';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      this.toast.toast({ title: apiErrorMessage(err, 'Could not prepare the file.'), variant: 'destructive' });
    } finally {
      this.exporting.set(false);
    }
  }

  // --- presentation ---------------------------------------------------------------------

  protected segClass(p: RatingPeriod): string {
    return cn(
      'rounded-md px-3 py-1.5 text-sm font-medium transition-colors',
      this.period() === p ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
    );
  }

  protected filterClass(f: Filter): string {
    return cn(
      'rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
      this.filter() === f ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
    );
  }

  protected dayPct(e: WeeklyRatingEntry, d: WeeklyRatingResponse): number {
    return d.elapsed_days > 0 ? Math.min(100, Math.round((e.active_days / d.elapsed_days) * 100)) : 0;
  }

  protected isMe(e: WeeklyRatingEntry): boolean {
    const m = this.me();
    return !!m && m.student_id === e.student_id;
  }

  protected rowClass(e: WeeklyRatingEntry, base: string): string {
    return cn(base, this.isMe(e) && 'bg-brand-50/70 dark:bg-brand-500/10', e.rank === null && 'text-muted-foreground');
  }

  protected pctClass(pct: number | null, base: string): string {
    return cn(
      base,
      pct === null
        ? 'text-muted-foreground'
        : pct >= 70
          ? 'text-emerald-600 dark:text-emerald-400'
          : pct >= 40
            ? 'text-amber-600 dark:text-amber-400'
            : 'text-red-600 dark:text-red-400',
    );
  }

  protected initial(name: string | null): string {
    return initialOf(name);
  }
}

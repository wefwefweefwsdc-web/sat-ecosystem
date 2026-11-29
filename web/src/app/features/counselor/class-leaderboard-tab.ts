import { Component, DestroyRef, computed, effect, inject, input, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Award, Crown, Medal, Trophy } from 'lucide';
import { Icon } from '@ui';
import { CounselorService, type CounselorLeaderboardEntry } from '@core/counselor';
import { cn } from '@lib/utils';
import { ClassAvatar } from './class-avatar';
import { productivityColor } from './class-format';

/**
 * Port of the `LeaderboardTab` sub-component of ClassDetailPage.tsx.
 *
 * One deviation: React returned early while loading, so the sort buttons vanished for the
 * length of every re-fetch — including the one your own click started. They stay put here.
 */

const SORT_OPTIONS = [
  { value: 'productivity', label: 'Unumdorlik' },
  { value: 'score', label: 'Ball' },
  { value: 'tests', label: 'Testlar' },
  { value: 'streak', label: 'Streak' },
] as const;

const PODIUM_ICONS = [Crown, Medal, Award];
const PODIUM_COLORS = ['text-amber-500', 'text-slate-400', 'text-amber-700'];
const PODIUM_BG = [
  'bg-amber-50 dark:bg-amber-900/20 border-amber-200 dark:border-amber-800',
  'bg-slate-50 dark:bg-slate-800/30 border-slate-200',
  'bg-amber-100/60 dark:bg-amber-950/30 border-amber-300 dark:border-amber-800',
];

@Component({
  selector: 'app-class-leaderboard-tab',
  imports: [Icon, ClassAvatar],
  host: { class: 'block space-y-5' },
  template: `
    <!-- Sort selector -->
    <div class="flex flex-wrap items-center gap-2">
      @for (opt of sortOptions; track opt.value) {
        <button type="button" [class]="sortButtonClass(opt.value)" (click)="sortBy.set(opt.value)">
          {{ opt.label }}
        </button>
      }
    </div>

    @if (isLoading()) {
      <div class="space-y-2">
        @for (i of [1, 2, 3]; track i) {
          <div class="h-20 animate-pulse rounded-2xl bg-muted"></div>
        }
      </div>
    } @else {
      <!-- Podium -->
      @if (top3().length > 0) {
        <div class="grid grid-cols-3 gap-3">
          @for (e of top3(); track e.student_id; let i = $index) {
            <div [class]="podiumClass(i)">
              <svg [appIcon]="podiumIcon(i)" [class]="podiumIconClass(i)"></svg>
              <app-class-avatar [name]="e.full_name" [url]="e.avatar_url" [size]="10" />
              <div class="mx-auto w-fit"></div>
              <p class="truncate text-sm font-bold text-foreground">{{ e.full_name || '—' }}</p>
              <p [class]="podiumValueClass(i)">{{ valueFor(e) }}</p>
              @if (!e.subscription_active) {
                <span class="rounded-full bg-red-100 px-1.5 py-0.5 text-[10px] text-red-600">
                  O'chirilgan
                </span>
              }
            </div>
          }
        </div>
      }

      <!-- Remaining -->
      @if (rest().length > 0) {
        <div class="overflow-hidden rounded-xl border">
          <table class="w-full text-sm">
            <tbody class="divide-y divide-border">
              @for (e of rest(); track e.student_id) {
                <tr [class]="rowClass(e)">
                  <td class="w-10 px-4 py-3 font-mono font-black text-muted-foreground">
                    {{ e.rank }}
                  </td>
                  <td class="px-4 py-3">
                    <div class="flex items-center gap-2.5">
                      <app-class-avatar [name]="e.full_name" [url]="e.avatar_url" [size]="8" />
                      <span class="truncate font-semibold text-foreground">
                        {{ e.full_name || '—' }}
                      </span>
                      @if (!e.subscription_active) {
                        <span
                          class="shrink-0 rounded-full bg-red-100 px-1.5 py-0.5 text-[10px] text-red-600"
                        >
                          O'chirilgan
                        </span>
                      }
                    </div>
                  </td>
                  <td class="px-4 py-3 text-right font-black text-foreground">{{ valueFor(e) }}</td>
                  <td class="w-28 px-4 py-3">
                    <div class="flex items-center gap-2">
                      <div class="h-2 flex-1 overflow-hidden rounded-full bg-muted">
                        <div
                          [class]="barClass(e.productivity_score)"
                          [style.width.%]="e.productivity_score"
                        ></div>
                      </div>
                      <span class="w-8 text-right text-xs font-bold">
                        {{ e.productivity_score }}%
                      </span>
                    </div>
                  </td>
                </tr>
              }
            </tbody>
          </table>
        </div>
      }

      @if (entries().length === 0) {
        <div
          class="rounded-2xl border-2 border-dashed border-muted-foreground/20 py-20 text-center"
        >
          <svg [appIcon]="Trophy" class="mx-auto mb-3 h-12 w-12 text-muted-foreground/30"></svg>
          <p class="font-semibold text-muted-foreground">Hali talabalar yo'q</p>
        </div>
      }
    }
  `,
})
export class ClassLeaderboardTab {
  private readonly counselor = inject(CounselorService);
  private readonly destroyRef = inject(DestroyRef);

  readonly classId = input.required<number>();

  protected readonly Trophy = Trophy;
  protected readonly sortOptions = SORT_OPTIONS;

  protected readonly entries = signal<CounselorLeaderboardEntry[]>([]);
  protected readonly isLoading = signal(true);
  protected readonly sortBy = signal<string>('productivity');

  protected readonly top3 = computed(() => this.entries().slice(0, 3));
  protected readonly rest = computed(() => this.entries().slice(3));

  constructor() {
    // The sort key is part of the server query, exactly as it was part of React's query key.
    effect(() => {
      const id = this.classId();
      const sort = this.sortBy();
      this.isLoading.set(true);
      this.counselor
        .getLeaderboard(id, sort)
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe({
          next: (entries) => {
            this.entries.set(entries);
            this.isLoading.set(false);
          },
          error: () => {
            this.entries.set([]);
            this.isLoading.set(false);
          },
        });
    });
  }

  protected valueFor(e: CounselorLeaderboardEntry): string {
    const sort = this.sortBy();
    if (sort === 'score') return `${e.latest_score ?? '—'} ball`;
    if (sort === 'tests') return `${e.tests_taken} ta test`;
    if (sort === 'streak') return `${e.current_streak} kun`;
    return `${e.productivity_score}%`;
  }

  protected sortButtonClass(value: string): string {
    return cn(
      'px-3 py-1.5 rounded-lg text-sm font-semibold transition-all',
      this.sortBy() === value
        ? 'bg-brand-800 text-white shadow-md'
        : 'bg-muted text-muted-foreground hover:bg-muted/80',
    );
  }

  protected podiumIcon(i: number): typeof Crown {
    return PODIUM_ICONS[i] ?? Award;
  }

  protected podiumClass(i: number): string {
    return cn('rounded-2xl border p-4 text-center space-y-2', PODIUM_BG[i]);
  }

  protected podiumIconClass(i: number): string {
    return cn('h-7 w-7 mx-auto', PODIUM_COLORS[i]);
  }

  protected podiumValueClass(i: number): string {
    return cn('text-lg font-black', PODIUM_COLORS[i]);
  }

  protected rowClass(e: CounselorLeaderboardEntry): string {
    return cn('hover:bg-muted/30 transition-colors', !e.subscription_active && 'opacity-50');
  }

  protected barClass(score: number): string {
    return cn('h-full rounded-full transition-all', productivityColor(score));
  }
}

import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { CalendarDays, Flame, Medal, Star, Trophy, type IconNode } from 'lucide';
import { Icon } from '@ui';
import { AuthStore } from '@core/auth';
import { LeaderboardService, type LeaderboardEntry, type LeaderboardSort } from '@core/leaderboard';
import { cn } from '../../lib/utils';
import { WeeklyRatingBoard } from '../shared/weekly-rating-board';

/** Port of frontend/src/pages/student/LeaderboardPage.tsx. */

interface BoardTab {
  key: LeaderboardSort;
  label: string;
  icon: IconNode;
  unit: string;
}

const TABS: BoardTab[] = [
  { key: 'score', label: 'SAT Score', icon: Trophy, unit: 'pts' },
  { key: 'points', label: 'XP Points', icon: Star, unit: 'xp' },
  { key: 'streak', label: 'Streak', icon: Flame, unit: 'days' },
];

/** The top three get a medal; everyone else gets their number. */
function rankMedal(rank: number): string | null {
  if (rank === 1) return '🥇';
  if (rank === 2) return '🥈';
  if (rank === 3) return '🥉';
  return null;
}

function statValue(entry: LeaderboardEntry, sortBy: LeaderboardSort): string | number {
  if (sortBy === 'score') return entry.average_score || '—';
  if (sortBy === 'points') return entry.total_points.toLocaleString();
  return entry.current_streak;
}

@Component({
  selector: 'app-leaderboard-page',
  imports: [Icon, WeeklyRatingBoard],
  template: `
    <div class="mx-auto max-w-2xl space-y-6 px-4 py-8">
      <!-- Header -->
      <div>
        <h1 class="flex items-center gap-2 text-2xl font-bold">
          <svg [appIcon]="Trophy" class="h-6 w-6 text-primary"></svg>
          Leaderboard
        </h1>
        <p class="mt-1 text-sm text-muted-foreground">
          Top students ranked by performance across the platform.
        </p>
      </div>

      <!-- All time / this week -->
      <div class="flex w-fit gap-1 rounded-lg bg-muted p-1">
        <button type="button" [class]="modeClasses(false)" (click)="weekly.set(false)">
          <svg [appIcon]="Trophy" class="h-3.5 w-3.5"></svg>
          All time
        </button>
        <button type="button" [class]="modeClasses(true)" (click)="weekly.set(true)">
          <svg [appIcon]="CalendarDays" class="h-3.5 w-3.5"></svg>
          Homework rating
        </button>
      </div>

      @if (weekly()) {
        <app-weekly-rating-board source="student" />
      } @else {
      <!-- My rank banner -->
      @if (myRank()) {
        <div class="flex items-center justify-between rounded-xl border bg-primary/5 px-4 py-3">
          <div class="flex items-center gap-2 text-sm font-medium">
            <svg [appIcon]="Medal" class="h-4 w-4 text-primary"></svg>
            Your rank
          </div>
          <span class="text-lg font-bold text-primary">#{{ myRank() }}</span>
        </div>
      }

      <!-- Tabs -->
      <div class="flex w-fit gap-1 rounded-lg bg-muted p-1">
        @for (tab of tabs; track tab.key) {
          <button type="button" [class]="tabClasses(tab.key)" (click)="select(tab.key)">
            <svg [appIcon]="tab.icon" class="h-3.5 w-3.5"></svg>
            {{ tab.label }}
          </button>
        }
      </div>

      <!-- List -->
      <div class="space-y-2">
        @if (isLoading()) {
          @for (row of skeletons; track row) {
            <div class="h-16 animate-pulse rounded-xl bg-muted"></div>
          }
        } @else if (rows().length === 0) {
          <div class="py-16 text-center text-muted-foreground">
            <svg [appIcon]="Trophy" class="mx-auto mb-3 h-12 w-12 opacity-20"></svg>
            <p>No data yet. Complete a test to appear on the leaderboard.</p>
          </div>
        } @else {
          @for (row of rows(); track row.entry.user_id; let i = $index) {
            <div [class]="row.classes" [style.transitionDelay]="i * 30 + 'ms'">
              <div class="flex w-10 shrink-0 items-center justify-center">
                @if (row.medal) {
                  <span class="text-2xl">{{ row.medal }}</span>
                } @else {
                  <span class="w-8 text-center text-sm font-bold text-muted-foreground">
                    #{{ row.entry.rank }}
                  </span>
                }
              </div>

              @if (row.entry.avatar_url) {
                <img
                  [src]="row.entry.avatar_url"
                  [alt]="row.entry.user_name"
                  class="h-10 w-10 rounded-full border-2 border-border object-cover"
                />
              } @else {
                <div
                  class="flex h-10 w-10 items-center justify-center rounded-full border-2 border-border bg-primary/10 text-sm font-bold text-primary"
                >
                  {{ row.initials }}
                </div>
              }

              <div class="min-w-0 flex-1">
                <p [class]="row.nameClasses">
                  {{ row.entry.user_name }}
                  @if (row.isMe) {
                    <span class="text-xs font-normal">(you)</span>
                  }
                </p>
                <p class="text-xs text-muted-foreground">{{ row.meta }}</p>
              </div>

              <div class="shrink-0 text-right">
                <p class="text-lg font-bold text-foreground">{{ row.stat }}</p>
                <p class="text-xs text-muted-foreground">{{ unit() }}</p>
              </div>
            </div>
          }
        }
      </div>

      @if (rows().length > 0) {
        <p class="pt-2 text-center text-xs text-muted-foreground">
          Showing top {{ rows().length }} students · Rankings update in real time
        </p>
      }
      }
    </div>
  `,
  host: { class: 'contents' },
})
export class LeaderboardPage {
  private readonly leaderboard = inject(LeaderboardService);
  private readonly auth = inject(AuthStore);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly Trophy = Trophy;
  protected readonly Medal = Medal;
  protected readonly CalendarDays = CalendarDays;
  protected readonly tabs = TABS;
  protected readonly skeletons = Array.from({ length: 10 }, (_, i) => i);

  /** "Homework rating" shows the group's homework + vocabulary rating (week, month or dates) instead. */
  protected readonly weekly = signal(false);
  protected readonly sortBy = signal<LeaderboardSort>('score');
  protected readonly isLoading = signal(true);
  protected readonly entries = signal<LeaderboardEntry[]>([]);
  protected readonly myRank = signal<number | null>(null);

  protected readonly unit = computed(
    () => TABS.find((t) => t.key === this.sortBy())?.unit ?? 'pts',
  );

  protected readonly rows = computed(() => {
    const sortBy = this.sortBy();
    const myId = this.auth.user()?.id;
    return this.entries().map((entry) => {
      const isMe = entry.user_id === myId;
      const streak = entry.current_streak > 0 ? ` · 🔥 ${entry.current_streak}d streak` : '';
      return {
        entry,
        isMe,
        medal: rankMedal(entry.rank),
        initials: (entry.user_name || 'A').charAt(0).toUpperCase(),
        stat: statValue(entry, sortBy),
        meta: `Level ${entry.level} · ${entry.tests_taken} tests${streak}`,
        classes: cn(
          'flex items-center gap-4 rounded-xl border px-4 py-3 transition-all duration-300',
          isMe ? 'border-primary/30 bg-primary/5 shadow-sm' : 'bg-card hover:bg-muted/50',
        ),
        nameClasses: cn('truncate text-sm font-semibold', isMe && 'text-primary'),
      };
    });
  });

  constructor() {
    this.load();
  }

  protected modeClasses(weekly: boolean): string {
    return cn(
      'flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition-colors',
      this.weekly() === weekly
        ? 'bg-background text-foreground shadow-sm'
        : 'text-muted-foreground hover:text-foreground',
    );
  }

  protected tabClasses(key: LeaderboardSort): string {
    return cn(
      'flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition-colors',
      this.sortBy() === key
        ? 'bg-background text-foreground shadow-sm'
        : 'text-muted-foreground hover:text-foreground',
    );
  }

  /** Each tab is its own query in React, so switching tabs refetches. */
  protected select(key: LeaderboardSort): void {
    if (this.sortBy() === key) return;
    this.sortBy.set(key);
    this.load();
  }

  private load(): void {
    this.isLoading.set(true);
    this.leaderboard
      .get(this.sortBy())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (res) => {
          this.entries.set(res.leaderboard ?? []);
          this.myRank.set(res.my_rank);
          this.isLoading.set(false);
        },
        error: () => this.isLoading.set(false),
      });
  }
}

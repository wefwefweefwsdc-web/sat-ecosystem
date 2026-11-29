import { Component, DestroyRef, computed, inject, input, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ArrowLeft, CalendarDays, Pencil, Trophy, Users } from 'lucide';
import { Icon } from '@ui';
import { CounselorService, type CounselorClass } from '@core/counselor';
import { cn } from '@lib/utils';
import { ClassEditDialog } from './class-edit-dialog';
import { ClassStudentsTab } from './class-students-tab';
import { ClassLeaderboardTab } from './class-leaderboard-tab';
import { WeeklyRatingBoard } from '../shared/weekly-rating-board';

/**
 * Port of frontend/src/pages/counselor/ClassDetailPage.tsx — `/counselor/classes/:id`.
 *
 * The header reads the class out of the counselor's own class list rather than fetching one
 * by id, because that is the only endpoint there is; both tabs fetch their own data.
 */

const TABS = [
  { key: 'Talabalar', icon: Users },
  { key: 'Reyting', icon: Trophy },
  { key: 'Haftalik', icon: CalendarDays },
] as const;
type Tab = (typeof TABS)[number]['key'];

@Component({
  selector: 'app-class-detail-page',
  imports: [Icon, RouterLink, ClassEditDialog, ClassStudentsTab, ClassLeaderboardTab, WeeklyRatingBoard],
  host: { class: 'block space-y-5' },
  template: `
    <div class="flex items-center gap-3">
      <a routerLink="/counselor" class="text-muted-foreground transition-colors hover:text-foreground">
        <svg [appIcon]="ArrowLeft" class="h-5 w-5"></svg>
      </a>
      <div class="min-w-0">
        <div class="flex items-center gap-2">
          <h1 class="truncate text-xl font-bold text-foreground">{{ cls()?.name || 'Sinf' }}</h1>
          @if (cls()) {
            <button
              type="button"
              class="shrink-0 rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-brand-700"
              title="Tahrirlash"
              (click)="editOpen.set(true)"
            >
              <svg [appIcon]="Pencil" class="h-4 w-4"></svg>
            </button>
          }
        </div>
        @if (cls(); as c) {
          <p class="text-sm text-muted-foreground">
            {{ c.member_count }} talaba · {{ c.active_member_count }} faol ·
            <span class="ml-1 font-mono text-brand-600">{{ c.join_code }}</span>
          </p>
        }
      </div>
    </div>

    <!-- Class-level numbers: the same two the dashboard card shows, spelled out here. -->
    @if (cls(); as c) {
      <div class="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div class="rounded-xl border bg-card px-4 py-3">
          <p class="text-xs text-muted-foreground">O'rtacha ball</p>
          <p class="text-xl font-black text-brand-700">{{ c.avg_latest_score ?? '—' }}</p>
        </div>
        <div class="rounded-xl border bg-card px-4 py-3">
          <p class="text-xs text-muted-foreground">Yechilgan testlar</p>
          <p class="text-xl font-black text-foreground">{{ c.total_tests_taken }}</p>
        </div>
        <div class="rounded-xl border bg-card px-4 py-3">
          <p class="text-xs text-muted-foreground">Faol obunalar</p>
          <p class="text-xl font-black text-emerald-600">{{ c.active_member_count }}</p>
        </div>
        <div class="rounded-xl border bg-card px-4 py-3">
          <p class="text-xs text-muted-foreground">Jami talabalar</p>
          <p class="text-xl font-black text-foreground">{{ c.member_count }}</p>
        </div>
      </div>
    }

    <!-- Tabs -->
    <div class="flex w-fit gap-1 rounded-xl bg-muted p-1">
      @for (t of tabs; track t.key) {
        <button type="button" [class]="tabClass(t.key)" (click)="activeTab.set(t.key)">
          <svg [appIcon]="t.icon" class="mr-1.5 inline h-4 w-4"></svg>
          {{ t.key }}
        </button>
      }
    </div>

    @if (activeTab() === 'Talabalar') {
      <app-class-students-tab [classId]="classId()" />
    } @else if (activeTab() === 'Reyting') {
      <app-class-leaderboard-tab [classId]="classId()" />
    } @else {
      <app-weekly-rating-board source="class" [scopeId]="classId()" />
    }

    <app-class-edit-dialog
      [cls]="cls()"
      [(open)]="editOpen"
      (saved)="patchClass($event)"
      (deleted)="leave()"
    />
  `,
})
export class ClassDetailPage {
  private readonly counselor = inject(CounselorService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly router = inject(Router);

  /** Bound from the route by `withComponentInputBinding()`. */
  readonly id = input('');

  protected readonly ArrowLeft = ArrowLeft;
  protected readonly Pencil = Pencil;
  protected readonly tabs = TABS;
  protected readonly editOpen = signal(false);

  protected readonly classId = computed(() => parseInt(this.id() || '0', 10));
  protected readonly activeTab = signal<Tab>('Talabalar');

  private readonly classes = signal<CounselorClass[]>([]);
  protected readonly cls = computed<CounselorClass | null>(
    () => this.classes().find((c) => c.id === this.classId()) ?? null,
  );

  constructor() {
    this.counselor
      .listClasses()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (classes) => this.classes.set(classes),
        error: () => this.classes.set([]),
      });
  }

  protected patchClass(updated: CounselorClass): void {
    this.classes.update((list) => list.map((c) => (c.id === updated.id ? updated : c)));
  }

  /** An archived class has no detail page left to show, so the page steps back to the list. */
  protected leave(): void {
    void this.router.navigate(['/counselor']);
  }

  protected tabClass(tab: Tab): string {
    return cn(
      'px-4 py-2 rounded-lg text-sm font-semibold transition-all',
      this.activeTab() === tab
        ? 'bg-card text-foreground shadow-sm'
        : 'text-muted-foreground hover:text-foreground',
    );
  }
}

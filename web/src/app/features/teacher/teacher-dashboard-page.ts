import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  ArrowRight,
  BookOpen,
  CalendarDays,
  CheckCircle2,
  Circle,
  Clock,
  GraduationCap,
  Plus,
  TrendingUp,
  Users,
} from 'lucide';
import { Button, Icon } from '@ui';
import { AuthStore } from '@core/auth';
import { TeacherService, type GroupLesson, type TeacherGroup } from '@core/teacher';
import { cn } from '@lib/utils';

/**
 * Port of frontend/src/pages/teacher/TeacherDashboard.tsx — `/teacher`.
 *
 * One request (`/teacher/groups`) answers every panel on this page: the counts, today's
 * lessons and the upcoming classes are all views over the same list, computed here rather
 * than fetched separately.
 */

const DAY_SHORT: Record<string, string> = {
  monday: 'Mon',
  tuesday: 'Tue',
  wednesday: 'Wed',
  thursday: 'Thu',
  friday: 'Fri',
  saturday: 'Sat',
  sunday: 'Sun',
};

function daysUntil(dateStr: string): number {
  return Math.ceil((new Date(dateStr).getTime() - Date.now()) / 86400000);
}

function greeting(): string {
  const h = new Date().getHours();
  if (h < 12) return 'Good morning';
  if (h < 17) return 'Good afternoon';
  return 'Good evening';
}

/** A lesson scheduled for today, carrying the group it belongs to. */
interface TodayLesson extends GroupLesson {
  groupName: string;
  groupId: number;
}

interface StatCard {
  label: string;
  value: number;
  icon: typeof Users;
  light: string;
  sub: string;
}

@Component({
  selector: 'app-teacher-dashboard-page',
  imports: [Button, Icon, RouterLink],
  host: { class: 'block space-y-7' },
  template: `
    <!-- Header -->
    <div class="flex items-start justify-between gap-4">
      <div>
        <p class="text-sm text-muted-foreground">{{ todayStr }}</p>
        <h1 class="mt-0.5 text-2xl font-bold">{{ greetingText }}, {{ firstName() }} 👋</h1>
        <p class="mt-1 text-sm text-muted-foreground">
          @if (activeGroups().length === 0) {
            Create your first group to get started.
          } @else {
            You have {{ todayLessons().length }} lesson{{
              todayLessons().length !== 1 ? 's' : ''
            }}
            scheduled today.
          }
        </p>
      </div>
      <a
        appButton
        routerLink="/teacher/groups/new"
        class="shrink-0 gap-2 bg-brand-800 text-white hover:bg-brand-900"
      >
        <svg [appIcon]="Plus" class="h-4 w-4"></svg>
        New Group
      </a>
    </div>

    <!-- Stat cards -->
    <div class="grid grid-cols-1 gap-4 sm:grid-cols-3">
      @for (s of stats(); track s.label) {
        <div class="flex items-center gap-4 rounded-xl border bg-card p-5">
          <div [class]="'p-3 rounded-xl ' + s.light">
            <svg [appIcon]="s.icon" class="h-5 w-5"></svg>
          </div>
          <div class="min-w-0">
            <p class="text-2xl font-bold">{{ isLoading() ? '—' : s.value }}</p>
            <p class="text-sm font-medium text-foreground">{{ s.label }}</p>
            <p class="text-xs text-muted-foreground">{{ s.sub }}</p>
          </div>
        </div>
      }
    </div>

    <div class="grid grid-cols-1 gap-6 lg:grid-cols-5">
      <!-- Today's lessons — 3 cols -->
      <div class="overflow-hidden rounded-xl border bg-card lg:col-span-3">
        <div class="flex items-center justify-between border-b px-5 py-4">
          <h2 class="flex items-center gap-2 text-sm font-semibold">
            <svg [appIcon]="Clock" class="h-4 w-4 text-muted-foreground"></svg>
            Today's Lessons
          </h2>
          <span [class]="todayBadgeClass()">
            {{
              todayLessons().length === 0
                ? 'No lessons'
                : conductedToday() + '/' + todayLessons().length + ' done'
            }}
          </span>
        </div>

        @if (todayLessons().length === 0) {
          <div class="flex flex-col items-center justify-center px-6 py-12 text-center">
            <div class="mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-muted">
              <svg [appIcon]="CalendarDays" class="h-5 w-5 text-muted-foreground"></svg>
            </div>
            <p class="text-sm font-medium">No lessons today</p>
            <p class="mt-1 text-xs text-muted-foreground">
              Schedule lessons in your groups to see them here.
            </p>
          </div>
        } @else {
          <div class="divide-y">
            @for (l of todayLessons(); track l.id) {
              <a
                [routerLink]="['/teacher/groups', l.groupId]"
                class="flex items-center gap-3 px-5 py-3.5 transition-colors hover:bg-muted/50"
              >
                @if (l.is_conducted) {
                  <svg [appIcon]="CheckCircle2" class="h-4 w-4 shrink-0 text-emerald-500"></svg>
                } @else {
                  <svg [appIcon]="Circle" class="h-4 w-4 shrink-0 text-muted-foreground"></svg>
                }
                <div class="min-w-0 flex-1">
                  <p class="truncate text-sm font-medium">{{ l.name }}</p>
                  <p class="text-xs text-muted-foreground">{{ l.groupName }}</p>
                </div>
                <span [class]="lessonBadgeClass(l)">
                  {{ l.is_conducted ? 'Conducted' : 'Pending' }}
                </span>
              </a>
            }
          </div>
        }
      </div>

      <!-- Upcoming — 2 cols -->
      <div class="overflow-hidden rounded-xl border bg-card lg:col-span-2">
        <div class="flex items-center justify-between border-b px-5 py-4">
          <h2 class="flex items-center gap-2 text-sm font-semibold">
            <svg [appIcon]="TrendingUp" class="h-4 w-4 text-muted-foreground"></svg>
            Upcoming Classes
          </h2>
          <a
            routerLink="/teacher/groups"
            class="flex items-center gap-0.5 text-xs text-brand-600 hover:underline"
          >
            All
            <svg [appIcon]="ArrowRight" class="h-3 w-3"></svg>
          </a>
        </div>

        @if (upcomingGroups().length === 0) {
          <div class="flex flex-col items-center justify-center px-6 py-12 text-center">
            <div class="mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-muted">
              <svg [appIcon]="Users" class="h-5 w-5 text-muted-foreground"></svg>
            </div>
            <p class="text-sm font-medium">No upcoming classes</p>
            <a routerLink="/teacher/groups/new" class="mt-1 text-xs text-brand-600 hover:underline">
              Create a group
            </a>
          </div>
        } @else {
          <div class="divide-y">
            @for (g of upcomingGroups(); track g.id) {
              <a
                [routerLink]="['/teacher/groups', g.id]"
                class="flex items-center gap-3 px-5 py-3.5 transition-colors hover:bg-muted/50"
              >
                <div
                  class="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-brand-100 dark:bg-brand-900/40"
                >
                  <span class="text-xs font-bold text-brand-800 dark:text-brand-400">
                    {{ g.name.charAt(0).toUpperCase() }}
                  </span>
                </div>
                <div class="min-w-0 flex-1">
                  <p class="truncate text-sm font-medium">{{ g.name }}</p>
                  <p class="text-xs text-muted-foreground">
                    {{ g.student_count }} students{{ scheduleSuffix(g) }}
                  </p>
                </div>
                @if (g.next_lesson_date) {
                  <span [class]="countdownClass(g.next_lesson_date)">
                    {{ countdownLabel(g.next_lesson_date) }}
                  </span>
                }
              </a>
            }
          </div>
        }
      </div>
    </div>

    <!-- Groups quick grid -->
    @if (groups().length > 0) {
      <div>
        <div class="mb-4 flex items-center justify-between">
          <h2 class="flex items-center gap-2 text-sm font-semibold">
            <svg [appIcon]="BookOpen" class="h-4 w-4 text-muted-foreground"></svg>
            All Groups
          </h2>
          <a
            routerLink="/teacher/groups"
            class="flex items-center gap-0.5 text-xs text-brand-600 hover:underline"
          >
            Manage
            <svg [appIcon]="ArrowRight" class="h-3 w-3"></svg>
          </a>
        </div>
        <div class="grid grid-cols-2 gap-3 md:grid-cols-4">
          @for (g of firstEight(); track g.id) {
            <a [routerLink]="['/teacher/groups', g.id]" [class]="quickCardClass(g)">
              <div class="mb-2 flex items-center gap-2.5">
                <div
                  class="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-brand-100 dark:bg-brand-900/40"
                >
                  <span class="text-xs font-bold text-brand-800 dark:text-brand-400">
                    {{ g.name.charAt(0).toUpperCase() }}
                  </span>
                </div>
                <p class="truncate text-sm font-semibold">{{ g.name }}</p>
              </div>
              <p class="text-xs text-muted-foreground">{{ g.student_count }} students</p>
              @if (g.sat_exam_date) {
                <p [class]="examLineClass(g.sat_exam_date)">{{ examLineLabel(g.sat_exam_date) }}</p>
              }
            </a>
          }
        </div>
      </div>
    }
  `,
})
export class TeacherDashboardPage {
  private readonly teacher = inject(TeacherService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly user = inject(AuthStore).user;

  protected readonly ArrowRight = ArrowRight;
  protected readonly BookOpen = BookOpen;
  protected readonly CalendarDays = CalendarDays;
  protected readonly CheckCircle2 = CheckCircle2;
  protected readonly Circle = Circle;
  protected readonly Clock = Clock;
  protected readonly Plus = Plus;
  protected readonly TrendingUp = TrendingUp;
  protected readonly Users = Users;

  protected readonly groups = signal<TeacherGroup[]>([]);
  protected readonly isLoading = signal(true);

  /** Both stamped once at construction, exactly as React read them on first render. */
  protected readonly greetingText = greeting();
  protected readonly todayStr = new Date().toLocaleDateString('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  });
  private readonly today = new Date().toISOString().split('T')[0];

  protected readonly firstName = computed(
    () => this.user()?.full_name?.split(' ')[0] || 'Teacher',
  );
  protected readonly activeGroups = computed(() => this.groups().filter((g) => g.is_active));
  protected readonly firstEight = computed(() => this.groups().slice(0, 8));

  protected readonly todayLessons = computed<TodayLesson[]>(() =>
    this.groups()
      .flatMap((g) =>
        (g.lessons ?? [])
          .filter((l) => l.scheduled_date === this.today)
          .map((l) => ({ ...l, groupName: g.name, groupId: g.id })),
      )
      .sort((a, b) => a.lesson_order - b.lesson_order),
  );

  protected readonly conductedToday = computed(
    () => this.todayLessons().filter((l) => l.is_conducted).length,
  );

  protected readonly upcomingGroups = computed(() =>
    this.activeGroups()
      .filter((g) => g.next_lesson_date)
      .sort((a, b) => (a.next_lesson_date! > b.next_lesson_date! ? 1 : -1))
      .slice(0, 5),
  );

  protected readonly stats = computed<StatCard[]>(() => {
    const all = this.groups();
    const active = this.activeGroups();
    const today = this.todayLessons();
    const conducted = this.conductedToday();
    return [
      {
        label: 'Active Groups',
        value: active.length,
        icon: Users,
        light: 'bg-brand-100/40 text-brand-800 dark:bg-brand-900/30 dark:text-brand-400',
        sub: `${all.length - active.length} inactive`,
      },
      {
        label: 'Total Students',
        value: all.reduce((s, g) => s + g.student_count, 0),
        icon: GraduationCap,
        light: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300',
        sub: `across ${active.length} groups`,
      },
      {
        label: "Today's Lessons",
        value: today.length,
        icon: CalendarDays,
        light: 'bg-amber-50 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300',
        sub: conducted > 0 ? `${conducted} conducted` : 'none conducted yet',
      },
    ];
  });

  constructor() {
    this.teacher
      .listGroups()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (groups) => {
          this.groups.set(groups);
          this.isLoading.set(false);
        },
        error: () => this.isLoading.set(false),
      });
  }

  protected todayBadgeClass(): string {
    const total = this.todayLessons().length;
    const done = this.conductedToday();
    return cn(
      'text-xs font-medium px-2.5 py-0.5 rounded-full',
      total === 0
        ? 'bg-muted text-muted-foreground'
        : done === total
          ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400'
          : 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400',
    );
  }

  protected lessonBadgeClass(lesson: TodayLesson): string {
    return cn(
      'text-xs px-2 py-0.5 rounded-full font-medium shrink-0',
      lesson.is_conducted
        ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400'
        : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400',
    );
  }

  protected scheduleSuffix(group: TeacherGroup): string {
    const days = group.schedule_days;
    if (!days?.length) return '';
    return ` · ${days.map((d) => DAY_SHORT[d] || d).join(', ')}`;
  }

  protected countdownLabel(date: string): string {
    const days = daysUntil(date);
    if (days === 0) return 'Today';
    if (days === 1) return 'Tomorrow';
    return `${days}d`;
  }

  protected countdownClass(date: string): string {
    const days = daysUntil(date);
    return cn(
      'text-xs font-bold shrink-0',
      days === 0 ? 'text-red-600' : days <= 2 ? 'text-amber-600' : 'text-brand-600',
    );
  }

  protected quickCardClass(group: TeacherGroup): string {
    return cn(
      'bg-card border rounded-xl px-4 py-3 hover:border-brand-400/50 hover:shadow-sm transition-all',
      !group.is_active && 'opacity-50',
    );
  }

  protected examLineLabel(date: string): string {
    const days = daysUntil(date);
    if (days === 0) return 'SAT today';
    return days < 0 ? 'SAT was ' + String(-days) + 'd ago' : 'SAT in ' + String(days) + 'd';
  }

  /** `<= 30` is true of every negative, so a long-past exam used to stay urgent red forever. */
  protected examLineClass(date: string): string {
    const days = daysUntil(date);
    return cn(
      'text-xs font-medium mt-1',
      days >= 0 && days <= 30 ? 'text-red-600' : 'text-muted-foreground',
    );
  }
}

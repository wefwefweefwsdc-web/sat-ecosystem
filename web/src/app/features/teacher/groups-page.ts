import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Archive, ArrowRight, BookOpen, CalendarDays, Clock, Plus, Users } from 'lucide';
import { Button, Icon } from '@ui';
import { TeacherService, type TeacherGroup } from '@core/teacher';
import { cn } from '@lib/utils';

/**
 * Port of frontend/src/pages/teacher/GroupsPage.tsx — `/teacher/groups`.
 *
 * Same single `/teacher/groups` request as the dashboard; this page is the full list,
 * split into an active grid of cards and a dimmed inactive strip.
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

/** Avatar tints, cycled by position in the active list. */
const GROUP_COLORS = [
  'bg-brand-100 text-brand-800 dark:bg-brand-900/40 dark:text-brand-400',
  'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300',
  'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300',
  'bg-sky-100 text-sky-700 dark:bg-sky-900/40 dark:text-sky-300',
  'bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300',
  'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300',
];

function daysUntilExam(dateStr: string): number {
  return Math.ceil((new Date(dateStr).getTime() - Date.now()) / 86400000);
}

@Component({
  selector: 'app-groups-page',
  imports: [Button, Icon, RouterLink],
  host: { class: 'block space-y-6' },
  template: `
    <!-- Header -->
    <div class="flex items-center justify-between">
      <div>
        <h1 class="text-2xl font-bold">My Groups</h1>
        <p class="mt-0.5 text-sm text-muted-foreground">
          {{ active().length }} active · {{ inactive().length }} inactive
          @if (archived().length > 0) {
            · {{ archived().length }} archived
          }
        </p>
      </div>
      <a
        appButton
        routerLink="/teacher/groups/new"
        class="gap-2 bg-brand-800 text-white hover:bg-brand-900"
      >
        <svg [appIcon]="Plus" class="h-4 w-4"></svg>
        New Group
      </a>
    </div>

    @if (isLoading()) {
      <div class="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
        @for (i of [1, 2, 3]; track i) {
          <div class="h-52 animate-pulse rounded-2xl bg-muted"></div>
        }
      </div>
    } @else if (groups().length === 0) {
      <div class="rounded-2xl border-2 border-dashed py-20 text-center">
        <div
          class="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-brand-100/40 dark:bg-brand-900/20"
        >
          <svg [appIcon]="Users" class="h-7 w-7 text-brand-600"></svg>
        </div>
        <h3 class="text-lg font-semibold">No groups yet</h3>
        <p class="mx-auto mb-5 mt-1 max-w-xs text-sm text-muted-foreground">
          Create your first group and share the invite code with students.
        </p>
        <a
          appButton
          routerLink="/teacher/groups/new"
          class="gap-2 bg-brand-800 text-white hover:bg-brand-900"
        >
          <svg [appIcon]="Plus" class="h-4 w-4"></svg>
          Create Group
        </a>
      </div>
    } @else {
      @if (active().length > 0) {
        <section>
          <p class="mb-3 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Active — {{ active().length }}
          </p>
          <div class="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
            @for (g of active(); track g.id; let idx = $index) {
              <div
                class="flex flex-col overflow-hidden rounded-2xl border bg-card transition-shadow hover:shadow-md"
              >
                <!-- Top accent -->
                <div [class]="accentClass(g)"></div>

                <div class="flex flex-1 flex-col gap-4 p-5">
                  <!-- Header -->
                  <div class="flex items-center gap-3">
                    <div [class]="avatarClass(idx)">{{ g.name.charAt(0).toUpperCase() }}</div>
                    <div class="min-w-0 flex-1">
                      <h3 class="truncate font-semibold">{{ g.name }}</h3>
                      @if (g.course_title) {
                        <p
                          class="mt-0.5 flex items-center gap-1 truncate text-xs text-muted-foreground"
                        >
                          <svg [appIcon]="BookOpen" class="h-3 w-3 shrink-0"></svg>
                          {{ g.course_title }}
                        </p>
                      } @else {
                        <p class="mt-0.5 text-xs text-muted-foreground">No course assigned</p>
                      }
                    </div>
                  </div>

                  <!-- Metadata row -->
                  <div class="flex items-center gap-4 text-sm">
                    <span class="flex items-center gap-1.5 text-muted-foreground">
                      <svg [appIcon]="Users" class="h-3.5 w-3.5"></svg>
                      {{ g.student_count }}
                    </span>
                    @if (g.schedule_days && g.schedule_days.length > 0) {
                      <span class="flex items-center gap-1.5 text-muted-foreground">
                        <svg [appIcon]="CalendarDays" class="h-3.5 w-3.5"></svg>
                        {{ scheduleLabel(g) }}
                      </span>
                    }
                    @if (hasLessonToday(g)) {
                      <span
                        class="ml-auto flex items-center gap-1 text-xs font-medium text-brand-600"
                      >
                        <svg [appIcon]="Clock" class="h-3 w-3"></svg>
                        Today
                      </span>
                    }
                  </div>

                  <!-- Progress bar -->
                  @if (totalLessons(g) > 0) {
                    <div>
                      <div
                        class="mb-1.5 flex items-center justify-between text-xs text-muted-foreground"
                      >
                        <span>Lessons conducted</span>
                        <span class="font-semibold text-foreground">
                          {{ conductedLessons(g) }}/{{ totalLessons(g) }}
                        </span>
                      </div>
                      <div class="h-1.5 overflow-hidden rounded-full bg-muted">
                        <div
                          class="h-full rounded-full bg-brand-600 transition-all"
                          [style.width.%]="(conductedLessons(g) / totalLessons(g)) * 100"
                        ></div>
                      </div>
                    </div>
                  }

                  <!-- SAT Countdown -->
                  @if (g.sat_exam_date) {
                    <div [class]="countdownClass(g.sat_exam_date)">
                      <span>SAT Exam</span>
                      <span class="font-bold">{{ countdownLabel(g.sat_exam_date) }}</span>
                    </div>
                  }

                  <!-- Manage button -->
                  <a
                    [routerLink]="['/teacher/groups', g.id]"
                    class="mt-auto flex items-center justify-center gap-2 rounded-xl border border-brand-100 py-2.5 text-sm font-semibold text-brand-600 transition-colors hover:bg-brand-100/40 hover:text-brand-800 dark:border-brand-800 dark:hover:bg-brand-900/20"
                  >
                    Manage Group
                    <svg [appIcon]="ArrowRight" class="h-3.5 w-3.5"></svg>
                  </a>
                </div>
              </div>
            }
          </div>
        </section>
      }

      @if (inactive().length > 0) {
        <section>
          <p class="mb-3 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Inactive — {{ inactive().length }}
          </p>
          <div class="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
            @for (g of inactive(); track g.id) {
              <a
                [routerLink]="['/teacher/groups', g.id]"
                class="flex items-center gap-3 rounded-2xl border bg-card p-4 opacity-60 transition-all hover:opacity-80 hover:shadow-sm"
              >
                <div
                  class="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-muted font-bold text-muted-foreground"
                >
                  {{ g.name.charAt(0).toUpperCase() }}
                </div>
                <div class="min-w-0 flex-1">
                  <p class="truncate text-sm font-medium">{{ g.name }}</p>
                  <p class="text-xs text-muted-foreground">{{ g.student_count }} students</p>
                </div>
                <svg [appIcon]="ArrowRight" class="h-4 w-4 shrink-0 text-muted-foreground"></svg>
              </a>
            }
          </div>
        </section>
      }

      @if (archived().length > 0) {
        <section>
          <p class="mb-3 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Archived — {{ archived().length }}
          </p>
          <p class="mb-3 text-xs text-muted-foreground">
            Hidden from you and from your students. Nothing was deleted — open one to restore it.
          </p>
          <div class="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
            @for (g of archived(); track g.id) {
              <a
                [routerLink]="['/teacher/groups', g.id]"
                class="flex items-center gap-3 rounded-2xl border border-dashed bg-card p-4 opacity-60 transition-all hover:opacity-80 hover:shadow-sm"
              >
                <div
                  class="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-muted font-bold text-muted-foreground"
                >
                  <svg [appIcon]="Archive" class="h-4 w-4"></svg>
                </div>
                <div class="min-w-0 flex-1">
                  <p class="truncate text-sm font-medium">{{ g.name }}</p>
                  <p class="text-xs text-muted-foreground">{{ g.student_count }} students</p>
                </div>
                <svg [appIcon]="ArrowRight" class="h-4 w-4 shrink-0 text-muted-foreground"></svg>
              </a>
            }
          </div>
        </section>
      }
    }
  `,
})
export class GroupsPage {
  private readonly teacher = inject(TeacherService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly Archive = Archive;
  protected readonly ArrowRight = ArrowRight;
  protected readonly BookOpen = BookOpen;
  protected readonly CalendarDays = CalendarDays;
  protected readonly Clock = Clock;
  protected readonly Plus = Plus;
  protected readonly Users = Users;

  protected readonly groups = signal<TeacherGroup[]>([]);
  protected readonly isLoading = signal(true);

  private readonly today = new Date().toISOString().split('T')[0];

  /**
   * Three buckets, not two. Folding archived into "inactive" would, on deploy day, move every
   * group a teacher had ever soft-deleted out of the dimmed strip and back into the live grid.
   */
  protected readonly active = computed(() =>
    this.groups().filter((g) => g.archived_at === null && g.is_active),
  );
  protected readonly inactive = computed(() =>
    this.groups().filter((g) => g.archived_at === null && !g.is_active),
  );
  protected readonly archived = computed(() => this.groups().filter((g) => g.archived_at !== null));

  constructor() {
    // `true`: the teacher must be able to see what they archived, or archiving is a one-way door.
    this.teacher
      .listGroups(true)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (groups) => {
          this.groups.set(groups);
          this.isLoading.set(false);
        },
        error: () => this.isLoading.set(false),
      });
  }

  protected accentClass(group: TeacherGroup): string {
    const days = group.sat_exam_date ? daysUntilExam(group.sat_exam_date) : null;
    return cn(
      'h-1.5',
      days === null || days < 0
        ? 'bg-brand-600'
        : days <= 30
          ? 'bg-red-500'
          : days <= 60
            ? 'bg-amber-500'
            : 'bg-brand-600',
    );
  }

  protected avatarClass(index: number): string {
    return cn(
      'w-11 h-11 rounded-xl flex items-center justify-center shrink-0 font-bold text-lg',
      GROUP_COLORS[index % GROUP_COLORS.length],
    );
  }

  protected scheduleLabel(group: TeacherGroup): string {
    return (group.schedule_days ?? []).map((d) => DAY_SHORT[d] || d).join(' · ');
  }

  protected hasLessonToday(group: TeacherGroup): boolean {
    return (group.lessons ?? []).some((l) => l.scheduled_date === this.today);
  }

  protected conductedLessons(group: TeacherGroup): number {
    return (group.lessons ?? []).filter((l) => l.is_conducted).length;
  }

  protected totalLessons(group: TeacherGroup): number {
    return (group.lessons ?? []).length;
  }

  protected countdownLabel(date: string): string {
    const days = daysUntilExam(date);
    if (days < 0) return 'Passed';
    return days === 0 ? 'Today!' : `${days} days`;
  }

  protected countdownClass(date: string): string {
    const days = daysUntilExam(date);
    return cn(
      'flex items-center justify-between rounded-lg px-3 py-2 text-xs font-medium',
      days < 0
        ? 'bg-muted text-muted-foreground'
        : days <= 30
          ? 'bg-red-50 text-red-700 dark:bg-red-900/20'
          : days <= 60
            ? 'bg-amber-50 text-amber-700 dark:bg-amber-900/20'
            : 'bg-emerald-50 text-emerald-700 dark:bg-emerald-900/20',
    );
  }
}

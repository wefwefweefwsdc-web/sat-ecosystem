import { Component, DestroyRef, computed, effect, inject, input, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  BookOpen,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  ClipboardList,
  Clock,
  Flame,
  Phone,
  Target,
  TrendingUp,
  Trophy,
  Users,
} from 'lucide';
import { Icon } from '@ui';
import {
  CounselorService,
  type ClassStudent,
  type StudentCourseProgress,
} from '@core/counselor';
import { cn } from '@lib/utils';
import { ClassAvatar } from './class-avatar';
import { fmtDate, fmtTime, productivityColor } from './class-format';

/** Port of the `StudentsTab` sub-component of ClassDetailPage.tsx. */

type SortKey =
  | 'full_name'
  | 'tests_taken'
  | 'mock_tests_completed'
  | 'latest_score'
  | 'study_time_minutes'
  | 'current_streak'
  | 'productivity_score';

interface SortableColumn {
  key: SortKey;
  label: string;
  icon: typeof Target | null;
}

const COLUMNS: SortableColumn[] = [
  { key: 'tests_taken', label: 'Testlar', icon: Target },
  { key: 'mock_tests_completed', label: 'Mock', icon: ClipboardList },
  { key: 'latest_score', label: 'Ball', icon: Trophy },
  { key: 'study_time_minutes', label: 'Vaqt', icon: Clock },
  { key: 'current_streak', label: 'Streak', icon: Flame },
];

const TH =
  'text-left px-3 py-3 text-xs font-semibold text-muted-foreground uppercase tracking-wide whitespace-nowrap cursor-pointer hover:text-foreground select-none';

@Component({
  selector: 'app-class-students-tab',
  imports: [Icon, ClassAvatar],
  template: `
    @if (isLoading()) {
      <div class="space-y-2">
        @for (i of [1, 2, 3, 4, 5]; track i) {
          <div class="h-16 animate-pulse rounded-xl bg-muted"></div>
        }
      </div>
    } @else if (students().length === 0) {
      <div class="rounded-2xl border-2 border-dashed border-muted-foreground/20 py-20 text-center">
        <svg [appIcon]="Users" class="mx-auto mb-3 h-12 w-12 text-muted-foreground/30"></svg>
        <p class="font-semibold text-muted-foreground">Hali talabalar yo'q</p>
        <p class="mt-1 text-sm text-muted-foreground/60">
          Talabalar sinf kodini kiritib qo'shilishlari kerak
        </p>
      </div>
    } @else {
      <div class="overflow-hidden rounded-xl border">
        <div class="overflow-x-auto">
          <table class="w-full text-sm">
            <thead class="bg-muted/50">
              <tr>
                <th class="w-8"></th>
                <th [class]="th">#</th>
                <th [class]="th" (click)="sortOn('full_name')">
                  Talaba
                  @if (sortKey() === 'full_name') {
                    <svg [appIcon]="sortIcon()" class="ml-0.5 inline h-3 w-3"></svg>
                  }
                </th>
                <th [class]="th">Tel</th>
                @for (c of columns; track c.key) {
                  <th [class]="th" (click)="sortOn(c.key)">
                    @if (c.icon) {
                      <svg [appIcon]="c.icon" class="mr-1 inline h-3.5 w-3.5"></svg>
                    }
                    {{ c.label }}
                    @if (sortKey() === c.key) {
                      <svg [appIcon]="sortIcon()" class="ml-0.5 inline h-3 w-3"></svg>
                    }
                  </th>
                }
                <th [class]="th">Oxirgi faol</th>
                <th [class]="th" (click)="sortOn('productivity_score')">
                  <svg [appIcon]="TrendingUp" class="mr-1 inline h-3.5 w-3.5"></svg>
                  Unumdorlik
                  @if (sortKey() === 'productivity_score') {
                    <svg [appIcon]="sortIcon()" class="ml-0.5 inline h-3 w-3"></svg>
                  }
                </th>
                <th [class]="th">Holat</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-border">
              @for (s of sorted(); track s.student_id; let i = $index) {
                <tr [class]="rowClass(s)">
                  <td class="pl-2">
                    @if (s.courses.length) {
                      <button
                        type="button"
                        class="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                        [title]="'Kurslar (' + s.courses.length + ')'"
                        (click)="toggle(s.student_id)"
                      >
                        <svg
                          [appIcon]="expanded().has(s.student_id) ? ChevronDown : ChevronRight"
                          class="h-4 w-4"
                        ></svg>
                      </button>
                    }
                  </td>
                  <td class="px-3 py-3 font-mono text-xs text-muted-foreground">{{ i + 1 }}</td>
                  <td class="px-3 py-3">
                    <div class="flex min-w-[140px] items-center gap-2.5">
                      <app-class-avatar [name]="s.full_name" [url]="s.avatar_url" [size]="8" />
                      <div class="min-w-0">
                        <p class="truncate font-semibold text-foreground">{{ s.full_name || '—' }}</p>
                        <p class="truncate text-[11px] text-muted-foreground">{{ s.email }}</p>
                      </div>
                    </div>
                  </td>
                  <td class="px-3 py-3">
                    @if (s.phone) {
                      <a
                        [href]="'tel:' + s.phone"
                        class="flex items-center gap-1.5 whitespace-nowrap text-xs font-medium text-blue-600 hover:underline"
                      >
                        <svg [appIcon]="Phone" class="h-3.5 w-3.5 shrink-0"></svg>
                        {{ s.phone }}
                      </a>
                    } @else {
                      <span class="text-xs text-muted-foreground">—</span>
                    }
                  </td>
                  <td class="px-3 py-3">
                    <span class="font-bold text-foreground">{{ s.tests_taken }}</span>
                    <span class="ml-1 text-xs text-muted-foreground">ta</span>
                  </td>
                  <td class="px-3 py-3">
                    <span class="font-bold text-brand-700">{{ s.mock_tests_completed }}</span>
                    <span class="ml-1 text-xs text-muted-foreground">ta</span>
                  </td>
                  <td class="px-3 py-3">
                    <div>
                      <span class="font-bold text-foreground">{{ s.latest_score ?? '—' }}</span>
                      @if (s.highest_score && s.highest_score !== s.latest_score) {
                        <span class="ml-1 text-[11px] text-muted-foreground">
                          (max: {{ s.highest_score }})
                        </span>
                      }
                    </div>
                  </td>
                  <td class="whitespace-nowrap px-3 py-3 font-medium">
                    {{ fmtTime(s.study_time_minutes) }}
                  </td>
                  <td class="px-3 py-3">
                    <div class="flex items-center gap-1">
                      <svg [appIcon]="Flame" [class]="streakClass(s)"></svg>
                      <span class="font-bold">{{ s.current_streak }}</span>
                    </div>
                  </td>
                  <td class="whitespace-nowrap px-3 py-3 text-xs text-muted-foreground">
                    {{ fmtDate(s.last_activity) }}
                  </td>
                  <td class="min-w-[120px] px-3 py-3">
                    <div class="flex items-center gap-2">
                      <div class="h-2 flex-1 overflow-hidden rounded-full bg-muted">
                        <div
                          [class]="barClass(s.productivity_score)"
                          [style.width.%]="s.productivity_score"
                        ></div>
                      </div>
                      <span class="w-8 text-right text-xs font-bold">
                        {{ s.productivity_score }}%
                      </span>
                    </div>
                  </td>
                  <td class="px-3 py-3">
                    <span [class]="subBadgeClass(s)">
                      {{ s.subscription_active ? 'Faol' : "O'chirilgan" }}
                    </span>
                  </td>
                </tr>
                @if (expanded().has(s.student_id)) {
                  <tr class="bg-muted/20">
                    <td colspan="12" class="px-6 py-4">
                      <p
                        class="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground"
                      >
                        <svg [appIcon]="BookOpen" class="h-3.5 w-3.5"></svg>
                        Kurslar
                      </p>
                      <div class="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                        @for (course of s.courses; track course.course_id) {
                          <div class="rounded-lg border bg-card px-3 py-2">
                            <div class="flex items-center justify-between gap-2">
                              <p class="truncate text-xs font-semibold text-foreground">
                                {{ course.course_title }}
                              </p>
                              <span class="shrink-0 text-[11px] text-muted-foreground">
                                {{ course.lessons_completed }}/{{ course.total_lessons }}
                              </span>
                            </div>
                            <div class="mt-1.5 h-1.5 overflow-hidden rounded-full bg-muted">
                              <div
                                [class]="barClass(percent(course))"
                                [style.width.%]="percent(course)"
                              ></div>
                            </div>
                          </div>
                        }
                      </div>
                    </td>
                  </tr>
                }
              }
            </tbody>
          </table>
        </div>
      </div>
    }
  `,
})
export class ClassStudentsTab {
  private readonly counselor = inject(CounselorService);
  private readonly destroyRef = inject(DestroyRef);

  readonly classId = input.required<number>();

  protected readonly BookOpen = BookOpen;
  protected readonly ChevronDown = ChevronDown;
  protected readonly ChevronRight = ChevronRight;
  protected readonly Flame = Flame;
  protected readonly Phone = Phone;
  protected readonly TrendingUp = TrendingUp;
  protected readonly Users = Users;
  protected readonly columns = COLUMNS;
  protected readonly th = TH;
  protected readonly fmtTime = fmtTime;
  protected readonly fmtDate = fmtDate;

  protected readonly students = signal<ClassStudent[]>([]);
  protected readonly isLoading = signal(true);
  protected readonly sortKey = signal<SortKey>('productivity_score');
  protected readonly sortAsc = signal(false);
  /** Which rows have their course list open. A Set, because several can be open at once. */
  protected readonly expanded = signal<ReadonlySet<number>>(new Set());

  protected readonly sortIcon = computed(() => (this.sortAsc() ? ChevronUp : ChevronDown));

  protected readonly sorted = computed(() => {
    const key = this.sortKey();
    const asc = this.sortAsc();
    return [...this.students()].sort((a, b) => {
      const av = a[key] ?? 0;
      const bv = b[key] ?? 0;
      if (typeof av === 'string' && typeof bv === 'string') {
        return asc ? av.localeCompare(bv) : bv.localeCompare(av);
      }
      return asc ? Number(av) - Number(bv) : Number(bv) - Number(av);
    });
  });

  constructor() {
    effect(() => {
      const id = this.classId();
      this.isLoading.set(true);
      this.expanded.set(new Set());
      this.counselor
        .getStudents(id)
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe({
          next: (students) => {
            this.students.set(students);
            this.isLoading.set(false);
          },
          error: () => {
            this.students.set([]);
            this.isLoading.set(false);
          },
        });
    });
  }

  protected toggle(studentId: number): void {
    this.expanded.update((open) => {
      const next = new Set(open);
      if (!next.delete(studentId)) next.add(studentId);
      return next;
    });
  }

  /** An unpublished-only course has no lessons to finish; it reads as 0%, not as NaN. */
  protected percent(course: StudentCourseProgress): number {
    if (course.total_lessons === 0) return 0;
    return Math.round((course.lessons_completed / course.total_lessons) * 100);
  }

  /** Clicking the active column flips direction; a new column starts descending. */
  protected sortOn(key: SortKey): void {
    if (this.sortKey() === key) this.sortAsc.update((a) => !a);
    else {
      this.sortKey.set(key);
      this.sortAsc.set(false);
    }
  }

  protected rowClass(student: ClassStudent): string {
    return cn(
      'transition-colors',
      student.subscription_active ? 'hover:bg-muted/30' : 'opacity-50 bg-muted/20',
    );
  }

  protected streakClass(student: ClassStudent): string {
    return cn('h-3.5 w-3.5', student.current_streak > 0 ? 'text-orange-500' : 'text-muted-foreground');
  }

  protected barClass(score: number): string {
    return cn('h-full rounded-full transition-all', productivityColor(score));
  }

  protected subBadgeClass(student: ClassStudent): string {
    return cn(
      'text-[11px] px-2 py-0.5 rounded-full font-semibold whitespace-nowrap',
      student.subscription_active
        ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400'
        : 'bg-red-100 text-red-600 dark:bg-red-900/30 dark:text-red-400',
    );
  }
}

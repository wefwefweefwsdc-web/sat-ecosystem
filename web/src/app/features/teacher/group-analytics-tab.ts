import { Component, DestroyRef, computed, effect, inject, input, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { BarChart3 } from 'lucide';
import { Icon } from '@ui';
import {
  TeacherService,
  type GroupAnalyticsStudent,
  type StudentCourseProgress,
} from '@core/teacher';
import { cn } from '@lib/utils';
import { CourseScores, StudentSearch, StudentTotals, matchesStudent } from '../shared/student-scores';

/**
 * Port of the `TeacherAnalyticsTab` sub-component of GroupDetailPage.tsx.
 *
 * One row per student, coloured by their *worst* course: a student who is flying through one
 * course and has abandoned another needs attention, so the pessimistic status is the honest one.
 */

type ProgressStatus = StudentCourseProgress['status'];

const STATUS_COLOR: Record<ProgressStatus, string> = {
  active: 'bg-emerald-500',
  slow: 'bg-amber-400',
  inactive: 'bg-red-400',
};

const STATUS_LABEL: Record<ProgressStatus, string> = {
  active: 'Active',
  slow: 'Slow',
  inactive: 'Inactive',
};

function worstStatus(courses: StudentCourseProgress[]): ProgressStatus {
  if (courses.length === 0) return 'inactive';
  if (courses.some((c) => c.status === 'inactive')) return 'inactive';
  if (courses.some((c) => c.status === 'slow')) return 'slow';
  return 'active';
}

@Component({
  selector: 'app-group-analytics-tab',
  imports: [Icon, CourseScores, StudentSearch, StudentTotals],
  template: `
    @if (isLoading()) {
      <div class="space-y-2">
        @for (i of [1, 2, 3]; track i) {
          <div class="h-20 animate-pulse rounded-xl bg-muted"></div>
        }
      </div>
    } @else if (analytics().length === 0) {
      <div
        class="rounded-xl border-2 border-dashed py-10 text-center text-sm text-muted-foreground"
      >
        <svg [appIcon]="BarChart3" class="mx-auto mb-2 h-7 w-7 opacity-40"></svg>
        No students enrolled yet.
      </div>
    } @else {
      <app-student-search class="mb-3" [(query)]="search" />
      @if (visible().length === 0) {
        <p class="rounded-xl border border-dashed py-6 text-center text-sm text-muted-foreground">
          No student matches “{{ search() }}”.
        </p>
      }
      <div class="space-y-2">
        @for (student of visible(); track student.user_id) {
          <div class="overflow-hidden rounded-xl border bg-card">
            <div class="flex items-center gap-3 px-4 py-3">
              <div [class]="avatarClass(student)">
                {{ (student.full_name || student.email).charAt(0).toUpperCase() }}
              </div>
              <div class="min-w-0 flex-1">
                <p class="truncate text-sm font-medium">{{ student.full_name || '—' }}</p>
                <p class="truncate text-xs text-muted-foreground">
                  {{ student.email }}@if (student.phone) {
                    · {{ student.phone }}
                  }
                </p>
                <app-student-totals class="mt-1" [student]="student" />
              </div>
              <span [class]="statusBadgeClass(student)">{{ statusLabel(student) }}</span>
            </div>

            @if (student.courses.length === 0) {
              <div class="border-t px-4 py-2">
                <p class="text-xs text-muted-foreground">
                  No courses linked — contact admin to link courses.
                </p>
              </div>
            } @else {
              <div [class]="courseGridClass(student)">
                @for (c of student.courses; track c.course_id) {
                  <div class="space-y-1.5 px-4 py-2.5">
                    <div class="flex items-center gap-2">
                      <span [class]="'w-1.5 h-1.5 rounded-full shrink-0 ' + color(c.status)"></span>
                      <span class="flex-1 truncate text-xs font-medium">{{ c.course_title }}</span>
                      <span class="shrink-0 text-xs text-muted-foreground">
                        {{ formatActivity(c.last_activity) }}
                      </span>
                    </div>
                    <div class="flex items-center gap-2">
                      <div class="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
                        <div [class]="barClass(c)" [style.width]="barWidth(c)"></div>
                      </div>
                      <span class="shrink-0 text-xs tabular-nums text-muted-foreground">
                        {{ c.lessons_completed }}/{{ c.total_lessons }}
                        {{ c.is_mock_course ? 'tests' : 'lessons' }}
                      </span>
                    </div>
                    @if (c.current_topic) {
                      <p class="truncate text-xs text-muted-foreground">Now: {{ c.current_topic }}</p>
                    }
                    <app-course-scores [course]="c" />
                  </div>
                }
              </div>
            }
          </div>
        }
      </div>
    }
  `,
})
export class GroupAnalyticsTab {
  private readonly teacher = inject(TeacherService);
  private readonly destroyRef = inject(DestroyRef);

  readonly groupId = input.required<number>();
  /** Bumped by the courses tab when an unlock ceiling moves, so the bars stay honest. */
  readonly reloadToken = input(0);

  protected readonly BarChart3 = BarChart3;

  protected readonly analytics = signal<GroupAnalyticsStudent[]>([]);
  protected readonly isLoading = signal(true);
  protected readonly search = signal('');
  protected readonly visible = computed(() =>
    this.analytics().filter((s) => matchesStudent(s, this.search())),
  );

  constructor() {
    effect(() => {
      const id = this.groupId();
      this.reloadToken();
      this.isLoading.set(true);
      this.teacher
        .getGroupAnalytics(id)
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe({
          next: (rows) => {
            this.analytics.set(rows);
            this.isLoading.set(false);
          },
          error: () => {
            this.analytics.set([]);
            this.isLoading.set(false);
          },
        });
    });
  }

  protected color(status: ProgressStatus): string {
    return STATUS_COLOR[status];
  }

  protected statusLabel(student: GroupAnalyticsStudent): string {
    return STATUS_LABEL[worstStatus(student.courses)];
  }

  protected avatarClass(student: GroupAnalyticsStudent): string {
    return cn(
      'w-9 h-9 rounded-full flex items-center justify-center text-sm font-bold text-white shrink-0',
      STATUS_COLOR[worstStatus(student.courses)],
    );
  }

  protected statusBadgeClass(student: GroupAnalyticsStudent): string {
    return cn(
      'text-xs px-2 py-0.5 rounded-full text-white font-medium shrink-0',
      STATUS_COLOR[worstStatus(student.courses)],
    );
  }

  protected courseGridClass(student: GroupAnalyticsStudent): string {
    return cn(
      'border-t grid divide-y',
      student.courses.length > 1 ? 'sm:grid-cols-2 sm:divide-y-0 sm:divide-x' : '',
    );
  }

  protected barClass(course: StudentCourseProgress): string {
    return cn(
      'h-full rounded-full transition-all',
      course.is_mock_course ? 'bg-brand-600' : 'bg-brand-800',
    );
  }

  protected barWidth(course: StudentCourseProgress): string {
    if (course.total_lessons <= 0) return '0%';
    return `${Math.round((course.lessons_completed / course.total_lessons) * 100)}%`;
  }

  protected formatActivity(dt: string | null): string {
    if (!dt) return 'Never';
    const days = Math.floor((Date.now() - new Date(dt).getTime()) / 86400000);
    if (days === 0) return 'Today';
    if (days === 1) return 'Yesterday';
    if (days < 7) return `${days}d ago`;
    return `${Math.floor(days / 7)}w ago`;
  }
}

import { Component, DestroyRef, computed, effect, inject, input, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Router } from '@angular/router';
import { ChevronDown, ChevronLeft, ChevronUp, Trash2, UserMinus, Users } from 'lucide';
import { Badge, Button, Icon, ToastService } from '@ui';
import { AdminService } from '@core/admin';
import { CourseService, type StudentProgressResponse } from '@core/courses';

/**
 * Port of frontend/src/pages/admin/CourseStudentsPage.tsx — `/admin/courses/:courseId/students`.
 *
 * React Query polled this list every 30 s and again on window focus; both are reproduced below
 * as a plain interval plus a focus listener, and neither shows the spinner again — a background
 * refresh has to stay invisible or the table would flash every half minute.
 */

/** React's `<ProgressBar value max />`, used once per student and once per topic row. */
@Component({
  selector: 'app-course-progress-bar',
  template: `
    <div class="flex items-center gap-2">
      <div class="h-2 flex-1 overflow-hidden rounded-full bg-muted">
        <div class="h-2 rounded-full bg-primary transition-all" [style.width.%]="pct()"></div>
      </div>
      <span class="whitespace-nowrap text-xs text-muted-foreground">
        {{ value() }}/{{ max() }}
      </span>
    </div>
  `,
  host: { class: 'contents' },
})
export class CourseProgressBar {
  readonly value = input.required<number>();
  readonly max = input.required<number>();

  protected readonly pct = computed(() => {
    const max = this.max();
    return max === 0 ? 0 : Math.round((this.value() / max) * 100);
  });
}

function formatDate(dateStr: string | null): string {
  if (!dateStr) return '—';
  const d = new Date(dateStr);
  const now = new Date();
  const diffDays = Math.floor((now.getTime() - d.getTime()) / (1000 * 60 * 60 * 24));
  if (diffDays === 0) return 'Today';
  if (diffDays === 1) return 'Yesterday';
  if (diffDays < 7) return `${diffDays}d ago`;
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

@Component({
  selector: 'app-admin-course-students-page',
  imports: [Badge, Button, CourseProgressBar, Icon],
  host: { class: 'block' },
  template: `
    <div class="mx-auto max-w-4xl space-y-6 p-6">
      <div class="flex items-center gap-2">
        <button appButton variant="ghost" size="sm" (click)="backToEditor()">
          <svg [appIcon]="ChevronLeft" class="mr-1 h-4 w-4"></svg>
          Back to editor
        </button>
      </div>

      <div class="flex items-center justify-between">
        <div>
          <h1 class="flex items-center gap-2 text-2xl font-bold">
            <svg [appIcon]="Users" class="h-6 w-6"></svg>
            Student Progress
          </h1>
          <p class="mt-1 text-sm text-muted-foreground">
            Sorted by urgency — inactive students shown first
          </p>
        </div>

        @if (students().length > 0) {
          <div class="flex gap-3 text-sm">
            <span class="flex items-center gap-1.5">
              <span class="inline-block h-2.5 w-2.5 rounded-full bg-red-500"></span>
              {{ inactiveCount() }} inactive
            </span>
            <span class="flex items-center gap-1.5">
              <span class="inline-block h-2.5 w-2.5 rounded-full bg-yellow-400"></span>
              {{ slowCount() }} slow
            </span>
            <span class="flex items-center gap-1.5">
              <span class="inline-block h-2.5 w-2.5 rounded-full bg-green-500"></span>
              {{ activeCount() }} active
            </span>
          </div>
        }
      </div>

      @if (loading()) {
        <div class="flex justify-center py-16">
          <div class="h-8 w-8 animate-spin rounded-full border-b-2 border-primary"></div>
        </div>
      } @else if (students().length === 0) {
        <div class="py-16 text-center text-muted-foreground">
          <svg [appIcon]="Users" class="mx-auto mb-3 h-12 w-12 opacity-30"></svg>
          <p>No students enrolled yet.</p>
        </div>
      } @else {
        <div class="space-y-2">
          <!-- Table header -->
          <div
            class="hidden items-center gap-4 px-4 py-2 text-xs font-medium uppercase text-muted-foreground sm:flex"
          >
            <div class="w-9"></div>
            <div class="flex-1">Student</div>
            <div class="w-40">Progress</div>
            <div class="hidden w-32 md:block">Current topic</div>
            <div class="w-20 text-right">Last active</div>
            <div class="w-16">Status</div>
            <div class="w-4"></div>
          </div>

          @for (student of students(); track student.user_id) {
            <div class="overflow-hidden rounded-xl border bg-card">
              <div class="flex items-center gap-4 p-4">
                <!-- Expand area -->
                <div
                  class="-m-4 flex min-w-0 flex-1 cursor-pointer items-center gap-4 rounded-xl p-4 transition-colors hover:bg-muted/30"
                  (click)="toggle(student.user_id)"
                >
                  <div
                    class="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-full bg-primary/10 text-sm font-bold text-primary"
                  >
                    {{ initial(student) }}
                  </div>

                  <div class="min-w-0 flex-1">
                    <p class="truncate text-sm font-semibold">{{ student.full_name }}</p>
                    <p class="truncate text-xs text-muted-foreground">{{ student.email }}</p>
                  </div>

                  <div class="hidden w-40 sm:block">
                    <app-course-progress-bar
                      [value]="student.total_lessons_completed"
                      [max]="student.total_lessons"
                    />
                  </div>

                  <div class="hidden w-32 md:block">
                    <p class="truncate text-xs text-muted-foreground">
                      {{ student.current_topic_title ?? 'All done' }}
                    </p>
                  </div>

                  <div class="hidden w-20 text-right sm:block">
                    <p class="text-xs text-muted-foreground">{{ date(student.last_activity) }}</p>
                  </div>

                  <div class="flex-shrink-0">
                    <span appBadge [class]="statusClass(student.status)">
                      {{ statusLabel(student.status) }}
                    </span>
                  </div>

                  <div class="text-muted-foreground">
                    <svg
                      [appIcon]="isOpen(student.user_id) ? ChevronUp : ChevronDown"
                      class="h-4 w-4"
                    ></svg>
                  </div>
                </div>

                <!-- Action buttons -->
                <div class="ml-2 flex flex-shrink-0 items-center gap-1">
                  <button
                    appButton
                    variant="ghost"
                    size="icon"
                    class="h-8 w-8 text-amber-500 hover:bg-amber-50 hover:text-amber-700"
                    title="Kursdan chiqarish"
                    (click)="unenroll(student)"
                  >
                    <svg [appIcon]="UserMinus" class="h-4 w-4"></svg>
                  </button>
                  <button
                    appButton
                    variant="ghost"
                    size="icon"
                    class="h-8 w-8 text-red-500 hover:bg-red-50 hover:text-red-700"
                    title="Akkauntni o'chirish"
                    (click)="deleteAccount(student)"
                  >
                    <svg [appIcon]="Trash2" class="h-4 w-4"></svg>
                  </button>
                </div>
              </div>

              @if (isOpen(student.user_id)) {
                <div class="mt-3 space-y-2 border-t pt-3">
                  @for (t of student.topics; track t.topic_id) {
                    <div class="flex items-center gap-3 text-sm">
                      <span class="w-36 truncate text-muted-foreground">{{ t.title }}</span>
                      <div class="flex-1">
                        <app-course-progress-bar
                          [value]="t.lessons_completed"
                          [max]="t.lessons_total"
                        />
                      </div>
                      <span class="w-16 text-right text-xs text-muted-foreground">
                        {{ t.homework_score !== null ? t.homework_score + '% HW' : 'No HW' }}
                      </span>
                      <span class="w-20 text-right text-xs text-muted-foreground">
                        {{ date(t.last_completed_at) }}
                      </span>
                    </div>
                  }
                </div>
              }
            </div>
          }
        </div>
      }
    </div>
  `,
})
export class AdminCourseStudentsPage {
  /** Bound from the route by withComponentInputBinding(). */
  readonly courseId = input.required<string>();

  private readonly courses = inject(CourseService);
  private readonly admin = inject(AdminService);
  private readonly router = inject(Router);
  private readonly toasts = inject(ToastService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly ChevronDown = ChevronDown;
  protected readonly ChevronLeft = ChevronLeft;
  protected readonly ChevronUp = ChevronUp;
  protected readonly Trash2 = Trash2;
  protected readonly UserMinus = UserMinus;
  protected readonly Users = Users;

  protected readonly students = signal<StudentProgressResponse[]>([]);
  protected readonly loading = signal(true);

  private readonly expanded = signal<ReadonlySet<number>>(new Set());
  private readonly courseIdNum = computed(() => Number(this.courseId()));

  protected readonly inactiveCount = computed(() => this.countBy('inactive'));
  protected readonly slowCount = computed(() => this.countBy('slow'));
  protected readonly activeCount = computed(() => this.countBy('active'));

  constructor() {
    // The route param arrives after construction, so the first load waits for an effect.
    effect(() => {
      const courseId = this.courseIdNum();
      this.loading.set(true);
      this.fetch(courseId, true);
    });

    // React Query's refetchInterval: 30_000 and refetchOnWindowFocus: true.
    const timer = setInterval(() => this.fetch(this.courseIdNum(), false), 30_000);
    const onFocus = () => this.fetch(this.courseIdNum(), false);
    window.addEventListener('focus', onFocus);
    this.destroyRef.onDestroy(() => {
      clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    });
  }

  private fetch(courseId: number, showSpinner: boolean): void {
    this.courses
      .getCourseProgress(courseId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (students) => {
          this.students.set(students);
          if (showSpinner) this.loading.set(false);
        },
        error: () => {
          if (showSpinner) this.loading.set(false);
        },
      });
  }

  private countBy(status: StudentProgressResponse['status']): number {
    return this.students().filter((s) => s.status === status).length;
  }

  protected backToEditor(): void {
    void this.router.navigate(['/admin/courses', this.courseId()]);
  }

  protected isOpen(userId: number): boolean {
    return this.expanded().has(userId);
  }

  protected toggle(userId: number): void {
    const next = new Set(this.expanded());
    if (!next.delete(userId)) next.add(userId);
    this.expanded.set(next);
  }

  protected initial(student: StudentProgressResponse): string {
    return (student.full_name || student.email).charAt(0).toUpperCase();
  }

  protected date(value: string | null): string {
    return formatDate(value);
  }

  protected statusLabel(status: StudentProgressResponse['status']): string {
    if (status === 'active') return 'Active';
    if (status === 'slow') return 'Slow';
    return 'Inactive';
  }

  protected statusClass(status: StudentProgressResponse['status']): string {
    if (status === 'active') {
      return 'bg-green-100 text-green-800 border-green-300 hover:bg-green-100';
    }
    if (status === 'slow') {
      return 'bg-yellow-100 text-yellow-800 border-yellow-300 hover:bg-yellow-100';
    }
    return 'bg-red-100 text-red-800 border-red-300 hover:bg-red-100';
  }

  protected unenroll(student: StudentProgressResponse): void {
    const name = student.full_name || student.email;
    if (!window.confirm(`"${name}" ni kursdan chiqarmoqchimisiz?`)) return;

    this.courses
      .unenrollStudent(this.courseIdNum(), student.user_id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.fetch(this.courseIdNum(), false);
          this.toasts.toast({ title: "O'quvchi kursdan chiqarildi" });
        },
        error: () => this.toasts.toast({ title: 'Xatolik yuz berdi', variant: 'destructive' }),
      });
  }

  protected deleteAccount(student: StudentProgressResponse): void {
    const name = student.full_name || student.email;
    if (
      !window.confirm(`"${name}" akkauntini o'chirmoqchimisiz? Bu amalni ortga qaytarib bo'lmaydi.`)
    ) {
      return;
    }

    this.admin
      .deleteUser(student.user_id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          // React unenrolled afterwards inside a try/catch and ignored any failure — the
          // account is already gone, so the enrolment row is cleanup, not a second chance.
          const finish = () => {
            this.fetch(this.courseIdNum(), false);
            this.toasts.toast({ title: "Akkaunt o'chirildi va kursdan chiqarildi" });
          };
          this.courses
            .unenrollStudent(this.courseIdNum(), student.user_id)
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe({ next: finish, error: finish });
        },
        error: () => this.toasts.toast({ title: 'Xatolik yuz berdi', variant: 'destructive' }),
      });
  }
}

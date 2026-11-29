import { Component, DestroyRef, computed, effect, inject, input, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Users } from 'lucide';
import { Icon } from '@ui';
import { TeacherService, type GroupStudent } from '@core/teacher';
import { cn } from '@lib/utils';
import { StudentSearch, matchesStudent } from '../shared/student-scores';

/**
 * Port of the `StudentsTab` sub-component of GroupDetailPage.tsx. Read-only by design:
 * enrollment is an admin action, and the banner says so.
 */
@Component({
  selector: 'app-group-students-tab',
  imports: [Icon, StudentSearch],
  host: { class: 'block space-y-4' },
  template: `
    <p class="rounded-lg border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
      To add or remove students, contact an admin. Only admins can manage group enrollment.
    </p>

    @if (isLoading()) {
      <div class="space-y-2">
        @for (i of [1, 2, 3]; track i) {
          <div class="h-14 animate-pulse rounded-xl bg-muted"></div>
        }
      </div>
    } @else if (students().length === 0) {
      <div
        class="rounded-xl border-2 border-dashed py-10 text-center text-sm text-muted-foreground"
      >
        <svg [appIcon]="Users" class="mx-auto mb-2 h-7 w-7 opacity-40"></svg>
        No students yet. Ask an admin to add students to this group.
      </div>
    } @else {
      <p class="text-sm text-muted-foreground">{{ activeCount() }} enrolled students</p>
      <app-student-search [(query)]="search" placeholder="Search by name or email…" />
      @if (visible().length === 0) {
        <p class="rounded-xl border border-dashed py-6 text-center text-sm text-muted-foreground">
          No student matches “{{ search() }}”.
        </p>
      }
      <div class="divide-y overflow-hidden rounded-xl border">
        @for (s of visible(); track s.id) {
          <div class="flex items-center gap-3 px-4 py-3 hover:bg-muted/30">
            <div
              class="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-brand-100 text-sm font-semibold text-brand-800 dark:bg-brand-900/40"
            >
              {{ (s.full_name || s.email).charAt(0).toUpperCase() }}
            </div>
            <div class="min-w-0 flex-1">
              <p class="truncate text-sm font-medium">{{ s.full_name || '—' }}</p>
              <p class="truncate text-xs text-muted-foreground">{{ s.email }}</p>
            </div>
            <span [class]="statusClass(s)">{{ s.is_active ? 'Active' : 'Inactive' }}</span>
          </div>
        }
      </div>
    }
  `,
})
export class GroupStudentsTab {
  private readonly teacher = inject(TeacherService);
  private readonly destroyRef = inject(DestroyRef);

  readonly groupId = input.required<number>();

  protected readonly Users = Users;

  protected readonly students = signal<GroupStudent[]>([]);
  protected readonly isLoading = signal(true);
  protected readonly activeCount = computed(
    () => this.students().filter((s) => s.is_active).length,
  );
  protected readonly search = signal('');
  protected readonly visible = computed(() =>
    this.students().filter((s) => matchesStudent(s, this.search())),
  );

  constructor() {
    effect(() => {
      const id = this.groupId();
      this.isLoading.set(true);
      this.teacher
        .listStudents(id)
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

  protected statusClass(student: GroupStudent): string {
    return cn(
      'text-xs px-2 py-0.5 rounded-full shrink-0',
      student.is_active ? 'bg-emerald-100 text-emerald-700' : 'bg-muted text-muted-foreground',
    );
  }
}

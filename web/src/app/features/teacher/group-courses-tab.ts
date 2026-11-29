import { Component, DestroyRef, effect, inject, input, output, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ChevronDown, ChevronUp, GraduationCap } from 'lucide';
import { Icon, ToastService } from '@ui';
import { TeacherService, type GroupCourseLinkOut } from '@core/teacher';
import { apiErrorMessage } from '@core/api/api-error';
import { GroupStudentUnlocks } from './group-student-unlocks';
import { UNLOCK_COUNT_INPUT, parseUnlockCount } from './unlock-count';

/**
 * Port of the `TeacherCoursesTab` sub-component of GroupDetailPage.tsx.
 *
 * Linking a course is an admin action; the teacher only moves the ceiling up and down with
 * the ± buttons, or types the number straight into the box between them.
 */
@Component({
  selector: 'app-group-courses-tab',
  imports: [Icon, GroupStudentUnlocks],
  template: `
    @if (isLoading()) {
      <div class="space-y-2">
        @for (i of [1, 2]; track i) {
          <div class="h-16 animate-pulse rounded-xl bg-muted"></div>
        }
      </div>
    } @else if (links().length === 0) {
      <div
        class="rounded-xl border-2 border-dashed py-10 text-center text-sm text-muted-foreground"
      >
        <svg [appIcon]="GraduationCap" class="mx-auto mb-2 h-7 w-7 opacity-40"></svg>
        No courses linked yet. Contact an admin to link courses to this group.
      </div>
    } @else {
      <div class="space-y-3">
        <p class="rounded-lg border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
          Courses are linked by admin. Use +/− to control how many lessons students can access.
        </p>
        @for (link of links(); track link.course_id) {
          <div class="rounded-xl border bg-card p-4">
            <div class="flex items-center gap-3">
              <div class="min-w-0 flex-1">
                <div class="flex flex-wrap items-center gap-2">
                  <span class="truncate text-sm font-medium">{{ link.course_title }}</span>
                  @if (link.is_mock_course) {
                    <span
                      class="shrink-0 rounded bg-brand-100 px-1.5 py-0.5 text-xs text-brand-800 dark:bg-brand-900/30 dark:text-brand-400"
                    >
                      Mock
                    </span>
                  }
                </div>
                <p class="mt-0.5 text-xs text-muted-foreground">
                  {{
                    link.unlocked_lesson_count === 0
                      ? 'Nothing unlocked yet'
                      : link.unlocked_lesson_count +
                        (link.total_lessons != null ? ' of ' + link.total_lessons : '') +
                        ' ' +
                        (link.is_mock_course ? 'tests' : 'lessons') +
                        ' unlocked'
                  }}
                </p>
                @if (link.unlocked_through; as through) {
                  <p class="mt-0.5 truncate text-xs text-muted-foreground">
                    Open up to:
                    <span class="font-medium text-foreground">{{ through.lesson_title }}</span>
                    · {{ through.topic_title }}
                  </p>
                  @if (!link.is_mock_course) {
                    <p class="mt-0.5 text-xs text-muted-foreground">
                      {{
                        link.window_skips_gate
                          ? 'These open for the group even without 70% on the homework before.'
                          : 'Pupils still need 70% on the homework before each topic. "Open one lesson" skips it.'
                      }}
                    </p>
                  }
                }
              </div>
              <div class="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  class="flex h-8 w-8 items-center justify-center rounded border text-muted-foreground hover:bg-muted/50 disabled:opacity-40"
                  [disabled]="isSaving() || link.unlocked_lesson_count === 0"
                  title="Unlock one fewer"
                  (click)="setCount(link, link.unlocked_lesson_count - 1)"
                >
                  <svg [appIcon]="ChevronDown" class="h-4 w-4"></svg>
                </button>
                <input
                  type="text"
                  inputmode="numeric"
                  autocomplete="off"
                  [class]="countInput + ' h-8 w-14'"
                  [value]="link.unlocked_lesson_count"
                  [disabled]="isSaving()"
                  [attr.aria-label]="'How many ' + (link.is_mock_course ? 'tests' : 'lessons') + ' are open for the group'"
                  title="Type a number and press Enter"
                  (change)="typeCount(link, $any($event.target))"
                  (keydown.enter)="$any($event.target).blur()"
                />
                <button
                  type="button"
                  class="flex h-8 w-8 items-center justify-center rounded border text-muted-foreground hover:bg-muted/50 disabled:opacity-40"
                  [disabled]="isSaving()"
                  title="Unlock one more"
                  (click)="setCount(link, link.unlocked_lesson_count + 1)"
                >
                  <svg [appIcon]="ChevronUp" class="h-4 w-4"></svg>
                </button>
              </div>
            </div>
            @if (!link.is_mock_course) {
              <app-group-student-unlocks
                [groupId]="groupId()"
                [courseId]="link.course_id"
                [groupUnlocked]="link.unlocked_lesson_count"
                [windowSkipsGate]="link.window_skips_gate"
                (changed)="unlockChanged.emit()"
              />
            }
          </div>
        }
      </div>
    }
  `,
})
export class GroupCoursesTab {
  private readonly teacher = inject(TeacherService);
  private readonly toasts = inject(ToastService);
  private readonly destroyRef = inject(DestroyRef);

  readonly groupId = input.required<number>();
  /** The analytics tab reads the same numbers, so it re-fetches when one moves. */
  readonly unlockChanged = output<void>();

  protected readonly ChevronDown = ChevronDown;
  protected readonly ChevronUp = ChevronUp;
  protected readonly GraduationCap = GraduationCap;
  protected readonly countInput = UNLOCK_COUNT_INPUT;

  protected readonly links = signal<GroupCourseLinkOut[]>([]);
  protected readonly isLoading = signal(true);
  protected readonly isSaving = signal(false);

  constructor() {
    effect(() => {
      const id = this.groupId();
      this.isLoading.set(true);
      this.load(id);
    });
  }

  private load(groupId: number): void {
    this.teacher
      .listGroupCourses(groupId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (links) => {
          this.links.set(links);
          this.isLoading.set(false);
        },
        error: () => {
          this.links.set([]);
          this.isLoading.set(false);
        },
      });
  }

  /** The number typed into the counter, saved on Enter or when the box loses focus. */
  protected typeCount(link: GroupCourseLinkOut, box: HTMLInputElement): void {
    const count = parseUnlockCount(box.value, 0, link.total_lessons);
    if (count === null || count === link.unlocked_lesson_count || this.isSaving()) {
      box.value = String(link.unlocked_lesson_count);
      return;
    }
    box.value = String(count);
    this.setCount(link, count, box);
  }

  protected setCount(link: GroupCourseLinkOut, count: number, box?: HTMLInputElement): void {
    if (this.isSaving()) return;
    this.isSaving.set(true);
    this.teacher
      .updateCourseUnlock(this.groupId(), link.course_id, Math.max(0, count))
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.isSaving.set(false);
          this.load(this.groupId());
          this.unlockChanged.emit();
        },
        error: (err: unknown) => {
          this.isSaving.set(false);
          if (box) box.value = String(link.unlocked_lesson_count);
          this.toasts.toast({
            variant: 'destructive',
            title: 'Error',
            description: apiErrorMessage(err, 'Update failed'),
          });
        },
      });
  }
}

import { Component, DestroyRef, computed, effect, inject, input, output, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ChevronDown, ChevronUp, LockOpen, Plus, RotateCcw, TriangleAlert, Users, X } from 'lucide';
import { Icon, ToastService } from '@ui';
import {
  TeacherService,
  type GroupCourseStudents,
  type GroupStudentUnlock,
} from '@core/teacher';
import { apiErrorMessage } from '@core/api/api-error';
import { UNLOCK_COUNT_INPUT, parseUnlockCount } from './unlock-count';

/**
 * "Open up to" for one pupil, under a group course's own counter: each pupil's window (the
 * group's, or wider where it was opened for them alone) with ± to move it, and an amber flag on
 * every pupil the window let past a homework under 70%. Below each pupil, the lessons opened for
 * them alone (one topic each, outside the window) and a picker to open another. Above it all, the
 * same for the whole group: one lesson opened for everybody, pupils who join later included.
 *
 * Shared by the teacher's group page and the admin group panel; both are allowed the same
 * /teacher/groups/... routes.
 */
@Component({
  selector: 'app-group-student-unlocks',
  imports: [Icon],
  template: `
    <div class="mt-3 border-t pt-3">
      @if (data(); as d) {
        @if (d.topics) {
          <div class="mb-3 flex flex-wrap items-center gap-1">
            <span class="mr-1 inline-flex items-center gap-1 text-xs font-medium text-muted-foreground">
              <svg [appIcon]="LockOpen" class="h-3.5 w-3.5"></svg>
              Whole group
            </span>
            @for (t of d.group_opened_topics ?? []; track t.topic_id) {
              <span
                class="inline-flex items-center gap-1 rounded bg-brand-100 py-0.5 pl-1.5 pr-0.5 text-[11px] text-brand-800 dark:bg-brand-900/30 dark:text-brand-300"
                title="Opened for every student of this group"
              >
                {{ t.topic_title }}
                <button
                  type="button"
                  class="flex h-4 w-4 items-center justify-center rounded hover:bg-brand-200 disabled:opacity-40 dark:hover:bg-brand-800/50"
                  [disabled]="savingId() !== null"
                  [attr.aria-label]="'Close ' + t.topic_title + ' for the group again'"
                  [title]="'Close ' + t.topic_title + ' for the group again'"
                  (click)="setGroupTopic(t.topic_id, false)"
                >
                  <svg [appIcon]="X" class="h-3 w-3"></svg>
                </button>
              </span>
            }
            @if (groupPicker()) {
              <select
                class="h-6 max-w-[16rem] rounded border bg-background px-1 text-[11px]"
                aria-label="Lesson to open for the whole group"
                [disabled]="savingId() !== null"
                (change)="pickGroupTopic($any($event.target).value)"
                (keydown.escape)="groupPicker.set(false)"
              >
                <option value="">Choose a lesson…</option>
                @for (t of groupOpenable(d); track t.topic_id) {
                  <option [value]="t.topic_id">
                    {{ t.topic_title }}{{ t.lesson_count === 1 ? ' · 1 video' : ' · ' + t.lesson_count + ' videos' }}
                  </option>
                }
              </select>
              <button
                type="button"
                class="text-[11px] text-muted-foreground hover:text-foreground"
                (click)="groupPicker.set(false)"
              >
                Cancel
              </button>
            } @else {
              <button
                type="button"
                class="inline-flex items-center gap-0.5 rounded border border-dashed px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-muted/50 hover:text-foreground disabled:opacity-40"
                [disabled]="savingId() !== null || groupOpenable(d).length === 0"
                title="Open a single lesson for every student of this group, without opening the ones before it"
                (click)="groupPicker.set(true)"
              >
                <svg [appIcon]="Plus" class="h-3 w-3"></svg>
                Open one lesson for everyone
              </button>
            }
          </div>
        }
      }
      <button
        type="button"
        class="flex w-full items-center gap-2 text-left text-xs font-medium text-muted-foreground hover:text-foreground"
        (click)="toggle()"
      >
        <svg [appIcon]="Users" class="h-3.5 w-3.5"></svg>
        <span>Per student</span>
        @if (data(); as d) {
          @if (ownCount() > 0) {
            <span class="rounded bg-muted px-1.5 py-0.5 text-[11px]">{{ ownCount() }} opened further</span>
          }
          @if (flaggedCount() > 0) {
            <span
              class="inline-flex items-center gap-1 rounded bg-amber-100 px-1.5 py-0.5 text-[11px] text-amber-800 dark:bg-amber-900/30 dark:text-amber-300"
            >
              <svg [appIcon]="TriangleAlert" class="h-3 w-3"></svg>
              {{ flaggedCount() }} under 70%
            </span>
          }
        }
        <svg [appIcon]="open() ? ChevronUp : ChevronDown" class="ml-auto h-4 w-4"></svg>
      </button>

      @if (open()) {
        @if (isLoading() && !data()) {
          <div class="mt-2 space-y-1.5">
            @for (i of [1, 2, 3]; track i) {
              <div class="h-10 animate-pulse rounded-lg bg-muted"></div>
            }
          </div>
        } @else if (data(); as d) {
          @if (d.students.length === 0) {
            <p class="mt-2 text-xs text-muted-foreground">No students in this group yet.</p>
          } @else {
            <p class="mt-2 text-[11px] text-muted-foreground">
              Open more lessons for one student than for the group, or open just one lesson with
              "Open one lesson".
              {{
                windowSkipsGate()
                  ? 'Lessons a teacher opens open even without 70% on the homework before; amber marks who got in that way.'
                  : 'In this course "Open up to" only caps how far a student can go: they still need 70% on the homework before each topic. "Open one lesson" opens it even without 70%.'
              }}
            </p>
            <ul class="mt-2 space-y-1.5">
              @for (s of d.students; track s.student_id) {
                <li
                  class="rounded-lg border px-3 py-2"
                  [class]="
                    s.below_pass.length
                      ? 'border-amber-300 bg-amber-50 dark:border-amber-700/60 dark:bg-amber-950/30'
                      : 'bg-background'
                  "
                >
                  <div class="flex items-center gap-2">
                    <div class="min-w-0 flex-1">
                      <div class="flex flex-wrap items-center gap-1.5">
                        <span class="truncate text-sm font-medium">{{ s.full_name || 'Student #' + s.student_id }}</span>
                        @if (s.own_unlocked !== null) {
                          <span
                            class="rounded bg-brand-100 px-1.5 py-0.5 text-[11px] text-brand-800 dark:bg-brand-900/30 dark:text-brand-300"
                            title="Opened further for this student than for the group"
                          >
                            Own
                          </span>
                        }
                      </div>
                      <p class="mt-0.5 truncate text-xs text-muted-foreground">
                        @if (s.unlocked_through; as through) {
                          Up to <span class="font-medium text-foreground">{{ through.lesson_title }}</span>
                          · {{ through.topic_title }}
                        } @else {
                          Nothing opened by the teacher
                        }
                      </p>
                      @if (s.below_pass.length) {
                        <div class="mt-1 flex flex-wrap gap-1">
                          @for (b of s.below_pass; track b.topic_id) {
                            <span
                              class="inline-flex items-center gap-1 rounded bg-amber-100 px-1.5 py-0.5 text-[11px] text-amber-900 dark:bg-amber-900/40 dark:text-amber-200"
                              [title]="'Homework of ' + b.topic_title + ' is under 70%'"
                            >
                              <svg [appIcon]="TriangleAlert" class="h-3 w-3"></svg>
                              {{ b.topic_title }} · {{ b.best_pct === null ? 'not done' : b.best_pct + '%' }}
                            </span>
                          }
                        </div>
                      }
                      @if (d.topics) {
                        <div class="mt-1 flex flex-wrap items-center gap-1">
                          @for (t of s.opened_topics ?? []; track t.topic_id) {
                            <span
                              class="inline-flex items-center gap-1 rounded bg-brand-100 py-0.5 pl-1.5 pr-0.5 text-[11px] text-brand-800 dark:bg-brand-900/30 dark:text-brand-300"
                              title="Opened for this student alone"
                            >
                              <svg [appIcon]="LockOpen" class="h-3 w-3"></svg>
                              {{ t.topic_title }}
                              <button
                                type="button"
                                class="flex h-4 w-4 items-center justify-center rounded hover:bg-brand-200 disabled:opacity-40 dark:hover:bg-brand-800/50"
                                [disabled]="savingId() !== null"
                                [attr.aria-label]="'Close ' + t.topic_title + ' again'"
                                [title]="'Close ' + t.topic_title + ' again'"
                                (click)="setTopic(s, t.topic_id, false)"
                              >
                                <svg [appIcon]="X" class="h-3 w-3"></svg>
                              </button>
                            </span>
                          }
                          @if (pickerFor() === s.student_id) {
                            <select
                              class="h-6 max-w-[16rem] rounded border bg-background px-1 text-[11px]"
                              aria-label="Lesson to open for this student"
                              [disabled]="savingId() !== null"
                              (change)="pickTopic(s, $any($event.target).value)"
                              (keydown.escape)="pickerFor.set(null)"
                            >
                              <option value="">Choose a lesson…</option>
                              @for (t of openable(d, s); track t.topic_id) {
                                <option [value]="t.topic_id">
                                  {{ t.topic_title }}{{ t.lesson_count === 1 ? ' · 1 video' : ' · ' + t.lesson_count + ' videos' }}
                                </option>
                              }
                            </select>
                            <button
                              type="button"
                              class="text-[11px] text-muted-foreground hover:text-foreground"
                              (click)="pickerFor.set(null)"
                            >
                              Cancel
                            </button>
                          } @else {
                            <button
                              type="button"
                              class="inline-flex items-center gap-0.5 rounded border border-dashed px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-muted/50 hover:text-foreground disabled:opacity-40"
                              [disabled]="savingId() !== null || openable(d, s).length === 0"
                              title="Open a single lesson for this student, without opening the ones before it"
                              (click)="pickerFor.set(s.student_id)"
                            >
                              <svg [appIcon]="Plus" class="h-3 w-3"></svg>
                              Open one lesson
                            </button>
                          }
                        </div>
                      }
                    </div>
                    <div class="flex shrink-0 items-center gap-1">
                      @if (s.own_unlocked !== null) {
                        <button
                          type="button"
                          class="flex h-7 w-7 items-center justify-center rounded border text-muted-foreground hover:bg-muted/50 disabled:opacity-40"
                          [disabled]="savingId() !== null"
                          title="Follow the group again"
                          (click)="setCount(s, d.group_unlocked)"
                        >
                          <svg [appIcon]="RotateCcw" class="h-3.5 w-3.5"></svg>
                        </button>
                      }
                      <button
                        type="button"
                        class="flex h-7 w-7 items-center justify-center rounded border text-muted-foreground hover:bg-muted/50 disabled:opacity-40"
                        [disabled]="savingId() !== null || s.effective_unlocked <= d.group_unlocked"
                        [title]="
                          s.effective_unlocked <= d.group_unlocked
                            ? 'Lower the group count to close lessons'
                            : 'Open one fewer'
                        "
                        (click)="setCount(s, s.effective_unlocked - 1)"
                      >
                        <svg [appIcon]="ChevronDown" class="h-3.5 w-3.5"></svg>
                      </button>
                      <input
                        type="text"
                        inputmode="numeric"
                        autocomplete="off"
                        [class]="countInput + ' h-7 w-12'"
                        [value]="s.effective_unlocked"
                        [disabled]="savingId() !== null"
                        [attr.aria-label]="'How many lessons are open for ' + (s.full_name || 'this student')"
                        title="Type a number and press Enter"
                        (change)="typeCount(d, s, $any($event.target))"
                        (keydown.enter)="$any($event.target).blur()"
                      />
                      <button
                        type="button"
                        class="flex h-7 w-7 items-center justify-center rounded border text-muted-foreground hover:bg-muted/50 disabled:opacity-40"
                        [disabled]="savingId() !== null || s.effective_unlocked >= d.total_lessons"
                        title="Open one more for this student"
                        (click)="setCount(s, s.effective_unlocked + 1)"
                      >
                        <svg [appIcon]="ChevronUp" class="h-3.5 w-3.5"></svg>
                      </button>
                    </div>
                  </div>
                </li>
              }
            </ul>
          }
        }
      }
    </div>
  `,
})
export class GroupStudentUnlocks {
  private readonly teacher = inject(TeacherService);
  private readonly toasts = inject(ToastService);
  private readonly destroyRef = inject(DestroyRef);

  readonly groupId = input.required<number>();
  readonly courseId = input.required<number>();
  /** The group's own count; when it moves, every pupil's window is read again. */
  readonly groupUnlocked = input<number>(0);
  /** Whether "Open up to" also skips the 70% gate in this course (the course editor's switch). */
  readonly windowSkipsGate = input<boolean>(false);
  /** A pupil's window moved — the analytics read the same numbers. */
  readonly changed = output<void>();

  protected readonly ChevronDown = ChevronDown;
  protected readonly ChevronUp = ChevronUp;
  protected readonly LockOpen = LockOpen;
  protected readonly Plus = Plus;
  protected readonly RotateCcw = RotateCcw;
  protected readonly TriangleAlert = TriangleAlert;
  protected readonly Users = Users;
  protected readonly X = X;
  protected readonly countInput = UNLOCK_COUNT_INPUT;

  protected readonly data = signal<GroupCourseStudents | null>(null);
  protected readonly isLoading = signal(true);
  protected readonly open = signal(false);
  protected readonly savingId = signal<number | null>(null);
  /** The pupil whose "Open one lesson" picker is showing. */
  protected readonly pickerFor = signal<number | null>(null);
  /** The whole group's "Open one lesson for everyone" picker is showing. */
  protected readonly groupPicker = signal(false);

  protected readonly flaggedCount = computed(
    () => this.data()?.students.filter((s) => s.below_pass.length > 0).length ?? 0,
  );
  protected readonly ownCount = computed(
    () => this.data()?.students.filter((s) => s.own_unlocked !== null).length ?? 0,
  );

  constructor() {
    // Loaded up front so the collapsed header can already say who is flagged.
    effect(() => {
      const groupId = this.groupId();
      const courseId = this.courseId();
      this.groupUnlocked();
      this.load(groupId, courseId);
    });
  }

  protected toggle(): void {
    this.open.update((v) => !v);
  }

  private load(groupId: number, courseId: number): void {
    this.isLoading.set(true);
    this.teacher
      .listCourseStudents(groupId, courseId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (d) => {
          this.data.set(d);
          this.isLoading.set(false);
        },
        error: () => {
          this.data.set(null);
          this.isLoading.set(false);
        },
      });
  }

  /** The topics a pupil can still be given one by one: not already open in full, not opened yet. */
  protected openable(d: GroupCourseStudents, s: GroupStudentUnlock): NonNullable<GroupCourseStudents['topics']> {
    const shut = new Set([
      ...(s.window_topic_ids ?? []),
      ...(s.opened_topics ?? []).map((t) => t.topic_id),
      ...(d.group_opened_topics ?? []).map((t) => t.topic_id),
    ]);
    return (d.topics ?? []).filter((t) => !shut.has(t.topic_id));
  }

  /** The topics the whole group can still be given: not open in full for it, not opened yet. */
  protected groupOpenable(d: GroupCourseStudents): NonNullable<GroupCourseStudents['topics']> {
    const shut = new Set([
      ...(d.group_window_topic_ids ?? []),
      ...(d.group_opened_topics ?? []).map((t) => t.topic_id),
    ]);
    return (d.topics ?? []).filter((t) => !shut.has(t.topic_id));
  }

  protected pickGroupTopic(value: string): void {
    const topicId = Number(value);
    if (!Number.isInteger(topicId) || topicId <= 0) return;
    this.setGroupTopic(topicId, true);
  }

  protected setGroupTopic(topicId: number, open: boolean): void {
    if (this.savingId() !== null) return;
    // 0 is no pupil's id: every row is busy while the group saves.
    this.savingId.set(0);
    this.teacher
      .setGroupTopicOpen(this.groupId(), this.courseId(), topicId, open)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (d) => {
          this.savingId.set(null);
          this.groupPicker.set(false);
          this.data.set(d);
          this.changed.emit();
        },
        error: (err: unknown) => {
          this.savingId.set(null);
          this.toasts.toast({
            variant: 'destructive',
            title: 'Error',
            description: apiErrorMessage(err, open ? 'Could not open the lesson' : 'Could not close the lesson'),
          });
        },
      });
  }

  protected pickTopic(s: GroupStudentUnlock, value: string): void {
    const topicId = Number(value);
    if (!Number.isInteger(topicId) || topicId <= 0) return;
    this.setTopic(s, topicId, true);
  }

  protected setTopic(s: GroupStudentUnlock, topicId: number, open: boolean): void {
    if (this.savingId() !== null) return;
    this.savingId.set(s.student_id);
    this.teacher
      .setStudentTopicOpen(this.groupId(), this.courseId(), s.student_id, topicId, open)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (row) => {
          this.savingId.set(null);
          this.pickerFor.set(null);
          this.replaceRow(row);
          this.changed.emit();
        },
        error: (err: unknown) => {
          this.savingId.set(null);
          this.toasts.toast({
            variant: 'destructive',
            title: 'Error',
            description: apiErrorMessage(err, open ? 'Could not open the lesson' : 'Could not close the lesson'),
          });
        },
      });
  }

  private replaceRow(row: GroupStudentUnlock): void {
    this.data.update((d) =>
      d ? { ...d, students: d.students.map((x) => (x.student_id === row.student_id ? row : x)) } : d,
    );
  }

  /**
   * The number typed into a pupil's counter, saved on Enter or when the box loses focus. Never
   * below the group's count: that is where "follow the group again" sits.
   */
  protected typeCount(d: GroupCourseStudents, s: GroupStudentUnlock, box: HTMLInputElement): void {
    const count = parseUnlockCount(box.value, d.group_unlocked, d.total_lessons);
    if (count === null || count === s.effective_unlocked || this.savingId() !== null) {
      box.value = String(s.effective_unlocked);
      return;
    }
    box.value = String(count);
    this.setCount(s, count, box);
  }

  protected setCount(s: GroupStudentUnlock, count: number, box?: HTMLInputElement): void {
    if (this.savingId() !== null) return;
    this.savingId.set(s.student_id);
    this.teacher
      .setStudentUnlock(this.groupId(), this.courseId(), s.student_id, Math.max(0, count))
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (row) => {
          this.savingId.set(null);
          // The box may hold what was typed even when the saved number reads the same.
          if (box) box.value = String(row.effective_unlocked);
          this.replaceRow(row);
          this.changed.emit();
        },
        error: (err: unknown) => {
          this.savingId.set(null);
          if (box) box.value = String(s.effective_unlocked);
          this.toasts.toast({
            variant: 'destructive',
            title: 'Error',
            description: apiErrorMessage(err, 'Update failed'),
          });
        },
      });
  }
}

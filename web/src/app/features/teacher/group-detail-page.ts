import { Component, DestroyRef, computed, effect, inject, input, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  BookOpen,
  CalendarDays,
  Settings,
  Users,
  X,
} from 'lucide';
import { ALERT_DIALOG, Button, Icon, ToastService } from '@ui';
import {
  TeacherService,
  type TeacherGroup,
  type UpdateGroupPayload,
  type UpdateLessonPayload,
} from '@core/teacher';
import { apiErrorMessage } from '@core/api/api-error';
import { cn } from '@lib/utils';
import { GroupCalendarTab } from './group-calendar-tab';
import { GroupLessonsTab, type NewLesson } from './group-lessons-tab';
import { GroupStudentsTab } from './group-students-tab';
import { GroupCoursesTab } from './group-courses-tab';
import { GroupAnalyticsTab } from './group-analytics-tab';
import { GroupHomeworkTab } from './group-homework-tab';
import { GroupSettingsPanel } from './group-settings-panel';
import { WeeklyRatingBoard } from '../shared/weekly-rating-board';

/**
 * Port of frontend/src/pages/teacher/GroupDetailPage.tsx — `/teacher/groups/:groupId`.
 *
 * The page owns the group and every write to it; the five tabs are presentational and hand
 * their intent back up. React's `invalidateQueries(['teacher-group', id])` becomes one
 * `refresh()` here — same effect, no cache to reason about.
 */

const TABS = ['Calendar', 'Lessons', 'Students', 'Courses', 'Homework', 'Rating', 'Analytics'] as const;
type Tab = (typeof TABS)[number];

@Component({
  selector: 'app-group-detail-page',
  imports: [
    Button,
    Icon,
    RouterLink,
    GroupCalendarTab,
    GroupLessonsTab,
    GroupStudentsTab,
    GroupCoursesTab,
    GroupAnalyticsTab,
    GroupHomeworkTab,
    GroupSettingsPanel,
    WeeklyRatingBoard,
    ...ALERT_DIALOG,
  ],
  template: `
    @if (isLoading()) {
      <div class="space-y-4">
        @for (i of [1, 2, 3]; track i) {
          <div class="h-20 animate-pulse rounded-2xl bg-muted"></div>
        }
      </div>
    } @else if (!group()) {
      <p class="py-20 text-center text-muted-foreground">Group not found.</p>
    } @else {
      <div class="space-y-6">
        <div class="flex items-start gap-4">
          <a
            routerLink="/teacher/groups"
            class="mt-1 text-muted-foreground transition-colors hover:text-foreground"
          >
            <svg [appIcon]="ArrowLeft" class="h-5 w-5"></svg>
          </a>
          <div class="min-w-0 flex-1">
            <h1 class="truncate text-2xl font-bold">{{ group()!.name }}</h1>
            @if (group()!.description) {
              <p class="mt-0.5 text-sm text-muted-foreground">{{ group()!.description }}</p>
            }
          </div>
          <button
            appButton
            variant="outline"
            size="sm"
            class="shrink-0 gap-1.5"
            (click)="showSettings.set(!showSettings())"
          >
            @if (showSettings()) {
              <svg [appIcon]="X" class="h-4 w-4"></svg>
              Close
            } @else {
              <svg [appIcon]="Settings" class="h-4 w-4"></svg>
              Edit Group
            }
          </button>
        </div>

        <!-- Inline settings panel -->
        @if (showSettings()) {
          <app-group-settings-panel
            [group]="group()!"
            [isSaving]="isSavingGroup()"
            (saved)="updateGroup($event)"
            (archived)="isArchiveDialogOpen.set(true)"
          />
        }

        <!-- Archived banner. The page itself stays reachable by id on purpose: this is the only
             place a teacher can undo an archive. -->
        @if (group()!.archived_at) {
          <div
            class="flex flex-wrap items-center gap-3 rounded-xl border border-dashed bg-muted/40 px-4 py-3"
          >
            <svg [appIcon]="Archive" class="h-4 w-4 shrink-0 text-muted-foreground"></svg>
            <p class="flex-1 text-sm text-muted-foreground">
              <span class="font-medium text-foreground">Archived {{ archivedLabel() }}.</span>
              Hidden from your groups list and from your students. Nothing was deleted — the
              roster, the lessons and the course link are all still here.
            </p>
            <button
              appButton
              variant="outline"
              size="sm"
              class="shrink-0 gap-1.5"
              [disabled]="isArchiving()"
              (click)="restoreGroup()"
            >
              <svg [appIcon]="ArchiveRestore" class="h-4 w-4"></svg>
              {{ isArchiving() ? 'Restoring…' : 'Restore group' }}
            </button>
          </div>
        }

        <!-- Info strip -->
        <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div class="flex items-center gap-3 rounded-xl border bg-card px-4 py-3">
            <div class="rounded-lg bg-brand-100 p-2 dark:bg-brand-900/30">
              <svg [appIcon]="Users" class="h-4 w-4 text-brand-600"></svg>
            </div>
            <div>
              <p class="text-xs text-muted-foreground">Students</p>
              <p class="text-lg font-bold">{{ group()!.student_count }}</p>
            </div>
          </div>

          <div [class]="examStripClass()">
            <div class="rounded-lg bg-white/50 p-2 dark:bg-black/20">
              <svg [appIcon]="CalendarDays" [class]="examIconClass()"></svg>
            </div>
            <div>
              <p class="text-xs text-muted-foreground">SAT Exam</p>
              @if (examDays() === null) {
                <p class="text-sm font-medium text-muted-foreground">Not set</p>
              } @else {
                <p class="text-lg font-bold">{{ examLabel() }}</p>
              }
            </div>
          </div>
        </div>

        <!-- Course access summary -->
        @if (group()!.course_title) {
          <div
            class="flex items-center gap-3 rounded-xl border border-brand-100 bg-brand-100/40 px-4 py-3 dark:border-brand-800 dark:bg-brand-900/10"
          >
            <svg [appIcon]="BookOpen" class="h-4 w-4 shrink-0 text-brand-600"></svg>
            <p class="flex-1 text-sm text-brand-800 dark:text-brand-400">
              <span class="font-medium">{{ group()!.course_title }}</span>
              {{ ': ' }}
              {{
                group()!.unlocked_lesson_count > 0
                  ? 'Students can access up to lesson ' + group()!.unlocked_lesson_count
                  : 'No lessons unlocked yet'
              }}
            </p>
          </div>
        } @else {
          <button
            type="button"
            (click)="showSettings.set(true)"
            class="flex w-full items-center gap-3 rounded-xl border-2 border-dashed px-4 py-3 text-left transition-colors hover:bg-muted/40"
          >
            <svg [appIcon]="BookOpen" class="h-4 w-4 shrink-0 text-muted-foreground"></svg>
            <p class="text-sm text-muted-foreground">
              No course linked —
              <span class="font-medium text-brand-600">click to attach a course</span>
              so students get content access.
            </p>
          </button>
        }

        <!-- Tabs -->
        <div class="flex gap-1 border-b">
          @for (t of tabs; track t) {
            <button type="button" (click)="tab.set(t)" [class]="tabClass(t)">{{ t }}</button>
          }
        </div>

        <div>
          @switch (tab()) {
            @case ('Calendar') {
              <app-group-calendar-tab
                [group]="group()!"
                [isUpdating]="isUpdatingLesson()"
                (lessonUpdate)="updateLesson($event)"
                (unlockCeiling)="updateGroup({ unlocked_lesson_count: $event })"
              />
            }
            @case ('Lessons') {
              <app-group-lessons-tab
                [group]="group()!"
                [isUpdating]="isUpdatingLesson()"
                (lessonUpdate)="updateLesson($event)"
                (lessonDelete)="deleteLesson($event)"
                (lessonAdd)="addLesson($event)"
                (unlockCeiling)="updateGroup({ unlocked_lesson_count: $event })"
              />
            }
            @case ('Students') {
              <app-group-students-tab [groupId]="numericGroupId()" />
            }
            @case ('Courses') {
              <app-group-courses-tab
                [groupId]="numericGroupId()"
                (unlockChanged)="analyticsToken.update((v) => v + 1)"
              />
            }
            @case ('Homework') {
              <app-group-homework-tab [groupId]="numericGroupId()" />
            }
            @case ('Rating') {
              <app-weekly-rating-board source="group" [scopeId]="numericGroupId()" />
            }
            @case ('Analytics') {
              <app-group-analytics-tab
                [groupId]="numericGroupId()"
                [reloadToken]="analyticsToken()"
              />
            }
          }
        </div>
      </div>

      <app-alert-dialog [(open)]="isArchiveDialogOpen">
        <div appAlertDialogHeader>
          <h2 appAlertDialogTitle>Archive this group?</h2>
          <p appAlertDialogDescription>
            {{ group()!.name }} disappears from your groups list and from the Classes page of its
            {{ group()!.student_count }} student(s). Nothing is deleted — the roster, the lessons,
            the schedule and the course link stay exactly as they are, and you can restore the
            group from this page at any time.
          </p>
        </div>
        <div appAlertDialogFooter>
          <button
            appAlertDialogCancel
            type="button"
            [disabled]="isArchiving()"
            (click)="isArchiveDialogOpen.set(false)"
          >
            Cancel
          </button>
          <button
            appAlertDialogAction
            type="button"
            [disabled]="isArchiving()"
            (click)="archiveGroup()"
          >
            {{ isArchiving() ? 'Archiving…' : 'Archive group' }}
          </button>
        </div>
      </app-alert-dialog>
    }
  `,
})
export class GroupDetailPage {
  private readonly teacher = inject(TeacherService);
  private readonly toasts = inject(ToastService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly router = inject(Router);

  /** Bound from the route by `withComponentInputBinding()`. */
  readonly groupId = input('');

  protected readonly Archive = Archive;
  protected readonly ArchiveRestore = ArchiveRestore;
  protected readonly ArrowLeft = ArrowLeft;
  protected readonly BookOpen = BookOpen;
  protected readonly CalendarDays = CalendarDays;
  protected readonly Settings = Settings;
  protected readonly Users = Users;
  protected readonly X = X;
  protected readonly tabs = TABS;

  protected readonly numericGroupId = computed(() => parseInt(this.groupId() || '0', 10));
  protected readonly group = signal<TeacherGroup | null>(null);
  protected readonly isLoading = signal(true);
  protected readonly tab = signal<Tab>('Calendar');
  protected readonly showSettings = signal(false);
  protected readonly isUpdatingLesson = signal(false);
  protected readonly isSavingGroup = signal(false);
  protected readonly analyticsToken = signal(0);
  protected readonly isArchiveDialogOpen = signal(false);
  protected readonly isArchiving = signal(false);

  protected readonly examDays = computed<number | null>(() => {
    const date = this.group()?.sat_exam_date;
    if (!date) return null;
    return Math.ceil((new Date(date).getTime() - Date.now()) / 86400000);
  });

  constructor() {
    effect(() => {
      const id = this.numericGroupId();
      if (id > 0) this.fetchGroup(id);
    });
  }

  private fetchGroup(id: number): void {
    this.teacher
      .getGroup(id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (group) => {
          this.group.set(group);
          this.isLoading.set(false);
        },
        error: () => {
          this.group.set(null);
          this.isLoading.set(false);
        },
      });
  }

  /** React's `invalidateQueries(['teacher-group', id])`. */
  private refresh(): void {
    this.fetchGroup(this.numericGroupId());
  }

  protected updateLesson(event: { id: number; data: UpdateLessonPayload }): void {
    this.isUpdatingLesson.set(true);
    this.teacher
      .updateLesson(this.numericGroupId(), event.id, event.data)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.isUpdatingLesson.set(false);
          this.refresh();
        },
        error: (err: unknown) => {
          this.isUpdatingLesson.set(false);
          this.toasts.toast({
            variant: 'destructive',
            title: 'Error',
            description: apiErrorMessage(err, 'Update failed'),
          });
        },
      });
  }

  protected deleteLesson(lessonId: number): void {
    this.isUpdatingLesson.set(true);
    this.teacher
      .deleteLesson(this.numericGroupId(), lessonId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.isUpdatingLesson.set(false);
          this.refresh();
        },
        error: () => this.isUpdatingLesson.set(false),
      });
  }

  protected addLesson(lesson: NewLesson): void {
    this.teacher
      .addLesson(this.numericGroupId(), lesson)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({ next: () => this.refresh() });
  }

  /**
   * Every caller goes through here — the settings panel and the two unlock-ceiling buttons —
   * and every one of them toasts, exactly as React did.
   */
  protected updateGroup(data: UpdateGroupPayload): void {
    this.isSavingGroup.set(true);
    this.teacher
      .updateGroup(this.numericGroupId(), data)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.isSavingGroup.set(false);
          this.refresh();
          this.toasts.toast({ title: 'Group updated!' });
          this.showSettings.set(false);
        },
        error: (err: unknown) => {
          this.isSavingGroup.set(false);
          this.toasts.toast({
            variant: 'destructive',
            title: 'Error',
            description: apiErrorMessage(err, 'Update failed'),
          });
        },
      });
  }

  /** "on Mar 12, 2026". Empty when the group is live, and the banner is not rendered then. */
  protected archivedLabel(): string {
    const at = this.group()?.archived_at;
    if (!at) return '';
    return (
      'on ' +
      new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
    );
  }

  /**
   * Archive is the soft delete the teachers actually asked for: the group leaves every list,
   * students stop seeing it, and not one row is removed. DELETE still exists on the API and is
   * still permanent — nothing in the UI points at it any more.
   */
  protected archiveGroup(): void {
    this.isArchiving.set(true);
    this.teacher
      .archiveGroup(this.numericGroupId())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.isArchiving.set(false);
          this.isArchiveDialogOpen.set(false);
          this.toasts.toast({
            title: 'Group archived',
            description: 'It is under "Archived" on your groups page whenever you want it back.',
          });
          // Leave the page. Staying would show a group that is now missing from every list the
          // teacher can navigate back to, which reads like a bug.
          void this.router.navigate(['/teacher/groups']);
        },
        error: (err: unknown) => {
          this.isArchiving.set(false);
          this.toasts.toast({
            variant: 'destructive',
            title: 'Error',
            description: apiErrorMessage(err, 'Could not archive this group'),
          });
        },
      });
  }

  /** The inverse. Stays on the page — the teacher came here to get the group back, not to leave. */
  protected restoreGroup(): void {
    this.isArchiving.set(true);
    this.teacher
      .restoreGroup(this.numericGroupId())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.isArchiving.set(false);
          this.refresh();
          this.toasts.toast({ title: 'Group restored' });
        },
        error: (err: unknown) => {
          this.isArchiving.set(false);
          this.toasts.toast({
            variant: 'destructive',
            title: 'Error',
            description: apiErrorMessage(err, 'Could not restore this group'),
          });
        },
      });
  }

  protected tabClass(t: Tab): string {
    return cn(
      'px-4 py-2.5 text-sm font-medium border-b-2 -mb-px transition-colors',
      this.tab() === t
        ? 'border-brand-800 text-brand-600'
        : 'border-transparent text-muted-foreground hover:text-foreground',
    );
  }

  /** A group whose exam has been and gone used to read "Today!" — every day, forever. */
  protected examLabel(): string {
    const days = this.examDays();
    if (days === null) return 'Not set';
    if (days === 0) return 'Today!';
    return days < 0 ? String(-days) + ' days ago' : String(days) + ' days';
  }

  protected examStripClass(): string {
    const days = this.examDays();
    return cn(
      'flex items-center gap-3 border rounded-xl px-4 py-3',
      days === null || days < 0
        ? 'bg-card'
        : days <= 30
          ? 'bg-red-50 border-red-200 dark:bg-red-900/10'
          : days <= 60
            ? 'bg-amber-50 border-amber-200 dark:bg-amber-900/10'
            : 'bg-emerald-50 border-emerald-200 dark:bg-emerald-900/10',
    );
  }

  protected examIconClass(): string {
    const days = this.examDays();
    if (days === null || days < 0) return cn('h-4 w-4', 'text-muted-foreground');
    return cn('h-4 w-4', days <= 30 ? 'text-red-600' : 'text-emerald-600');
  }
}

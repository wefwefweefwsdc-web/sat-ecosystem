import { Component, DestroyRef, computed, effect, inject, input, linkedSignal, output, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Check, Unlock, CheckSquare, Square, X } from 'lucide';
import { Button, Icon } from '@ui';
import {
  TeacherService,
  type CourseLessonFlat,
  type GroupLesson,
  type TeacherGroup,
  type UpdateLessonPayload,
} from '@core/teacher';
import { cn } from '@lib/utils';

/**
 * Port of the `LessonPanel` sub-component of frontend/src/pages/teacher/GroupDetailPage.tsx.
 *
 * Two steps, in order: mark the lesson conducted, then pick how far into the linked course
 * students may read. The second step is deliberately gated on the first — the unlock ceiling
 * is a claim that the material has been taught.
 *
 * The panel keeps its own copy of the lesson so a toggle shows instantly while the PATCH is
 * in flight, exactly as the React `useState(lesson)` did. Unlike React it re-seeds when a
 * *different* lesson is bound: React kept the first lesson's name on screen after the
 * calendar switched selection, which was a bug, not a feature.
 */

interface TopicGroup {
  title: string;
  lessons: CourseLessonFlat[];
}

@Component({
  selector: 'app-group-lesson-panel',
  imports: [Button, Icon],
  template: `
    <div class="overflow-hidden rounded-xl border bg-card">
      <!-- Header -->
      <div class="flex items-start justify-between gap-3 px-4 pb-3 pt-4">
        <div>
          <h4 class="font-semibold">{{ local().name }}</h4>
          @if (local().scheduled_date) {
            <p class="mt-0.5 text-sm text-muted-foreground">
              {{ longDate(local().scheduled_date!) }}
            </p>
          }
        </div>
        @if (closable()) {
          <button
            type="button"
            (click)="closed.emit()"
            class="shrink-0 text-xl leading-none text-muted-foreground hover:text-foreground"
          >
            &times;
          </button>
        }
      </div>

      <!-- Step 1: Mark as conducted -->
      <div [class]="step1Class()">
        <div class="flex items-center justify-between gap-3">
          <div>
            <p class="text-sm font-medium">
              {{ local().is_conducted ? '✓ Lesson conducted' : 'Step 1 — Mark as conducted' }}
            </p>
            <p class="mt-0.5 text-xs text-muted-foreground">
              {{
                local().is_conducted
                  ? 'Confirmed this lesson took place.'
                  : 'Confirm this lesson has been taught in class.'
              }}
            </p>
          </div>
          <button
            appButton
            size="sm"
            [variant]="local().is_conducted ? 'default' : 'outline'"
            [class]="conductedButtonClass()"
            [disabled]="isUpdating()"
            (click)="toggleConducted()"
          >
            @if (local().is_conducted) {
              <svg [appIcon]="CheckSquare" class="h-3.5 w-3.5"></svg>
              Conducted
            } @else {
              <svg [appIcon]="Square" class="h-3.5 w-3.5"></svg>
              Mark Conducted
            }
          </button>
        </div>
      </div>

      <!-- Step 2: Grant course access -->
      <div [class]="step2Class()">
        <div class="flex items-start justify-between gap-3">
          <div class="min-w-0 flex-1">
            <p [class]="step2TitleClass()">
              {{
                local().is_unlocked
                  ? '✓ Course access granted'
                  : 'Step 2 — Give students course access'
              }}
            </p>
            @if (!hasCourse()) {
              <p class="mt-0.5 text-xs text-muted-foreground">
                No course linked to this group. Click "Edit Group" to attach a course.
              </p>
            }
            @if (hasCourse() && !canUnlock() && !local().is_unlocked) {
              <p class="mt-0.5 text-xs text-muted-foreground">
                Mark conducted first, then grant access.
              </p>
            }
            @if (hasCourse() && local().is_unlocked && group().unlocked_lesson_count > 0) {
              <p class="mt-0.5 text-xs text-muted-foreground">
                Students can access up to lesson {{ group().unlocked_lesson_count }} of "{{
                  group().course_title
                }}".
              </p>
            }
          </div>

          <div class="flex shrink-0 flex-col items-end gap-1.5">
            @if (local().is_unlocked) {
              <span
                class="flex items-center gap-1.5 rounded-full bg-brand-100 px-2.5 py-1 text-xs font-medium text-brand-600 dark:bg-brand-900/40"
              >
                <svg [appIcon]="Unlock" class="h-3 w-3"></svg>
                Unlocked
              </span>
              <button
                type="button"
                (click)="openPicker()"
                class="text-xs text-brand-600 hover:underline"
              >
                Change access
              </button>
              <button
                type="button"
                (click)="revokeAccess()"
                [disabled]="isUpdating()"
                class="text-xs text-muted-foreground underline hover:text-destructive"
              >
                Revoke
              </button>
            } @else {
              <button
                appButton
                size="sm"
                [class]="grantButtonClass()"
                [disabled]="!canUnlock() || isUpdating()"
                (click)="openPicker()"
              >
                <svg [appIcon]="Unlock" class="h-3.5 w-3.5"></svg>
                Grant Access
              </button>
            }
          </div>
        </div>

        <!-- Course lesson picker -->
        @if (showPicker() && hasCourse()) {
          <div class="mt-3 overflow-hidden rounded-lg border">
            <div class="flex items-center justify-between bg-muted/50 px-3 py-2">
              <p class="text-xs font-medium">Pick which lesson students can access up to:</p>
              <button
                type="button"
                (click)="showPicker.set(false)"
                class="text-muted-foreground hover:text-foreground"
              >
                <svg [appIcon]="X" class="h-3.5 w-3.5"></svg>
              </button>
            </div>

            @if (loadingLessons()) {
              <div class="p-4 text-center text-xs text-muted-foreground">Loading lessons...</div>
            } @else if (courseLessons().length === 0) {
              <div class="p-4 text-center text-xs text-muted-foreground">
                No lessons found in this course.
              </div>
            } @else {
              <div class="max-h-56 divide-y overflow-y-auto">
                @for (topic of byTopic(); track topic.title) {
                  <div>
                    <p
                      class="bg-muted/30 px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground"
                    >
                      {{ topic.title }}
                    </p>
                    @for (l of topic.lessons; track l.lesson_id) {
                      <button
                        type="button"
                        (click)="selectedPosition.set(l.position)"
                        [class]="pickerRowClass(l.position)"
                      >
                        <span [class]="pickerBadgeClass(l.position)">{{ l.position }}</span>
                        <span class="flex-1 truncate">{{ l.lesson_title }}</span>
                        @if (selectedPosition() === l.position) {
                          <svg [appIcon]="Check" class="h-3.5 w-3.5 shrink-0 text-brand-600"></svg>
                        }
                      </button>
                    }
                  </div>
                }
              </div>
            }

            @if (selectedPosition() !== null) {
              <div
                class="flex items-center justify-between gap-2 border-t bg-brand-100/40 px-3 py-2 dark:bg-brand-900/10"
              >
                <p class="text-xs text-brand-800">
                  Students will access lessons 1–{{ selectedPosition() }}{{ studentSuffix() }}.
                </p>
                <button
                  appButton
                  size="sm"
                  class="shrink-0 gap-1.5 bg-brand-800 text-white hover:bg-brand-900"
                  [disabled]="isUpdating()"
                  (click)="grantAccess()"
                >
                  <svg [appIcon]="Unlock" class="h-3.5 w-3.5"></svg>
                  Confirm
                </button>
              </div>
            }
          </div>
        }
      </div>
    </div>
  `,
})
export class GroupLessonPanel {
  private readonly teacher = inject(TeacherService);
  private readonly destroyRef = inject(DestroyRef);

  readonly lesson = input.required<GroupLesson>();
  readonly group = input.required<TeacherGroup>();
  readonly isUpdating = input(false);
  /** The calendar shows a dismiss cross; the lessons list, which has its own toggle, does not. */
  readonly closable = input(false);

  readonly lessonUpdate = output<{ id: number; data: UpdateLessonPayload }>();
  readonly unlockCeiling = output<number>();
  readonly closed = output<void>();

  protected readonly Check = Check;
  protected readonly CheckSquare = CheckSquare;
  protected readonly Square = Square;
  protected readonly Unlock = Unlock;
  protected readonly X = X;

  /** Optimistic copy; re-seeded only when a different lesson is bound. */
  protected readonly local = linkedSignal<number, GroupLesson>({
    source: () => this.lesson().id,
    computation: () => this.lesson(),
  });

  protected readonly showPicker = signal(false);
  protected readonly selectedPosition = signal<number | null>(null);
  protected readonly courseLessons = signal<CourseLessonFlat[]>([]);
  protected readonly loadingLessons = signal(false);
  private loadedFor: number | null = null;

  protected readonly hasCourse = computed(() => !!this.group().course_title);
  protected readonly canUnlock = computed(() => this.local().is_conducted && this.hasCourse());

  protected readonly byTopic = computed<TopicGroup[]>(() => {
    const groups: TopicGroup[] = [];
    for (const l of this.courseLessons()) {
      const existing = groups.find((g) => g.title === l.topic_title);
      if (existing) existing.lessons.push(l);
      else groups.push({ title: l.topic_title, lessons: [l] });
    }
    return groups;
  });

  protected readonly studentSuffix = computed(() => {
    const count = this.group().student_count;
    return count > 0 ? ` for ${count} student${count !== 1 ? 's' : ''}` : '';
  });

  constructor() {
    // React's `enabled: showPicker && hasCourse` — the course lesson list is only fetched
    // when the picker is actually opened, and then cached for this group.
    effect(() => {
      if (!this.showPicker() || !this.hasCourse()) return;
      const groupId = this.group().id;
      if (this.loadedFor === groupId) return;
      this.loadedFor = groupId;
      this.loadingLessons.set(true);
      this.teacher
        .getCourseLessons(groupId)
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe({
          next: (lessons) => {
            this.courseLessons.set(lessons);
            this.loadingLessons.set(false);
          },
          error: () => {
            this.courseLessons.set([]);
            this.loadingLessons.set(false);
          },
        });
    });
  }

  protected longDate(date: string): string {
    return new Date(date).toLocaleDateString('en-US', {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    });
  }

  protected openPicker(): void {
    this.showPicker.set(true);
  }

  protected toggleConducted(): void {
    const next = !this.local().is_conducted;
    this.local.update((l) => ({ ...l, is_conducted: next }));
    this.lessonUpdate.emit({ id: this.lesson().id, data: { is_conducted: next } });
    if (!next) this.showPicker.set(false);
  }

  protected grantAccess(): void {
    const position = this.selectedPosition();
    if (position === null) return;
    this.lessonUpdate.emit({ id: this.lesson().id, data: { is_unlocked: true } });
    this.unlockCeiling.emit(position);
    this.local.update((l) => ({ ...l, is_unlocked: true }));
    this.showPicker.set(false);
  }

  protected revokeAccess(): void {
    this.local.update((l) => ({ ...l, is_unlocked: false }));
    this.lessonUpdate.emit({ id: this.lesson().id, data: { is_unlocked: false } });
  }

  protected step1Class(): string {
    return cn(
      'px-4 py-3 border-t',
      this.local().is_conducted ? 'bg-amber-50 dark:bg-amber-900/10' : 'bg-muted/20',
    );
  }

  protected step2Class(): string {
    return cn(
      'px-4 py-3 border-t',
      this.local().is_unlocked && 'bg-brand-100/40 dark:bg-brand-900/10',
    );
  }

  protected step2TitleClass(): string {
    return cn(
      'text-sm font-medium',
      !this.canUnlock() && !this.local().is_unlocked && 'text-muted-foreground',
    );
  }

  protected conductedButtonClass(): string {
    return cn(
      'shrink-0 gap-1.5',
      this.local().is_conducted
        ? 'bg-amber-500 hover:bg-amber-600 border-amber-500 text-white'
        : '',
    );
  }

  protected grantButtonClass(): string {
    return cn(
      'gap-1.5',
      this.canUnlock() ? 'bg-brand-800 hover:bg-brand-900 text-white' : 'opacity-40 cursor-not-allowed',
    );
  }

  protected pickerRowClass(position: number): string {
    return cn(
      'w-full flex items-center gap-2 px-3 py-2 text-sm text-left hover:bg-muted/50 transition-colors',
      this.selectedPosition() === position && 'bg-brand-100/40 dark:bg-brand-900/20',
    );
  }

  protected pickerBadgeClass(position: number): string {
    return cn(
      'w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-bold shrink-0',
      this.selectedPosition() === position
        ? 'bg-brand-800 text-white'
        : 'bg-muted text-muted-foreground',
    );
  }
}

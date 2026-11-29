import { Component, DestroyRef, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { BookOpen, CalendarDays, Check, ChevronLeft, ChevronRight, ClipboardList } from 'lucide';
import { Button, Icon, Input, ToastService } from '@ui';
import { TeacherService } from '@core/teacher';
import { CourseService, type CourseSummary } from '@core/courses';
import { apiErrorMessage } from '@core/api/api-error';
import { cn } from '@lib/utils';

/**
 * Port of frontend/src/pages/teacher/CreateGroupPage.tsx — `/teacher/groups/new`.
 *
 * Three steps: details, schedule, lesson preview. The preview is honest about what it is —
 * the backend generates the real lessons from `schedule_days` + `sat_exam_date`, so the
 * names shown (and edited) on step 3 are never sent. React behaved the same way.
 */

const DAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];

const DAY_LABEL: Record<string, string> = {
  monday: 'Mon',
  tuesday: 'Tue',
  wednesday: 'Wed',
  thursday: 'Thu',
  friday: 'Fri',
  saturday: 'Sat',
  sunday: 'Sun',
};

interface PreviewLesson {
  name: string;
  date: string;
}

/** Walk day by day from today to the exam date, capped at 60 lessons. */
function generatePreviewLessons(days: string[], examDate: string): PreviewLesson[] {
  if (!days.length || !examDate) return [];
  const dayNums: Record<string, number> = {
    monday: 0,
    tuesday: 1,
    wednesday: 2,
    thursday: 3,
    friday: 4,
    saturday: 5,
    sunday: 6,
  };
  const nums = new Set(days.map((d) => dayNums[d]));
  const end = new Date(examDate);
  const cur = new Date();
  cur.setHours(0, 0, 0, 0);
  const result: PreviewLesson[] = [];
  let idx = 1;
  while (cur <= end && result.length < 60) {
    // getDay() is Sunday-first; the schedule is Monday-first.
    if (nums.has(cur.getDay() === 0 ? 6 : cur.getDay() - 1)) {
      result.push({ name: `Lesson ${idx++}`, date: cur.toISOString().split('T')[0] });
    }
    cur.setDate(cur.getDate() + 1);
  }
  return result;
}

const STEPS = [
  { label: 'Basic Info', icon: BookOpen },
  { label: 'Schedule', icon: CalendarDays },
  { label: 'Lessons', icon: ClipboardList },
];

@Component({
  selector: 'app-create-group-page',
  imports: [Button, Icon, Input],
  host: { class: 'mx-auto block max-w-2xl space-y-8' },
  template: `
    <div>
      <h1 class="text-2xl font-bold">Create New Group</h1>
      <p class="mt-1 text-muted-foreground">Set up your teaching group in 3 simple steps.</p>
    </div>

    <!-- Step indicator -->
    <div class="flex items-center gap-0">
      @for (s of steps; track s.label; let i = $index) {
        <div class="flex flex-1 items-center">
          <div [class]="stepChipClass(i)">
            @if (i < step()) {
              <svg [appIcon]="Check" class="h-4 w-4"></svg>
            } @else {
              <svg [appIcon]="s.icon" class="h-4 w-4"></svg>
            }
            <span class="hidden sm:inline">{{ s.label }}</span>
          </div>
          @if (i < steps.length - 1) {
            <div [class]="connectorClass(i)"></div>
          }
        </div>
      }
    </div>

    <!-- Step content -->
    <div class="space-y-5 rounded-2xl border bg-card p-6">
      @switch (step()) {
        @case (0) {
          <h2 class="text-lg font-semibold">Group Details</h2>
          <div class="space-y-4">
            <div>
              <label class="mb-1.5 block text-sm font-medium">Group Name *</label>
              <input
                appInput
                placeholder="e.g. SAT Math Intensive – Summer 2026"
                [value]="name()"
                (input)="name.set($any($event.target).value)"
              />
            </div>
            <div>
              <label class="mb-1.5 block text-sm font-medium">
                Description <span class="font-normal text-muted-foreground">(optional)</span>
              </label>
              <textarea
                class="w-full resize-none rounded-lg border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-600"
                rows="3"
                placeholder="What will students learn in this group?"
                [value]="description()"
                (input)="description.set($any($event.target).value)"
              ></textarea>
            </div>
            <div>
              <label class="mb-1.5 block text-sm font-medium">
                Course <span class="font-normal text-muted-foreground">(optional)</span>
              </label>
              <select
                class="w-full rounded-lg border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-600"
                [value]="courseId() ?? ''"
                (change)="onCourseChange($any($event.target).value)"
              >
                <option value="">No course linked</option>
                @for (c of courses(); track c.id) {
                  <option [value]="c.id">{{ c.title }}</option>
                }
              </select>
              <p class="mt-1 text-xs text-muted-foreground">
                Students will get access to this course as you unlock lessons.
              </p>
            </div>
          </div>
        }

        @case (1) {
          <h2 class="text-lg font-semibold">Schedule</h2>
          <div class="space-y-5">
            <div>
              <label class="mb-3 block text-sm font-medium">Class Days</label>
              <div class="flex flex-wrap gap-2">
                @for (day of days; track day) {
                  <button type="button" (click)="toggleDay(day)" [class]="dayChipClass(day)">
                    {{ dayLabel(day) }}
                  </button>
                }
              </div>
            </div>
            <div>
              <label class="mb-1.5 block text-sm font-medium">
                SAT Exam Date <span class="font-normal text-muted-foreground">(optional)</span>
              </label>
              <input
                appInput
                type="date"
                [value]="examDate()"
                [min]="minDate"
                (input)="examDate.set($any($event.target).value)"
              />
              <p class="mt-1 text-xs text-muted-foreground">
                If set, lessons will be auto-generated from today until the exam date.
              </p>
            </div>
          </div>
        }

        @case (2) {
          <div class="flex items-center justify-between">
            <h2 class="text-lg font-semibold">Lesson Plan</h2>
            <span class="text-sm text-muted-foreground">
              {{ previewLessons().length }} lessons
            </span>
          </div>
          @if (previewLessons().length === 0) {
            <div class="py-8 text-center text-sm text-muted-foreground">
              <svg [appIcon]="CalendarDays" class="mx-auto mb-2 h-8 w-8 opacity-50"></svg>
              <p>No schedule was set. You can add lessons manually after creating the group.</p>
            </div>
          } @else {
            <div class="max-h-72 space-y-2 overflow-y-auto pr-1">
              @for (l of previewLessons(); track $index; let i = $index) {
                <div class="flex items-center gap-3 rounded-lg p-2 hover:bg-muted">
                  <span
                    class="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-brand-100 text-xs font-bold text-brand-800"
                  >
                    {{ i + 1 }}
                  </span>
                  <input
                    class="flex-1 bg-transparent text-sm font-medium focus:outline-none"
                    [value]="l.name"
                    (input)="updateLessonName(i, $any($event.target).value)"
                  />
                  <span class="shrink-0 text-xs text-muted-foreground">
                    {{ formatDate(l.date) }}
                  </span>
                </div>
              }
            </div>
          }
          <p class="text-xs text-muted-foreground">
            Tip: Click on lesson names to rename them before creating.
          </p>
        }
      }
    </div>

    <!-- Navigation -->
    <div class="flex items-center justify-between">
      <button appButton variant="outline" class="gap-2" [disabled]="step() === 0" (click)="back()">
        <svg [appIcon]="ChevronLeft" class="h-4 w-4"></svg>
        Back
      </button>

      @if (step() < 2) {
        <button
          appButton
          class="gap-2 bg-brand-800 text-white hover:bg-brand-900"
          (click)="next()"
        >
          Next
          <svg [appIcon]="ChevronRight" class="h-4 w-4"></svg>
        </button>
      } @else {
        <button
          appButton
          class="gap-2 bg-brand-800 text-white hover:bg-brand-900"
          [disabled]="isSaving()"
          (click)="submit()"
        >
          @if (isSaving()) {
            Creating…
          } @else {
            <svg [appIcon]="Check" class="h-4 w-4"></svg>
            Create Group
          }
        </button>
      }
    </div>
  `,
})
export class CreateGroupPage {
  private readonly teacher = inject(TeacherService);
  private readonly coursesApi = inject(CourseService);
  private readonly router = inject(Router);
  private readonly toasts = inject(ToastService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly CalendarDays = CalendarDays;
  protected readonly Check = Check;
  protected readonly ChevronLeft = ChevronLeft;
  protected readonly ChevronRight = ChevronRight;
  protected readonly steps = STEPS;
  protected readonly days = DAYS;
  protected readonly minDate = new Date().toISOString().split('T')[0];

  protected readonly step = signal(0);
  protected readonly name = signal('');
  protected readonly description = signal('');
  protected readonly courseId = signal<number | null>(null);
  protected readonly examDate = signal('');
  protected readonly selectedDays = signal<string[]>([]);
  protected readonly previewLessons = signal<PreviewLesson[]>([]);
  protected readonly courses = signal<CourseSummary[]>([]);
  protected readonly isSaving = signal(false);

  constructor() {
    this.coursesApi
      .listMyCourses()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (courses) => this.courses.set(courses),
        error: () => this.courses.set([]),
      });
  }

  protected dayLabel(day: string): string {
    return DAY_LABEL[day] ?? day;
  }

  protected formatDate(date: string): string {
    return new Date(date).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  }

  protected onCourseChange(value: string): void {
    this.courseId.set(value ? Number(value) : null);
  }

  protected toggleDay(day: string): void {
    this.selectedDays.update((prev) =>
      prev.includes(day) ? prev.filter((d) => d !== day) : [...prev, day],
    );
  }

  protected updateLessonName(index: number, value: string): void {
    this.previewLessons.update((prev) =>
      prev.map((l, i) => (i === index ? { ...l, name: value } : l)),
    );
  }

  protected back(): void {
    this.step.update((s) => s - 1);
  }

  protected next(): void {
    if (this.step() === 0 && !this.name().trim()) {
      this.toasts.toast({ variant: 'destructive', title: 'Group name is required' });
      return;
    }
    if (this.step() === 1) {
      this.previewLessons.set(generatePreviewLessons(this.selectedDays(), this.examDate()));
    }
    this.step.update((s) => s + 1);
  }

  protected submit(): void {
    if (this.isSaving()) return;
    this.isSaving.set(true);
    const days = this.selectedDays();
    this.teacher
      .createGroup({
        name: this.name().trim(),
        description: this.description().trim() || undefined,
        course_id: this.courseId(),
        sat_exam_date: this.examDate() || undefined,
        schedule_days: days.length > 0 ? days : undefined,
      })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (group) => {
          this.isSaving.set(false);
          this.toasts.toast({
            title: 'Group created!',
            description: `"${group.name}" is ready. Add students from the group page.`,
          });
          void this.router.navigate(['/teacher/groups', group.id]);
        },
        error: (err: unknown) => {
          this.isSaving.set(false);
          this.toasts.toast({
            variant: 'destructive',
            title: 'Error',
            description: apiErrorMessage(err, 'Could not create group'),
          });
        },
      });
  }

  protected stepChipClass(index: number): string {
    const step = this.step();
    return cn(
      'flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-medium transition-colors',
      index === step ? 'bg-brand-800 text-white' : index < step ? 'text-brand-600' : 'text-muted-foreground',
    );
  }

  protected connectorClass(index: number): string {
    return cn('flex-1 h-px mx-2', index < this.step() ? 'bg-brand-800' : 'bg-border');
  }

  protected dayChipClass(day: string): string {
    return cn(
      'px-4 py-2 rounded-full text-sm font-medium border transition-all',
      this.selectedDays().includes(day)
        ? 'bg-brand-800 text-white border-brand-800'
        : 'border-border text-muted-foreground hover:border-brand-400 hover:text-brand-600',
    );
  }
}

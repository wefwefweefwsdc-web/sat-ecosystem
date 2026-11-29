import { Component, DestroyRef, inject, input, linkedSignal, output, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Archive } from 'lucide';
import { Button, Icon, Input } from '@ui';
import type { TeacherGroup, UpdateGroupPayload } from '@core/teacher';
import { CourseService, type CourseSummary } from '@core/courses';

/**
 * Port of the `GroupSettingsPanel` sub-component of GroupDetailPage.tsx — the inline editor
 * behind "Edit Group". Attaching a course here is what gives the lesson panel its step 2.
 */
@Component({
  selector: 'app-group-settings-panel',
  imports: [Button, Icon, Input],
  template: `
    <div class="space-y-4 rounded-xl border bg-card p-5">
      <h3 class="text-sm font-semibold">Group Settings</h3>

      <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div>
          <label class="mb-1.5 block text-xs font-medium text-muted-foreground">Group Name</label>
          <input appInput [value]="name()" (input)="name.set($any($event.target).value)" />
        </div>
        <div>
          <label class="mb-1.5 block text-xs font-medium text-muted-foreground">
            SAT Exam Date
          </label>
          <input
            appInput
            type="date"
            [min]="minDate"
            [value]="examDate()"
            (input)="examDate.set($any($event.target).value)"
          />
        </div>
      </div>

      <div>
        <label class="mb-1.5 block text-xs font-medium text-muted-foreground">Description</label>
        <textarea
          class="w-full resize-none rounded-lg border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-600"
          rows="2"
          [value]="description()"
          (input)="description.set($any($event.target).value)"
        ></textarea>
      </div>

      <div>
        <label class="mb-1.5 block text-xs font-medium text-muted-foreground">
          Course
          <span class="font-normal text-brand-600">
            (students get content access as you unlock lessons)
          </span>
        </label>
        <select
          class="w-full rounded-lg border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-600"
          [value]="courseId() ?? ''"
          (change)="courseId.set($any($event.target).value ? +$any($event.target).value : null)"
        >
          <option value="">No course linked</option>
          @for (c of courses(); track c.id) {
            <option [value]="c.id">{{ c.title }}</option>
          }
        </select>
      </div>

      <div class="flex flex-wrap items-center gap-3">
        @if (group().archived_at === null) {
          <button
            appButton
            variant="ghost"
            type="button"
            class="gap-1.5 text-destructive hover:bg-destructive/10 hover:text-destructive"
            (click)="archived.emit()"
          >
            <svg [appIcon]="Archive" class="h-4 w-4"></svg>
            Archive group
          </button>
        }
        <button
          appButton
          class="ml-auto bg-brand-800 text-white hover:bg-brand-900"
          [disabled]="isSaving()"
          (click)="save()"
        >
          {{ isSaving() ? 'Saving…' : 'Save Changes' }}
        </button>
      </div>
    </div>
  `,
})
export class GroupSettingsPanel {
  private readonly coursesApi = inject(CourseService);
  private readonly destroyRef = inject(DestroyRef);

  readonly group = input.required<TeacherGroup>();
  readonly isSaving = input(false);
  readonly saved = output<UpdateGroupPayload>();
  /**
   * Intent only. The confirmation and the request live in the page, because this panel is
   * unmounted the moment the page acts on it.
   */
  readonly archived = output<void>();

  protected readonly Archive = Archive;

  /**
   * Create already refuses a past date (create-group-page.ts); edit did not, which is one of the
   * ways a group ends up counting down from a exam that has already happened.
   */
  protected readonly minDate = new Date().toISOString().split('T')[0];

  /** Seeded from the group; a refetch of the same group must not wipe what is being typed. */
  protected readonly name = linkedSignal<number, string>({
    source: () => this.group().id,
    computation: () => this.group().name,
  });
  protected readonly description = linkedSignal<number, string>({
    source: () => this.group().id,
    computation: () => this.group().description ?? '',
  });
  protected readonly courseId = linkedSignal<number, number | null>({
    source: () => this.group().id,
    computation: () => this.group().course_id,
  });
  protected readonly examDate = linkedSignal<number, string>({
    source: () => this.group().id,
    computation: () => this.group().sat_exam_date ?? '',
  });

  protected readonly courses = signal<CourseSummary[]>([]);

  constructor() {
    this.coursesApi
      .listMyCourses()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (courses) => this.courses.set(courses),
        error: () => this.courses.set([]),
      });
  }

  protected save(): void {
    this.saved.emit({
      name: this.name().trim() || undefined,
      description: this.description().trim() || undefined,
      course_id: this.courseId(),
      sat_exam_date: this.examDate() || null,
    });
  }
}

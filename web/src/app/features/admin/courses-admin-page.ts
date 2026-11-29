import { Component, DestroyRef, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Router } from '@angular/router';
import {
  BookMarked,
  ChevronRight,
  Clock,
  Eye,
  EyeOff,
  GraduationCap,
  Plus,
  Shuffle,
  Trash2,
} from 'lucide';
import { Badge, Button, Icon, Input, ToastService } from '@ui';
import { ApiClient } from '@core/api/api-client';
import { CourseService, type CourseSummary } from '@core/courses';

/**
 * Port of frontend/src/pages/admin/CoursesAdminPage.tsx — `/admin/courses`.
 *
 * The colour picker appears twice: once on the create form, once per row. The per-row one
 * exists because a course's colour used to be frozen at creation, which left courses made
 * before the navy rebrand stranded on the old violet.
 */

/**
 * Course covers sit inside navy chrome, so these are deep tones that read as
 * one family with the brand rather than the bright indigo/violet ramp that
 * predated the navy rebrand. Still six distinct hues — the picker exists so
 * courses can be told apart at a glance.
 */
const PRESET_COLORS = ['#00356B', '#0B4A8F', '#1565C0', '#0F766E', '#B45309', '#9F1239'];

const DEFAULT_COVER_COLOR = PRESET_COLORS[0];

interface ShuffleResult {
  shuffled: number;
  skipped: number;
}

@Component({
  selector: 'app-admin-courses-page',
  imports: [Badge, Button, Icon, Input],
  host: { class: 'block' },
  template: `
    <div class="mx-auto max-w-4xl space-y-6 p-6">
      <div class="flex items-center justify-between">
        <h1 class="flex items-center gap-2 text-2xl font-bold">
          <svg [appIcon]="GraduationCap" class="h-6 w-6 text-primary"></svg>
          Courses
        </h1>
        <div class="flex items-center gap-2">
          <button
            appButton
            variant="outline"
            size="sm"
            (click)="shufflePool()"
            [disabled]="shuffling()"
            title="Randomize option order for all existing pool questions"
          >
            <svg [appIcon]="Shuffle" class="mr-2 h-4 w-4"></svg>
            {{ shuffling() ? 'Shuffling…' : 'Shuffle Pool Options' }}
          </button>
          <button appButton (click)="creating.set(true)" [disabled]="creating()">
            <svg [appIcon]="Plus" class="mr-2 h-4 w-4"></svg>
            New Course
          </button>
        </div>
      </div>

      @if (creating()) {
        <div class="space-y-4 rounded-xl border bg-card p-5">
          <h2 class="font-semibold">New Course</h2>
          <input
            appInput
            placeholder="Course title (e.g. SAT Math)"
            [value]="newTitle()"
            (input)="newTitle.set($any($event.target).value)"
          />
          <input
            appInput
            placeholder="Description (optional)"
            [value]="newDesc()"
            (input)="newDesc.set($any($event.target).value)"
          />
          <div>
            <p class="mb-2 text-sm text-muted-foreground">Cover color</p>
            <div class="flex gap-2">
              @for (c of presetColors; track c) {
                <button
                  type="button"
                  [class]="newSwatchClass(c)"
                  [style.background]="c"
                  (click)="newColor.set(c)"
                ></button>
              }
            </div>
          </div>
          <div class="flex items-center gap-3">
            <label class="flex cursor-pointer select-none items-center gap-2">
              <input
                type="checkbox"
                class="h-4 w-4 rounded accent-amber-500"
                [checked]="newIsBook()"
                (change)="newIsBook.set($any($event.target).checked)"
              />
              <span class="flex items-center gap-1.5 text-sm font-medium">
                <svg [appIcon]="BookMarked" class="h-4 w-4 text-amber-500"></svg>
                Book Course
              </span>
            </label>
          </div>
          <div class="flex gap-2">
            <button appButton (click)="create()" [disabled]="!newTitle().trim() || saving()">
              {{ saving() ? 'Creating...' : 'Create' }}
            </button>
            <button appButton variant="outline" (click)="creating.set(false)">Cancel</button>
          </div>
        </div>
      }

      @if (loading()) {
        <div class="animate-pulse space-y-3">
          @for (i of skeletons; track i) {
            <div class="h-20 rounded-xl bg-muted"></div>
          }
        </div>
      } @else if (courses().length === 0) {
        <div class="py-12 text-center text-muted-foreground">No courses yet. Create one above.</div>
      } @else {
        <div class="space-y-3">
          @for (course of courses(); track course.id) {
            <div class="flex items-center gap-4 rounded-xl border bg-card p-4">
              <div class="relative flex-shrink-0">
                <button
                  type="button"
                  title="Change cover colour"
                  class="h-12 w-12 rounded-lg ring-ring ring-offset-2 ring-offset-background transition-shadow hover:ring-2"
                  [style.background]="course.cover_color"
                  (click)="toggleColorEdit(course.id)"
                ></button>
                @if (colorEditId() === course.id) {
                  <div
                    class="absolute left-0 top-full z-20 mt-2 flex gap-2 rounded-xl border bg-popover p-2 shadow-md"
                  >
                    @for (c of presetColors; track c) {
                      <button
                        type="button"
                        [disabled]="updatingColor()"
                        [class]="rowSwatchClass(course, c)"
                        [style.background]="c"
                        (click)="updateColor(course, c)"
                      ></button>
                    }
                  </div>
                }
              </div>

              <div class="min-w-0 flex-1">
                <div class="flex items-center gap-2">
                  <h3 class="truncate font-semibold">{{ course.title }}</h3>
                  <span appBadge [variant]="course.is_published ? 'default' : 'secondary'">
                    {{ course.is_published ? 'Published' : 'Draft' }}
                  </span>
                  @if (course.is_mock_course) {
                    <span appBadge variant="outline" class="border-indigo-400 text-xs text-indigo-600">
                      Mock Course
                    </span>
                  }
                  @if (course.is_book_course) {
                    <span
                      appBadge
                      variant="outline"
                      class="flex items-center gap-1 border-amber-400 text-xs text-amber-600"
                    >
                      <svg [appIcon]="BookMarked" class="h-3 w-3"></svg>
                      Book
                    </span>
                  }
                  @if (course.coming_soon) {
                    <span
                      appBadge
                      variant="outline"
                      class="flex items-center gap-1 border-brand-400 text-xs text-brand-700"
                    >
                      <svg [appIcon]="Clock" class="h-3 w-3"></svg>
                      Coming soon
                    </span>
                  }
                </div>
                <p class="text-sm text-muted-foreground">{{ subtitle(course) }}</p>
              </div>

              <div class="flex items-center gap-2">
                <button appButton variant="ghost" size="sm" (click)="togglePublish(course)">
                  <svg [appIcon]="course.is_published ? EyeOff : Eye" class="h-4 w-4"></svg>
                </button>
                <button
                  appButton
                  variant="ghost"
                  size="sm"
                  [class]="course.coming_soon ? 'text-brand-700' : 'text-muted-foreground'"
                  [title]="course.coming_soon ? 'Open it to students' : 'Mark as coming soon'"
                  (click)="toggleComingSoon(course)"
                >
                  <svg [appIcon]="Clock" class="h-4 w-4"></svg>
                </button>
                <button appButton variant="outline" size="sm" (click)="edit(course)">
                  Edit
                  <svg [appIcon]="ChevronRight" class="ml-1 h-4 w-4"></svg>
                </button>
                <button
                  appButton
                  variant="ghost"
                  size="sm"
                  class="text-destructive hover:bg-destructive/10 hover:text-destructive"
                  (click)="remove(course)"
                >
                  <svg [appIcon]="Trash2" class="h-4 w-4"></svg>
                </button>
              </div>
            </div>
          }
        </div>
      }
    </div>
  `,
})
export class AdminCoursesPage {
  private readonly courseApi = inject(CourseService);
  private readonly api = inject(ApiClient);
  private readonly router = inject(Router);
  private readonly toasts = inject(ToastService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly BookMarked = BookMarked;
  protected readonly Clock = Clock;
  protected readonly ChevronRight = ChevronRight;
  protected readonly Eye = Eye;
  protected readonly EyeOff = EyeOff;
  protected readonly GraduationCap = GraduationCap;
  protected readonly Plus = Plus;
  protected readonly Shuffle = Shuffle;
  protected readonly Trash2 = Trash2;

  protected readonly presetColors = PRESET_COLORS;
  protected readonly skeletons = [1, 2];

  protected readonly courses = signal<CourseSummary[]>([]);
  protected readonly loading = signal(true);

  protected readonly creating = signal(false);
  protected readonly saving = signal(false);
  protected readonly newTitle = signal('');
  protected readonly newDesc = signal('');
  protected readonly newColor = signal(DEFAULT_COVER_COLOR);
  protected readonly newIsBook = signal(false);

  protected readonly colorEditId = signal<number | null>(null);
  protected readonly updatingColor = signal(false);
  protected readonly shuffling = signal(false);

  constructor() {
    this.load();
  }

  private load(): void {
    this.courseApi
      .listMyCourses()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (courses) => {
          this.courses.set(courses);
          this.loading.set(false);
        },
        error: () => this.loading.set(false),
      });
  }

  protected subtitle(course: CourseSummary): string {
    if (course.is_mock_course) return 'Mock exams course — student access managed inside';
    if (course.is_book_course) return `${course.topic_count} chapters · Book structure`;
    return `${course.topic_count} topics`;
  }

  protected newSwatchClass(color: string): string {
    const selected = this.newColor() === color;
    return `w-8 h-8 rounded-full border-2 transition-transform ${
      selected ? 'border-foreground scale-110' : 'border-transparent'
    }`;
  }

  protected rowSwatchClass(course: CourseSummary, color: string): string {
    const selected = course.cover_color.toLowerCase() === color.toLowerCase();
    return `w-7 h-7 rounded-full border-2 transition-transform disabled:opacity-50 ${
      selected ? 'border-foreground scale-110' : 'border-transparent hover:scale-110'
    }`;
  }

  protected toggleColorEdit(id: number): void {
    this.colorEditId.set(this.colorEditId() === id ? null : id);
  }

  protected create(): void {
    if (this.saving()) return;
    const isBook = this.newIsBook();
    this.saving.set(true);
    this.courseApi
      .createCourse({
        title: this.newTitle(),
        description: this.newDesc() || undefined,
        cover_color: this.newColor(),
        is_book_course: isBook,
      })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (course) => {
          this.saving.set(false);
          this.creating.set(false);
          this.newTitle.set('');
          this.newDesc.set('');
          this.newIsBook.set(false);
          this.toasts.toast({ title: 'Course created!' });
          this.load();
          if (isBook && course.id) {
            void this.router.navigate(['/admin/books', course.id]);
          }
        },
        error: () => {
          this.saving.set(false);
          this.toasts.toast({ title: 'Failed to create course', variant: 'destructive' });
        },
      });
  }

  protected togglePublish(course: CourseSummary): void {
    this.courseApi
      .updateCourse(course.id, { is_published: !course.is_published })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({ next: () => this.load() });
  }

  /**
   * Separate from publishing on purpose: an unpublished course is invisible, a coming-soon one
   * is on the shelf behind a blur. Books are listed in this same page, so one toggle covers both.
   */
  protected toggleComingSoon(course: CourseSummary): void {
    this.courseApi
      .updateCourse(course.id, { coming_soon: !course.coming_soon })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({ next: () => this.load() });
  }

  protected updateColor(course: CourseSummary, color: string): void {
    if (this.updatingColor()) return;
    this.updatingColor.set(true);
    this.courseApi
      .updateCourse(course.id, { cover_color: color })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.updatingColor.set(false);
          this.colorEditId.set(null);
          this.load();
        },
        error: () => {
          this.updatingColor.set(false);
          this.toasts.toast({ title: 'Failed to update colour', variant: 'destructive' });
        },
      });
  }

  protected edit(course: CourseSummary): void {
    const segment = course.is_book_course ? 'books' : 'courses';
    void this.router.navigate(['/admin', segment, course.id]);
  }

  protected remove(course: CourseSummary): void {
    if (!confirm(`Delete "${course.title}"? This will remove all topics and lessons.`)) return;
    this.courseApi
      .deleteCourse(course.id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.toasts.toast({ title: 'Course deleted' });
          this.load();
        },
        error: () => this.toasts.toast({ title: 'Failed to delete course', variant: 'destructive' }),
      });
  }

  /**
   * Rewrites the stored option order of every pooled MULTIPLE_CHOICE question, so it is only
   * ever fired by an admin pressing the button — never from a test or the parity harness.
   */
  protected shufflePool(): void {
    if (this.shuffling()) return;
    this.shuffling.set(true);
    this.api
      .post<ShuffleResult>('/courses/admin/shuffle-pool-options')
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (res) => {
          this.shuffling.set(false);
          this.toasts.toast({
            title: `Done! Shuffled ${res.shuffled} questions. Skipped ${res.skipped}.`,
          });
        },
        error: () => {
          this.shuffling.set(false);
          this.toasts.toast({ title: 'Failed to shuffle', variant: 'destructive' });
        },
      });
  }
}

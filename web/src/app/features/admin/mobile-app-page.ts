import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { BookMarked, Smartphone } from 'lucide';
import { Badge, Icon, Switch, ToastService } from '@ui';
import { CourseService, type CourseSummary } from '@core/courses';

/**
 * `/admin/mobile-app`: which courses the phone app lists. One switch per course, saved the
 * moment it flips (PATCH /courses/:id show_in_app). The website lists every course whatever the
 * switch says; the API tells the two apart by the app's `X-Client` header and, for builds older
 * than that header, by the absence of a browser user agent (api/src/lib/request.ts).
 */
@Component({
  selector: 'app-admin-mobile-app-page',
  imports: [Badge, Icon, Switch],
  host: { class: 'block' },
  template: `
    <div class="mx-auto max-w-3xl space-y-6 p-6">
      <div class="space-y-1">
        <h1 class="flex items-center gap-2 text-2xl font-bold">
          <svg [appIcon]="Smartphone" class="h-6 w-6 text-primary"></svg>
          Mobile app
        </h1>
        <p class="text-sm text-muted-foreground">
          Choose which courses pupils see in the phone app. A course switched off disappears from the
          app's course list straight away; the website still shows it.
        </p>
      </div>

      @if (loading()) {
        <div class="animate-pulse space-y-2">
          @for (i of skeletons; track i) {
            <div class="h-16 rounded-xl bg-muted"></div>
          }
        </div>
      } @else if (courses().length === 0) {
        <div class="py-12 text-center text-muted-foreground">No courses yet.</div>
      } @else {
        <div class="flex items-center justify-between text-sm">
          <span class="font-medium">{{ onCount() }} of {{ courses().length }} courses in the app</span>
        </div>

        <div class="divide-y overflow-hidden rounded-xl border bg-card">
          @for (course of courses(); track course.id) {
            <div class="flex items-center gap-4 px-4 py-3">
              <span
                class="h-9 w-9 shrink-0 rounded-lg"
                [style.background]="course.cover_color"
                aria-hidden="true"
              ></span>
              <div class="min-w-0 flex-1">
                <p
                  [class]="'truncate font-semibold ' + (course.show_in_app !== false ? '' : 'text-muted-foreground')"
                >
                  {{ course.title }}
                </p>
                <div class="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                  <span>{{ course.topic_count }} topics</span>
                  @if (!course.is_published) {
                    <span appBadge variant="secondary" class="text-[10px]">Draft: hidden everywhere</span>
                  }
                  @if (course.is_mock_course) {
                    <span appBadge variant="outline" class="border-indigo-400 text-[10px] text-indigo-600">
                      Mock
                    </span>
                  }
                  @if (course.is_book_course) {
                    <span
                      appBadge
                      variant="outline"
                      class="flex items-center gap-1 border-amber-400 text-[10px] text-amber-600"
                    >
                      <svg [appIcon]="BookMarked" class="h-3 w-3"></svg>
                      Book
                    </span>
                  }
                </div>
              </div>
              <span
                [class]="
                  'hidden w-20 text-right text-xs font-medium sm:inline ' +
                  (course.show_in_app !== false ? 'text-emerald-600 dark:text-emerald-400' : 'text-muted-foreground')
                "
              >
                {{ course.show_in_app !== false ? 'In the app' : 'Hidden' }}
              </span>
              <app-switch
                [checked]="course.show_in_app !== false"
                [disabled]="saving().has(course.id)"
                (checkedChange)="setShown(course, $event)"
                [attr.aria-label]="'Show ' + course.title + ' in the app'"
              />
            </div>
          }
        </div>
      }
    </div>
  `,
})
export class AdminMobileAppPage {
  private readonly courseApi = inject(CourseService);
  private readonly toasts = inject(ToastService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly BookMarked = BookMarked;
  protected readonly Smartphone = Smartphone;
  protected readonly skeletons = [1, 2, 3];

  protected readonly courses = signal<CourseSummary[]>([]);
  protected readonly loading = signal(true);
  protected readonly saving = signal<ReadonlySet<number>>(new Set());
  protected readonly onCount = computed(() => this.courses().filter((c) => c.show_in_app !== false).length);

  constructor() {
    this.courseApi
      .listMyCourses()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (courses) => {
          this.courses.set(courses);
          this.loading.set(false);
        },
        error: () => {
          this.loading.set(false);
          this.toasts.toast({ title: 'Courses did not load', variant: 'destructive' });
        },
      });
  }

  /** Flips at once and puts it back if the save fails, so the switch never lies for long. */
  protected setShown(course: CourseSummary, shown: boolean): void {
    this.patchLocal(course.id, shown);
    this.saving.update((s) => new Set(s).add(course.id));
    this.courseApi
      .updateCourse(course.id, { show_in_app: shown })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.doneSaving(course.id);
          this.toasts.toast({
            title: shown ? 'Now in the app' : 'Hidden from the app',
            description: course.title,
          });
        },
        error: () => {
          this.doneSaving(course.id);
          this.patchLocal(course.id, !shown);
          this.toasts.toast({ title: 'Not saved. Try again.', variant: 'destructive' });
        },
      });
  }

  private patchLocal(id: number, shown: boolean): void {
    this.courses.update((list) => list.map((c) => (c.id === id ? { ...c, show_in_app: shown } : c)));
  }

  private doneSaving(id: number): void {
    this.saving.update((s) => {
      const next = new Set(s);
      next.delete(id);
      return next;
    });
  }
}

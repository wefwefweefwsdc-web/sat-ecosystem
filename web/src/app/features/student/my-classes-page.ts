import { Component, DestroyRef, computed, inject, input, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  BookOpen,
  CalendarDays,
  ChevronDown,
  ChevronUp,
  GraduationCap,
  Lock,
  Unlock,
  Users,
} from 'lucide';
import { Icon, ToastService } from '@ui';
import { TeacherService, type GroupLesson, type MyGroup } from '@core/teacher';
import { CounselorService, type MyClass } from '@core/counselor';
import { apiErrorMessage } from '@core/api/api-error';
import { cn } from '@lib/utils';

/**
 * Port of frontend/src/pages/student/MyClassesPage.tsx — the counselor-class join card above
 * the student's teacher groups. React's WeekStrip is folded into the card's view model.
 */

const DAY_SHORT: Record<string, string> = {
  monday: 'Mon',
  tuesday: 'Tue',
  wednesday: 'Wed',
  thursday: 'Thu',
  friday: 'Fri',
  saturday: 'Sat',
  sunday: 'Sun',
};

const DAY_NUM: Record<string, number> = {
  monday: 1,
  tuesday: 2,
  wednesday: 3,
  thursday: 4,
  friday: 5,
  saturday: 6,
  sunday: 0,
};

const MONTH_DAY: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' };

function shortDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-US', MONTH_DAY);
}

interface DayCell {
  letter: string;
  date: number;
  scheduled: boolean;
  cellClass: string;
  dotClass: string;
}

interface LessonRow {
  lesson: GroupLesson;
  rowClass: string;
  numberClass: string;
  nameClass: string;
  dateLabel: string | null;
}

// ── Counselor class section ────────────────────────────────────────────────

@Component({
  selector: 'app-counselor-class-section',
  imports: [Icon],
  template: `
    <div
      class="space-y-4 rounded-2xl border-2 border-brand-100 bg-brand-100/40 p-5 dark:border-brand-900/40 dark:bg-brand-900/10"
    >
      <div class="flex items-center gap-2">
        <div class="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-brand-800">
          <svg [appIcon]="GraduationCap" class="h-5 w-5 text-white"></svg>
        </div>
        <div>
          <h2 class="text-base font-bold text-foreground">Counselor sinfi</h2>
          <p class="text-xs text-muted-foreground">Nazoratchi sinfiga qo'shiling</p>
        </div>
      </div>

      @if (isLoading()) {
        <div class="h-14 animate-pulse rounded-xl bg-muted"></div>
      } @else if (myClass(); as myClass) {
        <div class="space-y-2 rounded-xl border bg-card p-4">
          <div class="flex items-start justify-between gap-3">
            <h3 class="font-bold text-foreground">{{ myClass.class_name }}</h3>
            <span
              class="shrink-0 rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-700"
            >
              Faol
            </span>
          </div>
          @if (myClass.description) {
            <p class="text-sm text-muted-foreground">{{ myClass.description }}</p>
          }
          <div class="flex items-center gap-2 pt-1 text-sm text-muted-foreground">
            <svg [appIcon]="GraduationCap" class="h-4 w-4 shrink-0 text-brand-600"></svg>
            <span>
              Mas'ul:
              <span class="font-medium text-foreground">
                {{ myClass.counselor_name || myClass.counselor_email }}
              </span>
            </span>
          </div>
        </div>
      } @else {
        <div class="space-y-3">
          <p class="text-sm text-muted-foreground">
            Nazoratchi sizga sinf kodi beradi. Kodni kiriting va qo'shiling:
          </p>
          <div class="flex gap-2">
            <input
              [value]="codeInput()"
              (input)="onCodeInput($event)"
              (keydown.enter)="joinFromKeyboard()"
              placeholder="SINF KODI"
              maxlength="20"
              class="flex-1 rounded-xl border-2 border-brand-100 bg-white px-3 py-2.5 font-mono text-sm uppercase tracking-widest outline-none transition-colors placeholder:text-muted-foreground/50 focus:border-brand-600 dark:border-brand-900/40 dark:bg-background"
            />
            <button
              (click)="join()"
              [disabled]="joining() || !codeInput().trim()"
              class="rounded-xl px-5 py-2.5 text-sm font-bold text-white transition-all disabled:opacity-50"
              style="background: linear-gradient(135deg, hsl(var(--brand-700)) 0%, hsl(var(--brand-900)) 100%)"
            >
              {{ joining() ? '…' : "Qo'shilish" }}
            </button>
          </div>
          @if (codeError()) {
            <p class="text-xs font-medium text-destructive">{{ codeError() }}</p>
          }
        </div>
      }
    </div>
  `,
  host: { class: 'contents' },
})
export class CounselorClassSection {
  private readonly api = inject(CounselorService);
  private readonly toast = inject(ToastService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly GraduationCap = GraduationCap;

  protected readonly isLoading = signal(true);
  protected readonly myClass = signal<MyClass | null>(null);
  protected readonly codeInput = signal('');
  protected readonly codeError = signal('');
  protected readonly joining = signal(false);

  constructor() {
    this.load(true);
  }

  /**
   * React Query kept `isLoading` false once the query had resolved, so invalidating after a
   * successful join re-fetched in place instead of flashing the skeleton. `showSpinner` does
   * the same: true on mount, false on the post-join refetch.
   */
  private load(showSpinner: boolean): void {
    if (showSpinner) this.isLoading.set(true);
    this.api
      .getMyClass()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (myClass) => {
          this.myClass.set(myClass);
          this.isLoading.set(false);
        },
        error: () => {
          this.myClass.set(null);
          this.isLoading.set(false);
        },
      });
  }

  protected onCodeInput(event: Event): void {
    this.codeInput.set((event.target as HTMLInputElement).value.toUpperCase());
    this.codeError.set('');
  }

  protected joinFromKeyboard(): void {
    if (this.codeInput().trim()) this.join();
  }

  protected join(): void {
    if (this.joining()) return;
    this.joining.set(true);
    this.api
      .joinClass(this.codeInput().trim().toUpperCase())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (res) => {
          this.joining.set(false);
          this.codeInput.set('');
          this.codeError.set('');
          this.toast.toast({ title: 'Muvaffaqiyat!', description: res.message });
          // React invalidated the query; reloading the one call is the same refetch.
          this.load(false);
        },
        error: (err: unknown) => {
          this.joining.set(false);
          this.codeError.set(apiErrorMessage(err, 'Xatolik yuz berdi'));
        },
      });
  }
}

// ── Group card ─────────────────────────────────────────────────────────────

@Component({
  selector: 'app-class-group-card',
  imports: [Icon],
  template: `
    <div class="overflow-hidden rounded-2xl border bg-card">
      <!-- Header -->
      <div class="border-b p-5">
        <div class="mb-3 flex items-start justify-between gap-3">
          <div class="flex min-w-0 items-center gap-3">
            <div
              class="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-brand-100 text-lg font-bold text-brand-800 dark:bg-brand-900/40"
            >
              {{ initial() }}
            </div>
            <div class="min-w-0">
              <h3 class="truncate font-semibold">{{ group().name }}</h3>
              @if (group().teacher_name) {
                <p class="text-xs text-muted-foreground">Teacher: {{ group().teacher_name }}</p>
              }
            </div>
          </div>

          @if (examDays() !== null) {
            <div [class]="examBadgeClass()">
              <p class="text-xs">{{ examPrefix() }}</p>
              <p class="text-sm font-bold">{{ examValue() }}</p>
            </div>
          }
        </div>

        <!-- Course + schedule -->
        <div class="mb-3 flex flex-wrap gap-2 text-xs text-muted-foreground">
          @if (group().course_title) {
            <span class="flex items-center gap-1 rounded-full bg-muted px-2 py-1">
              <svg [appIcon]="BookOpen" class="h-3 w-3"></svg>
              {{ group().course_title }}
            </span>
          }
          @if (scheduleLabel(); as scheduleLabel) {
            <span class="flex items-center gap-1 rounded-full bg-muted px-2 py-1">
              <svg [appIcon]="CalendarDays" class="h-3 w-3"></svg>
              {{ scheduleLabel }}
            </span>
          }
          <span class="flex items-center gap-1 rounded-full bg-muted px-2 py-1">
            <svg [appIcon]="Unlock" class="h-3 w-3"></svg>
            {{ unlockedCount() }} / {{ group().lessons.length }} unlocked
          </span>
        </div>

        <!-- This-week strip -->
        @if (scheduleLabel()) {
          <div class="flex gap-1">
            @for (day of week(); track $index) {
              <div [class]="day.cellClass">
                <span class="font-medium">{{ day.letter }}</span>
                <span>{{ day.date }}</span>
                @if (day.scheduled) {
                  <span [class]="day.dotClass"></span>
                }
              </div>
            }
          </div>
        }
      </div>

      <!-- Next lesson hint -->
      @if (nextLesson(); as nextLesson) {
        <div class="flex items-center gap-2 bg-brand-100/40 px-5 py-3 text-sm dark:bg-brand-900/10">
          <div class="h-2 w-2 shrink-0 rounded-full bg-brand-600"></div>
          <span class="font-medium text-brand-800 dark:text-brand-400">
            Up next: {{ nextLesson.name }}
          </span>
          @if (nextLesson.scheduled_date) {
            <span class="ml-auto text-xs text-brand-600/70">{{ nextLessonDate() }}</span>
          }
        </div>
      }

      <!-- Lesson list toggle -->
      <div class="px-5 py-3">
        <button
          (click)="toggle()"
          class="flex w-full items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
        >
          @if (expanded()) {
            <svg [appIcon]="ChevronUp" class="h-4 w-4"></svg>
            Hide lessons
          } @else {
            <svg [appIcon]="ChevronDown" class="h-4 w-4"></svg>
            Show {{ group().lessons.length }} lessons
          }
        </button>

        @if (expanded()) {
          <div class="mt-3 space-y-1">
            @if (group().lessons.length === 0) {
              <p class="py-4 text-center text-sm text-muted-foreground">No lessons yet.</p>
            }
            @for (row of lessonRows(); track row.lesson.id) {
              <div [class]="row.rowClass">
                <span [class]="row.numberClass">{{ row.lesson.lesson_order }}</span>
                <span [class]="row.nameClass">{{ row.lesson.name }}</span>
                @if (row.lesson.is_unlocked) {
                  <svg [appIcon]="Unlock" class="h-3.5 w-3.5 shrink-0 text-brand-600"></svg>
                } @else {
                  <svg [appIcon]="Lock" class="h-3.5 w-3.5 shrink-0 text-muted-foreground"></svg>
                }
                @if (row.dateLabel) {
                  <span class="shrink-0 text-xs text-muted-foreground">{{ row.dateLabel }}</span>
                }
              </div>
            }
          </div>
        }
      </div>
    </div>
  `,
  host: { class: 'contents' },
})
export class ClassGroupCard {
  readonly group = input.required<MyGroup>();

  protected readonly BookOpen = BookOpen;
  protected readonly CalendarDays = CalendarDays;
  protected readonly ChevronDown = ChevronDown;
  protected readonly ChevronUp = ChevronUp;
  protected readonly Lock = Lock;
  protected readonly Unlock = Unlock;

  protected readonly expanded = signal(false);

  protected readonly initial = computed(() => this.group().name.charAt(0).toUpperCase());

  protected readonly examDays = computed<number | null>(() => {
    const date = this.group().sat_exam_date;
    if (!date) return null;
    return Math.ceil((new Date(date).getTime() - Date.now()) / 86400000);
  });

  protected readonly examPrefix = computed(() => ((this.examDays() ?? 0) < 0 ? 'SAT was' : 'SAT in'));

  protected readonly examValue = computed(() => {
    const days = this.examDays();
    if (days === null) return '';
    if (days === 0) return 'Today';
    return days < 0 ? String(-days) + 'd ago' : String(days) + 'd';
  });

  /**
   * `days <= 30` is trivially true for a negative, so a group whose exam was months ago used to
   * shout in the same red as one three weeks out. A past exam is history: grey it.
   */
  protected readonly examBadgeClass = computed(() => {
    const days = this.examDays() ?? 0;
    return cn(
      'shrink-0 text-center px-3 py-1.5 rounded-xl',
      days < 0
        ? 'bg-muted text-muted-foreground'
        : days <= 30
          ? 'bg-red-50 text-red-700 dark:bg-red-900/20'
          : days <= 60
            ? 'bg-amber-50 text-amber-700 dark:bg-amber-900/20'
            : 'bg-emerald-50 text-emerald-700 dark:bg-emerald-900/20',
    );
  });

  /** Empty string when the group has no schedule, which also hides the week strip. */
  protected readonly scheduleLabel = computed(() => {
    const days = this.group().schedule_days;
    if (!days || days.length === 0) return '';
    return days.map((d) => DAY_SHORT[d] ?? d).join(' · ');
  });

  protected readonly unlockedCount = computed(
    () => this.group().lessons.filter((l) => l.is_unlocked).length,
  );

  protected readonly nextLesson = computed(
    () => this.group().lessons.find((l) => !l.is_conducted && l.is_unlocked) ?? null,
  );

  protected readonly nextLessonDate = computed(() => {
    const date = this.nextLesson()?.scheduled_date;
    return date ? shortDate(date) : '';
  });

  /** Seven cells starting today, exactly like React's WeekStrip. */
  protected readonly week = computed<DayCell[]>(() => {
    const scheduled = new Set((this.group().schedule_days ?? []).map((d) => DAY_NUM[d]));
    const today = new Date();
    const cells: DayCell[] = [];
    for (let i = 0; i < 7; i++) {
      const d = new Date(today);
      d.setDate(today.getDate() + i);
      const isScheduled = scheduled.has(d.getDay());
      const isToday = i === 0;
      cells.push({
        letter: d.toLocaleDateString('en-US', { weekday: 'short' }).slice(0, 1),
        date: d.getDate(),
        scheduled: isScheduled,
        cellClass: cn(
          'flex-1 flex flex-col items-center py-1.5 rounded-lg text-xs gap-0.5',
          isToday && isScheduled
            ? 'bg-brand-800 text-white'
            : isToday
              ? 'bg-muted font-semibold'
              : isScheduled
                ? 'bg-brand-100 dark:bg-brand-900/40 text-brand-800 dark:text-brand-400'
                : 'text-muted-foreground',
        ),
        dotClass: cn('w-1 h-1 rounded-full', isToday ? 'bg-white' : 'bg-brand-400'),
      });
    }
    return cells;
  });

  protected readonly lessonRows = computed<LessonRow[]>(() =>
    this.group().lessons.map((lesson) => ({
      lesson,
      rowClass: cn(
        'flex items-center gap-3 px-3 py-2 rounded-lg text-sm',
        lesson.is_unlocked ? 'hover:bg-muted' : 'opacity-50',
      ),
      numberClass: cn(
        'w-6 h-6 rounded flex items-center justify-center text-xs font-bold shrink-0',
        lesson.is_conducted && lesson.is_unlocked
          ? 'bg-emerald-100 text-emerald-700'
          : lesson.is_unlocked
            ? 'bg-brand-100 text-brand-800'
            : 'bg-muted text-muted-foreground',
      ),
      nameClass: cn('flex-1 font-medium', !lesson.is_unlocked && 'line-through'),
      dateLabel: lesson.scheduled_date ? shortDate(lesson.scheduled_date) : null,
    })),
  );

  protected toggle(): void {
    this.expanded.update((e) => !e);
  }
}

// ── Main page ──────────────────────────────────────────────────────────────

@Component({
  selector: 'app-my-classes-page',
  imports: [Icon, CounselorClassSection, ClassGroupCard],
  template: `
    <div class="space-y-8">
      <!-- Counselor class join section — shown first so it's always visible -->
      <app-counselor-class-section />

      <!-- Teacher groups section -->
      <div class="space-y-4">
        <div>
          <h1 class="text-2xl font-bold">My Classes</h1>
          <p class="mt-1 text-muted-foreground">
            @if (groups().length > 0) {
              Enrolled in {{ groups().length }} {{ groups().length === 1 ? 'group' : 'groups' }}
            } @else {
              Ask your teacher or admin to add you to a class
            }
          </p>
        </div>

        @if (isLoading()) {
          <div class="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div class="h-64 animate-pulse rounded-2xl bg-muted"></div>
            <div class="h-64 animate-pulse rounded-2xl bg-muted"></div>
          </div>
        } @else if (groups().length === 0) {
          <div class="rounded-2xl border-2 border-dashed py-12 text-center">
            <svg [appIcon]="Users" class="mx-auto mb-3 h-10 w-10 text-muted-foreground"></svg>
            <h3 class="text-lg font-semibold">No teacher groups yet</h3>
            <p class="mt-1 text-sm text-muted-foreground">
              Ask your teacher or admin to add you to a class.
            </p>
          </div>
        } @else {
          <div class="grid grid-cols-1 gap-4 md:grid-cols-2">
            @for (group of groups(); track group.id) {
              <app-class-group-card [group]="group" />
            }
          </div>
        }
      </div>
    </div>
  `,
  host: { class: 'contents' },
})
export class MyClassesPage {
  private readonly api = inject(TeacherService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly Users = Users;

  protected readonly isLoading = signal(true);
  protected readonly groups = signal<MyGroup[]>([]);

  constructor() {
    this.api
      .myGroups()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (groups) => {
          this.groups.set(groups);
          this.isLoading.set(false);
        },
        error: () => this.isLoading.set(false),
      });
  }
}

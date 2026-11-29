import { Component, computed, input, output, signal } from '@angular/core';
import { ChevronLeft, ChevronRight } from 'lucide';
import { Button, Icon } from '@ui';
import type { GroupLesson, TeacherGroup, UpdateLessonPayload } from '@core/teacher';
import { cn } from '@lib/utils';
import { GroupLessonPanel } from './group-lesson-panel';

/**
 * Port of the `CalendarTab` sub-component of GroupDetailPage.tsx — a month grid of the
 * group's lessons, colour-coded by conducted/unlocked, with the lesson panel below.
 */

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

const DAY_HEADERS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

const LEGEND = [
  { color: 'bg-slate-200', label: 'Scheduled' },
  { color: 'bg-amber-200', label: 'Conducted' },
  { color: 'bg-brand-100', label: 'Unlocked' },
  { color: 'bg-emerald-200', label: 'Conducted + Unlocked' },
];

/** Monday-first weeks, padded with nulls at both ends. */
function buildMonthGrid(year: number, month: number): (Date | null)[][] {
  const firstDay = new Date(year, month, 1);
  const lastDay = new Date(year, month + 1, 0);
  const startOffset = (firstDay.getDay() + 6) % 7;
  const weeks: (Date | null)[][] = [];
  let week: (Date | null)[] = Array(startOffset).fill(null);
  for (let d = 1; d <= lastDay.getDate(); d++) {
    week.push(new Date(year, month, d));
    if (week.length === 7) {
      weeks.push(week);
      week = [];
    }
  }
  if (week.length > 0) {
    while (week.length < 7) week.push(null);
    weeks.push(week);
  }
  return weeks;
}

/** Local date key — `toISOString()` would shift the day for anyone east of UTC. */
function dateKey(day: Date): string {
  return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(
    day.getDate(),
  ).padStart(2, '0')}`;
}

@Component({
  selector: 'app-group-calendar-tab',
  imports: [Button, Icon, GroupLessonPanel],
  host: { class: 'block space-y-4' },
  template: `
    <div class="flex items-center justify-between">
      <button appButton variant="ghost" size="sm" (click)="prevMonth()">
        <svg [appIcon]="ChevronLeft" class="h-4 w-4"></svg>
      </button>
      <h3 class="font-semibold">{{ monthName() }} {{ year() }}</h3>
      <button appButton variant="ghost" size="sm" (click)="nextMonth()">
        <svg [appIcon]="ChevronRight" class="h-4 w-4"></svg>
      </button>
    </div>

    <div class="overflow-hidden rounded-xl border">
      <div class="grid grid-cols-7 border-b bg-muted/40">
        @for (d of dayHeaders; track d) {
          <div class="py-2 text-center text-xs font-medium text-muted-foreground">{{ d }}</div>
        }
      </div>

      @for (week of weeks(); track $index) {
        <div class="grid grid-cols-7 border-b last:border-b-0">
          @for (day of week; track $index; let di = $index) {
            <div [class]="cellClass(day, di)">
              @if (day) {
                <div [class]="dayNumberClass(day)">{{ day.getDate() }}</div>
                <div class="space-y-0.5">
                  @for (l of lessonsOn(day); track l.id) {
                    <button type="button" (click)="toggleLesson(l)" [class]="chipClass(l)">
                      {{ l.name }}
                    </button>
                  }
                </div>
              }
            </div>
          }
        </div>
      }
    </div>

    <!-- Lesson action panel -->
    @if (syncedLesson(); as lesson) {
      <app-group-lesson-panel
        [lesson]="lesson"
        [group]="group()"
        [isUpdating]="isUpdating()"
        [closable]="true"
        (lessonUpdate)="lessonUpdate.emit($event)"
        (unlockCeiling)="unlockCeiling.emit($event)"
        (closed)="selectedId.set(null)"
      />
    }

    <div class="flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
      @for (l of legend; track l.label) {
        <span class="flex items-center gap-1.5">
          <span [class]="'w-3 h-3 rounded ' + l.color"></span>
          {{ l.label }}
        </span>
      }
    </div>
  `,
})
export class GroupCalendarTab {
  readonly group = input.required<TeacherGroup>();
  readonly isUpdating = input(false);

  readonly lessonUpdate = output<{ id: number; data: UpdateLessonPayload }>();
  readonly unlockCeiling = output<number>();

  protected readonly ChevronLeft = ChevronLeft;
  protected readonly ChevronRight = ChevronRight;
  protected readonly dayHeaders = DAY_HEADERS;
  protected readonly legend = LEGEND;

  private readonly today = new Date();
  private readonly todayString = this.today.toDateString();

  protected readonly year = signal(this.today.getFullYear());
  protected readonly month = signal(this.today.getMonth());
  /** The selected lesson is held by id so a refetched group hands the panel fresh data. */
  protected readonly selectedId = signal<number | null>(null);

  protected readonly monthName = computed(() => MONTH_NAMES[this.month()]);
  protected readonly weeks = computed(() => buildMonthGrid(this.year(), this.month()));

  protected readonly syncedLesson = computed<GroupLesson | null>(() => {
    const id = this.selectedId();
    if (id === null) return null;
    return this.group().lessons.find((l) => l.id === id) ?? null;
  });

  private readonly lessonsByDate = computed(() => {
    const map: Record<string, GroupLesson[]> = {};
    for (const l of this.group().lessons) {
      if (!l.scheduled_date) continue;
      (map[l.scheduled_date] ??= []).push(l);
    }
    return map;
  });

  protected prevMonth(): void {
    if (this.month() === 0) {
      this.year.update((y) => y - 1);
      this.month.set(11);
    } else {
      this.month.update((m) => m - 1);
    }
  }

  protected nextMonth(): void {
    if (this.month() === 11) {
      this.year.update((y) => y + 1);
      this.month.set(0);
    } else {
      this.month.update((m) => m + 1);
    }
  }

  protected lessonsOn(day: Date): GroupLesson[] {
    return this.lessonsByDate()[dateKey(day)] ?? [];
  }

  protected toggleLesson(lesson: GroupLesson): void {
    this.selectedId.update((id) => (id === lesson.id ? null : lesson.id));
  }

  protected cellClass(day: Date | null, dayIndex: number): string {
    return cn(
      'min-h-[80px] p-1.5 border-r last:border-r-0',
      !day && 'bg-muted/20',
      dayIndex >= 5 && day && 'bg-muted/10',
    );
  }

  protected dayNumberClass(day: Date): string {
    return cn(
      'text-xs font-medium w-6 h-6 flex items-center justify-center rounded-full mb-1',
      day.toDateString() === this.todayString ? 'bg-brand-800 text-white' : 'text-muted-foreground',
    );
  }

  protected chipClass(lesson: GroupLesson): string {
    return cn(
      'w-full text-left text-[10px] px-1.5 py-0.5 rounded font-medium leading-tight',
      lesson.is_conducted && lesson.is_unlocked
        ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300'
        : lesson.is_unlocked
          ? 'bg-brand-100 text-brand-800 dark:bg-brand-900/40 dark:text-brand-400'
          : lesson.is_conducted
            ? 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300'
            : 'bg-slate-100 text-slate-700 dark:bg-slate-700 dark:text-slate-300',
      this.selectedId() === lesson.id && 'ring-1 ring-brand-600',
    );
  }
}

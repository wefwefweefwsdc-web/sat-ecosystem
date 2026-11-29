import { Component, computed, input, model, signal } from '@angular/core';
import { Clock, Search, Target } from 'lucide';
import { Icon } from '@ui';
import type {
  GroupAnalyticsStudent,
  HomeworkScore,
  MockScore,
  StudentCourseProgress,
} from '@core/teacher';
import { cn } from '@lib/utils';

/**
 * The pieces of a group's analytics that the teacher tab and the admin groups page both show:
 * each homework and each mock as its own chip, the student's time and predicted score, and the
 * search box over the roster.
 */

/** "4h 15m", "45m", "0m". */
export function minutesLabel(total: number): string {
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h === 0) return `${m}m`;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

/**
 * Every word of the query must appear in the name, the email or the phone. A word made of
 * digits (and + - ( ) spaces) also matches the phone with its punctuation taken out, so
 * "90 123" finds "+998 (90) 123-45-67".
 */
export function matchesStudent(
  s: { full_name: string | null; email: string; phone?: string | null },
  query: string,
): boolean {
  const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const name = (s.full_name ?? '').toLowerCase();
  const email = s.email.toLowerCase();
  const phone = (s.phone ?? '').toLowerCase();
  const phoneDigits = phone.replace(/\D/g, '');
  return words.every((w) => {
    if (name.includes(w) || email.includes(w) || phone.includes(w)) return true;
    return /^[\d+\-()]+$/.test(w) && w.replace(/\D/g, '').length > 0 && phoneDigits.includes(w.replace(/\D/g, ''));
  });
}

/** The roster search box. Two-way bound: `<app-student-search [(query)]="search" />`. */
@Component({
  selector: 'app-student-search',
  imports: [Icon],
  host: { class: 'block' },
  template: `
    <div class="flex items-center gap-2 rounded-lg border bg-card px-3 py-2">
      <svg [appIcon]="Search" class="h-3.5 w-3.5 shrink-0 text-muted-foreground"></svg>
      <input
        type="search"
        class="min-w-0 flex-1 bg-transparent text-sm outline-none"
        [placeholder]="placeholder()"
        [value]="query()"
        (input)="query.set($any($event.target).value)"
      />
      @if (query()) {
        <button
          type="button"
          class="text-xs text-muted-foreground hover:text-foreground"
          aria-label="Clear search"
          (click)="query.set('')"
        >
          ✕
        </button>
      }
    </div>
  `,
})
export class StudentSearch {
  readonly query = model('');
  readonly placeholder = input('Search by name, email or phone…');
  protected readonly Search = Search;
}

/** How many chips a course shows before "+N more". */
const CHIP_LIMIT = 8;

/** One course's homeworks (regular) or mocks (mock course), one chip each. */
@Component({
  selector: 'app-course-scores',
  host: { class: 'block' },
  template: `
    @if (course().is_mock_course) {
      @if (mocks().length) {
        <div class="flex flex-wrap gap-1">
          @for (m of shownMocks(); track m.test_id) {
            <span [class]="mockChip" [title]="mockTitle(m)">
              <span class="max-w-[9rem] truncate">{{ m.test_title }}</span>
              <span class="font-semibold tabular-nums">{{ mockScore(m) }}</span>
              @if (m.scope === 'full' && m.rw_score !== null && m.math_score !== null) {
                <span class="tabular-nums opacity-70">R{{ m.rw_score }} M{{ m.math_score }}</span>
              }
              @if (m.attempts > 1) {
                <span class="opacity-70">×{{ m.attempts }}</span>
              }
            </span>
          }
          @if (hiddenCount() > 0) {
            <button type="button" [class]="moreChip" (click)="expanded.set(!expanded())">
              {{ expanded() ? 'less' : '+' + hiddenCount() + ' more' }}
            </button>
          }
        </div>
      }
    } @else if (homeworks() !== null) {
      @if (shownHomeworks().length) {
        <div class="flex flex-wrap gap-1">
          @for (h of shownHomeworks(); track h.topic_id) {
            <span [class]="hwChip(h)" [title]="hwTitle(h)">
              <span class="max-w-[8rem] truncate">{{ h.topic_title }}</span>
              <span class="font-semibold tabular-nums">{{ pct(h.first_pct) }}</span>
              @if (h.attempts > 1 && h.best_pct !== null && h.first_pct !== null && h.best_pct > h.first_pct) {
                <span class="tabular-nums opacity-80">↑{{ h.best_pct }}</span>
              } @else if (h.attempts > 1) {
                <span class="opacity-70">×{{ h.attempts }}</span>
              }
            </span>
          }
          @if (hiddenCount() > 0) {
            <button type="button" [class]="moreChip" (click)="expanded.set(!expanded())">
              {{ expanded() ? 'less' : '+' + hiddenCount() + ' more' }}
            </button>
          }
        </div>
      }
    } @else if (course().homework_avg !== null) {
      <p class="text-xs text-muted-foreground">
        HW avg: <span class="font-medium">{{ course().homework_avg }}%</span>
      </p>
    }
  `,
})
export class CourseScores {
  readonly course = input.required<StudentCourseProgress>();

  protected readonly expanded = signal(false);

  protected readonly homeworks = computed(() => this.course().homeworks ?? null);
  protected readonly mocks = computed(() => this.course().mock_scores ?? []);

  /** The newest ones stay visible when the list is cut: they are what a teacher asks about. */
  protected readonly shownHomeworks = computed(() => {
    const all = this.homeworks() ?? [];
    return this.expanded() || all.length <= CHIP_LIMIT ? all : all.slice(-CHIP_LIMIT);
  });
  protected readonly shownMocks = computed(() => {
    const all = this.mocks();
    return this.expanded() || all.length <= CHIP_LIMIT ? all : all.slice(-CHIP_LIMIT);
  });
  protected readonly hiddenCount = computed(() => {
    const n = this.course().is_mock_course ? this.mocks().length : (this.homeworks() ?? []).length;
    return n > CHIP_LIMIT ? n - CHIP_LIMIT : 0;
  });

  protected readonly mockChip =
    'inline-flex items-center gap-1 rounded-md bg-indigo-50 px-1.5 py-0.5 text-[11px] text-indigo-800 dark:bg-indigo-900/30 dark:text-indigo-200';
  protected readonly moreChip =
    'rounded-md border border-dashed px-1.5 py-0.5 text-[11px] text-muted-foreground hover:text-foreground';

  protected hwChip(h: HomeworkScore): string {
    const p = h.first_pct;
    return cn(
      'inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px]',
      p === null
        ? 'bg-muted text-muted-foreground'
        : p >= 70
          ? 'bg-emerald-50 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-200'
          : p >= 40
            ? 'bg-amber-50 text-amber-800 dark:bg-amber-900/30 dark:text-amber-200'
            : 'bg-red-50 text-red-700 dark:bg-red-900/30 dark:text-red-200',
    );
  }

  protected pct(v: number | null): string {
    return v === null ? '—' : `${v}%`;
  }

  protected hwTitle(h: HomeworkScore): string {
    const first = `first try ${this.pct(h.first_pct)}`;
    if (h.attempts <= 1) return `${h.topic_title}: ${first}`;
    return `${h.topic_title}: ${first}, best ${this.pct(h.best_pct)} over ${h.attempts} tries`;
  }

  protected mockScore(m: MockScore): string {
    if (m.scope === 'rw_only') return m.rw_score !== null ? `RW ${m.rw_score}` : '—';
    if (m.scope === 'math_only') return m.math_score !== null ? `M ${m.math_score}` : '—';
    return m.total_score !== null ? `${m.total_score}` : '—';
  }

  protected mockTitle(m: MockScore): string {
    const parts = [`${m.test_title}: ${this.mockScore(m)}`];
    if (m.scope === 'full' && m.rw_score !== null && m.math_score !== null) {
      parts.push(`Reading & Writing ${m.rw_score}, Math ${m.math_score}`);
    }
    if (m.attempts > 1) parts.push(`sat ${m.attempts} times, best ${m.best_total ?? '—'}`);
    return parts.join(' · ');
  }
}

/** Time spent and the predicted score, for the student's header line. */
@Component({
  selector: 'app-student-totals',
  imports: [Icon],
  host: { class: 'flex flex-wrap items-center gap-x-3 gap-y-1' },
  template: `
    @if (student().time_spent; as t) {
      <span class="inline-flex items-center gap-1 text-xs text-muted-foreground" [title]="timeTitle()">
        <svg [appIcon]="Clock" class="h-3.5 w-3.5"></svg>
        <span class="tabular-nums">{{ label(t.total_minutes) }}</span>
      </span>
    }
    @if (student().predicted_score) {
      <span
        class="inline-flex items-center gap-1 rounded-full bg-brand-50 px-2 py-0.5 text-xs font-semibold text-brand-800 dark:bg-brand-900/40 dark:text-brand-100"
        [title]="predictionTitle()"
      >
        <svg [appIcon]="Target" class="h-3.5 w-3.5"></svg>
        <span class="tabular-nums">≈{{ student().predicted_score }}</span>
      </span>
    }
  `,
})
export class StudentTotals {
  readonly student = input.required<GroupAnalyticsStudent>();

  protected readonly Clock = Clock;
  protected readonly Target = Target;

  protected label(m: number): string {
    return minutesLabel(m);
  }

  protected readonly timeTitle = computed(() => {
    const t = this.student().time_spent;
    if (!t) return '';
    return (
      `Homework ${minutesLabel(t.homework_minutes)} · Mocks ${minutesLabel(t.mock_minutes)} · ` +
      `Other tests ${minutesLabel(t.test_minutes)}. Lessons and vocabulary are not timed.`
    );
  });

  protected readonly predictionTitle = computed(() => {
    const n = this.student().predicted_from ?? 0;
    return `Predicted SAT score: the average of the latest ${n} full mocks (first sittings).`;
  });
}

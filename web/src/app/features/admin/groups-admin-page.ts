import { Component, computed, effect, inject, input, output, signal } from '@angular/core';
import {
  Archive,
  BarChart3,
  ChevronDown,
  ChevronUp,
  Download,
  GraduationCap,
  Plus,
  Search,
  Settings,
  Trash2,
  UserMinus,
  UserPlus,
  Users,
  type IconNode,
} from 'lucide';
import { ALERT_DIALOG, Icon, ToastService } from '@ui';
import {
  AdminService,
  type AdminGroupOut,
} from '@core/admin';
import { CourseService, type CourseSummary } from '@core/courses';
import type {
  GroupAnalyticsStudent,
  GroupCourseLinkOut,
  GroupStudent,
  StudentCourseProgress,
} from '@core/teacher';
import { apiErrorMessage } from '@core/api/api-error';
import { cn } from '../../lib/utils';
import { esc, openPrintWindow, reportHeader, th } from './print-pdf';
import { GroupStudentUnlocks } from '../teacher/group-student-unlocks';
import { UNLOCK_COUNT_INPUT, parseUnlockCount } from '../teacher/unlock-count';
import {
  CourseScores,
  StudentSearch,
  StudentTotals,
  matchesStudent,
  minutesLabel,
} from '../shared/student-scores';

/**
 * Port of frontend/src/pages/admin/GroupsAdminPage.tsx — `/admin/groups`.
 *
 * This page used no shadcn primitives at all — every control is raw markup with Tailwind — so
 * the port keeps raw markup too rather than dressing it in the kit. React Query gave each
 * sub-panel its own key (`admin-group-students`, `admin-group-courses`, `admin-group-analytics`)
 * and each panel is mounted only while its tab is open, so it fetched on mount; the panels here
 * do the same on mount. Course links and unlocks invalidated the analytics key,
 * which is a no-op while the analytics panel is unmounted — reopening the tab refetches either
 * way, so nothing extra is wired between them.
 */

type WorstStatus = 'active' | 'slow' | 'inactive';

const STATUS_COLOR: Record<string, string> = {
  active: 'bg-emerald-500',
  slow: 'bg-amber-400',
  inactive: 'bg-red-400',
};

const STATUS_LABEL: Record<string, string> = {
  active: 'Active',
  slow: 'Slow',
  inactive: 'Inactive',
};

/** "Never" / "Today" / "Yesterday" / "3d ago" / "2w ago". */
function formatActivity(dt: string | null): string {
  if (!dt) return 'Never';
  const days = Math.floor((Date.now() - new Date(dt).getTime()) / 86400000);
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days < 7) return `${days}d ago`;
  return `${Math.floor(days / 7)}w ago`;
}

/** A student is only as good as their worst course. */
function worstStatus(courses: StudentCourseProgress[]): WorstStatus {
  if (courses.length === 0) return 'inactive';
  if (courses.some((c) => c.status === 'inactive')) return 'inactive';
  if (courses.some((c) => c.status === 'slow')) return 'slow';
  return 'active';
}

function progressPct(c: StudentCourseProgress): number {
  return c.total_lessons > 0 ? Math.round((c.lessons_completed / c.total_lessons) * 100) : 0;
}

function matches(student: { full_name: string | null; email: string }, search: string): boolean {
  return matchesStudent(student, search);
}

/** The PDF's per-course score line: the latest homeworks' first tries, or the mocks' totals. */
function scoresLine(c: StudentCourseProgress): string {
  const LIMIT = 6;
  const more = (n: number) => (n > LIMIT ? ` · +${n - LIMIT} more` : '');
  if (c.is_mock_course) {
    const mocks = c.mock_scores ?? [];
    if (!mocks.length) return '';
    const items = mocks
      .slice(-LIMIT)
      .map((m) => `${esc(m.test_title)} <b>${m.total_score ?? '—'}</b>${m.attempts > 1 ? ` ×${m.attempts}` : ''}`);
    return `<div style="font-size:10px;color:#4338ca;margin-top:2px;">Mocks: ${items.join(' · ')}${more(mocks.length)}</div>`;
  }
  const hws = c.homeworks;
  if (!hws) {
    return c.homework_avg !== null
      ? `<div style="font-size:10px;color:${c.homework_avg >= 70 ? '#059669' : '#d97706'};font-weight:600;margin-top:2px;">HW avg: ${c.homework_avg}%</div>`
      : '';
  }
  if (!hws.length) return '';
  const items = hws.slice(-LIMIT).map((h) => {
    const p = h.first_pct;
    const color = p === null ? '#6b7280' : p >= 70 ? '#059669' : p >= 40 ? '#d97706' : '#dc2626';
    const best = h.attempts > 1 && h.best_pct !== null && p !== null && h.best_pct > p ? ` ↑${h.best_pct}` : '';
    return `${esc(h.topic_title)} <b style="color:${color};">${p === null ? '—' : `${p}%`}</b>${best}`;
  });
  return `<div style="font-size:10px;color:#374151;margin-top:2px;">HW (first try): ${items.join(' · ')}${more(hws.length)}</div>`;
}

/**
 * The "30 worst students" report. The paper, the navy header and the popup itself now come
 * from `print-pdf.ts`, which the counselors report uses too; what stays here is the table.
 * Names and titles go through `esc` — a student called `A & B` is text, not markup.
 */
function generatePdf(students: GroupAnalyticsStudent[], groupName: string): void {
  const fmt = formatActivity;
  const statusBg: Record<string, string> = {
    active: '#10b981',
    slow: '#f59e0b',
    inactive: '#f87171',
  };
  const worst30 = students.slice(0, 30);

  const rows = worst30
    .map((s, i) => {
      const ws = worstStatus(s.courses);

      const coursesCells = s.courses
        .map((c) => {
          const pct = progressPct(c);
          const barColor = c.is_mock_course ? '#6366f1' : '#1e3a5f';
          return `
              <td style="padding:8px 10px;vertical-align:top;border-bottom:1px solid #e5e7eb;">
                <div style="font-size:11px;font-weight:600;color:#374151;margin-bottom:4px;">${esc(c.course_title)}</div>
                <div style="background:#e5e7eb;border-radius:4px;height:6px;margin-bottom:4px;overflow:hidden;">
                  <div style="width:${pct}%;height:100%;background:${barColor};border-radius:4px;"></div>
                </div>
                <div style="font-size:10px;color:#6b7280;">${c.lessons_completed}/${c.total_lessons} ${c.is_mock_course ? 'tests' : 'lessons'} &nbsp;·&nbsp; ${fmt(c.last_activity)}</div>
                ${scoresLine(c)}
              </td>`;
        })
        .join('');

      return `
          <tr style="background:${i % 2 === 0 ? '#ffffff' : '#f9fafb'};">
            <td style="padding:8px 10px;text-align:center;font-size:12px;font-weight:700;color:#9ca3af;border-bottom:1px solid #e5e7eb;">${i + 1}</td>
            <td style="padding:8px 10px;border-bottom:1px solid #e5e7eb;">
              <div style="font-size:13px;font-weight:600;color:#111827;">${esc(s.full_name) || '—'}</div>
              <div style="font-size:11px;color:#6b7280;margin-top:1px;">${esc(s.email)}</div>
              <div style="font-size:11px;color:#374151;margin-top:1px;">${esc(s.phone) || '—'}</div>
              ${s.time_spent ? `<div style="font-size:10px;color:#6b7280;margin-top:2px;">Time: ${minutesLabel(s.time_spent.total_minutes)}</div>` : ''}
              ${s.predicted_score ? `<div style="font-size:10px;color:#00356B;font-weight:600;margin-top:1px;">Predicted: ≈${s.predicted_score}</div>` : ''}
            </td>
            <td style="padding:8px 10px;text-align:center;border-bottom:1px solid #e5e7eb;">
              <span style="display:inline-block;padding:2px 8px;border-radius:12px;background:${statusBg[ws]};color:#fff;font-size:10px;font-weight:600;">
                ${ws.charAt(0).toUpperCase() + ws.slice(1)}
              </span>
            </td>
            ${coursesCells}
          </tr>`;
    })
    .join('');

  const courseHeaders = worst30[0]?.courses.map((c) => th(c.course_title)).join('') ?? '';

  const body = `
      ${reportHeader(groupName, `Bottom ${worst30.length} Students by Activity`, [
        `Total students: ${students.length}`,
      ])}
      <table style="width:100%;border-collapse:collapse;font-size:12px;">
        <thead>
          <tr>
            ${th('#', 'center', '36px')}
            ${th('Student')}
            ${th('Status', 'center', '72px')}
            ${courseHeaders}
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>`;

  openPrintWindow(`Bottom Students — ${groupName}`, body);
}

// ── Courses sub-panel ───────────────────────────────────────────────────────────
@Component({
  selector: 'app-group-courses-panel',
  imports: [Icon, GroupStudentUnlocks],
  host: { class: 'block' },
  template: `
    <div class="space-y-3">
      <button
        type="button"
        class="flex items-center gap-1.5 rounded-md border bg-card px-3 py-1.5 text-sm transition-colors hover:bg-muted/50"
        (click)="toggleAdd()"
      >
        <svg [appIcon]="Plus" class="h-3.5 w-3.5"></svg>
        Link Course
      </button>

      @if (addOpen()) {
        <div class="space-y-3 rounded-lg border bg-card p-3">
          <select
            class="w-full rounded-md border bg-background px-3 py-2 text-sm focus:outline-none"
            [value]="selectedCourseId()"
            (change)="setSelected($any($event.target).value)"
          >
            <option value="">{{ selectPlaceholder }}</option>
            @for (course of available(); track course.id) {
              <option [value]="course.id">{{ courseLabel(course) }}</option>
            }
          </select>
          <div class="flex items-center gap-2">
            <label class="whitespace-nowrap text-xs text-muted-foreground">Unlock first</label>
            <input
              type="number"
              min="0"
              class="w-20 rounded-md border bg-background px-2 py-1.5 text-sm focus:outline-none"
              [value]="newUnlock()"
              (input)="setUnlock($any($event.target).value)"
            />
            <span class="text-xs text-muted-foreground">lessons / tests</span>
          </div>
          <div class="flex gap-2">
            <button
              type="button"
              class="rounded-md bg-primary px-3 py-1.5 text-sm text-primary-foreground disabled:opacity-50"
              [disabled]="!selectedCourseId() || linking()"
              (click)="link()"
            >
              {{ linking() ? linkingLabel : 'Link' }}
            </button>
            <button
              type="button"
              class="rounded-md border px-3 py-1.5 text-sm hover:bg-muted/50"
              (click)="addOpen.set(false)"
            >
              Cancel
            </button>
          </div>
        </div>
      }

      @if (isLoading()) {
        <div class="space-y-2">
          @for (i of twoSkeletons; track i) {
            <div class="h-16 animate-pulse rounded-lg bg-muted"></div>
          }
        </div>
      } @else if (links().length === 0) {
        <p class="rounded-lg border border-dashed py-6 text-center text-sm text-muted-foreground">
          No courses linked yet. Link a course to give students access.
        </p>
      } @else {
        <div class="space-y-2">
          @for (link of links(); track link.course_id) {
            <div class="rounded-lg border bg-card p-3">
              <div class="flex items-center gap-3">
                <div class="min-w-0 flex-1">
                  <div class="flex flex-wrap items-center gap-2">
                    <span class="truncate text-sm font-medium">{{ link.course_title }}</span>
                    @if (link.is_mock_course) {
                      <span
                        class="shrink-0 rounded bg-indigo-100 px-1.5 py-0.5 text-xs text-indigo-700 dark:bg-indigo-900/30 dark:text-indigo-400"
                      >
                        Mock
                      </span>
                    }
                  </div>
                  <p class="mt-0.5 text-xs text-muted-foreground">{{ unlockLabel(link) }}</p>
                  @if (link.unlocked_through; as through) {
                    <p class="mt-0.5 truncate text-xs text-muted-foreground">
                      Open up to:
                      <span class="font-medium text-foreground">{{ through.lesson_title }}</span>
                      · {{ through.topic_title }}
                    </p>
                    @if (!link.is_mock_course) {
                      <p class="mt-0.5 text-xs text-muted-foreground">
                        {{
                          link.window_skips_gate
                            ? 'These open for the group even without 70% on the homework before.'
                            : 'Pupils still need 70% on the homework before each topic. "Open one lesson" skips it.'
                        }}
                      </p>
                    }
                  }
                </div>
                <div class="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    class="flex h-7 w-7 items-center justify-center rounded border text-muted-foreground hover:bg-muted/50 disabled:opacity-40"
                    title="Unlock one fewer"
                    [disabled]="updating() || link.unlocked_lesson_count === 0"
                    (click)="setUnlocked(link, link.unlocked_lesson_count - 1)"
                  >
                    <svg [appIcon]="ChevronDown" class="h-3.5 w-3.5"></svg>
                  </button>
                  <input
                    type="text"
                    inputmode="numeric"
                    autocomplete="off"
                    [class]="countInput + ' h-7 w-12'"
                    [value]="link.unlocked_lesson_count"
                    [disabled]="updating()"
                    [attr.aria-label]="'How many ' + (link.is_mock_course ? 'tests' : 'lessons') + ' are open for the group'"
                    title="Type a number and press Enter"
                    (change)="typeUnlocked(link, $any($event.target))"
                    (keydown.enter)="$any($event.target).blur()"
                  />
                  <button
                    type="button"
                    class="flex h-7 w-7 items-center justify-center rounded border text-muted-foreground hover:bg-muted/50 disabled:opacity-40"
                    title="Unlock one more"
                    [disabled]="updating()"
                    (click)="setUnlocked(link, link.unlocked_lesson_count + 1)"
                  >
                    <svg [appIcon]="ChevronUp" class="h-3.5 w-3.5"></svg>
                  </button>
                  <button
                    type="button"
                    class="ml-1 flex h-7 w-7 items-center justify-center rounded text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                    title="Unlink course"
                    [disabled]="unlinking()"
                    (click)="unlink(link)"
                  >
                    <svg [appIcon]="Trash2" class="h-3.5 w-3.5"></svg>
                  </button>
                </div>
              </div>
              @if (!link.is_mock_course) {
                <app-group-student-unlocks
                  [groupId]="groupId()"
                  [courseId]="link.course_id"
                  [groupUnlocked]="link.unlocked_lesson_count"
                  [windowSkipsGate]="link.window_skips_gate"
                />
              }
            </div>
          }
        </div>
      }
    </div>
  `,
})
export class GroupCoursesPanel {
  readonly groupId = input.required<number>();

  private readonly admin = inject(AdminService);
  private readonly courses = inject(CourseService);
  private readonly toast = inject(ToastService);

  protected readonly ChevronDown = ChevronDown;
  protected readonly ChevronUp = ChevronUp;
  protected readonly Plus = Plus;
  protected readonly Trash2 = Trash2;

  protected readonly twoSkeletons = [1, 2];
  protected readonly selectPlaceholder = 'Select a course…';
  protected readonly linkingLabel = 'Linking…';

  protected readonly addOpen = signal(false);
  protected readonly selectedCourseId = signal<number | ''>('');
  protected readonly newUnlock = signal(0);
  protected readonly links = signal<GroupCourseLinkOut[]>([]);
  protected readonly isLoading = signal(true);
  protected readonly linking = signal(false);
  protected readonly updating = signal(false);
  protected readonly unlinking = signal(false);
  protected readonly countInput = UNLOCK_COUNT_INPUT;

  private readonly allCourses = signal<CourseSummary[]>([]);

  protected readonly available = computed(() => {
    const linked = new Set(this.links().map((l) => l.course_id));
    return this.allCourses().filter((c) => !linked.has(c.id));
  });

  constructor() {
    // A required input cannot be read from a constructor body, so the first fetch runs in an
    // effect — which is also what re-keys the panel if it is ever handed a different group.
    effect(() => {
      this.groupId();
      this.load();
    });
  }

  protected courseLabel(course: CourseSummary): string {
    return course.is_mock_course ? `${course.title} (Mock Tests)` : course.title;
  }

  protected unlockLabel(link: GroupCourseLinkOut): string {
    if (link.unlocked_lesson_count === 0) return 'Nothing unlocked yet';
    const of = link.total_lessons != null ? ` of ${link.total_lessons}` : '';
    return `${link.unlocked_lesson_count}${of} ${link.is_mock_course ? 'tests' : 'lessons'} unlocked`;
  }

  /** React's `enabled: addOpen` on a shared `['admin-courses']` key: fetched the first time only. */
  protected toggleAdd(): void {
    const next = !this.addOpen();
    this.addOpen.set(next);
    if (next && this.allCourses().length === 0) {
      this.courses.listMyCourses().subscribe({ next: (data) => this.allCourses.set(data) });
    }
  }

  protected setSelected(value: string): void {
    this.selectedCourseId.set(Number(value) || '');
  }

  protected setUnlock(value: string): void {
    this.newUnlock.set(Math.max(0, Number(value)));
  }

  protected link(): void {
    const courseId = this.selectedCourseId();
    if (!courseId) return;
    this.linking.set(true);
    this.admin.linkGroupCourse(this.groupId(), Number(courseId), this.newUnlock()).subscribe({
      next: () => {
        this.linking.set(false);
        this.addOpen.set(false);
        this.selectedCourseId.set('');
        this.newUnlock.set(0);
        this.load();
        this.toast.toast({ title: 'Course linked', description: 'Students are auto-enrolled.' });
      },
      error: (err: unknown) => {
        this.linking.set(false);
        this.fail(err);
      },
    });
  }

  /** The number typed into the counter, saved on Enter or when the box loses focus. */
  protected typeUnlocked(link: GroupCourseLinkOut, box: HTMLInputElement): void {
    const count = parseUnlockCount(box.value, 0, link.total_lessons);
    if (count === null || count === link.unlocked_lesson_count || this.updating()) {
      box.value = String(link.unlocked_lesson_count);
      return;
    }
    box.value = String(count);
    this.setUnlocked(link, count, box);
  }

  protected setUnlocked(link: GroupCourseLinkOut, count: number, box?: HTMLInputElement): void {
    this.updating.set(true);
    this.admin.updateGroupCourseUnlock(this.groupId(), link.course_id, Math.max(0, count)).subscribe({
      next: () => {
        this.updating.set(false);
        this.load();
      },
      error: (err: unknown) => {
        this.updating.set(false);
        if (box) box.value = String(link.unlocked_lesson_count);
        this.fail(err);
      },
    });
  }

  protected unlink(link: GroupCourseLinkOut): void {
    this.unlinking.set(true);
    this.admin.unlinkGroupCourse(this.groupId(), link.course_id).subscribe({
      next: () => {
        this.unlinking.set(false);
        this.load();
        this.toast.toast({ title: 'Course unlinked' });
      },
      error: (err: unknown) => {
        this.unlinking.set(false);
        this.fail(err);
      },
    });
  }

  private fail(err: unknown): void {
    this.toast.toast({
      variant: 'destructive',
      title: 'Error',
      description: apiErrorMessage(err, ''),
    });
  }

  private load(): void {
    this.admin.listGroupCourses(this.groupId()).subscribe({
      next: (data) => {
        this.links.set(data);
        this.isLoading.set(false);
      },
      error: () => this.isLoading.set(false),
    });
  }
}

// ── Analytics sub-panel ─────────────────────────────────────────────────────────
@Component({
  selector: 'app-group-analytics-panel',
  imports: [Icon, CourseScores, StudentSearch, StudentTotals],
  host: { class: 'block' },
  template: `
    @if (isLoading()) {
      <div class="space-y-2">
        @for (i of threeSkeletons; track i) {
          <div class="h-20 animate-pulse rounded-lg bg-muted"></div>
        }
      </div>
    } @else if (analytics().length === 0) {
      <p class="rounded-lg border border-dashed py-8 text-center text-sm text-muted-foreground">
        No data yet. Link courses and add students first.
      </p>
    } @else {
      <div class="space-y-3">
        <!-- PDF download button -->
        <div class="flex justify-end">
          <button
            type="button"
            class="inline-flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-1.5 text-xs font-medium text-red-700 transition-colors hover:bg-red-100"
            (click)="download()"
          >
            <svg [appIcon]="Download" class="h-3.5 w-3.5"></svg>
            Download 30 Worst Students (PDF)
          </button>
        </div>
        <app-student-search [(query)]="search" />
        @if (visible().length === 0) {
          <p class="rounded-lg border border-dashed py-6 text-center text-sm text-muted-foreground">
            No student matches “{{ search() }}”.
          </p>
        }
        <div class="space-y-2">
          @for (student of visible(); track student.user_id) {
            <div class="overflow-hidden rounded-lg border bg-card">
              <!-- Student header -->
              <div class="flex items-center gap-3 px-3 py-2.5">
                <div [class]="avatarClass(student)">{{ initial(student) }}</div>
                <div class="min-w-0 flex-1">
                  <p class="truncate text-sm font-medium">{{ student.full_name || dash }}</p>
                  <p class="truncate text-xs text-muted-foreground">
                    {{ student.email }}@if (student.phone) {
                      · {{ student.phone }}
                    }
                  </p>
                  <app-student-totals class="mt-1" [student]="student" />
                </div>
                <span [class]="pillClass(student)">{{ statusLabel(student) }}</span>
              </div>

              <!-- Per-course progress -->
              @if (student.courses.length === 0) {
                <div class="border-t px-3 py-2">
                  <p class="text-xs text-muted-foreground">
                    No courses linked — go to the Courses tab to link courses for this group.
                  </p>
                </div>
              } @else {
                <div [class]="courseGridClass(student)">
                  @for (c of student.courses; track c.course_id) {
                    <div class="space-y-1.5 px-3 py-2">
                      <div class="flex items-center gap-2">
                        <span [class]="dotClass(c)"></span>
                        <span class="flex-1 truncate text-xs font-medium">{{ c.course_title }}</span>
                        <span class="shrink-0 text-xs text-muted-foreground">
                          {{ activity(c) }}
                        </span>
                      </div>
                      <!-- Progress bar -->
                      <div class="flex items-center gap-2">
                        <div class="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
                          <div [class]="barClass(c)" [style.width.%]="pct(c)"></div>
                        </div>
                        <span class="shrink-0 text-xs tabular-nums text-muted-foreground">
                          {{ c.lessons_completed }}/{{ c.total_lessons }}
                          {{ c.is_mock_course ? 'tests' : 'lessons' }}
                        </span>
                      </div>
                      @if (c.current_topic) {
                        <p class="truncate text-xs text-muted-foreground">Now: {{ c.current_topic }}</p>
                      }
                      <app-course-scores [course]="c" />
                    </div>
                  }
                </div>
              }
            </div>
          }
        </div>
      </div>
    }
  `,
})
export class GroupAnalyticsPanel {
  readonly groupId = input.required<number>();
  readonly groupName = input.required<string>();

  private readonly admin = inject(AdminService);

  protected readonly Download = Download;

  protected readonly threeSkeletons = [1, 2, 3];
  protected readonly dash = '—';

  protected readonly analytics = signal<GroupAnalyticsStudent[]>([]);
  protected readonly isLoading = signal(true);
  protected readonly search = signal('');
  protected readonly visible = computed(() =>
    this.analytics().filter((s) => matchesStudent(s, this.search())),
  );

  constructor() {
    effect(() => {
      this.admin.getGroupAnalytics(this.groupId()).subscribe({
        next: (data) => {
          this.analytics.set(data);
          this.isLoading.set(false);
        },
        error: () => this.isLoading.set(false),
      });
    });
  }

  protected initial(student: GroupAnalyticsStudent): string {
    return (student.full_name || student.email).charAt(0).toUpperCase();
  }

  protected avatarClass(student: GroupAnalyticsStudent): string {
    return cn(
      'w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold text-white shrink-0',
      STATUS_COLOR[worstStatus(student.courses)],
    );
  }

  protected pillClass(student: GroupAnalyticsStudent): string {
    return cn(
      'text-xs px-2 py-0.5 rounded-full text-white font-medium shrink-0',
      STATUS_COLOR[worstStatus(student.courses)],
    );
  }

  protected statusLabel(student: GroupAnalyticsStudent): string {
    return STATUS_LABEL[worstStatus(student.courses)] ?? '';
  }

  protected courseGridClass(student: GroupAnalyticsStudent): string {
    return cn(
      'border-t grid divide-y',
      student.courses.length > 1 ? 'sm:grid-cols-2 sm:divide-y-0 sm:divide-x' : '',
    );
  }

  protected dotClass(c: StudentCourseProgress): string {
    return cn('w-1.5 h-1.5 rounded-full shrink-0', STATUS_COLOR[c.status]);
  }

  protected barClass(c: StudentCourseProgress): string {
    return cn(
      'h-full rounded-full transition-all',
      c.is_mock_course ? 'bg-indigo-500' : 'bg-primary',
    );
  }

  protected pct(c: StudentCourseProgress): number {
    return progressPct(c);
  }

  protected activity(c: StudentCourseProgress): string {
    return formatActivity(c.last_activity);
  }

  protected download(): void {
    generatePdf(this.analytics(), this.groupName());
  }
}

// ── Group row ──────────────────────────────────────────────────────────────────
type RowTab = 'students' | 'courses' | 'analytics' | 'settings';

@Component({
  selector: 'app-admin-group-row',
  imports: [GroupAnalyticsPanel, GroupCoursesPanel, Icon, ...ALERT_DIALOG],
  host: { class: 'block' },
  template: `
    <div class="overflow-hidden rounded-xl border">
      <button
        type="button"
        class="flex w-full items-center gap-3 bg-card px-4 py-3 text-left transition-colors hover:bg-muted/40"
        (click)="toggle()"
      >
        <div class="min-w-0 flex-1">
          <p class="truncate font-semibold">{{ group().name }}</p>
          <p class="truncate text-xs text-muted-foreground">{{ subtitle() }}</p>
        </div>
        <div class="flex shrink-0 items-center gap-2">
          <span [class]="statusPillClass()">{{ statusPillLabel() }}</span>
          <span class="flex items-center gap-1 text-xs text-muted-foreground">
            <svg [appIcon]="Users" class="h-3.5 w-3.5"></svg>
            {{ group().student_count }}
          </span>
          @if (open()) {
            <svg [appIcon]="ChevronUp" class="h-4 w-4 text-muted-foreground"></svg>
          } @else {
            <svg [appIcon]="ChevronDown" class="h-4 w-4 text-muted-foreground"></svg>
          }
        </div>
      </button>

      @if (open()) {
        <div class="border-t bg-muted/20">
          <!-- Tab bar -->
          <div class="flex overflow-x-auto border-b">
            @for (t of tabs; track t.id) {
              <button type="button" [class]="tabClass(t.id)" (click)="tab.set(t.id)">
                <svg [appIcon]="t.icon" class="h-3.5 w-3.5"></svg>
                {{ t.label }}
              </button>
            }
          </div>

          <div class="space-y-3 p-4">
            @if (tab() === 'students') {
              <div class="flex items-center gap-2 rounded-lg border bg-card px-3 py-2">
                <svg [appIcon]="Search" class="h-3.5 w-3.5 shrink-0 text-muted-foreground"></svg>
                <input
                  class="flex-1 bg-transparent text-sm outline-none"
                  [placeholder]="searchPlaceholder"
                  [value]="search()"
                  (input)="search.set($any($event.target).value)"
                />
                @if (search()) {
                  <button
                    type="button"
                    class="text-xs text-muted-foreground hover:text-foreground"
                    (click)="search.set('')"
                  >
                    ✕
                  </button>
                }
              </div>

              <div class="grid grid-cols-2 gap-3">
                <!-- Enrolled -->
                <div>
                  <p
                    class="mb-2 flex items-center gap-1 text-xs font-semibold uppercase text-muted-foreground"
                  >
                    <span class="inline-block h-2 w-2 rounded-full bg-emerald-500"></span>
                    Enrolled ({{ enrolledCount() }})
                  </p>
                  @if (loadingMembers()) {
                    <div class="space-y-1">
                      @for (i of twoSkeletons; track i) {
                        <div class="h-10 animate-pulse rounded-lg bg-muted"></div>
                      }
                    </div>
                  } @else if (enrolled().length === 0) {
                    <p
                      class="rounded-lg border border-dashed py-4 text-center text-xs text-muted-foreground"
                    >
                      No enrolled students
                    </p>
                  } @else {
                    <div
                      class="max-h-64 divide-y overflow-hidden overflow-y-auto rounded-lg border bg-card"
                    >
                      @for (m of enrolled(); track m.id) {
                        <div class="flex items-center gap-2 px-3 py-2">
                          <div
                            class="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-xs font-semibold text-emerald-700 dark:bg-emerald-900/40"
                          >
                            {{ initial(m) }}
                          </div>
                          <div class="min-w-0 flex-1">
                            <p class="truncate text-sm font-medium">{{ m.full_name || dash }}</p>
                            <p class="truncate text-xs text-muted-foreground">{{ m.email }}</p>
                          </div>
                          <button
                            type="button"
                            class="shrink-0 rounded p-1 text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
                            [disabled]="removing()"
                            (click)="removeStudent(m)"
                          >
                            <svg [appIcon]="UserMinus" class="h-3.5 w-3.5"></svg>
                          </button>
                        </div>
                      }
                    </div>
                  }
                </div>

                <!-- Add column -->
                <div>
                  <p
                    class="mb-2 flex items-center gap-1 text-xs font-semibold uppercase text-muted-foreground"
                  >
                    <span class="inline-block h-2 w-2 rounded-full bg-muted-foreground/40"></span>
                    Add ({{ addable().length }})
                  </p>
                  @if (addable().length === 0) {
                    <p
                      class="rounded-lg border border-dashed py-4 text-center text-xs text-muted-foreground"
                    >
                      All students enrolled
                    </p>
                  } @else {
                    <div
                      class="max-h-64 divide-y overflow-hidden overflow-y-auto rounded-lg border bg-card"
                    >
                      @for (s of addable(); track s.id) {
                        <button
                          type="button"
                          class="group flex w-full items-center gap-2 px-3 py-2 text-left transition-colors hover:bg-primary/5"
                          [disabled]="adding()"
                          (click)="addStudent(s)"
                        >
                          <div
                            class="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-semibold text-muted-foreground transition-colors group-hover:bg-primary/10 group-hover:text-primary"
                          >
                            {{ initial(s) }}
                          </div>
                          <div class="min-w-0 flex-1">
                            <p class="truncate text-sm font-medium">{{ s.full_name || dash }}</p>
                            <p class="truncate text-xs text-muted-foreground">{{ s.email }}</p>
                          </div>
                          <svg
                            [appIcon]="UserPlus"
                            class="h-3.5 w-3.5 shrink-0 text-muted-foreground transition-colors group-hover:text-primary"
                          ></svg>
                        </button>
                      }
                    </div>
                  }
                </div>
              </div>
            }

            @if (tab() === 'courses') {
              <app-group-courses-panel [groupId]="group().id" />
            }

            @if (tab() === 'analytics') {
              <app-group-analytics-panel [groupId]="group().id" [groupName]="group().name" />
            }

            @if (tab() === 'settings') {
              <div class="flex flex-wrap items-center gap-4 rounded-lg border bg-card p-4">
                @if (group().archived_at) {
                  <div class="min-w-0 flex-1">
                    <p class="text-sm font-semibold">Archived {{ archivedLabel() }}</p>
                    <p class="mt-1 text-xs text-muted-foreground">
                      Hidden from its teacher's groups list and from its students' Classes page.
                      Every student, lesson and course link is still attached.
                    </p>
                  </div>
                  <button
                    type="button"
                    class="shrink-0 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors hover:bg-muted/60 disabled:opacity-50"
                    [disabled]="archiving()"
                    (click)="setArchived(false)"
                  >
                    {{ archiving() ? 'Restoring…' : 'Restore group' }}
                  </button>
                } @else {
                  <div class="min-w-0 flex-1">
                    <p class="text-sm font-semibold">Archive this group</p>
                    <p class="mt-1 text-xs text-muted-foreground">
                      It leaves its teacher's groups list and its students' Classes page. Nothing
                      is deleted, and either of you can restore it later.
                    </p>
                  </div>
                  <button
                    type="button"
                    class="shrink-0 rounded-lg border border-destructive/30 px-3 py-1.5 text-xs font-medium text-destructive transition-colors hover:bg-destructive/10"
                    (click)="confirmOpen.set(true)"
                  >
                    Archive group
                  </button>
                }
              </div>
            }
          </div>
        </div>
      }
    </div>

    <app-alert-dialog [(open)]="confirmOpen">
      <div appAlertDialogHeader>
        <h2 appAlertDialogTitle>Archive {{ group().name }}?</h2>
        <p appAlertDialogDescription>
          The group disappears from its teacher's portal and from the Classes page of its
          {{ group().student_count }} student(s). Nothing is deleted — the roster, the lessons and
          the course link stay as they are, and it can be restored from this panel.
        </p>
      </div>
      <div appAlertDialogFooter>
        <button
          appAlertDialogCancel
          type="button"
          [disabled]="archiving()"
          (click)="confirmOpen.set(false)"
        >
          Cancel
        </button>
        <button
          appAlertDialogAction
          type="button"
          [disabled]="archiving()"
          (click)="setArchived(true)"
        >
          {{ archiving() ? 'Archiving…' : 'Archive group' }}
        </button>
      </div>
    </app-alert-dialog>
  `,
})
export class AdminGroupRow {
  readonly group = input.required<AdminGroupOut>();
  readonly allStudents = input.required<GroupStudent[]>();
  /** Add and remove invalidated `['admin-all-groups']`, so the page reloads its list. */
  readonly changed = output<void>();

  private readonly admin = inject(AdminService);
  private readonly toast = inject(ToastService);

  protected readonly ChevronDown = ChevronDown;
  protected readonly ChevronUp = ChevronUp;
  protected readonly Search = Search;
  protected readonly UserMinus = UserMinus;
  protected readonly UserPlus = UserPlus;
  protected readonly Users = Users;

  protected readonly tabs: Array<{ id: RowTab; label: string; icon: IconNode }> = [
    { id: 'students', label: 'Students', icon: Users },
    { id: 'courses', label: 'Courses', icon: GraduationCap },
    { id: 'analytics', label: 'Analytics', icon: BarChart3 },
    { id: 'settings', label: 'Settings', icon: Settings },
  ];

  protected readonly twoSkeletons = [1, 2];
  protected readonly dash = '—';
  protected readonly searchPlaceholder = 'Search students by name or email...';

  protected readonly open = signal(false);
  protected readonly tab = signal<RowTab>('students');
  protected readonly search = signal('');
  protected readonly members = signal<GroupStudent[]>([]);
  protected readonly loadingMembers = signal(false);
  protected readonly adding = signal(false);
  protected readonly removing = signal(false);
  protected readonly archiving = signal(false);
  protected readonly confirmOpen = signal(false);

  protected readonly subtitle = computed(() => {
    const g = this.group();
    const who = g.teacher_name || g.teacher_email || `Teacher #${g.teacher_id}`;
    return g.course_title ? `${who} · ${g.course_title}` : who;
  });

  protected readonly enrolledCount = computed(
    () => this.members().filter((m) => m.is_active).length,
  );

  protected readonly enrolled = computed(() =>
    this.members().filter((m) => m.is_active && matches(m, this.search())),
  );

  protected readonly addable = computed(() => {
    const memberIds = new Set(this.members().map((m) => m.id));
    return this.allStudents().filter((s) => !memberIds.has(s.id) && matches(s, this.search()));
  });

  /**
   * Archived outranks active/inactive in the pill: a group can be both at once, and archived is
   * the one that explains why nobody can see it.
   */
  protected readonly statusPillLabel = computed(() => {
    const at = this.group().archived_at;
    if (at) {
      return (
        'Archived · ' + new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
      );
    }
    return this.group().is_active ? 'Active' : 'Inactive';
  });

  protected readonly statusPillClass = computed(() =>
    cn(
      'text-xs px-2 py-0.5 rounded-full',
      this.group().archived_at
        ? 'bg-muted text-muted-foreground ring-1 ring-inset ring-border'
        : this.group().is_active
          ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-400'
          : 'bg-muted text-muted-foreground',
    ),
  );

  protected toggle(): void {
    const next = !this.open();
    this.open.set(next);
    // React's `enabled: open` on the members query — fetched the first time the row opens.
    if (next && this.members().length === 0) this.loadMembers();
  }

  protected tabClass(id: string): string {
    return cn(
      'px-3 sm:px-4 py-2 text-xs sm:text-sm font-medium flex items-center gap-1.5 border-b-2 transition-colors whitespace-nowrap',
      this.tab() === id
        ? 'border-primary text-primary'
        : 'border-transparent text-muted-foreground hover:text-foreground',
    );
  }

  /** "on Mar 12, 2026". Only read from inside the archived branch, so '' never renders. */
  protected archivedLabel(): string {
    const at = this.group().archived_at;
    if (!at) return '';
    return (
      'on ' +
      new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
    );
  }

  /**
   * Both directions through one call. The admin console posts to the *teacher* routes on
   * purpose: `getGroupOr403` lets an ADMIN past the owner check, so there is no second pair of
   * endpoints to keep in step with this one.
   */
  protected setArchived(archived: boolean): void {
    this.archiving.set(true);
    const request = archived
      ? this.admin.archiveGroup(this.group().id)
      : this.admin.restoreGroup(this.group().id);
    request.subscribe({
      next: () => {
        this.archiving.set(false);
        this.confirmOpen.set(false);
        // The page reloads the whole list, and this row may leave it — which is the point.
        this.changed.emit();
        this.toast.toast({ title: archived ? 'Group archived' : 'Group restored' });
      },
      error: (err: unknown) => {
        this.archiving.set(false);
        this.toast.toast({
          variant: 'destructive',
          title: 'Error',
          description: apiErrorMessage(
            err,
            archived ? 'Could not archive this group' : 'Could not restore this group',
          ),
        });
      },
    });
  }

  protected initial(student: GroupStudent): string {
    return (student.full_name || student.email).charAt(0).toUpperCase();
  }

  protected addStudent(student: GroupStudent): void {
    this.adding.set(true);
    this.admin.addGroupStudent(this.group().id, student.id).subscribe({
      next: (added) => {
        this.adding.set(false);
        this.search.set('');
        this.loadMembers();
        this.changed.emit();
        this.toast.toast({
          title: 'Student added',
          description: `${added.full_name || added.email} added to ${this.group().name}`,
        });
      },
      error: (err: unknown) => {
        this.adding.set(false);
        this.toast.toast({
          variant: 'destructive',
          title: 'Error',
          description: apiErrorMessage(err, 'Could not add student'),
        });
      },
    });
  }

  protected removeStudent(student: GroupStudent): void {
    this.removing.set(true);
    this.admin.removeGroupStudent(this.group().id, student.id).subscribe({
      next: () => {
        this.removing.set(false);
        this.loadMembers();
        this.changed.emit();
      },
      error: (err: unknown) => {
        this.removing.set(false);
        this.toast.toast({
          variant: 'destructive',
          title: 'Error',
          description: apiErrorMessage(err, 'Could not remove student'),
        });
      },
    });
  }

  private loadMembers(): void {
    if (this.members().length === 0) this.loadingMembers.set(true);
    this.admin.getGroupStudents(this.group().id).subscribe({
      next: (data) => {
        this.members.set(data);
        this.loadingMembers.set(false);
      },
      error: () => this.loadingMembers.set(false),
    });
  }
}

// ── Main page ──────────────────────────────────────────────────────────────────
@Component({
  selector: 'app-admin-groups-page',
  imports: [AdminGroupRow, Icon],
  host: { class: 'block space-y-6' },
  template: `
    <div>
      <h1 class="text-2xl font-bold">Teacher Groups</h1>
      <p class="mt-1 text-muted-foreground">
        Manage student enrollment, course access, and progress across all teacher classrooms
      </p>
    </div>

    <div class="flex items-center gap-3">
      <div class="relative max-w-xs flex-1">
        <svg
          [appIcon]="Search"
          class="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
        ></svg>
        <input
          class="h-9 w-full rounded-lg border bg-background pl-8 pr-3 text-sm focus:outline-none focus:ring-2 focus:ring-primary/30"
          [placeholder]="filterPlaceholder"
          [value]="filterTeacher()"
          (input)="filterTeacher.set($any($event.target).value)"
        />
      </div>
      <div class="flex rounded-lg border p-0.5">
        <button type="button" [class]="viewClass('active')" (click)="view.set('active')">
          Active
        </button>
        <button type="button" [class]="viewClass('archived')" (click)="view.set('archived')">
          <svg [appIcon]="Archive" class="h-3.5 w-3.5"></svg>
          Archived
          @if (archivedCount() > 0) {
            <span class="rounded-full bg-muted px-1.5 text-[11px]">{{ archivedCount() }}</span>
          }
        </button>
      </div>
      <span class="text-sm text-muted-foreground">{{ countLabel() }}</span>
    </div>

    @if (loadingGroups()) {
      <div class="space-y-3">
        @for (i of fourSkeletons; track i) {
          <div class="h-16 animate-pulse rounded-xl bg-muted"></div>
        }
      </div>
    } @else if (filtered().length === 0) {
      <div class="rounded-2xl border-2 border-dashed py-16 text-center">
        <svg [appIcon]="Users" class="mx-auto mb-3 h-10 w-10 text-muted-foreground"></svg>
        <h3 class="text-lg font-semibold">No groups found</h3>
        <p class="mt-1 text-sm text-muted-foreground">
          {{
            view() === 'archived'
              ? 'Nothing has been archived yet.'
              : 'Teachers create groups from their portal.'
          }}
        </p>
      </div>
    } @else {
      <div class="space-y-3">
        @for (g of filtered(); track g.id) {
          <app-admin-group-row [group]="g" [allStudents]="allStudents()" (changed)="loadGroups()" />
        }
      </div>
    }
  `,
})
export class AdminGroupsPage {
  private readonly admin = inject(AdminService);

  protected readonly Archive = Archive;
  protected readonly Search = Search;
  protected readonly Users = Users;

  protected readonly fourSkeletons = [1, 2, 3, 4];
  protected readonly filterPlaceholder = 'Filter by teacher...';

  protected readonly filterTeacher = signal('');
  protected readonly view = signal<'active' | 'archived'>('active');
  protected readonly groups = signal<AdminGroupOut[]>([]);
  protected readonly allStudents = signal<GroupStudent[]>([]);
  protected readonly loadingGroups = signal(true);

  protected readonly archivedCount = computed(
    () => this.groups().filter((g) => g.archived_at !== null).length,
  );

  /**
   * The archive split comes first, so the teacher search never reaches across it — an admin
   * hunting for a live group should not be handed one that was put away months ago.
   */
  protected readonly filtered = computed(() => {
    const wantArchived = this.view() === 'archived';
    const inView = this.groups().filter((g) => (g.archived_at !== null) === wantArchived);
    const needle = this.filterTeacher().toLowerCase();
    if (!needle) return inView;
    return inView.filter(
      (g) =>
        !!g.teacher_name?.toLowerCase().includes(needle) ||
        !!g.teacher_email?.toLowerCase().includes(needle),
    );
  });

  protected readonly countLabel = computed(() => {
    const n = this.filtered().length;
    const noun = `${n} group${n !== 1 ? 's' : ''}`;
    return this.view() === 'archived' ? `${noun} archived` : noun;
  });

  protected viewClass(v: 'active' | 'archived'): string {
    return cn(
      'flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition-colors',
      this.view() === v
        ? 'bg-primary/10 text-primary'
        : 'text-muted-foreground hover:text-foreground',
    );
  }

  constructor() {
    this.loadGroups();
    this.admin.listAllStudents().subscribe({ next: (data) => this.allStudents.set(data) });
  }

  protected loadGroups(): void {
    // `true`: the console owns both halves of the switch, so it asks for everything once and
    // splits the list locally rather than refetching on every toggle.
    this.admin.listAllGroups(true).subscribe({
      next: (data) => {
        this.groups.set(data);
        this.loadingGroups.set(false);
      },
      error: () => this.loadingGroups.set(false),
    });
  }
}

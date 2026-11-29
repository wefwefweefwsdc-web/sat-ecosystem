import { Component, computed, effect, inject, input, signal } from '@angular/core';
import { forkJoin, of } from 'rxjs';
import {
  ChevronDown,
  ChevronUp,
  ClipboardList,
  Download,
  GraduationCap,
  School,
  Search,
  Target,
  TrendingUp,
  Users,
} from 'lucide';
import { Icon } from '@ui';
import { AdminService, type AdminCounselor } from '@core/admin';
import type { ClassStudent, CounselorClass } from '@core/counselor';
import { cn } from '../../lib/utils';
import { esc, openPrintWindow, reportHeader, th } from './print-pdf';

/**
 * `/admin/counselors` — the head counselors, their classes and their students.
 *
 * New ground: the React back office had no such page, so nothing here is a port. What it is
 * instead is a window onto the counselor portal: every class and every roster comes from the
 * routes in `api/src/modules/counselor/admin.ts`, which build their answers with the portal's
 * own `stats.ts`. An admin therefore reads the same numbers the counselor reads, and the two
 * cannot drift apart as the read model changes.
 *
 * The shape follows `groups-admin-page.ts` deliberately — an admin who can work one section can
 * work the other: a filterable list of expandable rows, each row loading its detail on first
 * open, each level printable through the shared `print-pdf.ts`.
 */

const dash = '—';

/** Minutes are what the API stores; hours are what a person reads. */
function hours(minutes: number): string {
  return `${(minutes / 60).toFixed(1)}h`;
}

function shortDate(value: string | null): string {
  if (!value) return dash;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return dash;
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

function counselorMatches(c: AdminCounselor, needle: string): boolean {
  if (!needle) return true;
  const n = needle.toLowerCase();
  return (
    !!c.full_name?.toLowerCase().includes(n) ||
    c.email.toLowerCase().includes(n) ||
    !!c.phone?.toLowerCase().includes(n)
  );
}

// ── The two reports ─────────────────────────────────────────────────────────────

/** The general report: every counselor on one page, in the order the list shows them. */
function generalReport(rows: AdminCounselor[]): string {
  const body = rows
    .map(
      (c, i) => `
          <tr style="background:${i % 2 === 0 ? '#ffffff' : '#f9fafb'};">
            <td style="padding:8px 10px;text-align:center;font-size:12px;font-weight:700;color:#9ca3af;border-bottom:1px solid #e5e7eb;">${i + 1}</td>
            <td style="padding:8px 10px;border-bottom:1px solid #e5e7eb;">
              <div style="font-size:13px;font-weight:600;color:#111827;">${esc(c.full_name) || '—'}</div>
              <div style="font-size:11px;color:#6b7280;margin-top:1px;">${esc(c.email)}</div>
              <div style="font-size:11px;color:#374151;margin-top:1px;">${esc(c.phone) || '—'}</div>
            </td>
            <td style="padding:8px 10px;text-align:center;border-bottom:1px solid #e5e7eb;">
              <span style="display:inline-block;padding:2px 8px;border-radius:12px;background:${c.is_active ? '#10b981' : '#f87171'};color:#fff;font-size:10px;font-weight:600;">${c.is_active ? 'Active' : 'Disabled'}</span>
            </td>
            <td style="padding:8px 10px;text-align:center;font-size:12px;border-bottom:1px solid #e5e7eb;">${c.active_class_count} / ${c.class_count}</td>
            <td style="padding:8px 10px;text-align:center;font-size:12px;border-bottom:1px solid #e5e7eb;">${c.student_count}</td>
            <td style="padding:8px 10px;text-align:center;font-size:12px;font-weight:600;color:#1e3a5f;border-bottom:1px solid #e5e7eb;">${c.active_student_count}</td>
            <td style="padding:8px 10px;text-align:center;font-size:11px;color:#6b7280;border-bottom:1px solid #e5e7eb;">${shortDate(c.created_at)}</td>
          </tr>`,
    )
    .join('');

  const totals = rows.reduce(
    (acc, c) => ({
      classes: acc.classes + c.active_class_count,
      students: acc.students + c.student_count,
      active: acc.active + c.active_student_count,
    }),
    { classes: 0, students: 0, active: 0 },
  );

  return `
      ${reportHeader('Head Counselors', `${rows.length} counselor${rows.length === 1 ? '' : 's'}`, [
        `Live classes: ${totals.classes}`,
        `Students: ${totals.students} (${totals.active} with a paid plan)`,
      ])}
      <table style="width:100%;border-collapse:collapse;font-size:12px;">
        <thead>
          <tr>
            ${th('#', 'center', '36px')}
            ${th('Counselor')}
            ${th('Status', 'center', '80px')}
            ${th('Classes', 'center', '80px')}
            ${th('Students', 'center', '80px')}
            ${th('Paid', 'center', '70px')}
            ${th('Joined', 'center', '110px')}
          </tr>
        </thead>
        <tbody>${body}</tbody>
      </table>`;
}

/** One class's roster as a table. Used once per class in the per-counselor report. */
function rosterTable(cls: CounselorClass, students: ClassStudent[]): string {
  const rows = students
    .map(
      (s, i) => `
          <tr style="background:${i % 2 === 0 ? '#ffffff' : '#f9fafb'};">
            <td style="padding:6px 10px;text-align:center;font-size:11px;font-weight:700;color:#9ca3af;border-bottom:1px solid #e5e7eb;">${i + 1}</td>
            <td style="padding:6px 10px;border-bottom:1px solid #e5e7eb;">
              <div style="font-size:12px;font-weight:600;color:#111827;">${esc(s.full_name) || '—'}</div>
              <div style="font-size:10px;color:#6b7280;">${esc(s.email)}</div>
              <div style="font-size:10px;color:#374151;">${esc(s.phone) || '—'}</div>
            </td>
            <td style="padding:6px 10px;text-align:center;border-bottom:1px solid #e5e7eb;">
              <span style="display:inline-block;padding:2px 8px;border-radius:12px;background:${s.subscription_active ? '#10b981' : '#f87171'};color:#fff;font-size:10px;font-weight:600;">${s.subscription_active ? 'Paid' : 'Free'}</span>
            </td>
            <td style="padding:6px 10px;text-align:center;font-size:12px;border-bottom:1px solid #e5e7eb;">${s.tests_taken}</td>
            <td style="padding:6px 10px;text-align:center;font-size:12px;border-bottom:1px solid #e5e7eb;">${s.mock_tests_completed}</td>
            <td style="padding:6px 10px;text-align:center;font-size:12px;font-weight:600;color:#1e3a5f;border-bottom:1px solid #e5e7eb;">${s.latest_score ?? '—'}</td>
            <td style="padding:6px 10px;text-align:center;font-size:12px;border-bottom:1px solid #e5e7eb;">${s.average_score ?? '—'}</td>
            <td style="padding:6px 10px;text-align:center;font-size:12px;border-bottom:1px solid #e5e7eb;">${hours(s.study_time_minutes)}</td>
            <td style="padding:6px 10px;text-align:center;font-size:12px;border-bottom:1px solid #e5e7eb;">${s.current_streak}</td>
            <td style="padding:6px 10px;text-align:center;font-size:12px;border-bottom:1px solid #e5e7eb;">${s.productivity_score}</td>
            <td style="padding:6px 10px;text-align:center;font-size:11px;color:#6b7280;border-bottom:1px solid #e5e7eb;">${shortDate(s.last_activity)}</td>
          </tr>`,
    )
    .join('');

  const empty = `
          <tr><td colspan="11" style="padding:14px;text-align:center;font-size:12px;color:#9ca3af;border-bottom:1px solid #e5e7eb;">No students in this class</td></tr>`;

  return `
      <div style="margin-top:22px;page-break-inside:avoid;">
        <div style="display:flex;align-items:baseline;gap:10px;margin-bottom:6px;">
          <div style="font-size:14px;font-weight:700;color:#1e3a5f;">${esc(cls.name)}</div>
          <div style="font-size:11px;color:#6b7280;">Join code ${esc(cls.join_code)} &nbsp;·&nbsp; ${cls.member_count} member${cls.member_count === 1 ? '' : 's'}, ${cls.active_member_count} paid &nbsp;·&nbsp; avg ${cls.avg_latest_score ?? '—'} over ${cls.total_tests_taken} test${cls.total_tests_taken === 1 ? '' : 's'}${cls.is_active ? '' : ' &nbsp;·&nbsp; ARCHIVED'}</div>
        </div>
        <table style="width:100%;border-collapse:collapse;font-size:12px;">
          <thead>
            <tr>
              ${th('#', 'center', '30px')}
              ${th('Student')}
              ${th('Plan', 'center', '60px')}
              ${th('Tests', 'center', '54px')}
              ${th('Mock', 'center', '54px')}
              ${th('Latest', 'center', '60px')}
              ${th('Avg', 'center', '54px')}
              ${th('Study', 'center', '60px')}
              ${th('Streak', 'center', '56px')}
              ${th('Prod.', 'center', '56px')}
              ${th('Last seen', 'center', '96px')}
            </tr>
          </thead>
          <tbody>${rows || empty}</tbody>
        </table>
      </div>`;
}

/** The per-counselor report: the counselor's banner, then one roster table per class. */
function counselorReport(
  counselor: AdminCounselor,
  classes: Array<{ cls: CounselorClass; students: ClassStudent[] }>,
): string {
  const tables = classes.map((c) => rosterTable(c.cls, c.students)).join('');
  const none = `
      <div style="margin-top:22px;font-size:12px;color:#9ca3af;">This counselor has no classes yet.</div>`;

  return `
      ${reportHeader(counselor.full_name || counselor.email, 'Head Counselor Report', [
        `${counselor.email}${counselor.phone ? ` · ${counselor.phone}` : ''}`,
        `${counselor.active_class_count} live class${counselor.active_class_count === 1 ? '' : 'es'} · ${counselor.student_count} students`,
      ])}
      ${tables || none}`;
}

// ── One class, expanded ─────────────────────────────────────────────────────────

@Component({
  selector: 'app-admin-counselor-class-panel',
  host: { class: 'block' },
  template: `
    @if (loading()) {
      <div class="space-y-1 p-3">
        @for (i of threeSkeletons; track i) {
          <div class="h-9 animate-pulse rounded-lg bg-muted"></div>
        }
      </div>
    } @else if (students().length === 0) {
      <p class="px-3 py-6 text-center text-xs text-muted-foreground">No students in this class</p>
    } @else {
      <div class="overflow-x-auto">
        <table class="w-full min-w-[820px] text-sm">
          <thead class="bg-muted/40 text-left text-xs uppercase text-muted-foreground">
            <tr>
              <th class="px-3 py-2 font-semibold">Student</th>
              <th class="px-3 py-2 text-center font-semibold">Plan</th>
              <th class="px-3 py-2 text-center font-semibold">Tests</th>
              <th class="px-3 py-2 text-center font-semibold">Mock</th>
              <th class="px-3 py-2 text-center font-semibold">Latest</th>
              <th class="px-3 py-2 text-center font-semibold">Avg</th>
              <th class="px-3 py-2 text-center font-semibold">Study</th>
              <th class="px-3 py-2 text-center font-semibold">Streak</th>
              <th class="px-3 py-2 text-center font-semibold">Prod.</th>
              <th class="px-3 py-2 text-center font-semibold">Last seen</th>
            </tr>
          </thead>
          <tbody class="divide-y">
            @for (s of students(); track s.student_id) {
              <tr [class]="rowClass(s)">
                <td class="px-3 py-2">
                  <p class="font-medium">{{ s.full_name || dash }}</p>
                  <p class="text-xs text-muted-foreground">{{ s.email }}</p>
                </td>
                <td class="px-3 py-2 text-center">
                  <span [class]="planClass(s)">{{ s.subscription_active ? 'Paid' : 'Free' }}</span>
                </td>
                <td class="px-3 py-2 text-center">{{ s.tests_taken }}</td>
                <td class="px-3 py-2 text-center font-semibold text-brand-700">
                  {{ s.mock_tests_completed }}
                </td>
                <td class="px-3 py-2 text-center font-semibold">{{ s.latest_score ?? dash }}</td>
                <td class="px-3 py-2 text-center">{{ s.average_score ?? dash }}</td>
                <td class="px-3 py-2 text-center">{{ study(s) }}</td>
                <td class="px-3 py-2 text-center">{{ s.current_streak }}</td>
                <td class="px-3 py-2 text-center">{{ s.productivity_score }}</td>
                <td class="px-3 py-2 text-center text-xs text-muted-foreground">
                  {{ seen(s) }}
                </td>
              </tr>
            }
          </tbody>
        </table>
      </div>
    }
  `,
})
export class AdminCounselorClassPanel {
  private readonly admin = inject(AdminService);

  readonly counselorId = input.required<number>();
  readonly cls = input.required<CounselorClass>();

  protected readonly dash = dash;
  protected readonly threeSkeletons = [1, 2, 3];
  protected readonly students = signal<ClassStudent[]>([]);
  protected readonly loading = signal(true);

  constructor() {
    // The panel is mounted only while its class is open, so an effect keyed on the inputs is
    // the whole lifecycle: mount fetches, unmount forgets. Reopening refetches, which is what
    // an admin watching a class fill up expects.
    effect((onCleanup) => {
      const classId = this.cls().id;
      const counselorId = this.counselorId();
      let live = true;
      onCleanup(() => (live = false));
      this.loading.set(true);
      this.admin.getCounselorClassStudents(counselorId, classId).subscribe({
        next: (rows) => {
          if (!live) return;
          this.students.set(rows);
          this.loading.set(false);
        },
        error: () => live && this.loading.set(false),
      });
    });
  }

  protected study(s: ClassStudent): string {
    return hours(s.study_time_minutes);
  }

  protected seen(s: ClassStudent): string {
    return shortDate(s.last_activity);
  }

  protected rowClass(s: ClassStudent): string {
    return cn('transition-colors', s.subscription_active ? 'hover:bg-muted/30' : 'opacity-60');
  }

  protected planClass(s: ClassStudent): string {
    return cn(
      'rounded-full px-2 py-0.5 text-[11px] font-semibold',
      s.subscription_active
        ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400'
        : 'bg-muted text-muted-foreground',
    );
  }
}

// ── One counselor, expanded ─────────────────────────────────────────────────────

@Component({
  selector: 'app-admin-counselor-row',
  imports: [AdminCounselorClassPanel, Icon],
  host: { class: 'block' },
  template: `
    <div class="overflow-hidden rounded-xl border">
      <button
        type="button"
        class="flex w-full items-center gap-3 bg-card px-4 py-3 text-left transition-colors hover:bg-muted/40"
        (click)="toggle()"
      >
        <div
          class="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-brand-100 text-sm font-bold text-brand-800 dark:bg-brand-900/40 dark:text-brand-100"
        >
          {{ initial() }}
        </div>
        <div class="min-w-0 flex-1">
          <p class="truncate font-semibold">{{ counselor().full_name || counselor().email }}</p>
          <p class="truncate text-xs text-muted-foreground">{{ subtitle() }}</p>
        </div>
        <div class="flex shrink-0 items-center gap-2">
          @if (!counselor().is_active) {
            <span
              class="rounded-full bg-red-100 px-2 py-0.5 text-[11px] font-semibold text-red-600 dark:bg-red-900/30 dark:text-red-400"
            >
              Disabled
            </span>
          }
          <span class="flex items-center gap-1 text-xs text-muted-foreground">
            <svg [appIcon]="School" class="h-3.5 w-3.5"></svg>
            {{ counselor().active_class_count }}
          </span>
          <span class="flex items-center gap-1 text-xs text-muted-foreground">
            <svg [appIcon]="Users" class="h-3.5 w-3.5"></svg>
            {{ counselor().student_count }}
          </span>
          @if (open()) {
            <svg [appIcon]="ChevronUp" class="h-4 w-4 text-muted-foreground"></svg>
          } @else {
            <svg [appIcon]="ChevronDown" class="h-4 w-4 text-muted-foreground"></svg>
          }
        </div>
      </button>

      @if (open()) {
        <div class="space-y-3 border-t bg-muted/20 p-4">
          <div class="flex flex-wrap items-center gap-2">
            <button
              type="button"
              class="flex items-center gap-1.5 rounded-lg border bg-card px-3 py-1.5 text-xs font-medium transition-colors hover:bg-muted disabled:opacity-50"
              [disabled]="printing()"
              (click)="print()"
            >
              <svg [appIcon]="Download" class="h-3.5 w-3.5"></svg>
              {{ printing() ? 'Preparing…' : 'Download PDF' }}
            </button>
            <label class="flex items-center gap-1.5 text-xs text-muted-foreground">
              <input
                type="checkbox"
                class="h-3.5 w-3.5 rounded border"
                [checked]="includeArchived()"
                (change)="setArchived($any($event.target).checked)"
              />
              Show archived classes
            </label>
          </div>

          @if (loading()) {
            <div class="space-y-2">
              @for (i of twoSkeletons; track i) {
                <div class="h-12 animate-pulse rounded-lg bg-muted"></div>
              }
            </div>
          } @else if (classes().length === 0) {
            <p class="rounded-lg border border-dashed py-8 text-center text-sm text-muted-foreground">
              This counselor has no classes yet.
            </p>
          } @else {
            <div class="space-y-2">
              @for (c of classes(); track c.id) {
                <div class="overflow-hidden rounded-lg border bg-card">
                  <button
                    type="button"
                    class="flex w-full items-center gap-3 px-3 py-2.5 text-left transition-colors hover:bg-muted/40"
                    (click)="toggleClass(c.id)"
                  >
                    <div class="min-w-0 flex-1">
                      <p class="truncate text-sm font-semibold">
                        {{ c.name }}
                        @if (!c.is_active) {
                          <span class="ml-1 text-[11px] font-normal text-muted-foreground">
                            (archived)
                          </span>
                        }
                      </p>
                      <p class="truncate text-xs text-muted-foreground">
                        Code {{ c.join_code }} · {{ c.member_count }} a'zo ·
                        {{ c.active_member_count }} paid
                      </p>
                    </div>
                    <span class="hidden shrink-0 items-center gap-1 text-xs sm:flex">
                      <svg [appIcon]="Target" class="h-3.5 w-3.5 text-muted-foreground"></svg>
                      <span class="font-semibold text-brand-700">
                        {{ c.avg_latest_score ?? dash }}
                      </span>
                    </span>
                    <span class="hidden shrink-0 items-center gap-1 text-xs sm:flex">
                      <svg
                        [appIcon]="ClipboardList"
                        class="h-3.5 w-3.5 text-muted-foreground"
                      ></svg>
                      <span class="font-semibold text-brand-700">{{ c.total_tests_taken }}</span>
                    </span>
                    @if (openClasses().has(c.id)) {
                      <svg [appIcon]="ChevronUp" class="h-4 w-4 text-muted-foreground"></svg>
                    } @else {
                      <svg [appIcon]="ChevronDown" class="h-4 w-4 text-muted-foreground"></svg>
                    }
                  </button>
                  @if (openClasses().has(c.id)) {
                    <div class="border-t">
                      <app-admin-counselor-class-panel
                        [counselorId]="counselor().id"
                        [cls]="c"
                      />
                    </div>
                  }
                </div>
              }
            </div>
          }
        </div>
      }
    </div>
  `,
})
export class AdminCounselorRow {
  private readonly admin = inject(AdminService);

  readonly counselor = input.required<AdminCounselor>();

  protected readonly ChevronDown = ChevronDown;
  protected readonly ChevronUp = ChevronUp;
  protected readonly ClipboardList = ClipboardList;
  protected readonly Download = Download;
  protected readonly School = School;
  protected readonly Target = Target;
  protected readonly Users = Users;

  protected readonly dash = dash;
  protected readonly twoSkeletons = [1, 2];

  protected readonly open = signal(false);
  protected readonly loading = signal(false);
  protected readonly printing = signal(false);
  protected readonly includeArchived = signal(false);
  protected readonly classes = signal<CounselorClass[]>([]);
  protected readonly openClasses = signal<ReadonlySet<number>>(new Set());

  protected readonly initial = computed(() => {
    const c = this.counselor();
    return (c.full_name || c.email).charAt(0).toUpperCase();
  });

  protected readonly subtitle = computed(() => {
    const c = this.counselor();
    const parts = [c.email];
    if (c.phone) parts.push(c.phone);
    parts.push(`${c.active_student_count} of ${c.student_count} on a paid plan`);
    return parts.join(' · ');
  });

  protected toggle(): void {
    const next = !this.open();
    this.open.set(next);
    if (next && this.classes().length === 0) this.load();
  }

  protected setArchived(on: boolean): void {
    this.includeArchived.set(on);
    // The archived classes are a different list, not a filter over this one: the API hides them
    // unless asked, so the toggle refetches rather than filtering what is already here.
    this.openClasses.set(new Set());
    this.load();
  }

  protected toggleClass(classId: number): void {
    this.openClasses.update((open) => {
      const next = new Set(open);
      if (!next.delete(classId)) next.add(classId);
      return next;
    });
  }

  private load(): void {
    this.loading.set(true);
    this.admin.listCounselorClasses(this.counselor().id, this.includeArchived()).subscribe({
      next: (rows) => {
        this.classes.set(rows);
        this.loading.set(false);
      },
      error: () => this.loading.set(false),
    });
  }

  /**
   * The per-counselor report needs every class's roster at once, so this is the one place a
   * barrier is right: `forkJoin` over the classes on screen, then one document.
   */
  protected print(): void {
    const counselor = this.counselor();
    const classes = this.classes();
    this.printing.set(true);
    const rosters = classes.length
      ? forkJoin(classes.map((c) => this.admin.getCounselorClassStudents(counselor.id, c.id)))
      : of([] as ClassStudent[][]);
    rosters.subscribe({
      next: (lists) => {
        this.printing.set(false);
        openPrintWindow(
          `Counselor — ${counselor.full_name || counselor.email}`,
          counselorReport(
            counselor,
            classes.map((cls, i) => ({ cls, students: lists[i] ?? [] })),
          ),
        );
      },
      error: () => this.printing.set(false),
    });
  }
}

// ── The page ────────────────────────────────────────────────────────────────────

@Component({
  selector: 'app-admin-counselors-page',
  imports: [AdminCounselorRow, Icon],
  host: { class: 'block space-y-6' },
  template: `
    <div class="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h1 class="text-2xl font-bold">Head Counselors</h1>
        <p class="mt-1 text-muted-foreground">
          Every counselor, the classes they run and how their students are doing
        </p>
      </div>
      <button
        type="button"
        class="flex items-center gap-1.5 rounded-lg bg-brand-800 px-3 py-2 text-sm font-medium text-white transition-colors hover:bg-brand-700 disabled:opacity-50"
        [disabled]="filtered().length === 0"
        (click)="printGeneral()"
      >
        <svg [appIcon]="Download" class="h-4 w-4"></svg>
        General PDF
      </button>
    </div>

    <div class="grid grid-cols-2 gap-3 sm:grid-cols-4">
      @for (t of tiles(); track t.label) {
        <div class="rounded-xl border bg-card p-4">
          <div class="flex items-center gap-2">
            <span [class]="t.wrap">
              <svg [appIcon]="t.icon" class="h-4 w-4 text-white"></svg>
            </span>
            <span class="text-xs font-medium text-muted-foreground">{{ t.label }}</span>
          </div>
          <p class="mt-2 text-2xl font-bold">{{ t.value }}</p>
        </div>
      }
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
          [value]="filter()"
          (input)="filter.set($any($event.target).value)"
        />
      </div>
      <span class="text-sm text-muted-foreground">{{ countLabel() }}</span>
    </div>

    @if (loading()) {
      <div class="space-y-3">
        @for (i of fourSkeletons; track i) {
          <div class="h-16 animate-pulse rounded-xl bg-muted"></div>
        }
      </div>
    } @else if (filtered().length === 0) {
      <div class="rounded-2xl border-2 border-dashed py-16 text-center">
        <svg [appIcon]="GraduationCap" class="mx-auto mb-3 h-10 w-10 text-muted-foreground"></svg>
        <h3 class="text-lg font-semibold">No counselors found</h3>
        <p class="mt-1 text-sm text-muted-foreground">
          {{
            counselors().length === 0
              ? 'Give a user the head counselor role from the Users page.'
              : 'Nobody matches that search.'
          }}
        </p>
      </div>
    } @else {
      <div class="space-y-3">
        @for (c of filtered(); track c.id) {
          <app-admin-counselor-row [counselor]="c" />
        }
      </div>
    }
  `,
})
export class AdminCounselorsPage {
  private readonly admin = inject(AdminService);

  protected readonly Download = Download;
  protected readonly GraduationCap = GraduationCap;
  protected readonly Search = Search;

  protected readonly fourSkeletons = [1, 2, 3, 4];
  protected readonly filterPlaceholder = 'Filter by name, email or phone...';

  protected readonly filter = signal('');
  protected readonly counselors = signal<AdminCounselor[]>([]);
  protected readonly loading = signal(true);

  protected readonly filtered = computed(() => {
    const needle = this.filter();
    return this.counselors().filter((c) => counselorMatches(c, needle));
  });

  protected readonly countLabel = computed(() => {
    const n = this.filtered().length;
    return `${n} counselor${n === 1 ? '' : 's'}`;
  });

  /**
   * The tiles sum the filtered list, not the whole one — with a search active the header should
   * describe what is on screen rather than quietly reporting the platform total.
   */
  protected readonly tiles = computed(() => {
    const rows = this.filtered();
    const sum = (pick: (c: AdminCounselor) => number) => rows.reduce((n, c) => n + pick(c), 0);
    return [
      {
        label: 'Counselors',
        value: rows.length,
        icon: GraduationCap,
        wrap: 'flex h-7 w-7 items-center justify-center rounded-lg bg-brand-800',
      },
      {
        label: 'Live classes',
        value: sum((c) => c.active_class_count),
        icon: School,
        wrap: 'flex h-7 w-7 items-center justify-center rounded-lg bg-brand-700',
      },
      {
        label: 'Students',
        value: sum((c) => c.student_count),
        icon: Users,
        wrap: 'flex h-7 w-7 items-center justify-center rounded-lg bg-brand-600',
      },
      {
        label: 'On a paid plan',
        value: sum((c) => c.active_student_count),
        icon: TrendingUp,
        wrap: 'flex h-7 w-7 items-center justify-center rounded-lg bg-emerald-600',
      },
    ];
  });

  constructor() {
    this.admin.listCounselors().subscribe({
      next: (rows) => {
        this.counselors.set(rows);
        this.loading.set(false);
      },
      error: () => this.loading.set(false),
    });
  }

  protected printGeneral(): void {
    openPrintWindow('Head Counselors', generalReport(this.filtered()));
  }
}

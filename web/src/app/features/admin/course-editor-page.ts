import {
  CdkDrag,
  CdkDragHandle,
  CdkDropList,
  moveItemInArray,
  type CdkDragDrop,
} from '@angular/cdk/drag-drop';
import { Component, DestroyRef, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { forkJoin, type Observable } from 'rxjs';
import { Router } from '@angular/router';
import {
  BarChart2,
  Bot,
  BookOpen,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronUp,
  ClipboardList,
  Clock,
  Copy,
  Edit2,
  FileUp,
  FolderInput,
  GripVertical,
  Pencil,
  PenLine,
  Plus,
  Search,
  Trash2,
  UserMinus,
  UserPlus,
  Users,
  Video,
  X,
} from 'lucide';
import { Badge, Button, DIALOG, Icon, Input, Switch, Textarea, ToastService } from '@ui';
import { AdminService, type AdminGroupOut } from '@core/admin';
import { apiErrorMessage } from '@core/api/api-error';
import {
  CourseService,
  type CourseDetail,
  type CourseEnrollment,
  type LessonResponse,
  type PoolQuestion,
  type TopicDetail,
  type TopicSummary,
} from '@core/courses';
import type { Question, Test } from '@core/exam/exam.types';
import type { GroupStudent } from '@core/teacher';
import { TestService } from '@core/tests';
import { HomeworkStatsService, type HomeworkStatsResponse } from '@core/homework';
import { HomeworkStatsTable } from '../shared/homework-stats-table';
import { cn } from '@lib/utils';
import { CourseTopicOrdersPanel } from './course-topic-orders';
import { CourseUnitTestsPanel } from './course-unit-tests';
import { QuestionEditor, type ExtendedQuestion } from './test-builder/question-editor';

/**
 * Port of frontend/src/pages/admin/CourseEditorPage.tsx — `/admin/courses/:courseId`, where an
 * admin builds one course: rename it, reorder its topics, and inside each topic add lessons,
 * fill the homework question pool (by id, by pasted JSON, from a PDF, or from an AI dump) and
 * enroll students.
 *
 * Two React libraries are gone and one behaviour is worth naming:
 *
 *  - `@dnd-kit` is the CDK drag-drop already used by the test builder. dnd-kit needed a
 *    `useSortable` hook per row to hand back transform/transition styles; `cdkDrag` does that
 *    itself, so the sortable wrappers shrink to a `cdkDragHandle` on the grip button.
 *  - React Query's `enabled` flag becomes an effect per panel: the topic detail loads when the
 *    row opens, the pool when the pool tab is picked, the enrollments when that tab is picked.
 *
 * A drag writes the new numbering back — only a topic or lesson whose `order_index` no longer
 * matches its position is PATCHed — and renumbers the local copy to match, so a second drag
 * compares against what was just saved. (React left the local copy stale, so a second drag
 * skipped rows it thought were already in place and the stored order drifted from the screen.)
 * A failed save says so and reloads, rather than leaving a screen the database disagrees with.
 * New topics and lessons go to the end: `order_index` one past the largest.
 */

type TopicTab = 'lessons' | 'pool' | 'stats' | 'enrollments';

/** One past the largest `order_index` in the list: where a new topic or lesson goes, the end. */
function nextPosition(items: readonly { order_index: number }[]): number {
  return items.reduce((max, item) => Math.max(max, item.order_index + 1), 0);
}

/**
 * The prompt an admin copies into ChatGPT or Claude. It lives out here rather than in a
 * template because the component template is a TypeScript template literal and this string
 * carries both `{` and backslash escapes that an Angular template would try to parse.
 * Copied verbatim from CourseEditorPage.tsx:1020.
 */
const AI_PROMPT = `You are a SAT question formatter. Convert the SAT questions from the attached file into a JSON array.

Output ONLY valid JSON — no markdown, no explanations, no code blocks. Start with [ and end with ].

Each question object must have these fields:
- "question_text": (string) full question prompt, no question number prefix
- "question_type": (string) one of: "multiple_choice" | "multiple_choice_math" | "student_produced_response"
- "options": for MCQ: [{"id":"A","text":"..."},{"id":"B","text":"..."},{"id":"C","text":"..."},{"id":"D","text":"..."}]. For grid-in: null
- "correct_answer": array of strings — e.g. ["A"] for MCQ, or ["4","8/2","4.0"] for grid-in (include all equivalent forms)
- "difficulty": "easy" | "medium" | "hard"
- "domain": one of "algebra" | "advanced_math" | "problem_solving_data_analysis" | "geometry_trigonometry" | "craft_and_structure" | "information_and_ideas" | "standard_english_conventions" | "expression_of_ideas" — or null
- "explanation": step-by-step solution as a string, or null
- "passage_text": if the question references a reading passage, include the full passage text here. Questions sharing the same passage must have identical "passage_text" values. Use null if no passage.

Rules:
- SAT Reading/Writing MCQ → "multiple_choice"
- SAT Math MCQ → "multiple_choice_math"
- SAT Math grid-in (student-produced response) → "student_produced_response"
- Use LaTeX notation for math expressions: \\( x^2 \\) for inline, \\[ \\frac{1}{2} \\] for display`;

/** The grip that starts a drag. Shared by the topic wrapper and the lesson row. */
const GRIP_CLASS =
  'cursor-grab active:cursor-grabbing text-muted-foreground opacity-0 group-hover:opacity-60 ' +
  'hover:!opacity-100 transition-opacity p-1 rounded touch-none';

// ── Mock Course special panel ─────────────────────────────────────────────────

/**
 * Port of CourseEditorPage.tsx:31 `MockCoursePanel`. A mock course is a folder: no topics, just
 * the tests carrying the "Mock Course Folder" flag that are filed in it (`tests.mock_course_id`;
 * unfiled ones live in the oldest mock course). It swaps the topic list for that test list —
 * with "Move to…" on each row and a picker that pulls a test in from another folder — and a
 * two-column enroll/unenroll picker.
 */
@Component({
  selector: 'app-mock-course-panel',
  imports: [Icon],
  host: { class: 'block space-y-4' },
  template: `
    <!-- Tab bar -->
    <div class="flex border-b">
      <button type="button" [class]="tabClass('tests')" (click)="tab.set('tests')">
        <svg [appIcon]="ClipboardList" class="h-4 w-4"></svg>
        Mock Tests ({{ mockTests().length }})
      </button>
      <button type="button" [class]="tabClass('students')" (click)="tab.set('students')">
        <svg [appIcon]="Users" class="h-4 w-4"></svg>
        Students ({{ enrolled().length }})
      </button>
    </div>

    @if (tab() === 'tests') {
      @if (loadingTests()) {
        <div class="space-y-2">
          @for (i of [1, 2, 3]; track i) {
            <div class="h-14 rounded-lg bg-muted animate-pulse"></div>
          }
        </div>
      } @else {
        @if (otherGroups().length > 0) {
          <div class="flex flex-wrap items-center gap-2 rounded-xl border bg-card px-3 py-2.5">
            <svg [appIcon]="FolderInput" class="h-4 w-4 shrink-0 text-muted-foreground"></svg>
            <span class="text-sm text-muted-foreground">Add a test from another folder</span>
            <select
              class="h-9 min-w-[12rem] flex-1 rounded-md border bg-background px-2 text-sm"
              aria-label="Test to move into this folder"
              [disabled]="moving() !== null"
              (change)="addHere($any($event.target))"
            >
              <option value="">Choose a test…</option>
              @for (g of otherGroups(); track g.id) {
                <optgroup [label]="g.title">
                  @for (t of g.tests; track t.id) {
                    <option [value]="t.id">{{ t.title }}</option>
                  }
                </optgroup>
              }
            </select>
          </div>
        }

        @if (mockTests().length === 0) {
          <div class="text-center py-10 border-2 border-dashed rounded-xl text-muted-foreground">
            <svg [appIcon]="ClipboardList" class="h-8 w-8 mx-auto mb-2 opacity-40"></svg>
            <p class="text-sm">No tests in this folder yet.</p>
            <p class="text-xs mt-1">
              Add one above, or open a test in the Test Builder, turn on "Mock Course Folder" and
              pick this folder.
            </p>
          </div>
        } @else {
          <div class="divide-y border rounded-xl overflow-hidden">
            @for (t of mockTests(); track t.id) {
              <div class="flex flex-wrap items-center gap-3 px-4 py-3 bg-card">
                <span
                  class="w-6 h-6 rounded-full bg-primary/10 text-primary text-xs font-bold flex items-center justify-center shrink-0"
                >
                  {{ $index + 1 }}
                </span>
                <div class="flex-1 min-w-0">
                  <p class="font-medium truncate text-sm">{{ t.title }}</p>
                  <p class="text-xs text-muted-foreground flex items-center gap-3 mt-0.5">
                    <span class="flex items-center gap-1">
                      <svg [appIcon]="Clock" class="h-3 w-3"></svg>
                      {{ t.time_limit_minutes || 134 }} min
                    </span>
                    <span>{{ t.total_questions }} questions</span>
                    @if ($first) {
                      <span
                        class="rounded-full bg-emerald-500/10 px-1.5 py-0.5 font-medium text-emerald-700 dark:text-emerald-400"
                      >
                        Free for everyone
                      </span>
                    }
                  </p>
                </div>
                @if (otherFolders().length > 0) {
                  <select
                    class="h-8 shrink-0 rounded-md border bg-background px-1.5 text-xs text-muted-foreground"
                    [attr.aria-label]="'Move ' + t.title + ' to another folder'"
                    [disabled]="moving() !== null"
                    (change)="moveTo(t, $any($event.target))"
                  >
                    <option value="">{{ moving() === t.id ? 'Moving…' : 'Move to…' }}</option>
                    @for (f of otherFolders(); track f.id) {
                      <option [value]="f.id">{{ f.title }}</option>
                    }
                  </select>
                }
              </div>
            }
          </div>
          <p class="text-xs text-muted-foreground">
            Only published tests are listed. The first test of every folder is free; the rest open
            with a subscription, an enrolment in this folder, or a group linked to it.
          </p>
        }
      }
    } @else {
      <div class="space-y-3">
        <!-- Search -->
        <div class="flex items-center gap-2 px-3 py-2 border rounded-lg bg-card">
          <svg [appIcon]="Search" class="h-3.5 w-3.5 text-muted-foreground shrink-0"></svg>
          <input
            class="flex-1 text-sm bg-transparent outline-none"
            placeholder="Search students..."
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
              class="text-xs font-semibold text-muted-foreground uppercase mb-2 flex items-center gap-1"
            >
              <span class="w-2 h-2 rounded-full bg-emerald-500 inline-block"></span>
              Enrolled ({{ enrolled().length }})
            </p>
            @if (loadingEnrolled()) {
              <div class="space-y-1">
                @for (i of [1, 2]; track i) {
                  <div class="h-10 rounded-lg bg-muted animate-pulse"></div>
                }
              </div>
            } @else if (filteredEnrolled().length === 0) {
              <p
                class="text-xs text-muted-foreground text-center py-4 border border-dashed rounded-lg"
              >
                No enrolled students
              </p>
            } @else {
              <div
                class="divide-y border rounded-lg overflow-hidden bg-card max-h-72 overflow-y-auto"
              >
                @for (e of filteredEnrolled(); track e.user_id) {
                  <div class="flex items-center gap-2 px-3 py-2">
                    <div
                      class="w-7 h-7 rounded-full bg-emerald-100 dark:bg-emerald-900/40 flex items-center justify-center shrink-0 text-emerald-700 text-xs font-semibold"
                    >
                      {{ initial(e.full_name, e.email) }}
                    </div>
                    <div class="flex-1 min-w-0">
                      <p class="text-sm font-medium truncate">{{ e.full_name || '—' }}</p>
                      <p class="text-xs text-muted-foreground truncate">{{ e.email }}</p>
                    </div>
                    <button
                      type="button"
                      class="shrink-0 p-1 rounded text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors"
                      [disabled]="removing()"
                      (click)="unenroll(e.user_id)"
                      title="Remove access"
                    >
                      <svg [appIcon]="UserMinus" class="h-3.5 w-3.5"></svg>
                    </button>
                  </div>
                }
              </div>
            }
          </div>

          <!-- Add students -->
          <div>
            <p
              class="text-xs font-semibold text-muted-foreground uppercase mb-2 flex items-center gap-1"
            >
              <span class="w-2 h-2 rounded-full bg-muted-foreground/40 inline-block"></span>
              Add Students ({{ notEnrolled().length }})
            </p>
            @if (notEnrolled().length === 0) {
              <p
                class="text-xs text-muted-foreground text-center py-4 border border-dashed rounded-lg"
              >
                All students enrolled
              </p>
            } @else {
              <div
                class="divide-y border rounded-lg overflow-hidden bg-card max-h-72 overflow-y-auto"
              >
                @for (s of notEnrolled(); track s.id) {
                  <button
                    type="button"
                    class="w-full flex items-center gap-2 px-3 py-2 hover:bg-primary/5 text-left transition-colors group"
                    [disabled]="enrolling()"
                    (click)="enroll(s.id)"
                  >
                    <div
                      class="w-7 h-7 rounded-full bg-muted flex items-center justify-center shrink-0 text-muted-foreground text-xs font-semibold group-hover:bg-primary/10 group-hover:text-primary transition-colors"
                    >
                      {{ initial(s.full_name, s.email) }}
                    </div>
                    <div class="flex-1 min-w-0">
                      <p class="text-sm font-medium truncate">{{ s.full_name || '—' }}</p>
                      <p class="text-xs text-muted-foreground truncate">{{ s.email }}</p>
                    </div>
                    <svg
                      [appIcon]="UserPlus"
                      class="h-3.5 w-3.5 text-muted-foreground group-hover:text-primary shrink-0 transition-colors"
                    ></svg>
                  </button>
                }
              </div>
            }
          </div>
        </div>
      </div>
    }
  `,
})
export class MockCoursePanel {
  readonly courseId = input.required<number>();

  private readonly courses = inject(CourseService);
  private readonly tests = inject(TestService);
  private readonly admin = inject(AdminService);
  private readonly toast = inject(ToastService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly ClipboardList = ClipboardList;
  protected readonly Clock = Clock;
  protected readonly FolderInput = FolderInput;
  protected readonly Search = Search;
  protected readonly UserMinus = UserMinus;
  protected readonly UserPlus = UserPlus;
  protected readonly Users = Users;

  protected readonly tab = signal<'tests' | 'students'>('tests');
  protected readonly search = signal('');
  /** Every published mock test, each carrying the folder it is shown in. */
  private readonly allMock = signal<Test[]>([]);
  /** Every mock course, oldest (the main folder) first. */
  private readonly folders = signal<{ id: number; title: string }[]>([]);
  protected readonly loadingTests = signal(true);
  /** The test being moved, while its PATCH is in flight. */
  protected readonly moving = signal<number | null>(null);

  protected readonly mockTests = computed(() =>
    this.allMock().filter((t) => t.mock_course_id === this.courseId()),
  );
  protected readonly otherFolders = computed(() =>
    this.folders().filter((f) => f.id !== this.courseId()),
  );
  /** Tests in the other folders, grouped under their folder's name for the "Add" picker. */
  protected readonly otherGroups = computed(() =>
    this.otherFolders()
      .map((f) => ({ ...f, tests: this.allMock().filter((t) => t.mock_course_id === f.id) }))
      .filter((g) => g.tests.length > 0),
  );
  protected readonly enrolled = signal<CourseEnrollment[]>([]);
  protected readonly loadingEnrolled = signal(false);
  protected readonly allStudents = signal<GroupStudent[]>([]);
  protected readonly enrolling = signal(false);
  protected readonly removing = signal(false);

  private readonly enrolledIds = computed(() => new Set(this.enrolled().map((e) => e.user_id)));

  protected readonly filteredEnrolled = computed(() => {
    const needle = this.search().toLowerCase();
    return this.enrolled().filter(
      (e) =>
        !needle ||
        e.full_name?.toLowerCase().includes(needle) ||
        e.email.toLowerCase().includes(needle),
    );
  });

  protected readonly notEnrolled = computed(() => {
    const needle = this.search().toLowerCase();
    const ids = this.enrolledIds();
    return this.allStudents().filter(
      (s) =>
        !ids.has(s.id) &&
        (!needle ||
          s.full_name?.toLowerCase().includes(needle) ||
          s.email.toLowerCase().includes(needle)),
    );
  });

  constructor() {
    this.loadTests();
    // React gated both student queries on `enabled: tab === 'students'`.
    effect(() => {
      const id = this.courseId();
      if (this.tab() !== 'students') return;
      untracked(() => {
        this.loadEnrolled(id);
        this.loadStudents();
      });
    });
  }

  protected initial(fullName: string | null, email: string): string {
    return (fullName || email).charAt(0).toUpperCase();
  }

  protected tabClass(tab: 'tests' | 'students'): string {
    return cn(
      'px-4 py-2 text-sm font-medium flex items-center gap-1.5 border-b-2 transition-colors',
      this.tab() === tab
        ? 'border-primary text-primary'
        : 'border-transparent text-muted-foreground hover:text-foreground',
    );
  }

  protected enroll(userId: number): void {
    this.enrolling.set(true);
    this.courses
      .enrollStudent(this.courseId(), userId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.enrolling.set(false);
          this.loadEnrolled(this.courseId());
          this.toast.toast({
            title: 'Student enrolled',
            description: 'They can now open every test in this folder.',
          });
        },
        error: (error: unknown) => {
          this.enrolling.set(false);
          this.toast.toast({
            variant: 'destructive',
            title: 'Error',
            description: apiErrorMessage(error, 'Could not enroll'),
          });
        },
      });
  }

  protected unenroll(userId: number): void {
    this.removing.set(true);
    this.courses
      .unenrollStudent(this.courseId(), userId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.removing.set(false);
          this.loadEnrolled(this.courseId());
        },
        error: (error: unknown) => {
          this.removing.set(false);
          this.toast.toast({
            variant: 'destructive',
            title: 'Error',
            description: apiErrorMessage(error, 'Could not remove'),
          });
        },
      });
  }

  protected moveTo(test: Test, select: HTMLSelectElement): void {
    const folderId = Number(select.value);
    select.value = '';
    if (folderId) this.move(test, folderId);
  }

  protected addHere(select: HTMLSelectElement): void {
    const testId = Number(select.value);
    select.value = '';
    const test = this.allMock().find((t) => t.id === testId);
    if (test) this.move(test, this.courseId());
  }

  private move(test: Test, folderId: number): void {
    const folder = this.folders().find((f) => f.id === folderId);
    this.moving.set(test.id);
    this.tests
      .updateTest(test.id, { mock_course_id: folderId })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.moving.set(null);
          this.allMock.update((list) =>
            list.map((t) => (t.id === test.id ? { ...t, mock_course_id: folderId } : t)),
          );
          this.toast.toast({
            title: 'Test moved',
            description: `"${test.title}" is now in ${folder?.title ?? 'that folder'}.`,
          });
        },
        error: (error: unknown) => {
          this.moving.set(null);
          this.toast.toast({
            variant: 'destructive',
            title: 'Could not move the test',
            description: apiErrorMessage(error, 'Try again'),
          });
        },
      });
  }

  private loadTests(): void {
    this.loadingTests.set(true);
    this.tests
      .getMockCourseTests()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (items) => {
          this.allMock.set(items);
          this.loadingTests.set(false);
        },
        error: () => this.loadingTests.set(false),
      });
    this.courses
      .listMyCourses()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (rows) =>
          this.folders.set(
            rows
              .filter((c) => c.is_mock_course)
              .sort((a, b) => a.id - b.id)
              .map((c) => ({ id: c.id, title: c.title })),
          ),
      });
  }

  private loadEnrolled(courseId: number): void {
    this.loadingEnrolled.set(true);
    this.courses
      .listEnrollments(courseId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (rows) => {
          this.enrolled.set(rows);
          this.loadingEnrolled.set(false);
        },
        error: () => this.loadingEnrolled.set(false),
      });
  }

  private loadStudents(): void {
    this.admin
      .listAllStudents()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({ next: (rows) => this.allStudents.set(rows) });
  }
}

// ── AI import panel ───────────────────────────────────────────────────────────

/** Port of CourseEditorPage.tsx:1041 `AiImportSection`. */
@Component({
  selector: 'app-ai-import-section',
  imports: [Button, Icon, Textarea],
  host: { class: 'block space-y-3' },
  template: `
    <div class="text-xs text-muted-foreground space-y-1">
      <p class="font-medium">How to use:</p>
      <ol class="list-decimal list-inside space-y-0.5 text-xs">
        <li>Copy the prompt below</li>
        <li>Open ChatGPT or Claude, attach your question file (PDF, Word, etc.)</li>
        <li>Paste the prompt and send</li>
        <li>Copy the JSON output and paste it here</li>
      </ol>
    </div>

    <div class="rounded-md border bg-background p-2 relative">
      <p
        class="text-xs font-mono text-muted-foreground whitespace-pre-wrap leading-relaxed line-clamp-4"
      >
        {{ preview }}
      </p>
      <button appButton size="sm" variant="outline" type="button" class="mt-2 h-7 text-xs" (click)="copyPrompt()">
        <svg [appIcon]="Copy" class="h-3 w-3 mr-1.5"></svg>
        {{ copied() ? 'Copied!' : 'Copy Full Prompt' }}
      </button>
    </div>

    <textarea
      appTextarea
      class="font-mono text-xs min-h-[100px]"
      placeholder='Paste AI output JSON here: [{"question_text": "...", ...}]'
      [value]="json()"
      (input)="setJson($any($event.target).value)"
    ></textarea>

    <div class="flex items-center gap-2">
      <button
        appButton
        size="sm"
        type="button"
        [disabled]="!json().trim() || isPending()"
        (click)="run.emit()"
      >
        <svg [appIcon]="Bot" class="h-3.5 w-3.5 mr-1.5"></svg>
        {{ isPending() ? 'Importing...' : 'Import Questions' }}
      </button>
      @if (result()) {
        <span class="text-xs text-muted-foreground">{{ result() }}</span>
      }
    </div>
  `,
})
export class AiImportSection {
  readonly json = input.required<string>();
  readonly isPending = input(false);
  readonly result = input<string | null>(null);
  readonly jsonChange = output<string>();
  readonly run = output<void>();

  protected readonly Bot = Bot;
  protected readonly Copy = Copy;
  protected readonly preview = AI_PROMPT.slice(0, 300) + '…';
  protected readonly copied = signal(false);

  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      if (this.timer !== null) clearTimeout(this.timer);
    });
  }

  /** `json` is an input rather than a model so the parent can clear its result on every keystroke. */
  protected setJson(value: string): void {
    this.jsonChange.emit(value);
  }

  protected copyPrompt(): void {
    void navigator.clipboard.writeText(AI_PROMPT).then(() => {
      this.copied.set(true);
      if (this.timer !== null) clearTimeout(this.timer);
      this.timer = setTimeout(() => this.copied.set(false), 2000);
    });
  }
}

// ── One lesson row ────────────────────────────────────────────────────────────

/**
 * Port of CourseEditorPage.tsx:1118 `SortableLessonRow`. The drag handle lives inside this
 * template and binds to the `cdkDrag` the parent puts on this element's host.
 */
@Component({
  selector: 'app-course-lesson-row',
  imports: [Button, CdkDragHandle, Icon, Input],
  host: { class: 'group flex items-center gap-2 p-3 border rounded-lg bg-card' },
  template: `
    <button cdkDragHandle type="button" [class]="gripClass" aria-label="Drag to reorder">
      <svg [appIcon]="GripVertical" class="h-4 w-4"></svg>
    </button>
    <span class="text-xs font-mono text-muted-foreground w-5 shrink-0 text-center">
      {{ number() }}
    </span>
    <svg [appIcon]="BookOpen" class="h-4 w-4 text-muted-foreground flex-shrink-0"></svg>
    <div class="flex-1 min-w-0">
      @if (editing()) {
        <div class="flex items-center gap-1">
          <input
            appInput
            class="h-7 text-sm py-0 px-2"
            autofocus
            [value]="title()"
            (input)="title.set($any($event.target).value)"
            (keydown)="onKey($event)"
          />
          <button appButton size="sm" variant="ghost" type="button" class="h-7 px-2" (click)="saveTitle()">
            <svg [appIcon]="Check" class="h-3 w-3"></svg>
          </button>
          <button appButton size="sm" variant="ghost" type="button" class="h-7 px-2" (click)="cancel()">
            <svg [appIcon]="X" class="h-3 w-3"></svg>
          </button>
        </div>
      } @else {
        <p class="text-sm font-medium truncate">{{ lesson().title }}</p>
      }
      @if (lesson().video_url && !editing()) {
        <p class="text-xs text-muted-foreground truncate">{{ lesson().video_url }}</p>
      }
    </div>
    @if (!editing()) {
      <button
        appButton
        variant="ghost"
        size="sm"
        type="button"
        class="h-7 w-7 p-0 opacity-0 group-hover:opacity-100 transition-opacity"
        (click)="editing.set(true)"
      >
        <svg [appIcon]="Pencil" class="h-3.5 w-3.5"></svg>
      </button>
    }
    <button appButton variant="ghost" size="sm" type="button" (click)="remove.emit()">
      <svg [appIcon]="Trash2" class="h-4 w-4 text-destructive"></svg>
    </button>
  `,
})
export class CourseLessonRow {
  readonly lesson = input.required<LessonResponse>();
  readonly number = input.required<number>();
  readonly courseId = input.required<number>();
  readonly topicId = input.required<number>();
  readonly remove = output<void>();
  /** Fired after a rename lands so the parent can refetch the topic, as React's invalidate did. */
  readonly renamed = output<void>();

  private readonly courses = inject(CourseService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly BookOpen = BookOpen;
  protected readonly Check = Check;
  protected readonly GripVertical = GripVertical;
  protected readonly Pencil = Pencil;
  protected readonly Trash2 = Trash2;
  protected readonly X = X;
  protected readonly gripClass = GRIP_CLASS;

  protected readonly editing = signal(false);
  protected readonly title = signal('');

  constructor() {
    // A required input cannot be read from the constructor body, so the one-time seed runs
    // in an effect that destroys itself — the same as React's `useState(lesson.title)`.
    const seed = effect(() => {
      this.title.set(this.lesson().title);
      seed.destroy();
    });
  }

  protected onKey(event: Event): void {
    const key = (event as KeyboardEvent).key;
    if (key === 'Enter') this.saveTitle();
    if (key === 'Escape') this.cancel();
  }

  protected cancel(): void {
    this.title.set(this.lesson().title);
    this.editing.set(false);
  }

  protected saveTitle(): void {
    const next = this.title().trim();
    if (next && next !== this.lesson().title) {
      this.courses
        .updateLesson(this.courseId(), this.topicId(), this.lesson().id, { title: next })
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe({ next: () => this.renamed.emit() });
    }
    this.editing.set(false);
  }
}

// ── One topic ─────────────────────────────────────────────────────────────────

/** Port of CourseEditorPage.tsx:463 `TopicEditor`. */
@Component({
  selector: 'app-course-topic-editor',
  imports: [
    AiImportSection,
    Button,
    CdkDrag,
    CdkDropList,
    CourseLessonRow,
    HomeworkStatsTable,
    Icon,
    Input,
    QuestionEditor,
    Textarea,
    ...DIALOG,
  ],
  host: { class: 'block border rounded-xl overflow-hidden bg-card' },
  template: `
    <div class="w-full flex items-center px-5 py-4 hover:bg-muted/40 transition-colors">
      <div class="flex-1 flex items-center gap-3 min-w-0">
        <button type="button" class="flex-1 flex items-center gap-3 text-left min-w-0" (click)="toggle.emit()">
          <div class="flex-1 min-w-0">
            @if (!editingTitle()) {
              <p class="font-semibold">{{ topicTitle() }}</p>
            }
            <p class="text-xs text-muted-foreground">
              {{ topic().lesson_count }} lessons · {{ topic().pool_count }} pool questions
            </p>
          </div>
          @if (isOpen()) {
            <svg [appIcon]="ChevronUp" class="h-4 w-4 text-muted-foreground shrink-0"></svg>
          } @else {
            <svg [appIcon]="ChevronDown" class="h-4 w-4 text-muted-foreground shrink-0"></svg>
          }
        </button>
        @if (editingTitle()) {
          <div class="flex items-center gap-1 flex-1" (click)="$event.stopPropagation()">
            <input
              appInput
              class="h-7 text-sm py-0 px-2 font-semibold"
              autofocus
              [value]="topicTitle()"
              (input)="topicTitle.set($any($event.target).value)"
              (keydown)="onTitleKey($event)"
            />
            <button appButton size="sm" variant="ghost" type="button" class="h-7 px-2" (click)="saveTopicTitle()">
              <svg [appIcon]="Check" class="h-3 w-3"></svg>
            </button>
            <button appButton size="sm" variant="ghost" type="button" class="h-7 px-2" (click)="cancelTitle()">
              <svg [appIcon]="X" class="h-3 w-3"></svg>
            </button>
          </div>
        } @else {
          <button
            appButton
            size="sm"
            variant="ghost"
            type="button"
            class="h-7 w-7 p-0 text-muted-foreground opacity-0 group-hover:opacity-100 hover:text-foreground transition-opacity shrink-0"
            (click)="startRename($event)"
            title="Rename topic"
          >
            <svg [appIcon]="Pencil" class="h-3.5 w-3.5"></svg>
          </button>
        }
      </div>
      @if (confirmDelete()) {
        <div class="flex items-center gap-1 ml-3">
          <span class="text-xs text-destructive font-medium">Delete?</span>
          <button
            appButton
            size="sm"
            variant="destructive"
            type="button"
            class="h-6 px-2 text-xs"
            [disabled]="deleting()"
            (click)="deleteTopic()"
          >
            Yes
          </button>
          <button
            appButton
            size="sm"
            variant="ghost"
            type="button"
            class="h-6 px-2 text-xs"
            (click)="confirmDelete.set(false)"
          >
            No
          </button>
        </div>
      } @else {
        <button
          appButton
          size="sm"
          variant="ghost"
          type="button"
          class="ml-3 h-7 w-7 p-0 text-muted-foreground hover:text-destructive"
          (click)="startDelete($event)"
          title="Delete topic"
        >
          <svg [appIcon]="Trash2" class="h-3.5 w-3.5"></svg>
        </button>
      }
    </div>

    @if (isOpen()) {
      <div class="border-t">
        <!-- Tabs -->
        <div class="flex border-b">
          @for (t of tabs; track t) {
            <button type="button" [class]="tabClass(t)" (click)="tabChange.emit(t)">
              @if (t === 'lessons') {
                <svg [appIcon]="Video" class="h-3.5 w-3.5 inline mr-1.5"></svg>
              }
              @if (t === 'pool') {
                <svg [appIcon]="PenLine" class="h-3.5 w-3.5 inline mr-1.5"></svg>
              }
              @if (t === 'stats') {
                <svg [appIcon]="BarChart2" class="h-3.5 w-3.5 inline mr-1.5"></svg>
              }
              @if (t === 'enrollments') {
                <svg [appIcon]="Users" class="h-3.5 w-3.5 inline mr-1.5"></svg>
              }
              {{ t === 'stats' ? 'statistics' : t }}
            </button>
          }
        </div>

        <div class="p-5 space-y-4">
          @if (loadingDetail()) {
            <div class="animate-pulse h-10 bg-muted rounded"></div>
          } @else if (tab() === 'lessons') {
            @if (lessonsOrder().length > 0) {
              <div class="space-y-4" cdkDropList (cdkDropListDropped)="dropLesson($event)">
                @for (lesson of lessonsOrder(); track lesson.id) {
                  <app-course-lesson-row
                    cdkDrag
                    [lesson]="lesson"
                    [number]="$index + 1"
                    [courseId]="courseId()"
                    [topicId]="topic().id"
                    (remove)="deleteLesson(lesson.id)"
                    (renamed)="reloadDetail()"
                  />
                }
              </div>
            }

            @if (addingLesson()) {
              <div class="space-y-2 p-4 border rounded-lg bg-muted/30">
                <input
                  appInput
                  placeholder="Lesson title"
                  [value]="newLessonTitle()"
                  (input)="newLessonTitle.set($any($event.target).value)"
                />
                <input
                  appInput
                  placeholder="YouTube URL"
                  [value]="newLessonVideo()"
                  (input)="newLessonVideo.set($any($event.target).value)"
                />
                <textarea
                  appTextarea
                  class="min-h-[80px]"
                  placeholder="Description (optional)"
                  [value]="newLessonDescription()"
                  (input)="newLessonDescription.set($any($event.target).value)"
                ></textarea>
                <input
                  appInput
                  type="number"
                  placeholder="Duration (minutes)"
                  [value]="newLessonDuration()"
                  (input)="newLessonDuration.set($any($event.target).value)"
                />
                <div class="flex gap-2">
                  <button
                    appButton
                    size="sm"
                    type="button"
                    [disabled]="!newLessonTitle().trim() || creatingLesson()"
                    (click)="createLesson()"
                  >
                    Add
                  </button>
                  <button
                    appButton
                    size="sm"
                    variant="outline"
                    type="button"
                    (click)="addingLesson.set(false)"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            } @else {
              <button
                appButton
                variant="outline"
                size="sm"
                type="button"
                class="w-full"
                (click)="addingLesson.set(true)"
              >
                <svg [appIcon]="Plus" class="h-4 w-4 mr-2"></svg>
                Add Lesson
              </button>
            }
          } @else if (tab() === 'pool') {
            <div class="flex items-center justify-between">
              <p class="text-xs text-muted-foreground font-medium">
                {{ poolCount() }} questions in pool. Students get up to 20 randomly.
              </p>
              @if (poolCount() > 0) {
                <button
                  appButton
                  size="sm"
                  variant="outline"
                  type="button"
                  [disabled]="startingHomework()"
                  (click)="tryHomework()"
                >
                  {{ startingHomework() ? 'Starting...' : 'Try Homework' }}
                </button>
              }
            </div>

            <!-- Pool question list -->
            @if (poolQuestions().length > 0) {
              <div class="space-y-1 max-h-48 overflow-y-auto border rounded-lg p-2 bg-muted/10">
                @for (pq of poolQuestions(); track pq.question_id) {
                  <div class="flex items-center gap-2 px-2 py-1.5 rounded hover:bg-muted/40 group">
                    <span class="text-xs text-muted-foreground font-mono w-10 shrink-0">
                      #{{ pq.question_id }}
                    </span>
                    <p class="text-xs flex-1 truncate">{{ pq.question_text }}</p>
                    <button
                      type="button"
                      class="opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-muted transition-opacity shrink-0"
                      (click)="editQuestion(pq.question_id)"
                      title="Edit question"
                    >
                      <svg [appIcon]="Edit2" class="h-3 w-3"></svg>
                    </button>
                    <button
                      type="button"
                      class="opacity-0 group-hover:opacity-100 p-1 rounded text-destructive hover:bg-destructive/10 transition-opacity shrink-0"
                      [disabled]="removingPool()"
                      (click)="removeFromPool(pq.question_id)"
                      title="Remove from pool"
                    >
                      <svg [appIcon]="Trash2" class="h-3 w-3"></svg>
                    </button>
                  </div>
                }
              </div>
            }

            <!-- Question editor dialog -->
            <app-dialog
              [open]="editorOpen()"
              (openChange)="onEditorOpenChange($event)"
              class="max-w-[95vw] w-full h-[95vh] flex flex-col p-0 gap-0"
            >
              @if (loadingQuestion()) {
                <div class="flex-1 flex items-center justify-center text-muted-foreground text-sm">
                  Loading…
                </div>
              } @else {
                @if (editingQuestion(); as q) {
                  <app-question-editor [initialQuestion]="q" (save)="saveQuestion($event)" />
                }
              }
            </app-dialog>

            <!-- Single add -->
            <div class="flex gap-2 items-center">
              <input
                appInput
                type="number"
                placeholder="Question ID"
                class="max-w-[150px]"
                [value]="poolQId()"
                (input)="poolQId.set($any($event.target).value)"
              />
              <button
                appButton
                size="sm"
                type="button"
                [disabled]="!poolQId() || addingPool()"
                (click)="addToPool()"
              >
                <svg [appIcon]="Plus" class="h-4 w-4 mr-1"></svg>
                Add
              </button>
            </div>

            <!-- Bulk import -->
            <div class="border rounded-lg p-3 space-y-2 bg-muted/20">
              <p class="text-xs font-medium text-muted-foreground">
                Bulk import (paste JSON array)
              </p>
              <textarea
                appTextarea
                class="font-mono text-xs min-h-[60px]"
                placeholder="[123, 456, 789]"
                [value]="bulkJson()"
                (input)="setBulkJson($any($event.target).value)"
              ></textarea>
              <div class="flex items-center gap-2">
                <button
                  appButton
                  size="sm"
                  type="button"
                  [disabled]="!bulkJson().trim() || bulkPending()"
                  (click)="bulkImport()"
                >
                  {{ bulkPending() ? 'Importing...' : 'Import Questions' }}
                </button>
                @if (bulkResult()) {
                  <span class="text-xs text-muted-foreground">{{ bulkResult() }}</span>
                }
              </div>
            </div>

            <!-- PDF Import -->
            <div class="border rounded-lg p-3 space-y-2 bg-muted/20">
              <p class="text-xs font-medium text-muted-foreground flex items-center gap-2">
                <svg [appIcon]="FileUp" class="h-3.5 w-3.5"></svg>
                Import from PDF (auto-extracts questions + images)
              </p>
              @if (pdfPending()) {
                <div class="flex items-center gap-3 py-1">
                  <div class="flex gap-1">
                    <span class="w-2 h-2 rounded-full bg-primary animate-bounce [animation-delay:0ms]"></span>
                    <span class="w-2 h-2 rounded-full bg-primary animate-bounce [animation-delay:150ms]"></span>
                    <span class="w-2 h-2 rounded-full bg-primary animate-bounce [animation-delay:300ms]"></span>
                  </div>
                  <span class="text-xs text-muted-foreground animate-pulse">
                    Gemini is reading your PDF — this may take a few minutes…
                  </span>
                </div>
              } @else {
                <div class="flex items-center gap-2">
                  <input
                    #pdfPicker
                    type="file"
                    accept=".pdf"
                    class="hidden"
                    (change)="importPdf($event)"
                  />
                  <button
                    appButton
                    size="sm"
                    variant="outline"
                    type="button"
                    class="cursor-pointer"
                    (click)="pdfPicker.click()"
                  >
                    Choose PDF
                  </button>
                  @if (pdfResult()) {
                    <span [class]="pdfResultClass()">{{ pdfResult() }}</span>
                  }
                </div>
              }
            </div>

            <!-- AI Import -->
            <div class="border rounded-lg p-3 space-y-2 bg-muted/20">
              <button
                type="button"
                class="flex items-center gap-2 text-xs font-medium text-muted-foreground hover:text-foreground transition-colors w-full text-left"
                (click)="showAiPrompt.set(!showAiPrompt())"
              >
                <svg [appIcon]="Bot" class="h-3.5 w-3.5"></svg>
                Import via AI (ChatGPT / Claude)
                @if (showAiPrompt()) {
                  <svg [appIcon]="ChevronUp" class="h-3 w-3 ml-auto"></svg>
                } @else {
                  <svg [appIcon]="ChevronDown" class="h-3 w-3 ml-auto"></svg>
                }
              </button>

              @if (showAiPrompt()) {
                <app-ai-import-section
                  [json]="aiJson()"
                  [isPending]="aiPending()"
                  [result]="aiResult()"
                  (jsonChange)="setAiJson($event)"
                  (run)="importAi()"
                />
              }
            </div>
          } @else if (tab() === 'stats') {
            <div class="flex flex-wrap items-center justify-between gap-3">
              <p class="text-xs text-muted-foreground font-medium">
                Every pupil's homework on this topic, most-missed questions first.
              </p>
              <select
                class="h-9 rounded-md border bg-background px-2 text-sm"
                aria-label="Filter by group"
                [value]="statsGroupId() ?? ''"
                (change)="setStatsGroup($any($event.target).value)"
              >
                <option value="">All students</option>
                @for (g of statsGroups(); track g.id) {
                  <option [value]="g.id">{{ g.name }}</option>
                }
              </select>
            </div>
            @if (loadingStats()) {
              <div class="space-y-2">
                <div class="h-20 animate-pulse rounded-xl bg-muted"></div>
                <div class="h-12 animate-pulse rounded-xl bg-muted"></div>
                <div class="h-12 animate-pulse rounded-xl bg-muted"></div>
              </div>
            } @else if (statsError(); as err) {
              <p class="text-sm text-destructive">
                {{ err }}
                <button type="button" class="ml-2 font-medium underline" (click)="reloadStats()">Try again</button>
              </p>
            } @else if (topicStats(); as st) {
              <app-homework-stats-table [stats]="st" />
            }
          } @else {
            <div class="flex gap-2">
              <input
                appInput
                type="number"
                placeholder="User ID to enroll"
                class="max-w-[180px]"
                [value]="enrollUserId()"
                (input)="enrollUserId.set($any($event.target).value)"
              />
              <button
                appButton
                size="sm"
                type="button"
                [disabled]="!enrollUserId() || enrollPending()"
                (click)="enroll()"
              >
                Enroll
              </button>
            </div>
            @if (enrollments().length > 0) {
              <div class="space-y-2">
                @for (e of enrollments(); track e.user_id) {
                  <div class="flex items-center justify-between p-2 rounded-lg border text-sm">
                    <span>User #{{ e.user_id }}</span>
                    <button appButton variant="ghost" size="sm" type="button" (click)="unenroll(e.user_id)">
                      <svg [appIcon]="Trash2" class="h-3.5 w-3.5 text-destructive"></svg>
                    </button>
                  </div>
                }
              </div>
            } @else {
              <p class="text-sm text-muted-foreground">No students enrolled.</p>
            }
          }
        </div>
      </div>
    }
  `,
})
export class CourseTopicEditor {
  readonly courseId = input.required<number>();
  readonly topic = input.required<TopicSummary>();
  readonly isOpen = input.required<boolean>();
  readonly tab = input.required<TopicTab>();
  readonly toggle = output<void>();
  readonly tabChange = output<TopicTab>();
  readonly deleted = output<void>();

  private readonly courses = inject(CourseService);
  private readonly tests = inject(TestService);
  private readonly homeworkStats = inject(HomeworkStatsService);
  private readonly admin = inject(AdminService);
  private readonly toast = inject(ToastService);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly Bot = Bot;
  protected readonly Check = Check;
  protected readonly ChevronDown = ChevronDown;
  protected readonly ChevronUp = ChevronUp;
  protected readonly Edit2 = Edit2;
  protected readonly FileUp = FileUp;
  protected readonly PenLine = PenLine;
  protected readonly Pencil = Pencil;
  protected readonly Plus = Plus;
  protected readonly Trash2 = Trash2;
  protected readonly Users = Users;
  protected readonly Video = Video;
  protected readonly X = X;

  protected readonly BarChart2 = BarChart2;

  protected readonly tabs: TopicTab[] = ['lessons', 'pool', 'stats', 'enrollments'];

  /** Reading the id through a computed keeps the load effects off the topic object's identity. */
  private readonly topicId = computed(() => this.topic().id);

  protected readonly confirmDelete = signal(false);
  protected readonly editingTitle = signal(false);
  protected readonly topicTitle = signal('');
  protected readonly deleting = signal(false);

  protected readonly topicDetail = signal<TopicDetail | null>(null);
  protected readonly loadingDetail = signal(false);
  protected readonly lessonsOrder = signal<LessonResponse[]>([]);
  protected readonly poolQuestions = signal<PoolQuestion[]>([]);
  protected readonly enrollments = signal<CourseEnrollment[]>([]);
  protected readonly topicStats = signal<HomeworkStatsResponse | null>(null);
  protected readonly loadingStats = signal(false);
  protected readonly statsError = signal<string | null>(null);
  protected readonly statsGroupId = signal<number | null>(null);
  protected readonly statsGroups = signal<AdminGroupOut[]>([]);
  private statsGroupsLoaded = false;
  private statsSeq = 0;

  protected readonly addingLesson = signal(false);
  protected readonly newLessonTitle = signal('');
  protected readonly newLessonVideo = signal('');
  protected readonly newLessonDescription = signal('');
  protected readonly newLessonDuration = signal('');
  protected readonly creatingLesson = signal(false);

  protected readonly poolQId = signal('');
  protected readonly addingPool = signal(false);
  protected readonly removingPool = signal(false);
  protected readonly bulkJson = signal('');
  protected readonly bulkResult = signal<string | null>(null);
  protected readonly bulkPending = signal(false);
  protected readonly aiJson = signal('');
  protected readonly aiResult = signal<string | null>(null);
  protected readonly aiPending = signal(false);
  protected readonly showAiPrompt = signal(false);
  protected readonly pdfResult = signal<string | null>(null);
  protected readonly pdfPending = signal(false);
  protected readonly startingHomework = signal(false);
  protected readonly enrollUserId = signal('');
  protected readonly enrollPending = signal(false);

  protected readonly editQId = signal<number | null>(null);
  protected readonly editingQuestion = signal<Question | null>(null);
  protected readonly loadingQuestion = signal(false);

  protected readonly poolCount = computed(() => this.topicDetail()?.pool_count ?? 0);
  protected readonly editorOpen = computed(() => this.editQId() !== null);

  constructor() {
    const seed = effect(() => {
      this.topicTitle.set(this.topic().title);
      seed.destroy();
    });

    // React's three `enabled` flags, one effect each.
    effect(() => {
      const courseId = this.courseId();
      const topicId = this.topicId();
      if (!this.isOpen()) return;
      untracked(() => this.loadDetail(courseId, topicId));
    });

    effect(() => {
      const courseId = this.courseId();
      const topicId = this.topicId();
      if (!this.isOpen() || this.tab() !== 'pool') return;
      untracked(() => this.loadPool(courseId, topicId));
    });

    effect(() => {
      const courseId = this.courseId();
      const topicId = this.topicId();
      const groupId = this.statsGroupId();
      if (!this.isOpen() || this.tab() !== 'stats') return;
      untracked(() => this.loadStats(courseId, topicId, groupId));
    });

    effect(() => {
      const courseId = this.courseId();
      if (!this.isOpen() || this.tab() !== 'enrollments') return;
      untracked(() => this.loadEnrollments(courseId));
    });

    effect(() => {
      const id = this.editQId();
      if (id === null) return;
      untracked(() => this.loadQuestion(id));
    });
  }

  // ── Header ──

  protected onTitleKey(event: Event): void {
    const key = (event as KeyboardEvent).key;
    if (key === 'Enter') this.saveTopicTitle();
    if (key === 'Escape') this.cancelTitle();
  }

  protected startRename(event: Event): void {
    event.stopPropagation();
    this.editingTitle.set(true);
  }

  protected cancelTitle(): void {
    this.topicTitle.set(this.topic().title);
    this.editingTitle.set(false);
  }

  protected saveTopicTitle(): void {
    const next = this.topicTitle().trim();
    if (next && this.topicTitle() !== this.topic().title) {
      this.courses
        .updateTopic(this.courseId(), this.topicId(), { title: next })
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe({ next: () => this.deleted.emit() });
    }
    this.editingTitle.set(false);
  }

  protected startDelete(event: Event): void {
    event.stopPropagation();
    this.confirmDelete.set(true);
  }

  protected deleteTopic(): void {
    this.deleting.set(true);
    this.courses
      .deleteTopic(this.courseId(), this.topicId())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.deleting.set(false);
          this.toast.toast({ title: 'Topic deleted' });
          this.deleted.emit();
        },
        error: () => {
          this.deleting.set(false);
          this.toast.toast({ title: 'Failed to delete topic', variant: 'destructive' });
        },
      });
  }

  protected tabClass(tab: TopicTab): string {
    return cn(
      'px-5 py-2.5 text-sm font-medium transition-colors capitalize',
      this.tab() === tab
        ? 'border-b-2 border-primary text-primary'
        : 'text-muted-foreground hover:text-foreground',
    );
  }

  // ── Lessons ──

  protected dropLesson(event: CdkDragDrop<unknown>): void {
    if (event.previousIndex === event.currentIndex) return;
    const reordered = [...this.lessonsOrder()];
    moveItemInArray(reordered, event.previousIndex, event.currentIndex);
    const writes: Observable<unknown>[] = [];
    reordered.forEach((lesson, index) => {
      if (lesson.order_index !== index) {
        writes.push(
          this.courses.updateLesson(this.courseId(), this.topicId(), lesson.id, {
            order_index: index,
          }),
        );
      }
    });
    this.lessonsOrder.set(reordered.map((lesson, index) => ({ ...lesson, order_index: index })));
    if (!writes.length) return;
    forkJoin(writes)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        error: () => {
          this.toast.toast({
            title: 'Lesson order not saved',
            description: 'Showing the saved order again. Try the drag once more.',
            variant: 'destructive',
          });
          this.reloadDetail();
        },
      });
  }

  protected createLesson(): void {
    const duration = this.newLessonDuration();
    this.creatingLesson.set(true);
    this.courses
      .createLesson(this.courseId(), this.topicId(), {
        title: this.newLessonTitle(),
        order_index: nextPosition(this.lessonsOrder()),
        video_url: this.newLessonVideo() || undefined,
        description: this.newLessonDescription() || undefined,
        duration_minutes: duration ? parseInt(duration, 10) : undefined,
      })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.creatingLesson.set(false);
          this.newLessonTitle.set('');
          this.newLessonVideo.set('');
          this.newLessonDescription.set('');
          this.newLessonDuration.set('');
          this.addingLesson.set(false);
          this.reloadDetail();
          this.toast.toast({ title: 'Lesson added' });
        },
        error: () => this.creatingLesson.set(false),
      });
  }

  protected deleteLesson(lessonId: number): void {
    this.courses
      .deleteLesson(this.courseId(), this.topicId(), lessonId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({ next: () => this.reloadDetail() });
  }

  // ── Pool ──

  protected tryHomework(): void {
    this.startingHomework.set(true);
    this.courses
      .startHomework(this.courseId(), this.topicId())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (res) => {
          this.startingHomework.set(false);
          // The homework page reads these off history.state, exactly as the React route did.
          void this.router.navigate(
            ['/courses', this.courseId(), 'topics', this.topicId(), 'homework'],
            { state: { attemptId: res.attempt_id, questionIds: res.question_ids } },
          );
        },
        error: (error: unknown) => {
          this.startingHomework.set(false);
          this.toast.toast({
            title: apiErrorMessage(error, 'Failed to start homework'),
            variant: 'destructive',
          });
        },
      });
  }

  protected addToPool(): void {
    this.addingPool.set(true);
    this.courses
      .addToPool(this.courseId(), this.topicId(), parseInt(this.poolQId(), 10))
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.addingPool.set(false);
          this.poolQId.set('');
          this.reloadDetail();
          this.loadPool(this.courseId(), this.topicId());
          this.toast.toast({ title: 'Question added to pool' });
        },
        error: (error: unknown) => {
          this.addingPool.set(false);
          this.toast.toast({ title: apiErrorMessage(error, 'Failed'), variant: 'destructive' });
        },
      });
  }

  protected removeFromPool(questionId: number): void {
    this.removingPool.set(true);
    this.courses
      .removeFromPool(this.courseId(), this.topicId(), questionId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.removingPool.set(false);
          this.reloadDetail();
          this.loadPool(this.courseId(), this.topicId());
        },
        error: () => {
          this.removingPool.set(false);
          this.toast.toast({ title: 'Failed to remove', variant: 'destructive' });
        },
      });
  }

  protected setBulkJson(value: string): void {
    this.bulkJson.set(value);
    this.bulkResult.set(null);
  }

  protected bulkImport(): void {
    let ids: unknown;
    try {
      ids = JSON.parse(this.bulkJson());
      if (!Array.isArray(ids)) throw new Error('Must be a JSON array');
    } catch (error) {
      this.bulkResult.set(`Error: ${error instanceof Error ? error.message : 'Invalid JSON'}`);
      return;
    }
    this.bulkPending.set(true);
    this.courses
      .bulkAddToPool(this.courseId(), this.topicId(), ids as number[])
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (result) => {
          this.bulkPending.set(false);
          this.reloadDetail();
          this.loadPool(this.courseId(), this.topicId());
          this.bulkResult.set(
            `Added: ${result.added} · Already in pool: ${result.skipped} · Not found: ${result.not_found}`,
          );
          this.bulkJson.set('');
        },
        error: (error: unknown) => {
          this.bulkPending.set(false);
          this.bulkResult.set(`Error: ${apiErrorMessage(error, 'Invalid JSON')}`);
        },
      });
  }

  protected importPdf(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    this.pdfResult.set(null);
    this.pdfPending.set(true);
    this.courses
      .importPDF(this.courseId(), this.topicId(), file)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (result) => {
          this.pdfPending.set(false);
          this.reloadDetail();
          this.loadPool(this.courseId(), this.topicId());
          const imgNote = result.with_images ? ` · ${result.with_images} images` : '';
          const errNote =
            result.errors.length > 0
              ? ` · ${result.errors.length} error(s): ${result.errors.slice(0, 3).join('; ')}${
                  result.errors.length > 3 ? '…' : ''
                }`
              : '';
          this.pdfResult.set(
            `Created: ${result.created} · Pool: ${result.added_to_pool}${imgNote}${errNote}`,
          );
        },
        error: (error: unknown) => {
          this.pdfPending.set(false);
          this.pdfResult.set(`Error: ${apiErrorMessage(error, 'Upload failed')}`);
        },
      });
  }

  protected pdfResultClass(): string {
    return cn(
      'text-xs',
      this.pdfResult()?.startsWith('Error') ? 'text-destructive' : 'text-muted-foreground',
    );
  }

  protected setAiJson(value: string): void {
    this.aiJson.set(value);
    this.aiResult.set(null);
  }

  protected importAi(): void {
    let questions: unknown;
    try {
      questions = JSON.parse(this.aiJson());
      if (!Array.isArray(questions)) throw new Error('Must be a JSON array');
    } catch (error) {
      this.aiResult.set(`Error: ${error instanceof Error ? error.message : 'Invalid JSON'}`);
      return;
    }
    this.aiPending.set(true);
    this.courses
      .importQuestionsAI(this.courseId(), this.topicId(), questions as object[])
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (result) => {
          this.aiPending.set(false);
          this.reloadDetail();
          const errNote = result.errors.length > 0 ? ` · ${result.errors.length} error(s)` : '';
          this.aiResult.set(
            `Created: ${result.created} questions · Added to pool: ${result.added_to_pool}${errNote}`,
          );
          this.aiJson.set('');
        },
        error: (error: unknown) => {
          this.aiPending.set(false);
          this.aiResult.set(`Error: ${apiErrorMessage(error, 'Invalid JSON')}`);
        },
      });
  }

  // ── Question editor ──

  protected editQuestion(questionId: number): void {
    this.editQId.set(questionId);
  }

  protected onEditorOpenChange(open: boolean): void {
    if (!open) {
      this.editQId.set(null);
      this.editingQuestion.set(null);
    }
  }

  /**
   * React handed the editor's output straight to `testService.updateQuestion`, passage and
   * all — the cast says the same thing the `data: any` in CourseEditorPage.tsx:559 did.
   */
  protected saveQuestion(data: ExtendedQuestion): void {
    const id = this.editQId();
    if (id === null) return;
    this.tests
      .updateQuestion(id, data as unknown as Partial<Question>)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.loadPool(this.courseId(), this.topicId());
          this.editQId.set(null);
          this.editingQuestion.set(null);
          this.toast.toast({ title: 'Question saved' });
        },
        error: () =>
          this.toast.toast({ title: 'Failed to save question', variant: 'destructive' }),
      });
  }

  // ── Enrollments ──

  protected enroll(): void {
    this.enrollPending.set(true);
    this.courses
      .enrollStudent(this.courseId(), parseInt(this.enrollUserId(), 10))
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.enrollPending.set(false);
          this.enrollUserId.set('');
          this.loadEnrollments(this.courseId());
          this.toast.toast({ title: 'Student enrolled' });
        },
        error: (error: unknown) => {
          this.enrollPending.set(false);
          this.toast.toast({ title: apiErrorMessage(error, 'Failed'), variant: 'destructive' });
        },
      });
  }

  protected unenroll(userId: number): void {
    this.courses
      .unenrollStudent(this.courseId(), userId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({ next: () => this.loadEnrollments(this.courseId()) });
  }

  // ── Loads ──

  protected reloadDetail(): void {
    this.loadDetail(this.courseId(), this.topicId());
  }

  private loadDetail(courseId: number, topicId: number): void {
    this.loadingDetail.set(true);
    this.courses
      .getTopic(courseId, topicId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (detail) => {
          this.topicDetail.set(detail);
          this.lessonsOrder.set([...detail.lessons]);
          this.loadingDetail.set(false);
        },
        error: () => this.loadingDetail.set(false),
      });
  }

  protected setStatsGroup(value: string): void {
    const id = parseInt(value, 10);
    this.statsGroupId.set(Number.isFinite(id) && id > 0 ? id : null);
  }

  protected reloadStats(): void {
    this.loadStats(this.courseId(), this.topicId(), this.statsGroupId());
  }

  private loadStats(courseId: number, topicId: number, groupId: number | null): void {
    const seq = ++this.statsSeq;
    this.loadingStats.set(true);
    this.statsError.set(null);
    if (!this.statsGroupsLoaded) {
      this.statsGroupsLoaded = true;
      this.admin
        .listAllGroups()
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe({
          next: (groups) => this.statsGroups.set(groups),
          error: () => (this.statsGroupsLoaded = false),
        });
    }
    this.homeworkStats
      .adminTopicStats(courseId, topicId, groupId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (res) => {
          if (seq !== this.statsSeq) return;
          this.topicStats.set(res);
          this.loadingStats.set(false);
        },
        error: (err: unknown) => {
          if (seq !== this.statsSeq) return;
          this.topicStats.set(null);
          this.statsError.set(apiErrorMessage(err, 'Could not load the homework statistics.'));
          this.loadingStats.set(false);
        },
      });
  }

  private loadPool(courseId: number, topicId: number): void {
    this.courses
      .listPool(courseId, topicId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({ next: (rows) => this.poolQuestions.set(rows) });
  }

  private loadEnrollments(courseId: number): void {
    this.courses
      .listEnrollments(courseId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({ next: (rows) => this.enrollments.set(rows) });
  }

  private loadQuestion(questionId: number): void {
    this.loadingQuestion.set(true);
    this.editingQuestion.set(null);
    this.tests
      .getQuestion(questionId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (question) => {
          this.editingQuestion.set(question);
          this.loadingQuestion.set(false);
        },
        error: () => this.loadingQuestion.set(false),
      });
  }
}

// ── The page ──────────────────────────────────────────────────────────────────

@Component({
  selector: 'app-admin-course-editor-page',
  imports: [
    Badge,
    Button,
    CdkDrag,
    CdkDragHandle,
    CdkDropList,
    CourseTopicEditor,
    CourseTopicOrdersPanel,
    CourseUnitTestsPanel,
    Icon,
    Input,
    MockCoursePanel,
    Switch,
    Textarea,
  ],
  host: { class: 'block' },
  template: `
    @if (isLoading()) {
      <div class="flex items-center justify-center min-h-[300px]">
        <div class="animate-spin rounded-full h-8 w-8 border-b-2 border-primary"></div>
      </div>
    } @else {
      @if (course(); as c) {
        <div class="p-6 max-w-4xl mx-auto space-y-6">
          <div class="flex items-center gap-2">
            <button appButton variant="ghost" size="sm" type="button" (click)="back()">
              <svg [appIcon]="ChevronLeft" class="h-4 w-4 mr-1"></svg>
              Back
            </button>
          </div>

          <div class="flex items-start justify-between gap-4">
            <div class="flex-1">
              @if (editingCourse()) {
                <div class="space-y-2">
                  <input
                    appInput
                    class="text-xl font-bold"
                    placeholder="Course title"
                    [value]="editTitle()"
                    (input)="editTitle.set($any($event.target).value)"
                  />
                  <textarea
                    appTextarea
                    rows="3"
                    placeholder="Course description"
                    [value]="editDesc()"
                    (input)="editDesc.set($any($event.target).value)"
                  ></textarea>
                  <div class="flex gap-2">
                    <button
                      appButton
                      size="sm"
                      type="button"
                      [disabled]="saving()"
                      (click)="saveCourse()"
                    >
                      <svg [appIcon]="Check" class="h-4 w-4 mr-1"></svg>
                      Save
                    </button>
                    <button
                      appButton
                      size="sm"
                      variant="ghost"
                      type="button"
                      (click)="editingCourse.set(false)"
                    >
                      <svg [appIcon]="X" class="h-4 w-4 mr-1"></svg>
                      Cancel
                    </button>
                  </div>
                </div>
              } @else {
                <div class="flex items-start gap-2">
                  <div>
                    <h1 class="text-2xl font-bold">{{ c.title }}</h1>
                    @if (c.description) {
                      <p class="text-muted-foreground mt-1">{{ c.description }}</p>
                    }
                  </div>
                  <button
                    appButton
                    variant="ghost"
                    size="icon"
                    type="button"
                    class="mt-0.5 flex-shrink-0"
                    (click)="startEdit(c)"
                  >
                    <svg [appIcon]="Pencil" class="h-4 w-4"></svg>
                  </button>
                </div>
              }
            </div>
            <div class="flex items-center gap-2 flex-shrink-0">
              <span appBadge [variant]="c.is_published ? 'default' : 'secondary'">
                {{ c.is_published ? 'Published' : 'Draft' }}
              </span>
              @if (c.is_mock_course) {
                <span appBadge variant="outline" class="border-indigo-400 text-indigo-600">
                  Mock Course
                </span>
              } @else {
                <button
                  appButton
                  variant="ghost"
                  size="sm"
                  type="button"
                  class="text-xs text-muted-foreground"
                  (click)="markAsMock()"
                  title="Mark as the Mock Exams course"
                >
                  Mark as Mock Course
                </button>
              }
              @if (!c.is_mock_course) {
                <button
                  appButton
                  variant="outline"
                  size="sm"
                  type="button"
                  (click)="viewStudents()"
                >
                  <svg [appIcon]="BarChart2" class="h-4 w-4 mr-1.5"></svg>
                  View Students
                </button>
              }
            </div>
          </div>

          @if (!c.is_mock_course) {
            <div class="mb-4 flex items-start gap-3 rounded-lg border bg-muted/30 px-4 py-3">
              <app-switch
                id="window-skips-gate"
                class="mt-0.5"
                [checked]="c.window_skips_gate"
                [disabled]="saving()"
                (checkedChange)="setWindowSkipsGate($event)"
              />
              <label for="window-skips-gate" class="min-w-0 cursor-pointer text-sm">
                <span class="font-medium">"Open up to" also skips the 70% rule</span>
                <span class="mt-0.5 block text-xs text-muted-foreground">
                  {{
                    c.window_skips_gate
                      ? 'On: lessons a group opens with "Open up to" are open even without 70% on the homework before.'
                      : 'Off: "Open up to" only caps how far pupils can go. They still need 70% on the homework before each topic. "Open one lesson" still skips it.'
                  }}
                </span>
              </label>
            </div>
          }

          @if (c.is_mock_course) {
            <app-mock-course-panel [courseId]="courseIdNum()" />
          } @else {
            <div class="space-y-3">
              @if (topicsOrder().length > 0) {
                <div class="space-y-3" cdkDropList (cdkDropListDropped)="dropTopic($event)">
                  @for (topic of topicsOrder(); track topic.id) {
                    <div cdkDrag class="relative group">
                      <button
                        cdkDragHandle
                        type="button"
                        [class]="topicGripClass"
                        aria-label="Drag to reorder"
                        title="Drag to reorder"
                      >
                        <svg [appIcon]="GripVertical" class="h-4 w-4"></svg>
                      </button>
                      <app-course-topic-editor
                        [courseId]="courseIdNum()"
                        [topic]="topic"
                        [isOpen]="isTopicOpen(topic.id)"
                        [tab]="tabFor(topic.id)"
                        (toggle)="toggleTopic(topic.id)"
                        (tabChange)="setTab(topic.id, $event)"
                        (deleted)="load()"
                      />
                    </div>
                  }
                </div>
              }

              @if (addingTopic()) {
                <div class="border rounded-xl p-4 bg-card space-y-3">
                  <input
                    appInput
                    placeholder="Topic title"
                    autofocus
                    [value]="newTopicTitle()"
                    (input)="newTopicTitle.set($any($event.target).value)"
                  />
                  <div class="flex gap-2">
                    <button
                      appButton
                      size="sm"
                      type="button"
                      [disabled]="!newTopicTitle().trim() || creatingTopic()"
                      (click)="createTopic()"
                    >
                      Add
                    </button>
                    <button
                      appButton
                      size="sm"
                      variant="outline"
                      type="button"
                      (click)="addingTopic.set(false)"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              } @else {
                <button
                  appButton
                  variant="outline"
                  type="button"
                  class="w-full"
                  (click)="addingTopic.set(true)"
                >
                  <svg [appIcon]="Plus" class="h-4 w-4 mr-2"></svg>
                  Add Topic
                </button>
              }
            </div>
            <app-course-unit-tests [courseId]="courseIdNum()" [courseTitle]="c.title" [version]="topicsOrder()" />
            <app-course-topic-orders [courseId]="courseIdNum()" [topics]="topicsOrder()" />
          }
        </div>
      } @else {
        <p class="text-center mt-16 text-muted-foreground">Course not found.</p>
      }
    }
  `,
})
export class AdminCourseEditorPage {
  readonly courseId = input.required<string>();

  private readonly courses = inject(CourseService);
  private readonly toast = inject(ToastService);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly BarChart2 = BarChart2;
  protected readonly Check = Check;
  protected readonly ChevronLeft = ChevronLeft;
  protected readonly GripVertical = GripVertical;
  protected readonly Pencil = Pencil;
  protected readonly Plus = Plus;
  protected readonly X = X;

  /** The topic grip floats over the card's top-left corner instead of sitting in the row. */
  protected readonly topicGripClass = cn('absolute left-2 top-4 z-10', GRIP_CLASS);

  protected readonly courseIdNum = computed(() => Number(this.courseId()));

  protected readonly course = signal<CourseDetail | null>(null);
  protected readonly isLoading = signal(true);
  protected readonly topicsOrder = signal<TopicSummary[]>([]);

  protected readonly openTopics = signal<ReadonlySet<number>>(new Set<number>());
  protected readonly activeTab = signal<Record<number, TopicTab>>({});

  protected readonly editingCourse = signal(false);
  protected readonly editTitle = signal('');
  protected readonly editDesc = signal('');
  protected readonly saving = signal(false);
  protected readonly addingTopic = signal(false);
  protected readonly newTopicTitle = signal('');
  protected readonly creatingTopic = signal(false);

  constructor() {
    effect(() => {
      const id = this.courseIdNum();
      untracked(() => this.loadCourse(id));
    });
  }

  protected isTopicOpen(topicId: number): boolean {
    return this.openTopics().has(topicId);
  }

  protected tabFor(topicId: number): TopicTab {
    return this.activeTab()[topicId] ?? 'lessons';
  }

  protected toggleTopic(topicId: number): void {
    const next = new Set(this.openTopics());
    if (next.has(topicId)) next.delete(topicId);
    else next.add(topicId);
    this.openTopics.set(next);
  }

  protected setTab(topicId: number, tab: TopicTab): void {
    this.activeTab.update((prev) => ({ ...prev, [topicId]: tab }));
  }

  protected back(): void {
    void this.router.navigate(['/admin/courses']);
  }

  protected viewStudents(): void {
    void this.router.navigate(['/admin/courses', this.courseIdNum(), 'students']);
  }

  protected startEdit(course: CourseDetail): void {
    this.editTitle.set(course.title);
    this.editDesc.set(course.description ?? '');
    this.editingCourse.set(true);
  }

  protected saveCourse(): void {
    this.update({ title: this.editTitle(), description: this.editDesc() });
  }

  protected markAsMock(): void {
    this.update({ is_mock_course: true });
  }

  protected setWindowSkipsGate(on: boolean): void {
    this.update({ window_skips_gate: on });
  }

  protected createTopic(): void {
    this.creatingTopic.set(true);
    this.courses
      .createTopic(this.courseIdNum(), {
        title: this.newTopicTitle(),
        order_index: nextPosition(this.topicsOrder()),
      })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.creatingTopic.set(false);
          this.newTopicTitle.set('');
          this.addingTopic.set(false);
          this.load();
          this.toast.toast({ title: 'Topic created' });
        },
        error: () => this.creatingTopic.set(false),
      });
  }

  /** Writes the new numbering back and renumbers the local copy; see the file comment. */
  protected dropTopic(event: CdkDragDrop<unknown>): void {
    if (event.previousIndex === event.currentIndex) return;
    const reordered = [...this.topicsOrder()];
    moveItemInArray(reordered, event.previousIndex, event.currentIndex);
    const writes: Observable<unknown>[] = [];
    reordered.forEach((topic, index) => {
      if (topic.order_index !== index) {
        writes.push(this.courses.updateTopic(this.courseIdNum(), topic.id, { order_index: index }));
      }
    });
    this.topicsOrder.set(reordered.map((topic, index) => ({ ...topic, order_index: index })));
    if (!writes.length) return;
    forkJoin(writes)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        error: () => {
          this.toast.toast({
            title: 'Topic order not saved',
            description: 'Showing the saved order again. Try the drag once more.',
            variant: 'destructive',
          });
          this.load();
        },
      });
  }

  protected load(): void {
    this.loadCourse(this.courseIdNum());
  }

  private update(
    data: Partial<{
      title: string;
      description: string;
      is_mock_course: boolean;
      window_skips_gate: boolean;
    }>,
  ): void {
    this.saving.set(true);
    this.courses
      .updateCourse(this.courseIdNum(), data)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.saving.set(false);
          this.editingCourse.set(false);
          this.load();
          this.toast.toast({ title: 'Course updated' });
        },
        error: () => this.saving.set(false),
      });
  }

  private loadCourse(courseId: number): void {
    this.isLoading.set(true);
    this.courses
      .getCourse(courseId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (course) => {
          this.course.set(course);
          this.topicsOrder.set([...course.topics]);
          this.isLoading.set(false);
        },
        error: () => {
          this.course.set(null);
          this.isLoading.set(false);
        },
      });
  }
}

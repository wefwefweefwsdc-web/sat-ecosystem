import { Component, DestroyRef, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Router } from '@angular/router';
import {
  Bot,
  Check,
  ChevronDown,
  ChevronUp,
  ClipboardCheck,
  FileUp,
  PenLine,
  Pencil,
  Plus,
  RefreshCw,
  Shuffle,
  Trash2,
  X,
} from 'lucide';
import { Badge, Button, Icon, Input, Textarea, ToastService } from '@ui';
import { apiErrorMessage } from '@core/api/api-error';
import {
  CourseService,
  UnitTestsService,
  type AdminUnitTest,
  type AdminUnitTestsResponse,
  type UnitTestLesson,
  type UnitTestPromptSource,
  type UnitTestSection,
} from '@core/courses';

/**
 * The "Unit tests" card on /admin/courses/:id. A unit test is a one-module test that sits after
 * a lesson of the course and opens for a pupil when that lesson does (api/src/modules/courses/
 * unitTests.ts). The card lists the course's published lessons as slots — every Nth lesson is a
 * suggested slot, N being `courses.unit_test_every` (5 unless changed here) — and any lesson can
 * take one. A unit test is made one of two ways: empty, then filled in the Test Builder; or from
 * a JSON Import document, with a prompt to give an AI that already names the lessons it covers.
 * Both start as drafts; Publish goes through the Test Builder's PATCH, so the quality check runs.
 *
 * A unit test can hold a pool — the manager's 50 questions — and serve each pupil `pick_count` of
 * them at random (the API draws them when the sitting starts). The clock follows SAT pace for the
 * questions a pupil gets unless the admin types the minutes.
 */

/** Minutes per question in the real SAT: Math 35 min / 22, Reading and Writing 32 min / 27. */
const SAT_PACE: Record<UnitTestSection, number> = { math: 35 / 22, reading_writing: 32 / 27 };

/** Minutes for `n` questions at SAT pace, 1 to 180 — the same sum as the API's paceMinutes. */
function pace(section: UnitTestSection | null, n: number): number {
  return Math.min(180, Math.max(1, Math.round(n * SAT_PACE[section ?? 'math'])));
}

/** A whole number from 1 to 200 typed in a field, or null when it is empty or not one. */
function countFrom(text: string): number | null {
  const n = Math.round(Number(text.trim()));
  return text.trim() && Number.isFinite(n) && n >= 1 ? Math.min(200, n) : null;
}

interface Slot {
  lesson: UnitTestLesson;
  /** Every Nth published lesson. */
  suggested: boolean;
  tests: AdminUnitTest[];
  /** What a unit test here covers: the lessons since the nearest unit test before it. */
  from: number;
  to: number;
}

type AddMode = 'builder' | 'json';

@Component({
  selector: 'app-course-unit-tests',
  imports: [Badge, Button, Icon, Input, Textarea],
  host: { class: 'block' },
  template: `
    <div class="rounded-xl border bg-card">
      <button
        type="button"
        class="flex w-full items-center gap-3 px-4 py-3 text-left"
        [attr.aria-expanded]="open()"
        (click)="open.set(!open())"
      >
        <span class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
          <svg [appIcon]="ClipboardCheck" class="h-5 w-5"></svg>
        </span>
        <span class="min-w-0 flex-1">
          <span class="block font-semibold">Unit tests</span>
          <span class="block text-xs text-muted-foreground">{{ summary() }}</span>
        </span>
        <svg [appIcon]="open() ? ChevronUp : ChevronDown" class="h-4 w-4 text-muted-foreground"></svg>
      </button>

      @if (open()) {
        <div class="space-y-4 border-t px-4 py-4">
          <!-- Every N -->
          <div class="flex flex-wrap items-center gap-2 text-sm">
            <span class="text-muted-foreground">Suggest a unit test every</span>
            <input
              appInput
              type="number"
              min="1"
              max="100"
              class="h-8 w-20"
              aria-label="Lessons between unit tests"
              [value]="everyDraft()"
              (input)="everyDraft.set($any($event.target).value)"
              (keydown.enter)="saveEvery()"
            />
            <span class="text-muted-foreground">lessons</span>
            @if (everyChanged()) {
              <button appButton size="sm" type="button" [disabled]="savingEvery()" (click)="saveEvery()">
                Save
              </button>
            }
            <button
              appButton
              variant="ghost"
              size="sm"
              type="button"
              class="ml-auto text-muted-foreground"
              title="Reload lessons and unit tests"
              [disabled]="loading()"
              (click)="load()"
            >
              <svg [appIcon]="RefreshCw" class="h-3.5 w-3.5 mr-1"></svg>
              Refresh
            </button>
          </div>

          <p class="text-xs text-muted-foreground">
            Pupils sit a unit test in the real exam screen: one timed module with the question
            navigator, flags and the review page. It opens when the lesson before it opens, and its
            score stays out of the SAT score history. New unit tests start as drafts. A unit test
            can hold more questions than a pupil gets: "Random" gives each pupil a different set,
            drawn from all of them.
          </p>

          @if (loading() && !data()) {
            <div class="space-y-2">
              @for (i of [1, 2, 3]; track i) {
                <div class="h-12 rounded-lg bg-muted animate-pulse"></div>
              }
            </div>
          } @else if (slots().length === 0) {
            <div class="rounded-lg border-2 border-dashed py-8 text-center text-sm text-muted-foreground">
              Publish some lessons first. A unit test goes after a published lesson.
            </div>
          } @else {
            <!-- Any lesson, not only the suggested ones -->
            <div class="flex flex-wrap items-center gap-2 rounded-lg bg-muted/40 px-3 py-2">
              <svg [appIcon]="Plus" class="h-4 w-4 shrink-0 text-muted-foreground"></svg>
              <span class="text-sm text-muted-foreground">Add one after any lesson</span>
              <select
                class="h-8 min-w-[12rem] flex-1 rounded-md border bg-background px-2 text-sm"
                aria-label="Lesson the new unit test follows"
                (change)="pickLesson($any($event.target))"
              >
                <option value="">Choose a lesson…</option>
                @for (s of allSlots(); track s.lesson.id) {
                  <option [value]="s.lesson.id">{{ s.lesson.number }}. {{ s.lesson.title }}</option>
                }
              </select>
            </div>

            <div class="divide-y rounded-lg border">
              @for (s of slots(); track s.lesson.id) {
                <div class="space-y-2 px-3 py-3">
                  <div class="flex flex-wrap items-center gap-2">
                    <span
                      class="flex h-6 min-w-6 items-center justify-center rounded-full bg-muted px-1.5 text-xs font-semibold tabular-nums"
                    >
                      {{ s.lesson.number }}
                    </span>
                    <div class="min-w-0 flex-1">
                      <p class="truncate text-sm font-medium">After "{{ s.lesson.title }}"</p>
                      <p class="truncate text-xs text-muted-foreground">
                        {{ s.lesson.topic_title }} · covers
                        {{ s.from === s.to ? 'lesson ' + s.to : 'lessons ' + s.from + '–' + s.to }}
                      </p>
                    </div>
                    @if (s.suggested && s.tests.length === 0) {
                      <span appBadge variant="outline" class="text-muted-foreground">Suggested</span>
                    }
                    @if (adding() !== s.lesson.id) {
                      <button appButton variant="outline" size="sm" type="button" (click)="startAdd(s.lesson.id)">
                        <svg [appIcon]="Plus" class="h-3.5 w-3.5 mr-1"></svg>
                        {{ s.tests.length ? 'Add another' : 'Add unit test' }}
                      </button>
                    }
                  </div>

                  @for (t of s.tests; track t.id) {
                    <div class="ml-8 flex flex-wrap items-center gap-2 rounded-lg border bg-background px-3 py-2">
                      <div class="min-w-0 flex-1">
                        @if (renaming() === t.id) {
                          <div class="flex items-center gap-1.5">
                            <input
                              appInput
                              class="h-8"
                              aria-label="Unit test title"
                              [value]="renameText()"
                              (input)="renameText.set($any($event.target).value)"
                              (keydown.enter)="saveRename(t)"
                              (keydown.escape)="renaming.set(null)"
                            />
                            <button appButton size="icon" type="button" class="h-8 w-8" title="Save" (click)="saveRename(t)">
                              <svg [appIcon]="Check" class="h-4 w-4"></svg>
                            </button>
                            <button
                              appButton
                              variant="ghost"
                              size="icon"
                              type="button"
                              class="h-8 w-8"
                              title="Cancel"
                              (click)="renaming.set(null)"
                            >
                              <svg [appIcon]="X" class="h-4 w-4"></svg>
                            </button>
                          </div>
                        } @else {
                          <p class="flex items-center gap-2 text-sm font-medium">
                            <span class="truncate">{{ t.title }}</span>
                            <span appBadge [variant]="t.is_published ? 'default' : 'secondary'">
                              {{ t.is_published ? 'Published' : 'Draft' }}
                            </span>
                          </p>
                        }
                        <p class="mt-0.5 text-xs text-muted-foreground">
                          {{ sectionLabel(t.section) }} ·
                          @if (t.pick_count && t.pick_count < t.question_count) {
                            <span class="font-medium text-foreground">{{ t.pick_count }} random</span>
                            of {{ t.question_count }} questions
                          } @else if (t.pick_count && t.question_count === 0) {
                            no questions yet · {{ t.pick_count }} per pupil
                          } @else if (t.pick_count) {
                            {{ t.question_count }} questions ·
                            <span class="text-amber-700 dark:text-amber-400">
                              set to {{ t.pick_count }} per pupil, so everyone gets all of them
                            </span>
                          } @else {
                            {{ t.question_count }} questions
                          }
                          @if (t.time_limit_minutes) {
                            · {{ t.time_limit_minutes }} min
                          }
                          @if (t.attempts) {
                            · {{ t.attempts }} {{ t.attempts === 1 ? 'pupil sat it' : 'sittings' }}
                          }
                          @if (t.module_count !== 1) {
                            · <span class="text-destructive">{{ t.module_count }} modules (should be 1)</span>
                          }
                        </p>
                      </div>
                      <div class="flex flex-wrap items-center gap-1">
                        <button appButton variant="outline" size="sm" type="button" (click)="openBuilder(t.id)">
                          <svg [appIcon]="PenLine" class="h-3.5 w-3.5 mr-1"></svg>
                          Test Builder
                        </button>
                        <button
                          appButton
                          size="sm"
                          type="button"
                          [variant]="t.is_published ? 'ghost' : 'default'"
                          [disabled]="busy() === t.id"
                          (click)="togglePublished(t)"
                        >
                          {{ t.is_published ? 'Unpublish' : 'Publish' }}
                        </button>
                        <button
                          appButton
                          variant="ghost"
                          size="sm"
                          type="button"
                          title="Give each pupil a random part of the questions"
                          [attr.aria-expanded]="picking() === t.id"
                          [disabled]="busy() === t.id"
                          (click)="picking() === t.id ? picking.set(null) : startPick(t)"
                        >
                          <svg [appIcon]="Shuffle" class="h-3.5 w-3.5 mr-1"></svg>
                          Random
                        </button>
                        <select
                          class="h-8 max-w-[9rem] rounded-md border bg-background px-1.5 text-xs text-muted-foreground"
                          [attr.aria-label]="'Move ' + t.title + ' after another lesson'"
                          [disabled]="busy() === t.id"
                          (change)="move(t, $any($event.target))"
                        >
                          <option value="">Move…</option>
                          @for (o of allSlots(); track o.lesson.id) {
                            @if (o.lesson.id !== t.after_lesson_id) {
                              <option [value]="o.lesson.id">After {{ o.lesson.number }}. {{ o.lesson.title }}</option>
                            }
                          }
                        </select>
                        <button
                          appButton
                          variant="ghost"
                          size="icon"
                          type="button"
                          class="h-8 w-8"
                          title="Rename"
                          (click)="startRename(t)"
                        >
                          <svg [appIcon]="Pencil" class="h-3.5 w-3.5"></svg>
                        </button>
                        <button
                          appButton
                          variant="ghost"
                          size="icon"
                          type="button"
                          class="h-8 w-8 text-muted-foreground hover:text-destructive"
                          title="Delete"
                          [disabled]="busy() === t.id"
                          (click)="remove(t)"
                        >
                          <svg [appIcon]="Trash2" class="h-3.5 w-3.5"></svg>
                        </button>
                      </div>

                      @if (picking() === t.id) {
                        <div class="basis-full space-y-2 rounded-md border border-primary/30 bg-primary/[0.03] p-3">
                          <p class="text-xs text-muted-foreground">
                            Each pupil gets this many questions, drawn at random from the
                            {{ t.question_count }} in this test when they start, so pupils get
                            different papers. Easy, medium and hard keep the same mix as the whole
                            test, and a refresh keeps the same paper. Leave it empty to give everyone
                            every question.
                          </p>
                          <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
                            <label class="space-y-1 text-xs text-muted-foreground">
                              <span>Questions per pupil</span>
                              <input
                                appInput
                                type="number"
                                min="1"
                                max="200"
                                class="h-9"
                                [placeholder]="'All ' + t.question_count"
                                [value]="pickDraft()"
                                (input)="pickDraft.set($any($event.target).value)"
                                (keydown.enter)="savePick(t)"
                              />
                            </label>
                            <label class="space-y-1 text-xs text-muted-foreground">
                              <span>
                                Minutes
                                @if (pickPace(t); as p) {
                                  · SAT pace is {{ p }}
                                }
                                @if (t.time_limit_minutes && t.time_limit_minutes !== pickMinutes(t)) {
                                  · now {{ t.time_limit_minutes }}
                                }
                              </span>
                              <input
                                appInput
                                type="number"
                                min="1"
                                max="180"
                                class="h-9"
                                [value]="pickMinutes(t) ?? ''"
                                (input)="setPickMinutes($any($event.target).value)"
                                (keydown.enter)="savePick(t)"
                              />
                            </label>
                          </div>
                          @if (pickWarning(t); as w) {
                            <p class="text-xs text-amber-700 dark:text-amber-400">{{ w }}</p>
                          }
                          <div class="flex flex-wrap gap-2">
                            <button appButton size="sm" type="button" [disabled]="busy() === t.id" (click)="savePick(t)">
                              Save
                            </button>
                            @if (t.pick_count) {
                              <button
                                appButton
                                variant="outline"
                                size="sm"
                                type="button"
                                [disabled]="busy() === t.id"
                                (click)="serveAll(t)"
                              >
                                Give everyone all {{ t.question_count }}
                              </button>
                            }
                            <button appButton variant="ghost" size="sm" type="button" (click)="picking.set(null)">
                              Cancel
                            </button>
                          </div>
                        </div>
                      }
                    </div>
                  }

                  @if (adding() === s.lesson.id) {
                    <div class="ml-8 space-y-3 rounded-lg border border-primary/30 bg-primary/[0.03] p-3">
                      <div class="flex items-center gap-1 rounded-md bg-muted p-0.5 text-sm w-fit">
                        <button type="button" [class]="modeClass('builder')" (click)="mode.set('builder')">
                          Build in Test Builder
                        </button>
                        <button type="button" [class]="modeClass('json')" (click)="mode.set('json')">
                          Paste JSON
                        </button>
                      </div>

                      <div [class]="fieldsClass()">
                        <label class="space-y-1 text-xs text-muted-foreground">
                          <span>Section</span>
                          <select
                            class="h-9 w-full rounded-md border bg-background px-2 text-sm text-foreground"
                            [value]="section()"
                            (change)="setSection($any($event.target).value)"
                          >
                            <option value="math">Math</option>
                            <option value="reading_writing">Reading and Writing</option>
                          </select>
                        </label>
                        @if (mode() === 'builder' || promptSource() === 'write') {
                          <label class="space-y-1 text-xs text-muted-foreground">
                            <span>{{ mode() === 'json' ? 'Questions the AI writes' : 'Questions' }}</span>
                            <input
                              appInput
                              type="number"
                              min="1"
                              max="200"
                              class="h-9"
                              [value]="questions()"
                              (input)="setQuestions($any($event.target).value)"
                            />
                          </label>
                        }
                        @if (mode() === 'json') {
                          <label class="space-y-1 text-xs text-muted-foreground">
                            <span>Questions per pupil · optional</span>
                            <input
                              appInput
                              type="number"
                              min="1"
                              max="200"
                              class="h-9"
                              placeholder="All of them"
                              [value]="pickText()"
                              (input)="pickText.set($any($event.target).value)"
                            />
                          </label>
                        }
                        <label class="space-y-1 text-xs text-muted-foreground">
                          <span>
                            Minutes
                            @if (paceMinutes(); as p) {
                              · SAT pace is {{ p }}
                            }
                          </span>
                          <input
                            appInput
                            type="number"
                            min="1"
                            max="180"
                            class="h-9"
                            [value]="minutesShown()"
                            (input)="setMinutes($any($event.target).value)"
                          />
                        </label>
                      </div>

                      @if (mode() === 'builder') {
                        <p class="text-xs text-muted-foreground">
                          Makes an empty draft with one {{ sectionLabel(section()) }} module and
                          opens it in the Test Builder, where you add the questions one by one.
                        </p>
                        <div class="flex gap-2">
                          <button appButton size="sm" type="button" [disabled]="creating()" (click)="createEmpty(s.lesson.id)">
                            <svg [appIcon]="PenLine" class="h-3.5 w-3.5 mr-1"></svg>
                            {{ creating() ? 'Creating…' : 'Create and open the builder' }}
                          </button>
                          <button appButton variant="ghost" size="sm" type="button" (click)="adding.set(null)">
                            Cancel
                          </button>
                        </div>
                      } @else {
                        <div class="space-y-2 rounded-md border bg-background px-3 py-2">
                          <div class="flex flex-wrap items-center gap-2">
                            <svg [appIcon]="Bot" class="h-4 w-4 shrink-0 text-primary"></svg>
                            <div class="flex items-center gap-1 rounded-md bg-muted p-0.5 text-xs">
                              <button type="button" [class]="sourceClass('file')" (click)="promptSource.set('file')">
                                Convert my file
                              </button>
                              <button type="button" [class]="sourceClass('write')" (click)="promptSource.set('write')">
                                Write new questions
                              </button>
                            </div>
                            <button
                              appButton
                              variant="outline"
                              size="sm"
                              type="button"
                              class="ml-auto"
                              [disabled]="copying()"
                              (click)="copyPrompt(s.lesson.id)"
                            >
                              {{ copying() ? 'Copying…' : 'Copy AI prompt' }}
                            </button>
                          </div>
                          <p class="text-xs text-muted-foreground">
                            @if (promptSource() === 'file') {
                              Give the prompt to ChatGPT, Claude or Gemini together with the file
                              (PDF, Word or photos). It turns every question into the JSON format —
                              tables, graphs and diagrams included — with the file's answers and
                              explanations. Paste what the AI answers below.
                            } @else {
                              Give the prompt to ChatGPT, Claude or Gemini. It writes
                              {{ questions() }} new questions on the lessons this test covers, in
                              the JSON format. Paste what the AI answers below.
                            }
                          </p>
                        </div>
                        <textarea
                          appTextarea
                          rows="8"
                          class="font-mono text-xs"
                          placeholder='Paste the JSON here: an object with "title" and one entry in "modules".'
                          [value]="jsonText()"
                          (input)="jsonText.set($any($event.target).value)"
                        ></textarea>
                        @if (importNote(); as n) {
                          <p [class]="n.warn ? 'text-xs text-amber-700 dark:text-amber-400' : 'text-xs text-muted-foreground'">
                            {{ n.text }}
                          </p>
                        }
                        <div class="flex flex-wrap items-center gap-2">
                          <button
                            appButton
                            size="sm"
                            type="button"
                            [disabled]="importing() || !jsonText().trim()"
                            (click)="importJson(s.lesson.id)"
                          >
                            {{ importing() ? 'Importing…' : 'Import as a draft' }}
                          </button>
                          <input
                            #picker
                            type="file"
                            accept=".json,application/json"
                            class="hidden"
                            (change)="readFile($any($event.target))"
                          />
                          <button appButton variant="outline" size="sm" type="button" (click)="picker.click()">
                            <svg [appIcon]="FileUp" class="h-3.5 w-3.5 mr-1"></svg>
                            Load a .json file
                          </button>
                          <button appButton variant="ghost" size="sm" type="button" (click)="adding.set(null)">
                            Cancel
                          </button>
                        </div>
                      }
                    </div>
                  }
                </div>
              }
            </div>

            @if (unplaced().length) {
              <div class="space-y-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-3 dark:border-amber-700/60 dark:bg-amber-950/30">
                <p class="text-sm font-medium text-amber-900 dark:text-amber-200">
                  Not after a published lesson
                </p>
                <p class="text-xs text-amber-800 dark:text-amber-300">
                  Their lesson was deleted or unpublished, so pupils do not see them. Move each one
                  after a lesson.
                </p>
                @for (t of unplaced(); track t.id) {
                  <div class="flex flex-wrap items-center gap-2 rounded-md bg-background px-3 py-2">
                    <span class="min-w-0 flex-1 truncate text-sm">{{ t.title }}</span>
                    <select
                      class="h-8 max-w-[12rem] rounded-md border bg-background px-1.5 text-xs"
                      [attr.aria-label]="'Move ' + t.title + ' after a lesson'"
                      [disabled]="busy() === t.id"
                      (change)="move(t, $any($event.target))"
                    >
                      <option value="">Move after…</option>
                      @for (o of allSlots(); track o.lesson.id) {
                        <option [value]="o.lesson.id">{{ o.lesson.number }}. {{ o.lesson.title }}</option>
                      }
                    </select>
                    <button appButton variant="outline" size="sm" type="button" (click)="openBuilder(t.id)">
                      Test Builder
                    </button>
                    <button
                      appButton
                      variant="ghost"
                      size="icon"
                      type="button"
                      class="h-8 w-8 text-muted-foreground hover:text-destructive"
                      title="Delete"
                      (click)="remove(t)"
                    >
                      <svg [appIcon]="Trash2" class="h-3.5 w-3.5"></svg>
                    </button>
                  </div>
                }
              </div>
            }
          }
        </div>
      }
    </div>
  `,
})
export class CourseUnitTestsPanel {
  readonly courseId = input.required<number>();
  readonly courseTitle = input<string>('');
  /** Changes whenever the editor reloads the course (topics added, moved, deleted). */
  readonly version = input<unknown>(null);

  private readonly unitTests = inject(UnitTestsService);
  private readonly courses = inject(CourseService);
  private readonly router = inject(Router);
  private readonly toast = inject(ToastService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly Bot = Bot;
  protected readonly Check = Check;
  protected readonly ChevronDown = ChevronDown;
  protected readonly ChevronUp = ChevronUp;
  protected readonly ClipboardCheck = ClipboardCheck;
  protected readonly FileUp = FileUp;
  protected readonly PenLine = PenLine;
  protected readonly Pencil = Pencil;
  protected readonly Plus = Plus;
  protected readonly RefreshCw = RefreshCw;
  protected readonly Shuffle = Shuffle;
  protected readonly Trash2 = Trash2;
  protected readonly X = X;

  protected readonly open = signal(true);
  protected readonly loading = signal(false);
  protected readonly data = signal<AdminUnitTestsResponse | null>(null);

  protected readonly everyDraft = signal('5');
  protected readonly savingEvery = signal(false);

  protected readonly adding = signal<number | null>(null);
  protected readonly mode = signal<AddMode>('builder');
  protected readonly section = signal<UnitTestSection>('math');
  protected readonly questions = signal(10);
  protected readonly minutes = signal(16);
  /** Until the admin types the minutes, they follow SAT pace for the questions a pupil gets. */
  private readonly minutesTouched = signal(false);
  /** The add form's "questions per pupil", as typed; empty serves every question. */
  protected readonly pickText = signal('');
  /** What the AI prompt asks for: convert the manager's file, or write new questions. */
  protected readonly promptSource = signal<UnitTestPromptSource>('file');
  protected readonly jsonText = signal('');
  protected readonly creating = signal(false);
  protected readonly importing = signal(false);
  protected readonly copying = signal(false);

  protected readonly busy = signal<number | null>(null);
  protected readonly renaming = signal<number | null>(null);
  protected readonly renameText = signal('');

  /** The unit test whose "Random" editor is open. */
  protected readonly picking = signal<number | null>(null);
  protected readonly pickDraft = signal('');
  /** The editor's minutes, once typed; null while they follow SAT pace. */
  private readonly pickMinutesTyped = signal<number | null>(null);

  /** Every published lesson as a slot, in the order the course walks them. */
  protected readonly allSlots = computed<Slot[]>(() => {
    const d = this.data();
    if (!d) return [];
    const every = Math.max(1, d.unit_test_every);
    const byLesson = new Map<number, AdminUnitTest[]>();
    for (const t of d.unit_tests) {
      if (t.after_lesson_id === null) continue;
      byLesson.set(t.after_lesson_id, [...(byLesson.get(t.after_lesson_id) ?? []), t]);
    }
    const out: Slot[] = [];
    let lastPlaced = 0;
    for (const lesson of d.lessons) {
      if (lesson.number === null) continue;
      const tests = byLesson.get(lesson.id) ?? [];
      out.push({ lesson, suggested: lesson.number % every === 0, tests, from: lastPlaced + 1, to: lesson.number });
      if (tests.length) lastPlaced = lesson.number;
    }
    return out;
  });

  /** The slots worth a row: suggested ones, ones holding a unit test, and the one being added to. */
  protected readonly slots = computed(() => {
    const adding = this.adding();
    return this.allSlots().filter((s) => s.suggested || s.tests.length > 0 || s.lesson.id === adding);
  });

  /** Unit tests whose lesson is gone or is a draft: pupils cannot reach them. */
  protected readonly unplaced = computed(() => {
    const d = this.data();
    if (!d) return [];
    const published = new Set(d.lessons.filter((l) => l.number !== null).map((l) => l.id));
    return d.unit_tests.filter((t) => t.after_lesson_id === null || !published.has(t.after_lesson_id));
  });

  protected readonly summary = computed(() => {
    const d = this.data();
    if (!d) return 'One-module tests between lessons, in the real exam screen';
    const total = d.unit_tests.length;
    const live = d.unit_tests.filter((t) => t.is_published).length;
    const every = `suggested every ${d.unit_test_every} lessons`;
    if (!total) return `None yet · ${every}`;
    return `${total} unit test${total === 1 ? '' : 's'} · ${live} published · ${every}`;
  });

  protected readonly everyChanged = computed(() => {
    const d = this.data();
    return !!d && Number(this.everyDraft()) !== d.unit_test_every;
  });

  /** The pasted JSON, once it parses: how many questions its module holds, and its section. */
  protected readonly pasted = computed<{ count: number; section: UnitTestSection | null } | null>(() => {
    const text = this.jsonText().trim();
    if (!text) return null;
    try {
      return docShape(JSON.parse(stripFence(text)));
    } catch {
      return null;
    }
  });

  protected readonly pickCount = computed(() => countFrom(this.pickText()));

  /** Questions one sitting will get, as far as the add form knows; null when it cannot tell yet. */
  private readonly servedCount = computed<number | null>(() => {
    if (this.mode() === 'builder') return this.questions();
    const pool = this.pasted()?.count || (this.promptSource() === 'write' ? this.questions() : null);
    const pick = this.pickCount();
    if (pick) return pool ? Math.min(pick, pool) : pick;
    return pool;
  });

  protected readonly paceMinutes = computed<number | null>(() => {
    const n = this.servedCount();
    const section = this.mode() === 'json' ? (this.pasted()?.section ?? this.section()) : this.section();
    return n ? pace(section, n) : null;
  });

  /** The minutes the form shows and sends: typed ones, else SAT pace. */
  protected readonly minutesShown = computed(() =>
    this.minutesTouched() ? this.minutes() : (this.paceMinutes() ?? this.minutes()),
  );

  /** What the import will do with the pasted questions, under the text box. */
  protected readonly importNote = computed<{ text: string; warn: boolean } | null>(() => {
    const doc = this.pasted();
    const pick = this.pickCount();
    if (!doc) return null;
    const n = doc.count;
    if (!n) return { text: 'The JSON has no questions in its module.', warn: true };
    const has = `The JSON has ${n} question${n === 1 ? '' : 's'}`;
    if (!pick) return { text: `${has}; every pupil gets all of them.`, warn: false };
    if (pick >= n) return { text: `${has}, so with ${pick} per pupil everyone gets all of them.`, warn: true };
    return {
      text: `${has}. Each pupil gets ${pick} of them at random, with easy, medium and hard in the same mix.`,
      warn: false,
    };
  });

  protected readonly fieldsClass = computed(() => {
    const fields = this.mode() === 'builder' ? 3 : this.promptSource() === 'write' ? 4 : 3;
    return 'grid grid-cols-1 gap-2 ' + (fields === 4 ? 'sm:grid-cols-2 lg:grid-cols-4' : 'sm:grid-cols-3');
  });

  constructor() {
    effect(() => {
      const id = this.courseId();
      this.version();
      untracked(() => this.fetch(id));
    });
  }

  protected load(): void {
    this.fetch(this.courseId());
  }

  protected sectionLabel(s: UnitTestSection | null): string {
    return s === 'math' ? 'Math' : s === 'reading_writing' ? 'Reading and Writing' : 'No section';
  }

  protected modeClass(m: AddMode): string {
    return (
      'rounded px-3 py-1 transition-colors ' +
      (this.mode() === m ? 'bg-background font-medium shadow-sm' : 'text-muted-foreground hover:text-foreground')
    );
  }

  protected sourceClass(s: UnitTestPromptSource): string {
    return (
      'rounded px-2.5 py-1 transition-colors ' +
      (this.promptSource() === s ? 'bg-background font-medium shadow-sm' : 'text-muted-foreground hover:text-foreground')
    );
  }

  protected pickLesson(select: HTMLSelectElement): void {
    const id = Number(select.value);
    select.value = '';
    if (id) this.startAdd(id);
  }

  protected startAdd(lessonId: number): void {
    this.adding.set(lessonId);
    this.jsonText.set('');
    this.pickText.set('');
    this.minutesTouched.set(false);
    this.section.set(this.guessSection());
  }

  protected setSection(value: string): void {
    this.section.set(value === 'reading_writing' ? 'reading_writing' : 'math');
  }

  protected setQuestions(value: string): void {
    const n = Math.round(Number(value));
    if (!Number.isFinite(n) || n < 1) return;
    this.questions.set(Math.min(200, n));
  }

  protected setMinutes(value: string): void {
    const n = Math.round(Number(value));
    if (!Number.isFinite(n) || n < 1) return;
    this.minutesTouched.set(true);
    this.minutes.set(Math.min(180, n));
  }

  // ── The "Random" editor on a unit test's row ──

  protected startPick(t: AdminUnitTest): void {
    this.pickDraft.set(t.pick_count ? String(t.pick_count) : '');
    this.pickMinutesTyped.set(null);
    this.picking.set(t.id);
  }

  /** SAT pace for what one sitting would get with the count typed in the editor. */
  protected pickPace(t: AdminUnitTest): number | null {
    const pick = countFrom(this.pickDraft());
    const n = pick ? Math.min(pick, t.question_count) : t.question_count;
    return n ? pace(t.section, n) : null;
  }

  protected pickMinutes(t: AdminUnitTest): number | null {
    return this.pickMinutesTyped() ?? this.pickPace(t);
  }

  protected setPickMinutes(value: string): void {
    const n = Math.round(Number(value));
    if (!Number.isFinite(n) || n < 1) return;
    this.pickMinutesTyped.set(Math.min(180, n));
  }

  protected pickWarning(t: AdminUnitTest): string | null {
    const pick = countFrom(this.pickDraft());
    if (!pick) return null;
    if (t.question_count === 0) return 'The test has no questions yet. Add them in the Test Builder or import them.';
    if (pick >= t.question_count) {
      return `The test has ${t.question_count} questions, so with ${pick} per pupil everyone gets all of them.`;
    }
    return null;
  }

  protected savePick(t: AdminUnitTest): void {
    const raw = this.pickDraft().trim();
    const pick = countFrom(raw);
    if (raw && !pick) {
      this.toast.toast({ title: 'Type a number from 1 to 200, or leave it empty', variant: 'destructive' });
      return;
    }
    const minutes = this.pickMinutes(t);
    this.picking.set(null);
    const served = pick ? Math.min(pick, t.question_count) : t.question_count;
    this.patch(
      t,
      { pick_count: pick, ...(minutes ? { time_limit_minutes: minutes } : {}) },
      pick && pick < t.question_count
        ? `Each pupil gets ${served} random questions${minutes ? ` in ${minutes} min` : ''}`
        : 'Everyone gets every question',
    );
  }

  protected serveAll(t: AdminUnitTest): void {
    this.picking.set(null);
    this.patch(t, { pick_count: null }, `Everyone gets all ${t.question_count} questions`);
  }

  protected saveEvery(): void {
    const n = Math.round(Number(this.everyDraft()));
    if (!Number.isFinite(n) || n < 1 || n > 100) {
      this.toast.toast({ title: 'Pick a number from 1 to 100', variant: 'destructive' });
      return;
    }
    this.savingEvery.set(true);
    this.courses
      .updateCourse(this.courseId(), { unit_test_every: n })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.savingEvery.set(false);
          this.toast.toast({ title: `Unit tests suggested every ${n} lessons` });
          this.load();
        },
        error: (err) => {
          this.savingEvery.set(false);
          this.toast.toast({ title: 'Not saved', description: apiErrorMessage(err, 'Try again'), variant: 'destructive' });
        },
      });
  }

  protected createEmpty(lessonId: number): void {
    this.creating.set(true);
    this.unitTests
      .create(this.courseId(), {
        after_lesson_id: lessonId,
        section: this.section(),
        time_limit_minutes: this.minutesShown(),
      })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (t) => {
          this.creating.set(false);
          this.adding.set(null);
          this.openBuilder(t.id);
        },
        error: (err) => {
          this.creating.set(false);
          this.toast.toast({
            title: 'Unit test not created',
            description: apiErrorMessage(err, 'Try again'),
            variant: 'destructive',
          });
        },
      });
  }

  protected copyPrompt(lessonId: number): void {
    this.copying.set(true);
    this.unitTests
      .prompt(this.courseId(), {
        after_lesson_id: lessonId,
        section: this.section(),
        questions: this.questions(),
        minutes: this.minutesShown(),
        source: this.promptSource(),
      })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: ({ prompt }) => {
          this.copying.set(false);
          navigator.clipboard.writeText(prompt).then(
            () =>
              this.toast.toast({
                title: 'Prompt copied',
                description:
                  this.promptSource() === 'file'
                    ? 'Paste it into ChatGPT, Claude or Gemini and attach the file.'
                    : 'Paste it into ChatGPT, Claude or Gemini.',
              }),
            () =>
              this.toast.toast({
                title: 'The browser blocked the clipboard',
                description: 'Allow clipboard access for this site and press Copy again.',
                variant: 'destructive',
              }),
          );
        },
        error: (err) => {
          this.copying.set(false);
          this.toast.toast({ title: 'No prompt', description: apiErrorMessage(err, 'Try again'), variant: 'destructive' });
        },
      });
  }

  protected readFile(picker: HTMLInputElement): void {
    const file = picker.files?.[0];
    picker.value = '';
    if (!file) return;
    file.text().then(
      (text) => this.jsonText.set(text),
      () => this.toast.toast({ title: 'Could not read that file', variant: 'destructive' }),
    );
  }

  protected importJson(lessonId: number): void {
    let doc: unknown;
    try {
      doc = JSON.parse(stripFence(this.jsonText()));
    } catch (e) {
      this.toast.toast({
        title: 'That is not valid JSON',
        description: e instanceof Error ? e.message : 'Check the brackets and quotes and try again.',
        variant: 'destructive',
      });
      return;
    }
    // The clock the form shows is the one saved: typed minutes, else SAT pace for what a pupil
    // gets. Only when the form cannot tell (no questions parsed) does the document's own stand.
    const pick = this.pickCount();
    const minutes = this.minutesTouched() || docShape(doc).count ? this.minutesShown() : undefined;
    this.importing.set(true);
    this.unitTests
      .importJson(this.courseId(), lessonId, doc, {
        ...(pick ? { pick_count: pick } : {}),
        ...(minutes ? { time_limit_minutes: minutes } : {}),
      })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (r) => {
          this.importing.set(false);
          this.adding.set(null);
          this.jsonText.set('');
          this.pickText.set('');
          const served = pick && pick < r.questions_created ? `, ${pick} per pupil at random` : '';
          this.toast.toast({
            title: `Imported "${r.title}" as a draft`,
            description:
              `${r.questions_created} questions${served}${minutes ? `, ${minutes} min` : ''}.` +
              (r.skipped.length ? ` ${r.skipped.length} skipped: ${r.skipped.slice(0, 2).join('; ')}` : '') +
              ' Check it in the Test Builder, then publish.',
          });
          this.load();
        },
        error: (err) => {
          this.importing.set(false);
          this.toast.toast({
            title: 'Import failed',
            description: apiErrorMessage(err, 'The document does not match the format'),
            variant: 'destructive',
          });
        },
      });
  }

  protected openBuilder(testId: number): void {
    void this.router.navigate(['/admin/tests', testId]);
  }

  protected togglePublished(t: AdminUnitTest): void {
    if (!t.is_published && t.question_count === 0) {
      this.toast.toast({
        title: 'Add questions first',
        description: 'Open it in the Test Builder and add questions, then publish.',
        variant: 'destructive',
      });
      return;
    }
    this.busy.set(t.id);
    this.unitTests
      .setPublished(t.id, !t.is_published)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.busy.set(null);
          this.toast.toast({ title: t.is_published ? 'Unpublished' : 'Published — pupils can see it' });
          this.load();
        },
        error: (err) => {
          this.busy.set(null);
          this.toast.toast({
            title: t.is_published ? 'Not unpublished' : 'Not published',
            description: apiErrorMessage(err, 'Try again'),
            variant: 'destructive',
          });
        },
      });
  }

  protected move(t: AdminUnitTest, select: HTMLSelectElement): void {
    const lessonId = Number(select.value);
    select.value = '';
    if (!lessonId) return;
    this.patch(t, { after_lesson_id: lessonId }, 'Moved');
  }

  protected startRename(t: AdminUnitTest): void {
    this.renameText.set(t.title);
    this.renaming.set(t.id);
  }

  protected saveRename(t: AdminUnitTest): void {
    const title = this.renameText().trim();
    this.renaming.set(null);
    if (!title || title === t.title) return;
    this.patch(t, { title }, 'Renamed');
  }

  protected remove(t: AdminUnitTest): void {
    const sat = t.attempts ? ` ${t.attempts} finished sittings and their scores go with it.` : '';
    if (!window.confirm(`Delete "${t.title}"?${sat} This cannot be undone.`)) return;
    this.busy.set(t.id);
    this.unitTests
      .remove(this.courseId(), t.id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.busy.set(null);
          this.toast.toast({ title: 'Unit test deleted' });
          this.load();
        },
        error: (err) => {
          this.busy.set(null);
          this.toast.toast({ title: 'Not deleted', description: apiErrorMessage(err, 'Try again'), variant: 'destructive' });
        },
      });
  }

  private patch(
    t: AdminUnitTest,
    data: { after_lesson_id?: number; title?: string; pick_count?: number | null; time_limit_minutes?: number },
    done: string,
  ): void {
    this.busy.set(t.id);
    this.unitTests
      .update(this.courseId(), t.id, data)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.busy.set(null);
          this.toast.toast({ title: done });
          this.load();
        },
        error: (err) => {
          this.busy.set(null);
          this.toast.toast({ title: 'Not saved', description: apiErrorMessage(err, 'Try again'), variant: 'destructive' });
        },
      });
  }

  /** The section of the newest unit test, else a guess from the course title. */
  private guessSection(): UnitTestSection {
    const last = [...(this.data()?.unit_tests ?? [])].reverse().find((t) => t.section !== null);
    if (last?.section) return last.section;
    return /math|matem/i.test(this.courseTitle()) ? 'math' : 'reading_writing';
  }

  private fetch(courseId: number): void {
    this.loading.set(true);
    this.unitTests
      .list(courseId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (d) => {
          this.data.set(d);
          this.everyDraft.set(String(d.unit_test_every));
          this.loading.set(false);
        },
        error: () => this.loading.set(false),
      });
  }
}

/** How many questions a JSON Import document's first module holds, and that module's section. */
function docShape(doc: unknown): { count: number; section: UnitTestSection | null } {
  const modules = (doc as { modules?: unknown } | null)?.modules;
  const first = Array.isArray(modules) ? (modules[0] as { section?: unknown; questions?: unknown } | undefined) : undefined;
  const qs = first?.questions;
  const s = typeof first?.section === 'string' ? first.section.toLowerCase() : '';
  return {
    count: Array.isArray(qs) ? qs.length : 0,
    section: s.includes('math') ? 'math' : s.includes('reading') ? 'reading_writing' : null,
  };
}

/** An AI often wraps the JSON in a ```json fence; the import wants the bare document. */
function stripFence(text: string): string {
  const t = text.trim();
  const m = /^```[a-z]*\s*\n([\s\S]*?)\n?```$/i.exec(t);
  return m ? m[1]! : t;
}

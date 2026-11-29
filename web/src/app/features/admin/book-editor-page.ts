import { Component, Injectable, computed, effect, inject, input, signal } from '@angular/core';
import { Router } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Subject } from 'rxjs';
import { Check, ChevronDown, ChevronLeft, Pencil, Plus, Trash2, X } from 'lucide';
import { Badge, Button, Icon, Input, Textarea, ToastService } from '@ui';
import {
  BookService,
  type BookChapterOut,
  type BookLessonOut,
  type BookOut,
  type BookUnitOut,
} from '@core/books';
import { cn } from '../../lib/utils';

/**
 * Port of frontend/src/pages/admin/BookEditorPage.tsx — `/admin/books/:bookId`.
 *
 * Every mutation in the React page ended with `invalidateQueries(['book-admin', bookId])`, which
 * refetched the whole book and re-rendered the tree. There is no query cache here, so the page
 * owns the book and the nested rows ask for a refetch through `BookEditorBus` — one page-scoped
 * service standing in for the one query key they all shared.
 */

const DIFFICULTIES = ['easy', 'medium', 'hard'] as const;
type Difficulty = (typeof DIFFICULTIES)[number];

const DIFF_LABEL: Record<string, string> = { easy: 'Easy', medium: 'Medium', hard: 'Hard' };
const DIFF_BADGE: Record<string, string> = {
  easy: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300',
  medium: 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300',
  hard: 'bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300',
};

const TASK_JSON_PLACEHOLDER = `[
  {
    "question_text": "Which expression is equivalent to $2x^3 + 8x^2y + xy^2 + 4y^3$?",
    "options": [
      {"id": "A", "text": "$(2x^2 + 4y)(x + y^2)$"},
      {"id": "B", "text": "$(2x^2 + y^2)(x + 4y)$"},
      {"id": "C", "text": "$(2x^3 + y^2)(x^2 + 4y^3)$"},
      {"id": "D", "text": "$(2x^3 + y^3)(x + 4y)$"}
    ],
    "correct_answer": "B"
  },
  {
    "question_text": "If $2y = 5x + 16$ and $-2y = 7x - 22$, what is the value of $24x$?",
    "options": [
      {"id": "A", "text": "$-12$"},
      {"id": "B", "text": "$-6$"},
      {"id": "C", "text": "$6$"},
      {"id": "D", "text": "$12$"}
    ],
    "correct_answer": "C"
  }
]`;

/** The one React Query key the whole tree invalidated, as a page-scoped service. */
@Injectable()
export class BookEditorBus {
  readonly changed = new Subject<void>();
}

/** '' when the value is empty or a valid JSON array, otherwise the message React showed. */
function jsonArrayError(value: string): string {
  if (!value.trim()) return '';
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return 'Must be a JSON array [ ... ]';
    return '';
  } catch {
    return 'Invalid JSON — check for missing commas or quotes';
  }
}

// ── Lesson editor row ──────────────────────────────────────────────────────────
@Component({
  selector: 'app-book-lesson-row',
  imports: [Button, Icon, Input, Textarea],
  host: { class: 'block' },
  template: `
    @if (!editing()) {
      <div class="group flex items-center gap-2 rounded-lg p-2 hover:bg-muted/30">
        <span [class]="diffPillClass()">{{ diffLabel() }}</span>
        <p class="flex-1 truncate text-sm">{{ lesson().title }}</p>
        @if (lesson().task_json) {
          <span
            class="flex-shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground"
          >
            quiz
          </span>
        }
        <div class="hidden items-center gap-1 group-hover:flex">
          <button appButton size="icon" variant="ghost" class="h-6 w-6" (click)="startEdit()">
            <svg [appIcon]="Pencil" class="h-3 w-3"></svg>
          </button>
          <button
            appButton
            size="icon"
            variant="ghost"
            class="h-6 w-6 text-destructive hover:text-destructive"
            (click)="remove()"
          >
            <svg [appIcon]="Trash2" class="h-3 w-3"></svg>
          </button>
        </div>
      </div>
    } @else {
      <div class="space-y-2 rounded-lg border bg-card p-3">
        <input
          appInput
          class="text-sm"
          placeholder="Lesson title"
          [value]="title()"
          (input)="title.set($any($event.target).value)"
        />
        <input
          appInput
          class="text-sm"
          [placeholder]="videoPlaceholder"
          [value]="videoUrl()"
          (input)="videoUrl.set($any($event.target).value)"
        />
        <textarea
          appTextarea
          rows="3"
          class="resize-none text-sm"
          [placeholder]="textPlaceholder"
          [value]="text()"
          (input)="text.set($any($event.target).value)"
        ></textarea>
        <div class="space-y-1">
          <p class="text-xs font-medium text-muted-foreground">{{ jsonLabel }}</p>
          <textarea
            appTextarea
            rows="6"
            [class]="jsonAreaClass()"
            [placeholder]="taskJsonPlaceholder"
            [value]="taskJson()"
            (input)="setTaskJson($any($event.target).value)"
          ></textarea>
          @if (jsonError()) {
            <p class="text-xs text-destructive">{{ jsonError() }}</p>
          }
        </div>
        <div class="flex gap-2">
          <button appButton size="sm" [disabled]="saving() || !!jsonError()" (click)="save()">
            <svg [appIcon]="Check" class="mr-1 h-3.5 w-3.5"></svg>
            Save
          </button>
          <button appButton size="sm" variant="outline" (click)="cancel()">
            <svg [appIcon]="X" class="mr-1 h-3.5 w-3.5"></svg>
            Cancel
          </button>
        </div>
      </div>
    }
  `,
})
export class BookLessonRow {
  readonly lesson = input.required<BookLessonOut>();
  readonly bookId = input.required<number>();
  readonly chapterId = input.required<number>();
  readonly unitId = input.required<number>();

  private readonly books = inject(BookService);
  private readonly toast = inject(ToastService);
  private readonly bus = inject(BookEditorBus);

  protected readonly Check = Check;
  protected readonly Pencil = Pencil;
  protected readonly Trash2 = Trash2;
  protected readonly X = X;

  protected readonly videoPlaceholder = 'YouTube URL (optional)';
  protected readonly textPlaceholder = 'Lesson text / notes (optional)';
  protected readonly jsonLabel = 'Quiz questions — JSON array (optional)';
  protected readonly taskJsonPlaceholder = TASK_JSON_PLACEHOLDER;

  protected readonly editing = signal(false);
  protected readonly saving = signal(false);
  protected readonly title = signal('');
  protected readonly videoUrl = signal('');
  protected readonly text = signal('');
  protected readonly taskJson = signal('');
  protected readonly jsonError = signal('');

  protected readonly diffLabel = computed(() => DIFF_LABEL[this.lesson().difficulty] ?? '');
  protected readonly diffPillClass = computed(() =>
    cn(
      'text-[10px] font-bold px-1.5 py-0.5 rounded-full flex-shrink-0',
      DIFF_BADGE[this.lesson().difficulty],
    ),
  );
  protected readonly jsonAreaClass = computed(() =>
    cn('text-xs font-mono resize-y', this.jsonError() && 'border-destructive'),
  );

  constructor() {
    // React seeded the edit fields from props on mount; re-seed whenever the lesson is refetched.
    effect(() => {
      const lesson = this.lesson();
      this.title.set(lesson.title);
      this.videoUrl.set(lesson.video_url ?? '');
      this.text.set(lesson.text_content ?? '');
      this.taskJson.set(lesson.task_json ?? '');
    });
  }

  protected startEdit(): void {
    this.editing.set(true);
  }

  protected cancel(): void {
    this.editing.set(false);
    this.jsonError.set('');
  }

  protected setTaskJson(value: string): void {
    this.taskJson.set(value);
    this.jsonError.set(jsonArrayError(value));
  }

  protected save(): void {
    const error = jsonArrayError(this.taskJson());
    this.jsonError.set(error);
    if (error) return;
    this.saving.set(true);
    this.books
      .updateLesson(this.bookId(), this.chapterId(), this.unitId(), this.lesson().id, {
        title: this.title().trim() || undefined,
        video_url: this.videoUrl().trim() || null,
        text_content: this.text().trim() || null,
        task_json: this.taskJson().trim() || null,
      })
      .subscribe({
        next: () => {
          this.saving.set(false);
          this.editing.set(false);
          this.bus.changed.next();
          this.toast.toast({ title: 'Lesson updated' });
        },
        error: () => {
          this.saving.set(false);
          this.toast.toast({ title: 'Failed to update lesson', variant: 'destructive' });
        },
      });
  }

  protected remove(): void {
    if (!confirm(`Delete "${this.lesson().title}"?`)) return;
    this.books
      .deleteLesson(this.bookId(), this.chapterId(), this.unitId(), this.lesson().id)
      .subscribe({
        next: () => {
          this.bus.changed.next();
          this.toast.toast({ title: 'Lesson deleted' });
        },
      });
  }
}

// ── Unit editor ────────────────────────────────────────────────────────────────
@Component({
  selector: 'app-book-unit-section',
  imports: [BookLessonRow, Button, Icon, Input, Textarea],
  host: { class: 'block' },
  template: `
    <div class="overflow-hidden rounded-xl border bg-background">
      <div class="flex items-center gap-2 p-3 transition-colors hover:bg-muted/20">
        <button
          type="button"
          class="flex min-w-0 flex-1 items-center gap-2 text-left"
          (click)="open.set(!open())"
        >
          <svg [appIcon]="ChevronDown" [class]="chevronClass()"></svg>
          @if (!renaming()) {
            <div class="min-w-0 flex-1">
              <p class="truncate text-sm font-semibold">{{ unit().title }}</p>
              @if (unit().description; as description) {
                <p class="truncate text-xs text-muted-foreground">{{ description }}</p>
              }
            </div>
          }
        </button>

        @if (renaming()) {
          <div class="flex flex-1 items-center gap-1.5">
            <input
              appInput
              class="h-7 text-sm"
              autofocus
              [value]="renameTitle()"
              (input)="renameTitle.set($any($event.target).value)"
              (keydown)="onRenameKey($event)"
            />
            <button
              appButton
              size="icon"
              variant="ghost"
              class="h-6 w-6 flex-shrink-0"
              [disabled]="!renameTitle().trim() || renamePending()"
              (click)="rename()"
            >
              <svg [appIcon]="Check" class="h-3 w-3"></svg>
            </button>
            <button
              appButton
              size="icon"
              variant="ghost"
              class="h-6 w-6 flex-shrink-0"
              (click)="cancelRename()"
            >
              <svg [appIcon]="X" class="h-3 w-3"></svg>
            </button>
          </div>
        } @else {
          <span class="flex-shrink-0 text-xs text-muted-foreground">
            {{ unit().lessons.length }} lessons
          </span>
          <button
            appButton
            size="icon"
            variant="ghost"
            class="h-6 w-6 flex-shrink-0"
            title="Rename unit"
            (click)="startRename($event)"
          >
            <svg [appIcon]="Pencil" class="h-3 w-3"></svg>
          </button>
          <button
            appButton
            size="icon"
            variant="ghost"
            class="h-6 w-6 flex-shrink-0 text-destructive hover:text-destructive"
            (click)="remove($event)"
          >
            <svg [appIcon]="Trash2" class="h-3 w-3"></svg>
          </button>
        }
      </div>

      @if (open()) {
        <div class="space-y-2 border-t p-3">
          @for (d of difficulties; track d) {
            @if (lessonFor(d); as lesson) {
              <app-book-lesson-row
                [lesson]="lesson"
                [bookId]="bookId()"
                [chapterId]="chapter().id"
                [unitId]="unit().id"
              />
            } @else if (addingLesson() === d) {
              <div class="space-y-2 rounded-lg border bg-card p-3">
                <span [class]="diffPillClass(d)">{{ diffLabel(d) }}</span>
                <input
                  appInput
                  class="text-sm"
                  autofocus
                  [placeholder]="titlePlaceholder(d)"
                  [value]="newTitle()"
                  (input)="newTitle.set($any($event.target).value)"
                />
                <input
                  appInput
                  class="text-sm"
                  [placeholder]="videoPlaceholder"
                  [value]="newVideo()"
                  (input)="newVideo.set($any($event.target).value)"
                />
                <textarea
                  appTextarea
                  rows="2"
                  class="resize-none text-sm"
                  [placeholder]="textPlaceholder"
                  [value]="newText()"
                  (input)="newText.set($any($event.target).value)"
                ></textarea>
                <div class="space-y-1">
                  <p class="text-xs font-medium text-muted-foreground">{{ jsonLabel }}</p>
                  <textarea
                    appTextarea
                    rows="5"
                    [class]="jsonAreaClass()"
                    [placeholder]="taskJsonPlaceholder"
                    [value]="newTaskJson()"
                    (input)="setNewTaskJson($any($event.target).value)"
                  ></textarea>
                  @if (newJsonError()) {
                    <p class="text-xs text-destructive">{{ newJsonError() }}</p>
                  }
                </div>
                <div class="flex gap-2">
                  <button
                    appButton
                    size="sm"
                    [disabled]="creating() || !!newJsonError()"
                    (click)="createLesson(d)"
                  >
                    <svg [appIcon]="Check" class="mr-1 h-3.5 w-3.5"></svg>
                    Create
                  </button>
                  <button appButton size="sm" variant="outline" (click)="cancelAdd()">Cancel</button>
                </div>
              </div>
            } @else {
              <button type="button" [class]="addButtonClass(d)" (click)="startAdd(d)">
                <svg [appIcon]="Plus" class="h-3.5 w-3.5"></svg>
                Add {{ diffLabel(d) }} lesson
              </button>
            }
          }
        </div>
      }
    </div>
  `,
})
export class BookUnitSection {
  readonly unit = input.required<BookUnitOut>();
  readonly chapter = input.required<BookChapterOut>();
  readonly bookId = input.required<number>();

  private readonly books = inject(BookService);
  private readonly toast = inject(ToastService);
  private readonly bus = inject(BookEditorBus);

  protected readonly Check = Check;
  protected readonly ChevronDown = ChevronDown;
  protected readonly Pencil = Pencil;
  protected readonly Plus = Plus;
  protected readonly Trash2 = Trash2;
  protected readonly X = X;

  protected readonly difficulties = DIFFICULTIES;
  protected readonly videoPlaceholder = 'YouTube URL (optional)';
  protected readonly textPlaceholder = 'Lesson text / notes (optional)';
  protected readonly jsonLabel = 'Quiz questions — JSON array (optional)';
  protected readonly taskJsonPlaceholder = TASK_JSON_PLACEHOLDER;

  protected readonly open = signal(false);
  protected readonly renaming = signal(false);
  protected readonly renameTitle = signal('');
  protected readonly renamePending = signal(false);
  protected readonly addingLesson = signal<string | null>(null);
  protected readonly creating = signal(false);
  protected readonly newTitle = signal('');
  protected readonly newVideo = signal('');
  protected readonly newText = signal('');
  protected readonly newTaskJson = signal('');
  protected readonly newJsonError = signal('');

  protected readonly chevronClass = computed(() =>
    cn(
      'h-4 w-4 text-muted-foreground transition-transform duration-150 flex-shrink-0',
      this.open() && 'rotate-180',
    ),
  );
  protected readonly jsonAreaClass = computed(() =>
    cn('text-xs font-mono resize-y', this.newJsonError() && 'border-destructive'),
  );

  constructor() {
    effect(() => this.renameTitle.set(this.unit().title));
  }

  protected lessonFor(difficulty: Difficulty): BookLessonOut | undefined {
    return this.unit().lessons.find((l) => l.difficulty === difficulty);
  }

  protected diffLabel(difficulty: string): string {
    return DIFF_LABEL[difficulty] ?? '';
  }

  protected diffPillClass(difficulty: string): string {
    return cn('text-[10px] font-bold px-1.5 py-0.5 rounded-full', DIFF_BADGE[difficulty]);
  }

  protected addButtonClass(difficulty: string): string {
    return cn(
      'w-full flex items-center gap-2 p-2 rounded-lg border-2 border-dashed opacity-50 hover:opacity-100 transition-opacity text-xs',
      DIFF_BADGE[difficulty],
    );
  }

  protected titlePlaceholder(difficulty: string): string {
    return `${this.diffLabel(difficulty)} lesson title`;
  }

  protected startRename(event: Event): void {
    event.stopPropagation();
    this.renaming.set(true);
  }

  protected cancelRename(): void {
    this.renaming.set(false);
    this.renameTitle.set(this.unit().title);
  }

  protected onRenameKey(event: KeyboardEvent): void {
    if (event.key === 'Enter') this.rename();
    if (event.key === 'Escape') this.cancelRename();
  }

  protected rename(): void {
    this.renamePending.set(true);
    this.books
      .updateUnit(this.bookId(), this.chapter().id, this.unit().id, {
        title: this.renameTitle().trim(),
      })
      .subscribe({
        next: () => {
          this.renamePending.set(false);
          this.renaming.set(false);
          this.bus.changed.next();
          this.toast.toast({ title: 'Unit renamed' });
        },
        error: () => {
          this.renamePending.set(false);
          this.toast.toast({ title: 'Failed to rename unit', variant: 'destructive' });
        },
      });
  }

  protected remove(event: Event): void {
    event.stopPropagation();
    if (!confirm(`Delete unit "${this.unit().title}" and all its lessons?`)) return;
    this.books.deleteUnit(this.bookId(), this.chapter().id, this.unit().id).subscribe({
      next: () => {
        this.bus.changed.next();
        this.toast.toast({ title: 'Unit deleted' });
      },
    });
  }

  protected startAdd(difficulty: string): void {
    this.addingLesson.set(difficulty);
    this.newTitle.set('');
    this.newVideo.set('');
    this.newText.set('');
    this.newTaskJson.set('');
    this.newJsonError.set('');
  }

  protected cancelAdd(): void {
    this.addingLesson.set(null);
    this.newJsonError.set('');
  }

  protected setNewTaskJson(value: string): void {
    this.newTaskJson.set(value);
    this.newJsonError.set(jsonArrayError(value));
  }

  protected createLesson(difficulty: string): void {
    const error = jsonArrayError(this.newTaskJson());
    this.newJsonError.set(error);
    if (error) return;
    this.creating.set(true);
    this.books
      .createLesson(this.bookId(), this.chapter().id, this.unit().id, {
        title: this.newTitle().trim() || `${this.diffLabel(difficulty)} Lesson`,
        difficulty,
        video_url: this.newVideo().trim() || undefined,
        text_content: this.newText().trim() || undefined,
        task_json: this.newTaskJson().trim() || null,
      })
      .subscribe({
        next: () => {
          this.creating.set(false);
          this.addingLesson.set(null);
          this.newTitle.set('');
          this.newVideo.set('');
          this.newText.set('');
          this.newTaskJson.set('');
          this.newJsonError.set('');
          this.bus.changed.next();
          this.toast.toast({ title: 'Lesson created' });
        },
        error: () => {
          this.creating.set(false);
          this.toast.toast({ title: 'Failed to create lesson', variant: 'destructive' });
        },
      });
  }
}

// ── Chapter section ────────────────────────────────────────────────────────────
@Component({
  selector: 'app-book-chapter-section',
  imports: [BookUnitSection, Button, Icon, Input],
  host: { class: 'block' },
  template: `
    <div class="overflow-hidden rounded-2xl border bg-card">
      <div class="flex items-center gap-3 p-4">
        <button
          type="button"
          class="flex min-w-0 flex-1 items-center gap-3 text-left"
          (click)="toggle()"
        >
          <div
            class="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-full bg-primary/10"
          >
            <span class="text-xs font-bold text-primary">{{ idx() + 1 }}</span>
          </div>
          @if (!renaming()) {
            <div class="min-w-0 flex-1">
              <p class="truncate text-sm font-semibold">{{ chapter().title }}</p>
              <p class="text-xs text-muted-foreground">{{ chapter().units.length }} units</p>
            </div>
            <svg [appIcon]="ChevronDown" [class]="chevronClass()"></svg>
          }
        </button>

        @if (renaming()) {
          <div class="flex flex-1 items-center gap-1.5">
            <input
              appInput
              class="h-8 text-sm font-semibold"
              autofocus
              [value]="renameTitle()"
              (input)="renameTitle.set($any($event.target).value)"
              (keydown)="onRenameKey($event)"
            />
            <button
              appButton
              size="icon"
              variant="ghost"
              class="h-7 w-7 flex-shrink-0"
              [disabled]="!renameTitle().trim() || renamePending()"
              (click)="rename()"
            >
              <svg [appIcon]="Check" class="h-3.5 w-3.5"></svg>
            </button>
            <button
              appButton
              size="icon"
              variant="ghost"
              class="h-7 w-7 flex-shrink-0"
              (click)="cancelRename()"
            >
              <svg [appIcon]="X" class="h-3.5 w-3.5"></svg>
            </button>
          </div>
        } @else {
          <button
            appButton
            size="icon"
            variant="ghost"
            class="h-7 w-7 flex-shrink-0"
            title="Rename chapter"
            (click)="renaming.set(true)"
          >
            <svg [appIcon]="Pencil" class="h-3.5 w-3.5"></svg>
          </button>
          <button
            appButton
            size="icon"
            variant="ghost"
            class="h-7 w-7 flex-shrink-0 text-destructive hover:text-destructive"
            (click)="remove()"
          >
            <svg [appIcon]="Trash2" class="h-3.5 w-3.5"></svg>
          </button>
        }
      </div>

      @if (open() && !renaming()) {
        <div class="space-y-2 border-t px-4 pb-4 pt-3">
          @for (unit of chapter().units; track unit.id) {
            <app-book-unit-section [unit]="unit" [chapter]="chapter()" [bookId]="bookId()" />
          }

          @if (addingUnit()) {
            <div class="space-y-2 rounded-xl border bg-background p-3">
              <input
                appInput
                class="text-sm"
                placeholder="Unit title"
                autofocus
                [value]="newUnitTitle()"
                (input)="newUnitTitle.set($any($event.target).value)"
              />
              <input
                appInput
                class="text-sm"
                [placeholder]="descriptionPlaceholder"
                [value]="newUnitDesc()"
                (input)="newUnitDesc.set($any($event.target).value)"
              />
              <div class="flex gap-2">
                <button
                  appButton
                  size="sm"
                  [disabled]="!newUnitTitle().trim() || creatingUnit()"
                  (click)="createUnit()"
                >
                  <svg [appIcon]="Check" class="mr-1 h-3.5 w-3.5"></svg>
                  Create
                </button>
                <button appButton size="sm" variant="outline" (click)="addingUnit.set(false)">
                  Cancel
                </button>
              </div>
            </div>
          } @else {
            <button
              type="button"
              class="flex w-full items-center gap-2 rounded-xl border-2 border-dashed p-3 text-sm text-muted-foreground transition-colors hover:border-primary/40 hover:text-primary"
              (click)="addingUnit.set(true)"
            >
              <svg [appIcon]="Plus" class="h-4 w-4"></svg>
              Add Unit
            </button>
          }
        </div>
      }
    </div>
  `,
})
export class BookChapterSection {
  readonly chapter = input.required<BookChapterOut>();
  readonly bookId = input.required<number>();
  readonly idx = input.required<number>();

  private readonly books = inject(BookService);
  private readonly toast = inject(ToastService);
  private readonly bus = inject(BookEditorBus);

  protected readonly Check = Check;
  protected readonly ChevronDown = ChevronDown;
  protected readonly Pencil = Pencil;
  protected readonly Plus = Plus;
  protected readonly Trash2 = Trash2;
  protected readonly X = X;

  protected readonly descriptionPlaceholder = 'Description (optional)';

  protected readonly open = signal(false);
  protected readonly renaming = signal(false);
  protected readonly renameTitle = signal('');
  protected readonly renamePending = signal(false);
  protected readonly addingUnit = signal(false);
  protected readonly creatingUnit = signal(false);
  protected readonly newUnitTitle = signal('');
  protected readonly newUnitDesc = signal('');

  protected readonly chevronClass = computed(() =>
    cn(
      'h-4 w-4 text-muted-foreground transition-transform duration-150',
      this.open() && 'rotate-180',
    ),
  );

  constructor() {
    effect(() => this.renameTitle.set(this.chapter().title));
    // React's `useState(idx === 0)`: the first chapter starts open, and the flag is the row's
    // own state from then on — so this seeds once and stops watching.
    const seed = effect(() => {
      this.open.set(this.idx() === 0);
      seed.destroy();
    });
  }

  protected toggle(): void {
    if (this.renaming()) return;
    this.open.set(!this.open());
  }

  protected cancelRename(): void {
    this.renaming.set(false);
    this.renameTitle.set(this.chapter().title);
  }

  protected onRenameKey(event: KeyboardEvent): void {
    if (event.key === 'Enter') this.rename();
    if (event.key === 'Escape') this.cancelRename();
  }

  protected rename(): void {
    this.renamePending.set(true);
    this.books
      .updateChapter(this.bookId(), this.chapter().id, { title: this.renameTitle().trim() })
      .subscribe({
        next: () => {
          this.renamePending.set(false);
          this.renaming.set(false);
          this.bus.changed.next();
          this.toast.toast({ title: 'Chapter renamed' });
        },
        error: () => {
          this.renamePending.set(false);
          this.toast.toast({ title: 'Failed to rename chapter', variant: 'destructive' });
        },
      });
  }

  protected remove(): void {
    if (!confirm(`Delete chapter "${this.chapter().title}" and all its units?`)) return;
    this.books.deleteChapter(this.bookId(), this.chapter().id).subscribe({
      next: () => {
        this.bus.changed.next();
        this.toast.toast({ title: 'Chapter deleted' });
      },
    });
  }

  protected createUnit(): void {
    this.creatingUnit.set(true);
    this.books
      .createUnit(this.bookId(), this.chapter().id, {
        title: this.newUnitTitle().trim(),
        description: this.newUnitDesc().trim() || undefined,
        order_index: this.chapter().units.length,
      })
      .subscribe({
        next: () => {
          this.creatingUnit.set(false);
          this.addingUnit.set(false);
          this.newUnitTitle.set('');
          this.newUnitDesc.set('');
          this.bus.changed.next();
          this.toast.toast({ title: 'Unit created' });
        },
        error: () => {
          this.creatingUnit.set(false);
          this.toast.toast({ title: 'Failed to create unit', variant: 'destructive' });
        },
      });
  }
}

// ── Main page ──────────────────────────────────────────────────────────────────
@Component({
  selector: 'app-admin-book-editor-page',
  imports: [Badge, BookChapterSection, Button, Icon, Input],
  providers: [BookEditorBus],
  host: { class: 'block' },
  template: `
    @if (loading()) {
      <div class="flex min-h-[300px] items-center justify-center">
        <div class="h-8 w-8 animate-spin rounded-full border-b-2 border-primary"></div>
      </div>
    } @else if (book(); as loaded) {
      <div class="mx-auto max-w-3xl space-y-6 p-6">
        <div class="flex items-center gap-3">
          <button appButton variant="ghost" size="sm" (click)="back()">
            <svg [appIcon]="ChevronLeft" class="mr-1 h-4 w-4"></svg>
            Courses
          </button>
          <div class="min-w-0 flex-1">
            <div class="flex items-center gap-2">
              <h1 class="truncate text-xl font-bold">{{ loaded.title }}</h1>
              <span
                appBadge
                variant="outline"
                class="flex-shrink-0 border-amber-400 text-xs text-amber-600"
              >
                Book Course
              </span>
            </div>
            <p class="text-sm text-muted-foreground">
              {{ loaded.chapters.length }} chapters · {{ loaded.total_units }} units
            </p>
          </div>
        </div>

        <!-- Chapters -->
        <div class="space-y-4">
          @for (chapter of loaded.chapters; track chapter.id; let ci = $index) {
            <app-book-chapter-section [chapter]="chapter" [bookId]="loaded.id" [idx]="ci" />
          }

          @if (addingChapter()) {
            <div class="space-y-3 rounded-2xl border bg-card p-5">
              <h3 class="text-sm font-semibold">New Chapter</h3>
              <input
                appInput
                placeholder="Chapter title"
                autofocus
                [value]="newChapterTitle()"
                (input)="newChapterTitle.set($any($event.target).value)"
              />
              <input
                appInput
                [placeholder]="descriptionPlaceholder"
                [value]="newChapterDesc()"
                (input)="newChapterDesc.set($any($event.target).value)"
              />
              <div class="flex gap-2">
                <button
                  appButton
                  [disabled]="!newChapterTitle().trim() || creating()"
                  (click)="createChapter()"
                >
                  <svg [appIcon]="Check" class="mr-1 h-4 w-4"></svg>
                  Create Chapter
                </button>
                <button appButton variant="outline" (click)="addingChapter.set(false)">
                  Cancel
                </button>
              </div>
            </div>
          } @else {
            <button
              type="button"
              class="flex w-full items-center justify-center gap-2 rounded-2xl border-2 border-dashed p-4 text-muted-foreground transition-colors hover:border-primary/40 hover:text-primary"
              (click)="addingChapter.set(true)"
            >
              <svg [appIcon]="Plus" class="h-5 w-5"></svg>
              <span class="font-medium">Add Chapter</span>
            </button>
          }
        </div>
      </div>
    } @else {
      <p class="mt-16 text-center text-muted-foreground">Book not found.</p>
    }
  `,
})
export class AdminBookEditorPage {
  readonly bookId = input.required<string>();

  private readonly books = inject(BookService);
  private readonly toast = inject(ToastService);
  private readonly router = inject(Router);
  private readonly bus = inject(BookEditorBus);

  protected readonly Check = Check;
  protected readonly ChevronLeft = ChevronLeft;
  protected readonly Plus = Plus;

  protected readonly descriptionPlaceholder = 'Description (optional)';

  protected readonly book = signal<BookOut | null>(null);
  protected readonly loading = signal(true);
  protected readonly addingChapter = signal(false);
  protected readonly creating = signal(false);
  protected readonly newChapterTitle = signal('');
  protected readonly newChapterDesc = signal('');

  private readonly bookIdNum = computed(() => Number(this.bookId()));

  constructor() {
    effect(() => {
      this.bookIdNum();
      this.load();
    });
    this.bus.changed.pipe(takeUntilDestroyed()).subscribe(() => this.load());
  }

  protected back(): void {
    void this.router.navigate(['/admin/courses']);
  }

  protected createChapter(): void {
    this.creating.set(true);
    this.books
      .createChapter(this.bookIdNum(), {
        title: this.newChapterTitle().trim(),
        description: this.newChapterDesc().trim() || undefined,
        order_index: this.book()?.chapters.length ?? 0,
      })
      .subscribe({
        next: () => {
          this.creating.set(false);
          this.addingChapter.set(false);
          this.newChapterTitle.set('');
          this.newChapterDesc.set('');
          this.load();
          this.toast.toast({ title: 'Chapter created' });
        },
        error: () => {
          this.creating.set(false);
          this.toast.toast({ title: 'Failed to create chapter', variant: 'destructive' });
        },
      });
  }

  private load(): void {
    this.books.getBook(this.bookIdNum()).subscribe({
      next: (data) => {
        this.book.set(data);
        this.loading.set(false);
      },
      error: () => this.loading.set(false),
    });
  }
}

import { Component, DestroyRef, computed, effect, inject, input, signal } from '@angular/core';
import { Router } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { CheckCircle2, ChevronLeft, FileText, Lock, PlayCircle } from 'lucide';
import { Button, Icon } from '@ui';
import { BookService, type BookLessonOut, type BookOut, type BookUnitOut } from '@core/books';

/**
 * Port of frontend/src/pages/student/BookUnitPage.tsx. React's LessonCard is inlined; its
 * difficulty config table is kept verbatim so the three cards keep their exact colours.
 */

interface DifficultyConfig {
  label: string;
  color: string;
  lightBg: string;
  border: string;
  text: string;
  badge: string;
}

const DIFFICULTY_CONFIG: Record<string, DifficultyConfig> = {
  easy: {
    label: 'Easy',
    color: '#10b981',
    lightBg: 'bg-emerald-50 dark:bg-emerald-950/30',
    border: 'border-emerald-200 dark:border-emerald-800',
    text: 'text-emerald-700 dark:text-emerald-300',
    badge: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300',
  },
  medium: {
    label: 'Medium',
    color: '#f59e0b',
    lightBg: 'bg-amber-50 dark:bg-amber-950/30',
    border: 'border-amber-200 dark:border-amber-800',
    text: 'text-amber-700 dark:text-amber-300',
    badge: 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300',
  },
  hard: {
    label: 'Hard',
    color: '#ef4444',
    lightBg: 'bg-rose-50 dark:bg-rose-950/30',
    border: 'border-rose-200 dark:border-rose-800',
    text: 'text-rose-700 dark:text-rose-300',
    badge: 'bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300',
  },
};

const DIFFICULTY_ORDER = ['easy', 'medium', 'hard'];

/** React fell back to the easy config for any unknown difficulty. */
function configFor(difficulty: string): DifficultyConfig {
  return DIFFICULTY_CONFIG[difficulty] ?? DIFFICULTY_CONFIG['easy']!;
}

interface LessonView {
  lesson: BookLessonOut;
  cfg: DifficultyConfig;
  delay: string;
  cardClass: string;
}

@Component({
  selector: 'app-book-unit-page',
  imports: [Button, Icon],
  template: `
    @if (isLoading()) {
      <div class="flex min-h-[300px] items-center justify-center">
        <div class="h-8 w-8 animate-spin rounded-full border-b-2 border-primary"></div>
      </div>
    } @else if (!book()) {
      <p class="mt-16 text-center text-muted-foreground">Book not found.</p>
    } @else if (unit(); as unit) {
      <div class="mx-auto max-w-3xl space-y-6 pb-12">
        <button appButton variant="ghost" size="sm" (click)="backToBook()">
          <svg [appIcon]="ChevronLeft" class="mr-1 h-4 w-4"></svg>
          Back to {{ book()?.title }}
        </button>

        <!-- Unit header -->
        <div class="rounded-2xl border bg-card p-6">
          <div class="flex items-start gap-4">
            <div class="min-w-0 flex-1">
              <p class="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                {{ chapter()?.title }}
              </p>
              <h1 class="mt-1 text-xl font-bold">{{ unit.title }}</h1>
              @if (unit.description) {
                <p class="mt-1 text-sm text-muted-foreground">{{ unit.description }}</p>
              }
            </div>
            @if (allDone()) {
              <div
                class="flex flex-shrink-0 items-center gap-1.5 rounded-full bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-600 dark:bg-emerald-950/30 dark:text-emerald-400"
              >
                <svg [appIcon]="CheckCircle2" class="h-3.5 w-3.5"></svg>
                Complete
              </div>
            }
          </div>

          <!-- Progress bar -->
          <div class="mt-4 flex items-center gap-2">
            <div class="h-2 flex-1 overflow-hidden rounded-full bg-muted/40">
              <div
                class="h-full rounded-full bg-primary transition-all duration-700"
                [style.width]="progressWidth()"
              ></div>
            </div>
            <span class="flex-shrink-0 text-xs text-muted-foreground">
              {{ unit.completed_lessons }}/{{ unit.total_lessons }} lessons
            </span>
          </div>
        </div>

        <!-- 3 lesson cards -->
        <div>
          <h2 class="mb-3 text-sm font-semibold uppercase tracking-wide text-muted-foreground">
            Lessons by Difficulty
          </h2>
          <div class="grid grid-cols-1 gap-4 sm:grid-cols-3">
            @for (item of lessons(); track item.lesson.id) {
              @if (item.lesson.is_locked) {
                <div [class]="item.cardClass" [style.animationDelay]="item.delay">
                  <svg [appIcon]="Lock" class="h-8 w-8 text-muted-foreground"></svg>
                  <span [class]="'text-xs font-bold px-2 py-0.5 rounded-full ' + item.cfg.badge">
                    {{ item.cfg.label }}
                  </span>
                  <p class="text-center text-xs text-muted-foreground">
                    Complete the previous level first
                  </p>
                </div>
              } @else {
                <button
                  (click)="openLesson(item.lesson.id)"
                  [class]="item.cardClass"
                  [style.animationDelay]="item.delay"
                >
                  @if (item.lesson.is_completed) {
                    <div class="absolute right-3 top-3">
                      <svg [appIcon]="CheckCircle2" class="h-5 w-5 text-emerald-500"></svg>
                    </div>
                  }
                  <span [class]="'text-xs font-bold px-2.5 py-1 rounded-full ' + item.cfg.badge">
                    {{ item.cfg.label }}
                  </span>
                  <p
                    [class]="
                      'font-semibold text-sm text-center group-hover:opacity-90 transition-opacity ' +
                      item.cfg.text
                    "
                  >
                    {{ item.lesson.title }}
                  </p>
                  <div class="mt-1 flex gap-3">
                    @if (item.lesson.video_url) {
                      <span class="flex items-center gap-1 text-xs text-muted-foreground">
                        <svg [appIcon]="PlayCircle" class="h-3.5 w-3.5"></svg>
                        Video
                      </span>
                    }
                    @if (item.lesson.text_content) {
                      <span class="flex items-center gap-1 text-xs text-muted-foreground">
                        <svg [appIcon]="FileText" class="h-3.5 w-3.5"></svg>
                        Text
                      </span>
                    }
                  </div>
                  <div
                    class="absolute bottom-0 left-0 right-0 h-1 rounded-b-xl opacity-60"
                    [style.background]="item.cfg.color"
                  ></div>
                </button>
              }
            }
            @if (lessons().length === 0) {
              <p class="col-span-3 py-8 text-center text-muted-foreground">
                No lessons in this unit yet.
              </p>
            }
          </div>
        </div>
      </div>
    } @else {
      <p class="mt-16 text-center text-muted-foreground">Unit not found.</p>
    }
  `,
  host: { class: 'contents' },
})
export class BookUnitPage {
  readonly bookId = input.required<string>();
  readonly chapterId = input.required<string>();
  readonly unitId = input.required<string>();

  private readonly api = inject(BookService);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly ChevronLeft = ChevronLeft;
  protected readonly CheckCircle2 = CheckCircle2;
  protected readonly Lock = Lock;
  protected readonly PlayCircle = PlayCircle;
  protected readonly FileText = FileText;

  protected readonly isLoading = signal(true);
  protected readonly book = signal<BookOut | null>(null);

  protected readonly chapter = computed(
    () => this.book()?.chapters.find((c) => c.id === Number(this.chapterId())) ?? null,
  );

  /** React looked the unit up across every chapter, not only the one in the URL. */
  protected readonly unit = computed<BookUnitOut | null>(() => {
    const book = this.book();
    if (!book || !this.chapter()) return null;
    const unitId = Number(this.unitId());
    for (const chapter of book.chapters) {
      const found = chapter.units.find((u) => u.id === unitId);
      if (found) return found;
    }
    return null;
  });

  protected readonly allDone = computed(() => {
    const unit = this.unit();
    return !!unit && unit.total_lessons > 0 && unit.completed_lessons === unit.total_lessons;
  });

  protected readonly progressWidth = computed(() => {
    const unit = this.unit();
    if (!unit || unit.total_lessons === 0) return '0%';
    return `${(unit.completed_lessons / unit.total_lessons) * 100}%`;
  });

  protected readonly lessons = computed<LessonView[]>(() => {
    const unit = this.unit();
    if (!unit) return [];
    return DIFFICULTY_ORDER.map((d) => unit.lessons.find((l) => l.difficulty === d))
      .filter((l): l is BookLessonOut => !!l)
      .map((lesson, idx) => {
        const cfg = configFor(lesson.difficulty);
        return {
          lesson,
          cfg,
          delay: `${idx * 80}ms`,
          cardClass: lesson.is_locked
            ? 'rounded-2xl border-2 border-dashed border-muted/40 bg-muted/10 p-6 flex flex-col items-center gap-3 opacity-60 animate-fade-in'
            : `rounded-2xl border-2 ${cfg.border} ${cfg.lightBg} p-6 flex flex-col items-center gap-3 hover:shadow-lg hover:-translate-y-1 transition-all text-left w-full relative group animate-fade-in`,
        };
      });
  });

  constructor() {
    effect(() => {
      const bookId = Number(this.bookId());
      this.isLoading.set(true);
      this.api
        .getBook(bookId)
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe({
          next: (book) => {
            this.book.set(book);
            this.isLoading.set(false);
          },
          error: () => {
            this.book.set(null);
            this.isLoading.set(false);
          },
        });
    });
  }

  protected backToBook(): void {
    void this.router.navigate(['/books', this.bookId()]);
  }

  protected openLesson(lessonId: number): void {
    void this.router.navigate([
      '/books',
      this.bookId(),
      'chapters',
      this.chapterId(),
      'units',
      this.unitId(),
      'lessons',
      lessonId,
    ]);
  }
}

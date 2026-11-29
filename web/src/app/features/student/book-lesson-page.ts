import { Component, DestroyRef, computed, effect, inject, input, signal } from '@angular/core';
import { Router } from '@angular/router';
import { DomSanitizer, type SafeResourceUrl } from '@angular/platform-browser';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { CheckCircle2, ChevronLeft, ChevronRight, RotateCcw, XCircle } from 'lucide';
import { Button, Icon, RichContent } from '@ui';
import { BookService, type BookLessonOut, type BookOut, type BookUnitOut } from '@core/books';

/**
 * Port of frontend/src/pages/student/BookLessonPage.tsx, including its inline quiz.
 *
 * Two Angular-specific steps: the iframe src goes through DomSanitizer, and the quiz is a
 * real child component (declared first, so the parent's `imports` can see it).
 */

interface QuizQuestion {
  question_text: string;
  options: { id: string; text: string }[];
  correct_answer: string;
}

const DIFFICULTY_BADGES: Record<string, { label: string; badge: string }> = {
  easy: {
    label: 'Easy',
    badge: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300',
  },
  medium: {
    label: 'Medium',
    badge: 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300',
  },
  hard: {
    label: 'Hard',
    badge: 'bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300',
  },
};

const DIFFICULTY_ORDER = ['easy', 'medium', 'hard'];

/** React fell back to the easy config for an unknown difficulty. */
function badgeFor(difficulty: string): { label: string; badge: string } {
  return DIFFICULTY_BADGES[difficulty] ?? DIFFICULTY_BADGES['easy']!;
}

/** Prev/next button labels fall back to the raw difficulty string, as in React. */
function levelLabel(difficulty: string): string {
  return DIFFICULTY_BADGES[difficulty]?.label ?? difficulty;
}

function getYouTubeEmbedUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    let videoId: string | null = null;
    if (parsed.hostname.includes('youtu.be')) {
      videoId = parsed.pathname.slice(1).split('/')[0] || null;
    } else if (parsed.hostname.includes('youtube.com')) {
      if (parsed.pathname.startsWith('/embed/')) {
        videoId = parsed.pathname.split('/embed/')[1]?.split('/')[0] || null;
      } else if (parsed.pathname.startsWith('/shorts/')) {
        videoId = parsed.pathname.split('/shorts/')[1]?.split('/')[0] || null;
      } else {
        videoId = parsed.searchParams.get('v');
      }
    }
    if (!videoId) return null;
    const t = parsed.searchParams.get('t') || parsed.searchParams.get('start');
    return `https://www.youtube.com/embed/${videoId}${t ? `?start=${t}` : ''}`;
  } catch {
    return null;
  }
}

function parseQuiz(taskJson: string | null): QuizQuestion[] {
  if (!taskJson) return [];
  try {
    const parsed: unknown = JSON.parse(taskJson);
    if (!Array.isArray(parsed)) return [];
    return (parsed as QuizQuestion[]).filter(
      (q) =>
        typeof q?.question_text === 'string' &&
        Array.isArray(q?.options) &&
        typeof q?.correct_answer === 'string',
    );
  } catch {
    return [];
  }
}

@Component({
  selector: 'app-lesson-quiz',
  imports: [Button, Icon, RichContent],
  template: `
    @if (questions().length > 0) {
      <div class="overflow-hidden rounded-xl border bg-card">
        <div class="flex items-center justify-between border-b px-6 py-4">
          <h2 class="text-base font-semibold">Quiz</h2>
          @if (submitted()) {
            <div class="flex items-center gap-2">
              <span [class]="'text-sm font-bold ' + scoreColor()">
                {{ score() }} / {{ questions().length }} correct
              </span>
              <button
                appButton
                size="sm"
                variant="ghost"
                (click)="reset()"
                class="h-7 px-2 text-xs"
              >
                <svg [appIcon]="RotateCcw" class="mr-1 h-3 w-3"></svg>
                Retry
              </button>
            </div>
          }
        </div>

        <div class="divide-y">
          @for (q of questions(); track $index; let qi = $index) {
            @let chosen = answers()[qi];
            @let isCorrect = chosen === q.correct_answer;
            <div class="space-y-3 p-5">
              <div class="flex gap-2 text-sm font-medium leading-relaxed">
                <span class="shrink-0 text-muted-foreground">{{ qi + 1 }}.</span>
                <app-rich-content [content]="q.question_text" class="flex-1" />
              </div>
              <div class="space-y-2">
                @for (opt of q.options; track opt.id) {
                  @let isChosen = chosen === opt.id;
                  @let isRight = opt.id === q.correct_answer;
                  <label [class]="optionClass(isChosen, isRight)">
                    <input
                      type="radio"
                      [name]="'q-' + qi"
                      [value]="opt.id"
                      [disabled]="submitted()"
                      [checked]="isChosen"
                      (change)="choose(qi, opt.id)"
                      class="sr-only"
                    />
                    <span
                      class="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-full border text-xs font-bold"
                    >
                      {{ opt.id }}
                    </span>
                    <app-rich-content [content]="opt.text" class="flex-1" [inline]="true" />
                    @if (submitted() && isRight) {
                      <svg
                        [appIcon]="CheckCircle2"
                        class="h-4 w-4 flex-shrink-0 text-emerald-500"
                      ></svg>
                    }
                    @if (submitted() && isChosen && !isRight) {
                      <svg [appIcon]="XCircle" class="h-4 w-4 flex-shrink-0 text-rose-500"></svg>
                    }
                  </label>
                }
              </div>
              @if (submitted() && !isCorrect && chosen) {
                <p class="text-xs text-emerald-600 dark:text-emerald-400">
                  Correct answer: <strong>{{ q.correct_answer }}</strong>
                </p>
              }
            </div>
          }
        </div>

        @if (!submitted()) {
          <div class="border-t bg-muted/20 px-6 py-4">
            <button
              appButton
              (click)="submit()"
              [disabled]="answeredCount() < questions().length"
              class="w-full sm:w-auto"
            >
              Submit Quiz
            </button>
            @if (answeredCount() < questions().length) {
              <p class="mt-2 text-xs text-muted-foreground">
                Answer all {{ questions().length }} questions to submit
              </p>
            }
          </div>
        }
      </div>
    }
  `,
  host: { class: 'contents' },
})
export class LessonQuiz {
  readonly questions = input.required<QuizQuestion[]>();

  protected readonly RotateCcw = RotateCcw;
  protected readonly CheckCircle2 = CheckCircle2;
  protected readonly XCircle = XCircle;

  protected readonly answers = signal<Record<number, string>>({});
  protected readonly submitted = signal(false);

  protected readonly answeredCount = computed(() => Object.keys(this.answers()).length);
  protected readonly score = computed(() =>
    this.submitted()
      ? this.questions().filter((q, i) => this.answers()[i] === q.correct_answer).length
      : 0,
  );
  protected readonly scoreColor = computed(() => {
    const score = this.score();
    const total = this.questions().length;
    if (score === total) return 'text-emerald-600';
    return score >= total / 2 ? 'text-amber-600' : 'text-rose-600';
  });

  constructor() {
    // Deviation from React: React Router keeps the same LessonQuiz instance when only the
    // lesson id changes, so its answers leaked into the next lesson. Clearing on a new
    // question set is what the UI always implied.
    effect(() => {
      this.questions();
      this.answers.set({});
      this.submitted.set(false);
    });
  }

  protected choose(questionIndex: number, optionId: string): void {
    if (this.submitted()) return;
    this.answers.update((prev) => ({ ...prev, [questionIndex]: optionId }));
  }

  protected submit(): void {
    this.submitted.set(true);
  }

  protected reset(): void {
    this.answers.set({});
    this.submitted.set(false);
  }

  protected optionClass(isChosen: boolean, isRight: boolean): string {
    const base =
      'border rounded-lg px-4 py-2.5 text-sm flex items-center gap-3 cursor-pointer transition-colors ';
    if (!this.submitted()) {
      return (
        base +
        (isChosen
          ? 'border-primary bg-primary/8 text-primary'
          : 'border-border hover:border-primary/40 hover:bg-muted/30')
      );
    }
    if (isRight) {
      return (
        base +
        'border-emerald-400 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300'
      );
    }
    if (isChosen) {
      return (
        base + 'border-rose-400 bg-rose-50 dark:bg-rose-950/30 text-rose-700 dark:text-rose-300'
      );
    }
    return base + 'border-border opacity-50';
  }
}

@Component({
  selector: 'app-book-lesson-page',
  imports: [Button, Icon, RichContent, LessonQuiz],
  template: `
    @if (isLoading()) {
      <div class="flex min-h-[300px] items-center justify-center">
        <div class="h-8 w-8 animate-spin rounded-full border-b-2 border-primary"></div>
      </div>
    } @else if (!book()) {
      <p class="mt-16 text-center text-muted-foreground">Book not found.</p>
    } @else if (lesson(); as lesson) {
      <div class="mx-auto max-w-4xl space-y-6 pb-12">
        <button appButton variant="ghost" size="sm" (click)="backToUnit()">
          <svg [appIcon]="ChevronLeft" class="mr-1 h-4 w-4"></svg>
          Back to {{ unit()?.title }}
        </button>

        <!-- Lesson header -->
        <div>
          <div class="mb-2 flex items-center gap-2">
            <span [class]="'text-xs font-bold px-2.5 py-1 rounded-full ' + badge().badge">
              {{ badge().label }}
            </span>
          </div>
          <h1 class="text-2xl font-bold">{{ lesson.title }}</h1>
        </div>

        <!-- Video -->
        @if (embedUrl(); as src) {
          <div class="aspect-video overflow-hidden rounded-xl border bg-black">
            <iframe
              [src]="src"
              class="h-full w-full"
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
              allowfullscreen
              [title]="lesson.title"
            ></iframe>
          </div>
        } @else if (lesson.video_url; as videoUrl) {
          <div class="rounded-xl border bg-muted/30 p-6 text-center">
            <p class="mb-3 text-muted-foreground">Video link:</p>
            <a
              [href]="videoUrl"
              target="_blank"
              rel="noopener noreferrer"
              class="break-all text-primary underline"
            >
              {{ videoUrl }}
            </a>
          </div>
        }

        <!-- Text content -->
        @if (lesson.text_content; as textContent) {
          <div class="rounded-xl border bg-card p-6">
            <h2 class="mb-3 text-base font-semibold">Lesson Content</h2>
            <app-rich-content
              [content]="textContent"
              class="prose prose-sm max-w-none leading-relaxed text-muted-foreground"
            />
          </div>
        }

        <!-- Interactive quiz -->
        <app-lesson-quiz [questions]="quizQuestions()" />

        <!-- Prev / Next navigation -->
        <div class="flex items-center justify-between border-t pt-4">
          <button appButton variant="outline" (click)="goPrev()">
            <svg [appIcon]="ChevronLeft" class="mr-1 h-4 w-4"></svg>
            @if (prevLesson(); as prev) {
              {{ levelLabel(prev.difficulty) }} level
            } @else {
              Back to unit
            }
          </button>

          @if (nextLesson(); as next) {
            @if (!next.is_locked) {
              <button appButton (click)="openLesson(next.id)">
                {{ levelLabel(next.difficulty) }} level
                <svg [appIcon]="ChevronRight" class="ml-1 h-4 w-4"></svg>
              </button>
            } @else {
              <button appButton disabled variant="outline">
                {{ levelLabel(next.difficulty) }} level (complete this first)
              </button>
            }
          } @else {
            <button appButton (click)="backToUnit()">
              Back to unit
              <svg [appIcon]="ChevronRight" class="ml-1 h-4 w-4"></svg>
            </button>
          }
        </div>
      </div>
    } @else {
      <p class="mt-16 text-center text-muted-foreground">Lesson not found.</p>
    }
  `,
  host: { class: 'contents' },
})
export class BookLessonPage {
  readonly bookId = input.required<string>();
  readonly chapterId = input.required<string>();
  readonly unitId = input.required<string>();
  readonly lessonId = input.required<string>();

  private readonly api = inject(BookService);
  private readonly router = inject(Router);
  private readonly sanitizer = inject(DomSanitizer);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly ChevronLeft = ChevronLeft;
  protected readonly ChevronRight = ChevronRight;
  protected readonly levelLabel = levelLabel;

  protected readonly isLoading = signal(true);
  protected readonly book = signal<BookOut | null>(null);

  /** React searched every chapter for the unit, then the lesson inside it. */
  private readonly found = computed<{ unit: BookUnitOut; lesson: BookLessonOut } | null>(() => {
    const book = this.book();
    if (!book) return null;
    const unitId = Number(this.unitId());
    const lessonId = Number(this.lessonId());
    for (const chapter of book.chapters) {
      const unit = chapter.units.find((u) => u.id === unitId);
      if (unit) {
        const lesson = unit.lessons.find((l) => l.id === lessonId);
        if (lesson) return { unit, lesson };
      }
    }
    return null;
  });

  protected readonly unit = computed(() => this.found()?.unit ?? null);
  protected readonly lesson = computed(() => this.found()?.lesson ?? null);
  protected readonly badge = computed(() => badgeFor(this.lesson()?.difficulty ?? 'easy'));

  /** Adjacent lessons inside the unit, ordered easy → medium → hard. */
  private readonly sortedLessons = computed<BookLessonOut[]>(() => {
    const unit = this.unit();
    if (!unit) return [];
    return DIFFICULTY_ORDER.map((d) => unit.lessons.find((l) => l.difficulty === d)).filter(
      (l): l is BookLessonOut => !!l,
    );
  });
  private readonly lessonIndex = computed(() =>
    this.sortedLessons().findIndex((l) => l.id === this.lesson()?.id),
  );
  protected readonly prevLesson = computed<BookLessonOut | null>(() => {
    const i = this.lessonIndex();
    return i > 0 ? this.sortedLessons()[i - 1] : null;
  });
  protected readonly nextLesson = computed<BookLessonOut | null>(() => {
    const i = this.lessonIndex();
    const lessons = this.sortedLessons();
    return i >= 0 && i < lessons.length - 1 ? lessons[i + 1] : null;
  });

  protected readonly embedUrl = computed<SafeResourceUrl | null>(() => {
    const url = this.lesson()?.video_url;
    if (!url) return null;
    const embed = getYouTubeEmbedUrl(url);
    return embed ? this.sanitizer.bypassSecurityTrustResourceUrl(embed) : null;
  });

  protected readonly quizQuestions = computed(() => parseQuiz(this.lesson()?.task_json ?? null));

  constructor() {
    // Route params arrive after construction, so the load and the completion call live in an
    // effect — it also re-runs on a prev/next navigation, like React's query key did.
    effect(() => {
      const bookId = Number(this.bookId());
      const chapterId = Number(this.chapterId());
      const unitId = Number(this.unitId());
      const lessonId = Number(this.lessonId());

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

      // Mark the lesson complete on view — idempotent on the backend. React refetched the
      // book afterwards; the reload below does the same so the ticks appear.
      this.api
        .completeLesson(bookId, chapterId, unitId, lessonId)
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe({
          next: () => this.reloadBook(bookId),
          error: () => undefined,
        });
    });
  }

  private reloadBook(bookId: number): void {
    this.api
      .getBook(bookId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({ next: (book) => this.book.set(book), error: () => undefined });
  }

  protected backToUnit(): void {
    void this.router.navigate([
      '/books',
      this.bookId(),
      'chapters',
      this.chapterId(),
      'units',
      this.unitId(),
    ]);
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

  protected goPrev(): void {
    const prev = this.prevLesson();
    if (prev) this.openLesson(prev.id);
    else this.backToUnit();
  }
}

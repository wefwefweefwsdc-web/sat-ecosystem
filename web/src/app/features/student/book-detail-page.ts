import { Component, DestroyRef, computed, effect, inject, input, signal } from '@angular/core';
import { Router } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { BookOpen, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight } from 'lucide';
import { Button, Icon, ToastService } from '@ui';
import { AuthStore } from '@core/auth';
import { BookService, type BookOut, type BookUnitOut } from '@core/books';

/**
 * Port of frontend/src/pages/student/BookDetailPage.tsx. React's UnitProgressRing and
 * UnitCard are inlined; the derived bits each of them computed (the ring geometry, the
 * three difficulty pips) are built once in a view model instead of on every render.
 */

const DIFFICULTY_COLORS: Record<string, string> = {
  easy: '#10b981',
  medium: '#f59e0b',
  hard: '#ef4444',
};

const DIFFICULTIES = ['easy', 'medium', 'hard'];

/** UnitProgressRing's geometry: r = 14 in a 36×36 box. */
const RING_RADIUS = 14;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

/** The grey a locked difficulty is drawn in — slate-400. */
const LOCKED_COLOR = '#94a3b8';

interface Pip {
  difficulty: string;
  label: string;
  background: string;
  color: string;
  dotColor: string;
}

interface UnitView {
  unit: BookUnitOut;
  allDone: boolean;
  pips: Pip[];
  ringDash: string;
  ringStroke: string;
  delay: string;
}

interface ChapterView {
  id: number;
  index: number;
  title: string;
  description: string | null;
  unitCount: number;
  done: boolean;
  units: UnitView[];
}

function pipFor(unit: BookUnitOut, difficulty: string): Pip | null {
  const lesson = unit.lessons.find((l) => l.difficulty === difficulty);
  if (!lesson) return null;
  const base = DIFFICULTY_COLORS[difficulty] ?? LOCKED_COLOR;
  const done = lesson.is_completed;
  const locked = lesson.is_locked;
  return {
    difficulty,
    label: difficulty.charAt(0).toUpperCase() + difficulty.slice(1),
    background: done ? base + '22' : locked ? LOCKED_COLOR + '22' : base + '15',
    color: done ? base : locked ? LOCKED_COLOR : base,
    dotColor: done ? base : locked ? LOCKED_COLOR : base + '80',
  };
}

@Component({
  selector: 'app-book-detail-page',
  imports: [Button, Icon],
  template: `
    @if (isLoading()) {
      <div class="flex min-h-[300px] items-center justify-center">
        <div class="h-8 w-8 animate-spin rounded-full border-b-2 border-primary"></div>
      </div>
    } @else if (book(); as book) {
      <div class="mx-auto max-w-3xl space-y-6 pb-12">
        <button appButton variant="ghost" size="sm" (click)="backToCourses()">
          <svg [appIcon]="ChevronLeft" class="mr-1 h-4 w-4"></svg>
          Back to Courses
        </button>

        <!-- Hero banner -->
        <div class="relative overflow-hidden rounded-2xl" [style.background]="heroBackground()">
          <div
            class="absolute inset-0 opacity-10"
            [style.backgroundImage]="coverPattern"
            style="background-size: 20px 20px"
          ></div>
          <div class="relative flex items-center gap-6 p-8">
            <div
              class="flex h-20 w-20 flex-shrink-0 items-center justify-center rounded-2xl bg-white/20 shadow-lg backdrop-blur-sm"
            >
              <svg [appIcon]="BookOpen" class="h-10 w-10 text-white"></svg>
            </div>
            <div class="min-w-0 flex-1">
              <h1 class="text-2xl font-bold leading-tight text-white">{{ book.title }}</h1>
              @if (book.description) {
                <p class="mt-1 line-clamp-2 text-sm text-white/80">{{ book.description }}</p>
              }
              <div class="mt-3 flex items-center gap-4">
                <div class="flex items-center gap-2">
                  <div class="h-1.5 w-32 overflow-hidden rounded-full bg-white/30">
                    <div
                      class="h-full rounded-full bg-white transition-all duration-700"
                      [style.width.%]="overallPct()"
                    ></div>
                  </div>
                  <span class="text-xs font-medium text-white/90">{{ overallPct() }}%</span>
                </div>
                <span class="text-xs text-white/70">
                  {{ book.completed_units }}/{{ book.total_units }} units
                </span>
              </div>
            </div>
          </div>
        </div>

        <!-- Chapters accordion -->
        <div class="space-y-3">
          @for (chapter of chapters(); track chapter.id) {
            @let isOpen = openChapters().has(chapter.index);
            <div class="overflow-hidden rounded-2xl border bg-card">
              <button
                (click)="toggleChapter(chapter.index)"
                class="flex w-full items-center gap-3 p-4 text-left transition-colors hover:bg-muted/30"
              >
                <div
                  class="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full bg-primary/10"
                >
                  <span class="text-xs font-bold text-primary">{{ chapter.index + 1 }}</span>
                </div>
                <div class="min-w-0 flex-1">
                  <p class="text-sm font-semibold">{{ chapter.title }}</p>
                  @if (chapter.description) {
                    <p class="mt-0.5 text-xs text-muted-foreground">{{ chapter.description }}</p>
                  }
                </div>
                @if (chapter.done) {
                  <svg
                    [appIcon]="CheckCircle2"
                    class="h-4 w-4 flex-shrink-0 text-emerald-500"
                  ></svg>
                }
                <span class="flex-shrink-0 text-xs text-muted-foreground"
                  >{{ chapter.unitCount }} units</span
                >
                <svg
                  [appIcon]="ChevronDown"
                  class="h-4 w-4 flex-shrink-0 text-muted-foreground transition-transform duration-200"
                  [class.rotate-180]="isOpen"
                ></svg>
              </button>

              @if (isOpen) {
                <div class="space-y-2 border-t px-4 pb-4 pt-3">
                  @if (chapter.units.length === 0) {
                    <p class="py-4 text-center text-sm text-muted-foreground">No units yet.</p>
                  } @else {
                    @for (item of chapter.units; track item.unit.id) {
                      <button
                        (click)="openUnit(chapter.id, item.unit.id)"
                        class="group flex w-full animate-fade-in items-center gap-4 rounded-xl border bg-card p-4 text-left transition-all hover:-translate-y-0.5 hover:shadow-md"
                        [style.animationDelay]="item.delay"
                      >
                        <svg width="36" height="36" class="flex-shrink-0">
                          <circle
                            cx="18"
                            cy="18"
                            [attr.r]="ringRadius"
                            fill="none"
                            stroke="currentColor"
                            stroke-width="3"
                            class="text-muted/30"
                          />
                          <circle
                            cx="18"
                            cy="18"
                            [attr.r]="ringRadius"
                            fill="none"
                            [attr.stroke]="item.ringStroke"
                            stroke-width="3"
                            [attr.stroke-dasharray]="item.ringDash"
                            stroke-linecap="round"
                            transform="rotate(-90 18 18)"
                            style="transition: stroke-dasharray 0.6s ease"
                          />
                          <text
                            x="18"
                            y="22"
                            text-anchor="middle"
                            font-size="9"
                            fill="currentColor"
                            class="text-foreground"
                          >
                            {{ item.unit.completed_lessons }}/{{ item.unit.total_lessons }}
                          </text>
                        </svg>
                        <div class="min-w-0 flex-1">
                          <p
                            class="truncate text-sm font-semibold transition-colors group-hover:text-primary"
                          >
                            {{ item.unit.title }}
                          </p>
                          @if (item.unit.description) {
                            <p class="mt-0.5 truncate text-xs text-muted-foreground">
                              {{ item.unit.description }}
                            </p>
                          }
                          <div class="mt-2 flex gap-1.5">
                            @for (pip of item.pips; track pip.difficulty) {
                              <span
                                class="inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-medium"
                                [style.background]="pip.background"
                                [style.color]="pip.color"
                              >
                                <span
                                  class="h-1.5 w-1.5 rounded-full"
                                  [style.background]="pip.dotColor"
                                ></span>
                                {{ pip.label }}
                              </span>
                            }
                          </div>
                        </div>
                        @if (item.allDone) {
                          <svg
                            [appIcon]="CheckCircle2"
                            class="h-5 w-5 flex-shrink-0 text-emerald-500"
                          ></svg>
                        } @else {
                          <svg
                            [appIcon]="ChevronRight"
                            class="h-4 w-4 flex-shrink-0 text-muted-foreground transition-transform group-hover:translate-x-1"
                          ></svg>
                        }
                      </button>
                    }
                  }
                </div>
              }
            </div>
          }
        </div>
      </div>
    } @else {
      <p class="mt-16 text-center text-muted-foreground">Book not found.</p>
    }
  `,
  host: { class: 'contents' },
})
export class BookDetailPage {
  readonly bookId = input.required<string>();

  private readonly api = inject(BookService);
  private readonly router = inject(Router);
  private readonly toasts = inject(ToastService);
  private readonly auth = inject(AuthStore);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly ChevronLeft = ChevronLeft;
  protected readonly ChevronRight = ChevronRight;
  protected readonly ChevronDown = ChevronDown;
  protected readonly BookOpen = BookOpen;
  protected readonly CheckCircle2 = CheckCircle2;

  protected readonly ringRadius = RING_RADIUS;
  protected readonly coverPattern =
    'repeating-linear-gradient(45deg, white 0, white 1px, transparent 0, transparent 50%)';

  protected readonly isLoading = signal(true);
  protected readonly book = signal<BookOut | null>(null);
  /** The first chapter starts open, as in React. */
  protected readonly openChapters = signal<Set<number>>(new Set([0]));

  protected readonly heroBackground = computed(() => {
    const color = this.book()?.cover_color ?? '';
    return `linear-gradient(135deg, ${color}ee, ${color}99)`;
  });

  protected readonly overallPct = computed(() => {
    const book = this.book();
    if (!book || book.total_units === 0) return 0;
    return Math.round((book.completed_units / book.total_units) * 100);
  });

  protected readonly chapters = computed<ChapterView[]>(() =>
    (this.book()?.chapters ?? []).map((chapter, index) => ({
      id: chapter.id,
      index,
      title: chapter.title,
      description: chapter.description,
      unitCount: chapter.units.length,
      done:
        chapter.units.length > 0 &&
        chapter.units.every((u) => u.completed_lessons === u.total_lessons && u.total_lessons > 0),
      units: chapter.units.map((unit, ui) => {
        const pct = unit.total_lessons > 0 ? unit.completed_lessons / unit.total_lessons : 0;
        const allDone = unit.total_lessons > 0 && unit.completed_lessons === unit.total_lessons;
        return {
          unit,
          allDone,
          pips: DIFFICULTIES.map((d) => pipFor(unit, d)).filter((p): p is Pip => p !== null),
          ringDash: `${pct * RING_CIRCUMFERENCE} ${RING_CIRCUMFERENCE}`,
          ringStroke: allDone ? '#10b981' : '#1565C0',
          delay: `${ui * 60}ms`,
        };
      }),
    })),
  );

  constructor() {
    effect(() => {
      const bookId = Number(this.bookId());
      this.isLoading.set(true);
      this.api
        .getBook(bookId)
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe({
          next: (book) => {
            // Same guard as the course page: the blurred card is not clickable, but the URL
            // survives in bookmarks and history. Admins still get in, to preview.
            if (book.coming_soon && this.auth.role() !== 'admin') {
              this.toasts.toast({ title: 'Tez kunda' });
              void this.router.navigate(['/courses']);
              return;
            }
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

  protected toggleChapter(index: number): void {
    this.openChapters.update((prev) => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  }

  protected backToCourses(): void {
    void this.router.navigate(['/courses']);
  }

  protected openUnit(chapterId: number, unitId: number): void {
    void this.router.navigate(['/books', this.bookId(), 'chapters', chapterId, 'units', unitId]);
  }
}

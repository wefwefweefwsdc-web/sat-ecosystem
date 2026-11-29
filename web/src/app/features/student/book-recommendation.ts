import { Component, computed, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ArrowRight, BookOpen } from 'lucide';
import { Icon } from '@ui';
import { BOOKS_BY_ID, type Book } from '../../data/books';
import { chapterChipLabel, type BookChapter } from '../../data/book-topics';
import { cn } from '../../lib/utils';

/**
 * Port of frontend/src/components/features/student/BookRecommendation.tsx —
 * "the topic you keep missing is written up in this book."
 *
 * [book-topics.ts] turns a weak domain into an exact chapter of one of the seven printed
 * books; these three components are how that shows up on screen. Every link goes to the
 * landing page's `#books` section with the book highlighted, which is where the order form
 * lives — as a router link with `?book=` and the `books` fragment. That fragment only
 * scrolls because `anchorScrolling` is enabled in app.config.ts; without it the router
 * sends every one of these links to the top of the page instead.
 *
 * There is deliberately no fallback: when the matcher finds nothing, callers render
 * nothing. Naming the wrong chapter is worse than naming none.
 *
 * Deviation: framer-motion's `whileHover` and the shelf's stagger are CSS here — a
 * `hover:` transform and `.animate-fade-in` with a per-card delay. `useReducedMotion()`
 * becomes Tailwind's `motion-reduce:` variant, which reads the same media query.
 */

/**
 * A cover that 404s becomes an empty slot rather than a broken-image icon — and keeps its
 * space, which is why this hides the image instead of dropping it. (`app-safe-image` is the
 * wrong tool here: its labelled placeholder would shout about a missing cover.)
 */
@Component({
  selector: 'app-book-cover',
  template: `
    <img
      [src]="book().cover"
      [alt]="book().title"
      loading="lazy"
      [class]="classes()"
      [style.visibility]="broken() ? 'hidden' : null"
      (error)="broken.set(true)"
    />
  `,
  host: { class: 'contents' },
})
export class BookCover {
  readonly book = input.required<Book>();
  readonly userClass = input<string>('', { alias: 'class' });
  protected readonly broken = signal(false);
  protected readonly classes = computed(() => cn('object-cover bg-muted', this.userClass()));
}

/** Inline, for a task row: `📕 Math 3 · 9-bob`. */
@Component({
  selector: 'app-book-hint-chip',
  imports: [RouterLink, Icon],
  template: `
    <a
      [routerLink]="['/']"
      [queryParams]="{ book: chapter().book }"
      fragment="books"
      (click)="$event.stopPropagation()"
      class="inline-flex items-center gap-1 rounded-full border border-primary/25 bg-primary/5 px-1.5 py-0.5 text-[10px] font-medium text-primary transition-colors hover:bg-primary/10"
      [title]="hoverTitle()"
    >
      <svg [appIcon]="BookOpen" class="h-2.5 w-2.5"></svg>
      {{ label() }}
    </a>
  `,
  host: { class: 'contents' },
})
export class BookHintChip {
  readonly chapter = input.required<BookChapter>();
  protected readonly BookOpen = BookOpen;
  protected readonly label = computed(() => chapterChipLabel(this.chapter()));
  protected readonly hoverTitle = computed(
    () => `${BOOKS_BY_ID[this.chapter().book].title} — ${this.chapter().title}`,
  );
}

/**
 * The nudge proper. `compact` is the strip pinned to a day card footer and to each weak
 * domain on the dashboard; `full` is the block inside the task dialog.
 */
@Component({
  selector: 'app-book-nudge',
  imports: [RouterLink, Icon, BookCover],
  template: `
    @if (variant() === 'compact') {
      <div [class]="compactClasses()">
        <a
          [routerLink]="['/']"
          [queryParams]="{ book: chapter().book }"
          fragment="books"
          (click)="$event.stopPropagation()"
          class="group flex items-center gap-2.5 rounded-lg border border-primary/20 bg-primary/[0.04] p-2 transition-colors hover:border-primary/40 hover:bg-primary/[0.08]"
        >
          <app-book-cover [book]="book()" class="h-14 w-10 shrink-0 rounded-sm shadow-sm" />
          <div class="min-w-0 flex-1">
            <p class="text-[11px] font-semibold text-primary">Bu mavzuni kitobdan o'qing</p>
            <p class="mt-0.5 truncate text-[11px] text-muted-foreground" [title]="where()">
              {{ where() }}
            </p>
            <span
              class="mt-1 inline-flex items-center gap-0.5 text-[11px] font-medium text-primary"
            >
              Kitobni ko'rish
              <svg
                [appIcon]="ArrowRight"
                class="h-3 w-3 transition-transform group-hover:translate-x-0.5"
              ></svg>
            </span>
          </div>
        </a>
      </div>
    } @else {
      <div [class]="fullClasses()">
        <p class="text-xs font-semibold text-primary">Bu mavzuni kitobdan o'qing</p>
        <div class="mt-2.5 flex gap-3">
          <a
            [routerLink]="['/']"
            [queryParams]="{ book: chapter().book }"
            fragment="books"
            class="shrink-0"
          >
            <div
              class="transition-transform hover:-translate-y-[3px] hover:-rotate-[1.5deg] motion-reduce:transform-none"
            >
              <app-book-cover [book]="book()" class="h-28 w-20 rounded-md shadow-md" />
            </div>
          </a>
          <div class="min-w-0 flex-1">
            <p class="text-sm font-semibold leading-snug">{{ where() }}</p>
            @if (chapter().units.length > 0) {
              <ul class="mt-1.5 space-y-0.5">
                @for (unit of chapter().units.slice(0, 4); track unit) {
                  <li class="truncate text-[11px] text-muted-foreground" [title]="unit">
                    • {{ unit }}
                  </li>
                }
                @if (chapter().units.length > 4) {
                  <li class="text-[11px] text-muted-foreground">
                    + yana {{ chapter().units.length - 4 }} ta mavzu
                  </li>
                }
              </ul>
            }
            <div class="mt-2 flex items-center gap-2 flex-wrap">
              <span class="text-xs font-bold text-emerald-600">{{ book().price }}</span>
              <a
                [routerLink]="['/']"
                [queryParams]="{ book: chapter().book }"
                fragment="books"
                class="group inline-flex items-center gap-1 rounded-md bg-primary px-2.5 py-1 text-xs font-semibold text-primary-foreground transition-opacity hover:opacity-90"
              >
                Kitobni ko'rish
                <svg
                  [appIcon]="ArrowRight"
                  class="h-3 w-3 transition-transform group-hover:translate-x-0.5"
                ></svg>
              </a>
            </div>
          </div>
        </div>
      </div>
    }
  `,
  host: { class: 'contents' },
})
export class BookNudge {
  readonly chapter = input.required<BookChapter>();
  readonly variant = input<'compact' | 'full'>('compact');
  readonly userClass = input<string>('', { alias: 'class' });

  protected readonly ArrowRight = ArrowRight;
  protected readonly book = computed(() => BOOKS_BY_ID[this.chapter().book]);
  protected readonly compactClasses = computed(() =>
    cn(
      'transition-transform hover:-translate-y-0.5 motion-reduce:transform-none',
      this.userClass(),
    ),
  );
  protected readonly fullClasses = computed(() =>
    cn('rounded-xl border border-primary/20 bg-primary/[0.04] p-3', this.userClass()),
  );
  protected readonly where = computed(() => {
    const chapter = this.chapter();
    return `${this.book().label} — ${chapter.chapter}-bob: ${chapter.title}, ${chapter.page}-bet`;
  });
}

/**
 * The shelf under the week: the one to three books that cover this plan's weak domains, as
 * real covers with the price and a way to order.
 */
@Component({
  selector: 'app-book-shelf',
  imports: [RouterLink, Icon, BookCover],
  template: `
    @if (books().length > 0) {
      <section [class]="classes()">
        <div class="flex items-start gap-2">
          <svg [appIcon]="BookOpen" class="mt-0.5 h-4 w-4 shrink-0 text-primary"></svg>
          <div>
            <h3 class="text-base font-bold leading-snug">{{ heading() }}</h3>
            <p class="mt-0.5 text-xs text-muted-foreground">{{ subtitle() }}</p>
          </div>
        </div>

        <div class="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          @for (book of books(); track book.id; let i = $index) {
            <div
              class="animate-fade-in motion-reduce:animate-none transition-transform hover:-translate-y-1 motion-reduce:transform-none"
              [style.animation-delay.ms]="i * 70"
            >
              <a
                [routerLink]="['/']"
                [queryParams]="{ book: book.id }"
                fragment="books"
                class="group relative flex h-full gap-3 overflow-hidden rounded-lg border bg-background p-3 transition-shadow hover:shadow-md"
              >
                <app-book-cover [book]="book" class="h-24 w-16 shrink-0 rounded-sm shadow-sm" />
                <div class="min-w-0 flex-1">
                  <span class="text-[10px] font-bold uppercase tracking-wider text-primary">
                    {{ book.label }}
                  </span>
                  <p class="mt-0.5 text-xs font-semibold leading-snug line-clamp-2">
                    {{ book.title }}
                  </p>
                  <p class="mt-1 text-xs font-bold text-emerald-600">{{ book.price }}</p>
                  <span
                    class="mt-1 inline-flex items-center gap-0.5 text-[11px] font-medium text-primary"
                  >
                    Buyurtma berish
                    <svg
                      [appIcon]="ArrowRight"
                      class="h-3 w-3 transition-transform group-hover:translate-x-0.5"
                    ></svg>
                  </span>
                </div>
                <!-- Shine sweep on hover, matching .bookShowCard on the landing page. -->
                <span
                  aria-hidden="true"
                  class="pointer-events-none absolute inset-y-0 -left-full w-1/2 skew-x-12 bg-gradient-to-r from-transparent via-white/25 to-transparent transition-[left] duration-700 group-hover:left-[150%] motion-reduce:hidden"
                ></span>
              </a>
            </div>
          }
        </div>
      </section>
    }
  `,
  host: { class: 'contents' },
})
export class BookShelf {
  readonly books = input.required<Book[]>();
  /**
   * Defaults to the study plan's copy, which is what every caller wanted until the results
   * page started showing a shelf to pupils who had not got anything wrong. Overriding is
   * for those callers; leaving it alone keeps the plan reading exactly as it did.
   */
  readonly heading = input('Xatolaringiz shu kitoblarda yozilgan');
  readonly subtitle = input(
    "Eng ko'p xato qilgan mavzularingiz aynan shu kitoblarda batafsil tushuntirilgan.",
  );
  readonly userClass = input<string>('', { alias: 'class' });

  protected readonly BookOpen = BookOpen;
  protected readonly ArrowRight = ArrowRight;
  protected readonly classes = computed(() =>
    cn('rounded-xl border bg-card p-5', this.userClass()),
  );
}

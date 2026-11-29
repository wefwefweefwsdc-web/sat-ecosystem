import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ArrowRight, BookOpen, Languages, Layers, Sigma, type IconNode } from 'lucide';
import { Icon } from '@ui';
import { VocabularyService, type VocabularyBook } from '@core/vocabulary';
import { MathVocabService, type MathVocabUnit } from '@core/math-vocab';

/**
 * Port of frontend/src/pages/student/VocabularyPage.tsx. React's VocabBook, BookCard and
 * HeroStat are inlined; the drawn covers are pure markup, so they carry over as-is.
 */

/** Verbatim from the dashboard and courses heroes — the app's navy bands have
 *  to read as one gradient, not three near-matches. */
const HERO_GRADIENT = 'linear-gradient(135deg,#0B4A8F 0%,#00356B 55%,#001F3F 100%)';

/**
 * Begzod is the Math author, which is why he fronts this page while Islomxon
 * fronts /courses. His source photo is a head-and-shoulders headshot, not a
 * full-length shot, so he gets a medallion rather than the standing cut-out
 * used there.
 */
const TEACHER = {
  photo: '/teachers/begzod-portrait.webp',
  name: 'Begzod Zaynullaev',
  role: 'SAT Math 790 / 800',
};

interface Palette {
  spine: string;
  cover: string;
  /** Oversized cover device, bled off the corner at the same white/[0.07] the
   *  auth panel uses for its math symbols. */
  glyph: IconNode;
}

const ENGLISH_PALETTE: Palette = {
  spine: '#001B36',
  cover: 'linear-gradient(150deg, #0B4A8F 0%, #00274C 100%)',
  glyph: Languages,
};

const MATH_PALETTE: Palette = {
  spine: '#04302B',
  cover: 'linear-gradient(150deg, #0F766E 0%, #06403A 100%)',
  glyph: Sigma,
};

const FORE_EDGE = 'linear-gradient(90deg,#94a3b8 0%,#f8fafc 30%,#e2e8f0 62%,#cbd5e1 100%)';

interface ShelfCard {
  key: string;
  eyebrow: string;
  title: string;
  meta: string;
  sub: string;
  palette: Palette;
  target: unknown[];
}

@Component({
  selector: 'app-vocabulary-page',
  imports: [Icon],
  template: `
    <div class="mx-auto max-w-5xl space-y-10">
      <!-- Founder hero — copy left, the Math author's medallion right -->
      <div
        class="relative overflow-hidden rounded-2xl text-white"
        [style.background]="heroGradient"
      >
        <!-- Same decorative blobs as the dashboard and courses heroes -->
        <div class="absolute -left-10 -top-16 h-56 w-56 rounded-full bg-white/5"></div>
        <div
          class="absolute bottom-0 right-1/3 h-48 w-48 translate-y-1/2 rounded-full bg-brand-400/10"
        ></div>

        <div
          class="relative z-10 flex items-center justify-between gap-6 px-7 py-7 md:px-10 md:py-9"
        >
          <div class="min-w-0 max-w-lg">
            <p class="mb-1.5 text-[11px] font-bold uppercase tracking-[0.18em] text-brand-100/80">
              So'z boyligi
            </p>
            <h1 class="text-2xl font-bold leading-snug tracking-tight md:text-4xl">
              Har kuni 20 ta so'z
            </h1>
            <p class="mt-2 text-sm leading-relaxed text-brand-100/75">
              Inglizcha so'zlar va matematika atamalari — flashkartalar, learn mode va testlar
              bilan.
            </p>

            <!-- Omitted while empty, so a new student never reads "0 to'plam". -->
            @if (totalSets() > 0 || totalMathWords() > 0) {
              <div class="mt-5 flex flex-wrap items-center gap-2">
                @if (totalSets() > 0) {
                  <span
                    class="inline-flex items-baseline gap-1.5 rounded-full border border-white/10 bg-white/10 px-3.5 py-1.5 backdrop-blur-sm"
                  >
                    <span class="font-mono text-base font-bold leading-none">{{
                      totalSets()
                    }}</span>
                    <span class="text-xs text-brand-100/80">to'plam</span>
                  </span>
                }
                @if (totalMathWords() > 0) {
                  <span
                    class="inline-flex items-baseline gap-1.5 rounded-full border border-white/10 bg-white/10 px-3.5 py-1.5 backdrop-blur-sm"
                  >
                    <span class="font-mono text-base font-bold leading-none">{{
                      totalMathWords()
                    }}</span>
                    <span class="text-xs text-brand-100/80">atama</span>
                  </span>
                }
              </div>
            }
          </div>

          @if (portraitOk()) {
            <div class="hidden shrink-0 flex-col items-center text-center md:flex">
              <img
                [src]="teacher.photo"
                [alt]="teacher.name"
                (error)="portraitOk.set(false)"
                class="aspect-square w-32 select-none rounded-full object-cover shadow-xl ring-4 ring-white/25 lg:w-36"
              />
              <p class="mt-3 text-sm font-bold leading-tight">{{ teacher.name }}</p>
              <p class="mt-0.5 font-mono text-xs text-brand-100/70">{{ teacher.role }}</p>
            </div>
          }
        </div>
      </div>

      <!-- ── The shelf ── -->
      @if (isLoading()) {
        <div class="flex flex-wrap justify-center gap-6 sm:gap-10">
          @for (i of [1, 2]; track i) {
            <div class="w-full max-w-[240px] px-4">
              <div
                class="mx-auto aspect-[3/4] w-full max-w-[190px] animate-pulse rounded-md bg-muted"
              ></div>
              <div class="mx-auto mt-5 h-3 w-32 animate-pulse rounded bg-muted"></div>
            </div>
          }
        </div>
      } @else if (shelf().length === 0) {
        <div
          class="rounded-2xl border-2 border-dashed border-muted-foreground/20 bg-muted/30 py-16 text-center"
        >
          <svg [appIcon]="BookOpen" class="mx-auto mb-3 h-10 w-10 text-muted-foreground/40"></svg>
          <p class="font-medium text-muted-foreground">No vocabulary books yet</p>
          <p class="mt-1 text-sm text-muted-foreground/70">
            Ask your admin to import a vocabulary book
          </p>
        </div>
      } @else {
        <div class="flex flex-wrap items-start justify-center gap-6 sm:gap-10">
          @for (card of shelf(); track card.key) {
            <!-- The whole book is the button — pressing it goes inside. -->
            <button
              type="button"
              (click)="open(card)"
              class="group w-full max-w-[240px] rounded-2xl px-4 pb-5 pt-4 text-center transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
            >
              <!-- Spine, cover and the closed page block, in that stacking order. -->
              <div
                class="relative mx-auto aspect-[3/4] w-full max-w-[190px] transition-transform duration-300 ease-out group-hover:-translate-y-1.5"
              >
                <!-- Fore edge: the paper block, showing past the cover and inset top and
                     bottom so the cover overhangs it the way a hardback's does. -->
                <div
                  class="absolute inset-y-2 right-0 w-2.5 rounded-r-[3px]"
                  [style.background]="foreEdge"
                ></div>

                <div
                  class="absolute inset-y-0 left-0 right-1.5 flex overflow-hidden rounded-l-sm rounded-r-md shadow-[0_14px_30px_-12px_rgba(0,31,63,0.55)] ring-1 ring-black/10 transition-shadow duration-300 group-hover:shadow-[0_22px_42px_-14px_rgba(0,31,63,0.7)]"
                >
                  <!-- Spine, with the two binding rules a bound book carries. -->
                  <div class="relative w-3 shrink-0" [style.background]="card.palette.spine">
                    <span class="absolute inset-x-0 top-6 h-px bg-white/25"></span>
                    <span class="absolute inset-x-0 bottom-6 h-px bg-white/25"></span>
                    <span class="absolute inset-y-0 right-0 w-px bg-white/10"></span>
                  </div>

                  <div
                    class="relative flex flex-1 flex-col p-4 text-white"
                    [style.background]="card.palette.cover"
                  >
                    <svg
                      [appIcon]="card.palette.glyph"
                      [attr.stroke-width]="1.25"
                      class="pointer-events-none absolute -bottom-6 -right-5 h-32 w-32 text-white/[0.07]"
                    ></svg>
                    <!-- Debossed frame — the one thing that stops a flat rectangle from
                         reading as a coloured div. -->
                    <span
                      class="pointer-events-none absolute inset-2.5 rounded-[2px] border border-white/15"
                    ></span>

                    <!-- relative on each line: the glyph is positioned, so without it the
                         watermark paints over the static text below it. -->
                    <p
                      class="relative text-[9px] font-bold uppercase tracking-[0.2em] text-white/65"
                    >
                      {{ card.eyebrow }}
                    </p>
                    <!-- The gold rule is the only shared mark across both covers, so the
                         navy and the teal still read as one series. -->
                    <span class="relative mt-2 block h-0.5 w-7 rounded-full bg-secondary"></span>
                    <h3 class="relative mt-3 line-clamp-4 text-sm font-bold leading-snug">
                      {{ card.title }}
                    </h3>
                    <p
                      class="relative mt-auto flex items-center gap-1.5 text-[10px] font-medium text-white/70"
                    >
                      <svg [appIcon]="Layers" class="h-3 w-3 shrink-0"></svg>
                      {{ card.meta }}
                    </p>
                  </div>
                </div>
              </div>
              <p class="mt-5 text-xs text-muted-foreground">{{ card.sub }}</p>
              <!-- Always visible, not hover-only: on a touch screen a hover affordance
                   never appears at all. -->
              <span
                class="mt-1.5 inline-flex items-center gap-1 text-xs font-semibold text-brand-700"
              >
                Open
                <svg
                  [appIcon]="ArrowRight"
                  class="h-3.5 w-3.5 transition-transform duration-200 group-hover:translate-x-0.5"
                ></svg>
              </span>
            </button>
          }
        </div>
      }
    </div>
  `,
  host: { class: 'contents' },
})
export class VocabularyPage {
  private readonly vocabulary = inject(VocabularyService);
  private readonly mathVocab = inject(MathVocabService);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly BookOpen = BookOpen;
  protected readonly Layers = Layers;
  protected readonly ArrowRight = ArrowRight;
  protected readonly heroGradient = HERO_GRADIENT;
  protected readonly foreEdge = FORE_EDGE;
  protected readonly teacher = TEACHER;

  /** Optional asset: without this the caption would still claim a portrait that
   *  isn't rendering, and `display:none` on the <img> can't reach the caption. */
  protected readonly portraitOk = signal(true);

  private readonly loadingBooks = signal(true);
  private readonly loadingMath = signal(true);
  protected readonly isLoading = computed(() => this.loadingBooks() || this.loadingMath());

  private readonly books = signal<VocabularyBook[]>([]);
  private readonly mathUnits = signal<MathVocabUnit[]>([]);

  protected readonly totalSets = computed(() => this.books().reduce((n, b) => n + b.set_count, 0));
  protected readonly totalMathWords = computed(() =>
    this.mathUnits().reduce((n, u) => n + u.word_count, 0),
  );

  /**
   * One entry per book on the shelf. Every English book is its own volume, and
   * Math is pinned last as one — the units live behind it, where their locks
   * belong, instead of spilling onto this page.
   *
   * A section with nothing in it is left off rather than shown empty: pressing
   * a book has to open something.
   */
  protected readonly shelf = computed<ShelfCard[]>(() => {
    const cards: ShelfCard[] = this.books().map((book) => ({
      key: `book-${book.id}`,
      eyebrow: 'English',
      title: book.title,
      meta: `${book.set_count} ${book.set_count === 1 ? 'set' : 'sets'}`,
      sub: 'Flashcards · Learn mode',
      palette: ENGLISH_PALETTE,
      target: ['/vocabulary', book.id],
    }));
    const units = this.mathUnits();
    if (units.length > 0) {
      cards.push({
        key: 'math',
        eyebrow: 'Math',
        title: 'SAT Math Vocabulary',
        meta: `${units.length} ${units.length === 1 ? 'unit' : 'units'}`,
        sub: 'Flashcards · Quizzes',
        palette: MATH_PALETTE,
        target: ['/math-vocab'],
      });
    }
    return cards;
  });

  constructor() {
    this.vocabulary
      .getBooks()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (books) => {
          this.books.set(books);
          this.loadingBooks.set(false);
        },
        error: () => this.loadingBooks.set(false),
      });

    this.mathVocab
      .listUnits()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (units) => {
          this.mathUnits.set(units);
          this.loadingMath.set(false);
        },
        error: () => this.loadingMath.set(false),
      });
  }

  protected open(card: ShelfCard): void {
    void this.router.navigate(card.target);
  }
}

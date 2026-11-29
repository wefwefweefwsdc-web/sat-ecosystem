import { Component, DestroyRef, computed, effect, inject, input, output, signal } from '@angular/core';
import { Location } from '@angular/common';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ArrowLeft, ArrowRight, Check, RotateCcw, Shuffle, Trophy } from 'lucide';
import { Icon } from '@ui';
import {
  VocabularyService,
  type VocabularySetWithWords,
  type VocabularyWord,
} from '@core/vocabulary';
import { cn } from '../../lib/utils';

/**
 * Port of frontend/src/pages/student/VocabularyStudyPage.tsx — both study modes included.
 * The two mode components are declared before the page so its `imports` can reference them.
 */

type StudyMode = 'flashcards' | 'learn';

/** Fisher-Yates: every order equally likely (a `sort(() => Math.random() - 0.5)` is not). */
function shuffle<T>(items: T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

// ─── Flashcard Mode ───────────────────────────────────────────────────────────

@Component({
  selector: 'app-flashcard-mode',
  imports: [Icon],
  template: `
    <div class="flex flex-col items-center gap-6">
      <div class="h-2 w-full rounded-full bg-gray-100">
        <div
          class="h-2 rounded-full bg-brand-600 transition-all"
          [style.width.%]="progress()"
        ></div>
      </div>
      <div class="flex flex-wrap items-center justify-center gap-3">
        <p class="text-sm text-gray-500">
          {{ index() + 1 }} / {{ deck().length }} · {{ done().size }} mastered
        </p>
        <button
          type="button"
          (click)="shuffleDeck()"
          class="inline-flex items-center gap-1.5 rounded-full border border-gray-200 px-3 py-1 text-xs font-medium text-gray-600 transition-colors hover:bg-gray-50"
          [class.border-brand-300]="isShuffled()"
          [class.text-brand-800]="isShuffled()"
        >
          <svg [appIcon]="Shuffle" class="h-3.5 w-3.5"></svg>
          {{ isShuffled() ? 'Shuffle again' : 'Shuffle' }}
        </button>
        @if (isShuffled()) {
          <button
            type="button"
            (click)="unshuffle()"
            class="text-xs text-gray-400 underline-offset-2 hover:text-gray-600 hover:underline"
          >
            Original order
          </button>
        }
      </div>

      @if (current(); as current) {
        <button
          (click)="flip()"
          class="h-56 w-full max-w-lg cursor-pointer"
          style="perspective: 1000px"
        >
          <div
            class="relative h-full w-full"
            style="transform-style: preserve-3d; transition: transform 0.5s"
            [style.transform]="flipped() ? 'rotateY(180deg)' : 'rotateY(0deg)'"
          >
            <div
              class="absolute inset-0 flex flex-col items-center justify-center rounded-2xl border-2 border-brand-100 bg-white p-8 shadow-lg"
              style="backface-visibility: hidden"
            >
              <span class="mb-3 text-xs font-medium uppercase tracking-widest text-brand-400">
                Word
              </span>
              <p class="text-center text-3xl font-bold text-gray-900">{{ current.word }}</p>
              @if (current.part_of_speech) {
                <span class="mt-2 text-xs italic text-gray-400">{{ current.part_of_speech }}</span>
              }
              <span class="mt-4 text-xs text-gray-300">Click to flip</span>
            </div>
            <div
              class="absolute inset-0 flex flex-col items-center justify-center rounded-2xl bg-brand-800 p-8 shadow-lg"
              style="backface-visibility: hidden; transform: rotateY(180deg)"
            >
              <span class="mb-3 text-xs font-medium uppercase tracking-widest text-brand-100">
                Definition
              </span>
              <p class="text-center text-xl font-semibold leading-relaxed text-white">
                {{ current.definition }}
              </p>
              @if (current.example_sentence; as example) {
                <p class="mt-3 text-center text-sm italic text-brand-100">"{{ example }}"</p>
              }
            </div>
          </div>
        </button>
      }

      <div class="flex items-center gap-3">
        <button
          (click)="prev()"
          [disabled]="index() === 0"
          class="rounded-full border border-gray-200 p-3 transition-colors hover:bg-gray-50 disabled:opacity-30"
        >
          <svg [appIcon]="ArrowLeft" class="h-5 w-5"></svg>
        </button>
        <button
          (click)="markDone()"
          class="flex items-center gap-2 rounded-full bg-green-500 px-5 py-2.5 text-sm font-medium text-white transition-colors hover:bg-green-600"
        >
          <svg [appIcon]="Check" class="h-4 w-4"></svg>
          Got it
        </button>
        <button
          (click)="next()"
          [disabled]="index() === deck().length - 1"
          class="rounded-full border border-gray-200 p-3 transition-colors hover:bg-gray-50 disabled:opacity-30"
        >
          <svg [appIcon]="ArrowRight" class="h-5 w-5"></svg>
        </button>
      </div>

      @if (words().length > 0 && done().size === words().length) {
        <div
          class="flex items-center gap-2 rounded-full bg-green-50 px-4 py-2 font-semibold text-green-600"
        >
          <svg [appIcon]="Trophy" class="h-5 w-5"></svg>
          All words mastered!
        </div>
        <button
          (click)="test.emit()"
          class="rounded-full bg-brand-800 px-6 py-2.5 text-sm font-medium text-white transition-colors hover:bg-brand-900"
        >
          Test yourself - it counts in the rating
        </button>
      }
    </div>
  `,
  host: { class: 'contents' },
})
export class FlashcardMode {
  readonly words = input.required<VocabularyWord[]>();
  /** Flashcards are self-graded and record nothing; this hands over to the Learn test. */
  readonly test = output<void>();

  private readonly destroyRef = inject(DestroyRef);

  protected readonly ArrowLeft = ArrowLeft;
  protected readonly ArrowRight = ArrowRight;
  protected readonly Check = Check;
  protected readonly Trophy = Trophy;
  protected readonly Shuffle = Shuffle;

  protected readonly index = signal(0);
  protected readonly flipped = signal(false);
  protected readonly done = signal<Set<number>>(new Set());

  /** A shuffled copy of the words, or null for the set's own order. Mastered words stay mastered. */
  private readonly order = signal<{ from: VocabularyWord[]; words: VocabularyWord[] } | null>(null);
  protected readonly deck = computed(() => {
    const o = this.order();
    return o && o.from === this.words() ? o.words : this.words();
  });
  protected readonly isShuffled = computed(() => this.deck() !== this.words());

  protected readonly current = computed<VocabularyWord | null>(
    () => this.deck()[this.index()] ?? null,
  );
  protected readonly progress = computed(() => {
    const total = this.words().length;
    return total > 0 ? Math.round((this.done().size / total) * 100) : 0;
  });

  /** The flip has to finish before the next word swaps in, as in React. */
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    this.destroyRef.onDestroy(() => {
      if (this.timer !== null) clearTimeout(this.timer);
    });
  }

  protected flip(): void {
    this.flipped.update((f) => !f);
  }

  protected next(): void {
    this.flipped.set(false);
    this.after(() => this.index.update((i) => Math.min(i + 1, this.deck().length - 1)));
  }

  protected prev(): void {
    this.flipped.set(false);
    this.after(() => this.index.update((i) => Math.max(i - 1, 0)));
  }

  protected shuffleDeck(): void {
    this.restart({ from: this.words(), words: shuffle(this.words()) });
  }

  protected unshuffle(): void {
    this.restart(null);
  }

  private restart(order: { from: VocabularyWord[]; words: VocabularyWord[] } | null): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.flipped.set(false);
    this.order.set(order);
    this.index.set(0);
  }

  protected markDone(): void {
    const current = this.current();
    if (current) this.done.update((d) => new Set([...d, current.id]));
    this.next();
  }

  private after(action: () => void): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      action();
    }, 150);
  }
}

// ─── Learn Mode ───────────────────────────────────────────────────────────────

@Component({
  selector: 'app-learn-mode',
  imports: [Icon],
  template: `
    @if (finished()) {
      <div class="flex flex-col items-center gap-4 py-10">
        <svg
          [appIcon]="Trophy"
          [class]="'h-16 w-16 ' + (pct() >= 80 ? 'text-yellow-400' : 'text-gray-300')"
        ></svg>
        <p class="text-2xl font-bold">{{ correct() }} / {{ queue().length }} correct</p>
        <p class="text-gray-500">{{ pct() }}% accuracy</p>
        <button
          (click)="restart()"
          class="flex items-center gap-2 rounded-full bg-brand-800 px-6 py-2.5 font-medium text-white transition-colors hover:bg-brand-900"
        >
          <svg [appIcon]="RotateCcw" class="h-4 w-4"></svg>
          Try again
        </button>
      </div>
    } @else if (word(); as word) {
      <div class="mx-auto flex max-w-lg flex-col gap-6">
        <div class="h-2 w-full rounded-full bg-gray-100">
          <div
            class="h-2 rounded-full bg-brand-600 transition-all"
            [style.width.%]="progress()"
          ></div>
        </div>
        <p class="text-center text-sm text-gray-500">{{ current() + 1 }} / {{ queue().length }}</p>

        <div class="rounded-2xl border-2 border-brand-100 bg-white p-8 text-center shadow-sm">
          <span class="text-xs font-medium uppercase tracking-widest text-brand-400">
            Choose the definition for
          </span>
          <p class="mt-2 text-3xl font-bold text-gray-900">{{ word.word }}</p>
          @if (word.part_of_speech) {
            <span class="text-xs italic text-gray-400">{{ word.part_of_speech }}</span>
          }
        </div>

        <div class="grid grid-cols-1 gap-3">
          @for (opt of options(); track opt) {
            <button (click)="pick(opt)" [class]="optionClass(opt, word.definition)">
              {{ opt }}
            </button>
          }
        </div>
      </div>
    }
  `,
  host: { class: 'contents' },
})
export class LearnMode {
  readonly words = input.required<VocabularyWord[]>();
  /** When set, a finished round is recorded so it counts towards the weekly rating. */
  readonly setId = input<number | null>(null);

  private readonly vocabulary = inject(VocabularyService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly Trophy = Trophy;
  protected readonly RotateCcw = RotateCcw;

  protected readonly queue = signal<VocabularyWord[]>([]);
  protected readonly current = signal(0);
  protected readonly options = signal<string[]>([]);
  protected readonly selected = signal<string | null>(null);
  protected readonly correct = signal(0);
  protected readonly finished = signal(false);

  protected readonly word = computed<VocabularyWord | null>(
    () => this.queue()[this.current()] ?? null,
  );
  protected readonly progress = computed(() => {
    const total = this.queue().length;
    return total > 0 ? (this.current() / total) * 100 : 0;
  });
  protected readonly pct = computed(() => {
    const total = this.queue().length;
    return total > 0 ? Math.round((this.correct() / total) * 100) : 0;
  });

  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    // React remounted this component with key={`learn-${set.id}`}; rebuilding on a new word
    // list is the same reset.
    effect(() => {
      const words = this.words();
      this.queue.set(shuffle(words));
      this.current.set(0);
      this.selected.set(null);
      this.correct.set(0);
      this.finished.set(false);
    });

    // Fresh options for every question, drawn from the whole set.
    effect(() => {
      const word = this.word();
      const words = this.words();
      if (word) this.options.set(this.buildOptions(word, words));
    });

    this.destroyRef.onDestroy(() => {
      if (this.timer !== null) clearTimeout(this.timer);
    });
  }

  private buildOptions(word: VocabularyWord, allWords: VocabularyWord[]): string[] {
    const wrong = shuffle(allWords.filter((w) => w.id !== word.id)).slice(0, 3);
    return shuffle([...wrong.map((w) => w.definition), word.definition]);
  }

  protected pick(opt: string): void {
    if (this.selected()) return;
    this.selected.set(opt);
    const word = this.word();
    if (word && opt === word.definition) this.correct.update((c) => c + 1);
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.current() + 1 >= this.queue().length) {
        this.finished.set(true);
        this.recordResult();
        return;
      }
      this.current.update((c) => c + 1);
      this.selected.set(null);
    }, 900);
  }

  /** Best effort: a failed save must never get in the way of the result screen. */
  private recordResult(): void {
    const setId = this.setId();
    const total = this.queue().length;
    if (setId === null || total === 0) return;
    this.vocabulary
      .submitQuizResult(setId, { score_correct: this.correct(), score_total: total })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({ error: () => undefined });
  }

  protected restart(): void {
    this.queue.set(shuffle(this.words()));
    this.current.set(0);
    this.selected.set(null);
    this.correct.set(0);
    this.finished.set(false);
  }

  protected optionClass(opt: string, definition: string): string {
    const selected = this.selected();
    const isCorrect = opt === definition;
    const isSelected = opt === selected;
    return cn(
      'p-4 rounded-xl border-2 text-left text-sm font-medium transition-all',
      !selected && 'border-gray-100 hover:border-brand-400/50 hover:bg-brand-100/40 bg-white',
      isSelected && isCorrect && 'border-green-400 bg-green-50 text-green-800',
      isSelected && !isCorrect && 'border-red-400 bg-red-50 text-red-800',
      !isSelected && selected && isCorrect && 'border-green-400 bg-green-50 text-green-800',
    );
  }
}

// ─── Main Study Page ──────────────────────────────────────────────────────────

@Component({
  selector: 'app-vocabulary-study-page',
  imports: [Icon, FlashcardMode, LearnMode],
  template: `
    @if (isLoading()) {
      <div class="flex min-h-64 items-center justify-center">
        <div class="h-8 w-8 animate-spin rounded-full border-b-2 border-brand-800"></div>
      </div>
    } @else if (set(); as set) {
      <div class="mx-auto max-w-2xl px-4 py-8">
        <button
          (click)="back()"
          class="mb-6 flex items-center gap-2 text-sm text-gray-500 transition-colors hover:text-gray-800"
        >
          <svg [appIcon]="ArrowLeft" class="h-4 w-4"></svg>
          Back
        </button>

        <div class="mb-6">
          <h1 class="text-2xl font-bold text-gray-900">{{ set.title }}</h1>
          <p class="mt-1 text-sm text-gray-400">{{ set.words.length }} words</p>
        </div>

        <div class="mb-2 flex w-fit gap-2 rounded-xl bg-gray-100 p-1">
          @for (m of modes; track m.id) {
            <button (click)="mode.set(m.id)" [class]="modeClass(m.id)">{{ m.label }}</button>
          }
        </div>
        <p class="mb-8 text-xs text-gray-400">
          A Learn round of 70% or more counts towards your homework rating.
        </p>

        @if (mode() === 'flashcards') {
          <app-flashcard-mode [words]="set.words" (test)="mode.set('learn')" />
        } @else {
          <app-learn-mode [words]="set.words" [setId]="set.id" />
        }
      </div>
    } @else {
      <div class="py-20 text-center text-gray-500">Set not found</div>
    }
  `,
  host: { class: 'contents' },
})
export class VocabularyStudyPage {
  readonly setId = input.required<string>();

  private readonly api = inject(VocabularyService);
  private readonly location = inject(Location);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly ArrowLeft = ArrowLeft;

  protected readonly isLoading = signal(true);
  protected readonly set = signal<VocabularySetWithWords | null>(null);
  protected readonly mode = signal<StudyMode>('flashcards');

  protected readonly modes: { id: StudyMode; label: string }[] = [
    { id: 'flashcards', label: 'Flashcards' },
    { id: 'learn', label: 'Learn' },
  ];

  constructor() {
    effect(() => {
      const setId = Number(this.setId());
      this.isLoading.set(true);
      this.api
        .getSet(setId)
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe({
          next: (set) => {
            this.set.set(set);
            this.isLoading.set(false);
          },
          error: () => this.isLoading.set(false),
        });
    });
  }

  protected modeClass(id: StudyMode): string {
    return cn(
      'px-5 py-2 rounded-lg text-sm font-medium transition-all',
      this.mode() === id ? 'bg-white shadow text-brand-800' : 'text-gray-500 hover:text-gray-700',
    );
  }

  /** React's navigate(-1). */
  protected back(): void {
    this.location.back();
  }
}

import { Component, DestroyRef, computed, effect, inject, input, signal } from '@angular/core';
import { Router } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ArrowLeft, ArrowRight, Check, Shuffle, Trophy } from 'lucide';
import { Button, Icon } from '@ui';
import { MathVocabService, type MathVocabUnitWithWords } from '@core/math-vocab';

/** Port of frontend/src/pages/student/MathVocabStudyPage.tsx — the flashcard drill. */

type MathWord = MathVocabUnitWithWords['words'][number];

/** Fisher-Yates: every order equally likely. */
function shuffle<T>(items: readonly T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

@Component({
  selector: 'app-math-vocab-study-page',
  imports: [Button, Icon],
  template: `
    @if (isLoading()) {
      <div class="flex min-h-64 items-center justify-center">
        <div class="h-8 w-8 animate-spin rounded-full border-b-2 border-primary"></div>
      </div>
    } @else if (unit(); as unit) {
      <div class="mx-auto max-w-2xl space-y-6 px-4 py-8">
        <div class="flex items-center gap-3">
          <button appButton variant="ghost" size="sm" (click)="backToUnits()">
            <svg [appIcon]="ArrowLeft" class="mr-1 h-4 w-4"></svg>
            Back
          </button>
          <h1 class="text-xl font-bold">{{ unit.title }}</h1>
        </div>

        <div class="h-2 w-full rounded-full bg-gray-100">
          <div
            class="h-2 rounded-full bg-primary transition-all"
            [style.width]="progress() + '%'"
          ></div>
        </div>
        <div class="flex flex-wrap items-center justify-center gap-3">
          <p class="text-sm text-muted-foreground">
            {{ index() + 1 }} / {{ total() }} · {{ mastered().size }} mastered
          </p>
          <button
            type="button"
            (click)="shuffleDeck()"
            class="inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted"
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
              class="text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
            >
              Original order
            </button>
          }
        </div>

        @if (current(); as current) {
          <button
            (click)="flip()"
            class="mx-auto block h-56 w-full max-w-lg cursor-pointer"
            style="perspective: 1000px"
          >
            <div
              class="relative h-full w-full"
              style="transform-style: preserve-3d; transition: transform 0.5s"
              [style.transform]="flipped() ? 'rotateY(180deg)' : 'rotateY(0deg)'"
            >
              <div
                class="absolute inset-0 flex flex-col items-center justify-center rounded-2xl border-2 border-primary/20 bg-white p-8 shadow-lg"
                style="backface-visibility: hidden"
              >
                <span class="mb-3 text-xs font-medium uppercase tracking-widest text-primary/60">
                  Term
                </span>
                <p class="text-center text-3xl font-bold text-gray-900">{{ current.word }}</p>
                @if (current.part_of_speech) {
                  <span class="mt-2 text-xs italic text-muted-foreground">
                    {{ current.part_of_speech }}
                  </span>
                }
                <span class="mt-4 text-xs text-gray-300">Click to flip</span>
              </div>
              <div
                class="absolute inset-0 flex flex-col items-center justify-center rounded-2xl bg-primary p-8 shadow-lg"
                style="backface-visibility: hidden; transform: rotateY(180deg)"
              >
                <span
                  class="mb-3 text-xs font-medium uppercase tracking-widest text-primary-foreground/70"
                >
                  Definition
                </span>
                <p
                  class="text-center text-xl font-semibold leading-relaxed text-primary-foreground"
                >
                  {{ current.definition }}
                </p>
                @if (current.example_sentence) {
                  <p class="mt-3 text-center text-sm italic text-primary-foreground/70">
                    "{{ current.example_sentence }}"
                  </p>
                }
              </div>
            </div>
          </button>
        }

        <div class="flex items-center justify-center gap-3">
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
            [disabled]="index() === total() - 1"
            class="rounded-full border border-gray-200 p-3 transition-colors hover:bg-gray-50 disabled:opacity-30"
          >
            <svg [appIcon]="ArrowRight" class="h-5 w-5"></svg>
          </button>
        </div>

        @if (allMastered()) {
          <div class="flex flex-col items-center gap-3 py-4">
            <div
              class="flex items-center gap-2 rounded-full bg-green-50 px-4 py-2 font-semibold text-green-600"
            >
              <svg [appIcon]="Trophy" class="h-5 w-5"></svg>
              All words mastered!
            </div>
            <button appButton (click)="takeQuiz()">Take the Quiz</button>
          </div>
        }
      </div>
    } @else {
      <p class="mt-20 text-center text-muted-foreground">Unit not found.</p>
    }
  `,
  host: { class: 'contents' },
})
export class MathVocabStudyPage {
  readonly unitId = input.required<string>();

  private readonly api = inject(MathVocabService);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly ArrowLeft = ArrowLeft;
  protected readonly ArrowRight = ArrowRight;
  protected readonly Check = Check;
  protected readonly Trophy = Trophy;
  protected readonly Shuffle = Shuffle;

  protected readonly isLoading = signal(true);
  protected readonly unit = signal<MathVocabUnitWithWords | null>(null);

  protected readonly index = signal(0);
  protected readonly flipped = signal(false);
  protected readonly mastered = signal<Set<number>>(new Set());

  /** A shuffled copy of the unit's words, or null for its own order. Mastered words stay mastered. */
  private readonly order = signal<{ from: readonly MathWord[]; words: MathWord[] } | null>(null);
  protected readonly deck = computed<readonly MathWord[]>(() => {
    const words = this.unit()?.words ?? [];
    const o = this.order();
    return o && o.from === words ? o.words : words;
  });
  protected readonly isShuffled = computed(() => this.deck() !== (this.unit()?.words ?? null));

  protected readonly total = computed(() => this.deck().length);
  /** React would crash on an empty unit; rendering the frame without a card is the safe read. */
  protected readonly current = computed(() => this.deck()[this.index()] ?? null);
  protected readonly progress = computed(() => {
    const total = this.total();
    return total === 0 ? 0 : Math.round((this.mastered().size / total) * 100);
  });
  protected readonly allMastered = computed(
    () => this.total() > 0 && this.mastered().size === this.total(),
  );

  constructor() {
    effect(() => {
      const unitId = Number(this.unitId());
      this.isLoading.set(true);
      this.api
        .getUnit(unitId)
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe({
          next: (unit) => {
            this.unit.set(unit);
            this.isLoading.set(false);
          },
          error: () => {
            this.unit.set(null);
            this.isLoading.set(false);
          },
        });
    });
  }

  protected flip(): void {
    this.flipped.update((f) => !f);
  }

  /** React reset the flip in an effect keyed on `index`; doing it in the movers is the same. */
  protected prev(): void {
    this.index.update((i) => Math.max(i - 1, 0));
    this.flipped.set(false);
  }

  protected next(): void {
    this.index.update((i) => Math.min(i + 1, this.total() - 1));
    this.flipped.set(false);
  }

  protected shuffleDeck(): void {
    const words = this.unit()?.words ?? [];
    this.order.set({ from: words, words: shuffle(words) });
    this.index.set(0);
    this.flipped.set(false);
  }

  protected unshuffle(): void {
    this.order.set(null);
    this.index.set(0);
    this.flipped.set(false);
  }

  protected markDone(): void {
    const current = this.current();
    if (current) this.mastered.update((m) => new Set([...m, current.id]));
    if (this.index() < this.total() - 1) this.next();
  }

  protected backToUnits(): void {
    void this.router.navigate(['/math-vocab']);
  }

  protected takeQuiz(): void {
    void this.router.navigate(['/math-vocab', 'units', this.unitId(), 'quiz']);
  }
}

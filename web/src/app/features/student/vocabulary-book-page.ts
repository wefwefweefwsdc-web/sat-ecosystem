import { Component, DestroyRef, effect, inject, input, signal } from '@angular/core';
import { Router } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ArrowLeft, BookOpen, ChevronRight, Hash } from 'lucide';
import { Icon } from '@ui';
import { VocabularyService, type VocabularyBookWithSets } from '@core/vocabulary';

/** Port of frontend/src/pages/student/VocabularyBookPage.tsx. */

@Component({
  selector: 'app-vocabulary-book-page',
  imports: [Icon],
  template: `
    @if (isLoading()) {
      <div class="flex min-h-64 items-center justify-center">
        <div class="h-8 w-8 animate-spin rounded-full border-b-2 border-brand-800"></div>
      </div>
    } @else if (book(); as book) {
      <div class="mx-auto max-w-3xl px-4 py-8">
        <button
          (click)="allBooks()"
          class="mb-6 flex items-center gap-2 text-sm text-gray-500 transition-colors hover:text-gray-800"
        >
          <svg [appIcon]="ArrowLeft" class="h-4 w-4"></svg>
          All books
        </button>

        <div class="mb-8 flex items-center gap-4">
          <div
            class="flex h-14 w-14 shrink-0 items-center justify-center rounded-xl"
            [style.backgroundColor]="book.cover_color"
          >
            <svg [appIcon]="BookOpen" class="h-7 w-7 text-white"></svg>
          </div>
          <div>
            <h1 class="text-2xl font-bold text-gray-900">{{ book.title }}</h1>
            @if (book.description) {
              <p class="mt-0.5 text-sm text-gray-500">{{ book.description }}</p>
            }
            <p class="mt-1 text-xs text-gray-400">{{ book.set_count }} sets</p>
          </div>
        </div>

        <div class="space-y-3">
          @for (set of book.sets; track set.id; let idx = $index) {
            <button
              (click)="study(set.id)"
              class="group flex w-full items-center gap-4 rounded-xl border border-gray-100 bg-white p-4 text-left shadow-sm transition-all duration-200 hover:-translate-y-0.5 hover:border-brand-100 hover:shadow-md"
            >
              <div
                class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-brand-100/40"
              >
                <span class="text-sm font-bold text-brand-600">{{ idx + 1 }}</span>
              </div>
              <div class="min-w-0 flex-1">
                <p class="font-medium text-gray-900 transition-colors group-hover:text-brand-600">
                  {{ set.title }}
                </p>
                <p class="mt-0.5 flex items-center gap-1 text-xs text-gray-400">
                  <svg [appIcon]="Hash" class="h-3 w-3"></svg>
                  {{ set.word_count }} words
                </p>
              </div>
              <svg
                [appIcon]="ChevronRight"
                class="h-5 w-5 shrink-0 text-gray-300 transition-colors group-hover:text-brand-400"
              ></svg>
            </button>
          }
        </div>
      </div>
    } @else {
      <div class="py-20 text-center text-gray-500">Book not found</div>
    }
  `,
  host: { class: 'contents' },
})
export class VocabularyBookPage {
  readonly bookId = input.required<string>();

  private readonly api = inject(VocabularyService);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly ArrowLeft = ArrowLeft;
  protected readonly BookOpen = BookOpen;
  protected readonly ChevronRight = ChevronRight;
  protected readonly Hash = Hash;

  protected readonly isLoading = signal(true);
  protected readonly book = signal<VocabularyBookWithSets | null>(null);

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
          error: () => this.isLoading.set(false),
        });
    });
  }

  protected allBooks(): void {
    void this.router.navigate(['/vocabulary']);
  }

  protected study(setId: number): void {
    void this.router.navigate(['/vocabulary', 'study', setId]);
  }
}

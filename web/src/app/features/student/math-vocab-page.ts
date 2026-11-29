import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { BookOpen, CheckCircle, ChevronRight, Lock } from 'lucide';
import { Badge, Button, Icon } from '@ui';
import { MathVocabService, type MathVocabUnit } from '@core/math-vocab';
import { cn } from '@lib/utils';

/** Port of frontend/src/pages/student/MathVocabPage.tsx. */

interface UnitView {
  unit: MathVocabUnit;
  passed: boolean;
  index: number;
  rowClass: string;
  bubbleClass: string;
}

@Component({
  selector: 'app-math-vocab-page',
  imports: [Badge, Button, Icon],
  template: `
    @if (isLoading()) {
      <div class="flex min-h-64 items-center justify-center">
        <div class="h-8 w-8 animate-spin rounded-full border-b-2 border-primary"></div>
      </div>
    } @else if (units().length === 0) {
      <div class="mx-auto max-w-2xl py-20 text-center text-muted-foreground">
        <svg [appIcon]="BookOpen" class="mx-auto mb-4 h-12 w-12 opacity-40"></svg>
        <p class="text-lg font-medium">No units available yet.</p>
        <p class="mt-1 text-sm">Check back soon!</p>
      </div>
    } @else {
      <div class="mx-auto max-w-3xl space-y-6">
        <div>
          <h1 class="text-2xl font-bold">Math Vocabulary</h1>
          <p class="mt-1 text-sm text-muted-foreground">
            Master math terminology. Score ≥70% on each unit to unlock the next.
          </p>
        </div>

        <div class="space-y-3">
          @for (item of rows(); track item.unit.id) {
            <div [class]="item.rowClass">
              <div [class]="item.bubbleClass">
                @if (item.passed) {
                  <svg [appIcon]="CheckCircle" class="h-5 w-5"></svg>
                } @else if (item.unit.is_unlocked) {
                  {{ item.index + 1 }}
                } @else {
                  <svg [appIcon]="Lock" class="h-4 w-4"></svg>
                }
              </div>

              <div class="min-w-0 flex-1">
                <p class="text-sm font-semibold">{{ item.unit.title }}</p>
                <p class="mt-0.5 text-xs text-muted-foreground">{{ item.unit.word_count }} words</p>
              </div>

              <div class="flex shrink-0 items-center gap-3">
                @if (item.unit.best_score !== null) {
                  <span appBadge [variant]="item.passed ? 'default' : 'secondary'" class="text-xs">
                    Best: {{ item.unit.best_score }}%
                  </span>
                }
                @if (item.unit.is_unlocked) {
                  <div class="flex gap-2">
                    <button appButton size="sm" variant="outline" (click)="study(item.unit.id)">
                      Flashcards
                    </button>
                    <button appButton size="sm" (click)="quiz(item.unit.id)">
                      Quiz
                      <svg [appIcon]="ChevronRight" class="ml-1 h-3 w-3"></svg>
                    </button>
                  </div>
                } @else {
                  <svg [appIcon]="Lock" class="h-4 w-4 text-muted-foreground"></svg>
                }
              </div>
            </div>
          }
        </div>
      </div>
    }
  `,
  host: { class: 'contents' },
})
export class MathVocabPage {
  private readonly api = inject(MathVocabService);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly BookOpen = BookOpen;
  protected readonly CheckCircle = CheckCircle;
  protected readonly ChevronRight = ChevronRight;
  protected readonly Lock = Lock;

  protected readonly isLoading = signal(true);
  protected readonly units = signal<MathVocabUnit[]>([]);

  protected readonly rows = computed<UnitView[]>(() =>
    this.units().map((unit, index) => {
      const passed = unit.best_score !== null && unit.best_score >= 70;
      return {
        unit,
        passed,
        index,
        rowClass: cn(
          'rounded-xl border bg-card p-5 flex items-center gap-4 transition-shadow',
          unit.is_unlocked ? 'hover:shadow-sm' : 'opacity-60',
        ),
        bubbleClass: cn(
          'w-10 h-10 rounded-full flex items-center justify-center shrink-0 font-bold text-sm',
          passed
            ? 'bg-green-100 text-green-700'
            : unit.is_unlocked
              ? 'bg-primary/10 text-primary'
              : 'bg-muted text-muted-foreground',
        ),
      };
    }),
  );

  constructor() {
    this.api
      .listUnits()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (units) => {
          this.units.set(units);
          this.isLoading.set(false);
        },
        error: () => this.isLoading.set(false),
      });
  }

  protected study(unitId: number): void {
    void this.router.navigate(['/math-vocab', 'units', unitId, 'study']);
  }

  protected quiz(unitId: number): void {
    void this.router.navigate(['/math-vocab', 'units', unitId, 'quiz']);
  }
}

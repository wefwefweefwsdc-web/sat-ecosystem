import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { BookOpen, ClipboardList, Clock, Lock, Play } from 'lucide';
import { Button, CARD, Icon, ToastService } from '@ui';
import { BluebookGate } from '../exam/bluebook-gate';
import { TrialService, type TrialCatalogItem } from '@core/trial';
import { apiErrorMessage } from '@core/api/api-error';
import { cn } from '@lib/utils';

/**
 * Port of frontend/src/pages/TrialCatalogPage.tsx — `/trial/catalog`.
 *
 * A guest picks a mock, walks the same Bluebook gate a logged-in student walks, and is sent
 * to `/trial/exam?token=…`. The first module comes back from `/trial/start` and is handed to
 * the exam page through sessionStorage rather than the URL, exactly as React did: it is a
 * whole object, and a URL is no place for one.
 */

/** Defensive only — the server already returns the catalog in order. */
function parseTestNumber(title: string): number {
  const m = /\d+/.exec(title);
  return m ? parseInt(m[0], 10) : 9999;
}

@Component({
  selector: 'app-trial-catalog-page',
  imports: [...CARD, Button, Icon, RouterLink, BluebookGate],
  host: { class: 'block min-h-screen bg-background' },
  template: `
    <div class="container mx-auto max-w-6xl space-y-8 px-6 py-12">
      <div>
        <h1 class="flex items-center gap-2 text-2xl font-bold">
          <svg [appIcon]="ClipboardList" class="h-6 w-6 text-primary"></svg>
          Free Mock Exams
        </h1>
        <p class="mt-1 text-muted-foreground">
          @if (freeCount() > 0) {
            Try {{ freeCount() }} full-length SAT mock exams free, no sign-up required. Finish an
            exam to see your accuracy — create a free account to unlock your full score.
          } @else {
            Full-length timed SAT practice tests. Sign up for a free account to get started.
          }
        </p>
      </div>

      @if (isLoading()) {
        <div class="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          @for (i of [1, 2, 3]; track i) {
            <div class="skeleton h-48 rounded-xl"></div>
          }
        </div>
      } @else if (sortedItems().length === 0) {
        <div class="rounded-2xl border-2 border-dashed border-muted-foreground/20 py-16 text-center">
          <svg [appIcon]="ClipboardList" class="mx-auto mb-3 h-10 w-10 text-muted-foreground/40"></svg>
          <p class="font-semibold text-muted-foreground">No mock exams available yet</p>
          <p class="mt-1 text-sm text-muted-foreground/60">Please check back soon</p>
        </div>
      } @else {
        <div class="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          @for (item of sortedItems(); track item.id; let idx = $index) {
            <div class="relative animate-fade-in" [style.animation-delay.ms]="idx * 55">
              <div appCard class="test-card group">
                <div class="test-card-badge full">Mock SAT</div>

                <div appCardHeader class="pb-3">
                  <h3 appCardTitle [class]="titleClass(item)">{{ item.title }}</h3>

                  <p appCardDescription [class]="descriptionClass(item)">
                    <span class="flex items-center gap-1">
                      <svg [appIcon]="Clock" class="h-3.5 w-3.5"></svg>
                      {{ item.time_limit_minutes || 134 }} min
                    </span>
                    <span class="flex items-center gap-1">
                      <svg [appIcon]="BookOpen" class="h-3.5 w-3.5"></svg>
                      {{ item.question_count || 98 }} questions
                    </span>
                  </p>
                </div>

                <div appCardContent>
                  <button
                    appButton
                    type="button"
                    [class]="startButtonClass(item)"
                    [disabled]="!item.is_accessible || startingId() !== null"
                    (click)="openGate(item)"
                  >
                    @if (!item.is_accessible) {
                      Locked
                    } @else if (startingId() === item.id) {
                      Starting…
                    } @else {
                      Start Exam
                      <svg [appIcon]="Play" class="ml-2 h-4 w-4"></svg>
                    }
                  </button>
                </div>
              </div>

              @if (!item.is_accessible) {
                <div
                  class="absolute inset-0 flex cursor-default flex-col items-center justify-center gap-2 rounded-2xl"
                  style="background: rgba(0,0,0,0.08); backdrop-filter: blur(1px)"
                >
                  <div class="rounded-full bg-background/90 p-3 shadow-md">
                    <svg [appIcon]="Lock" class="h-6 w-6 text-muted-foreground"></svg>
                  </div>
                  <a
                    routerLink="/register"
                    class="flex items-center gap-1.5 rounded-full bg-primary px-4 py-1.5 text-xs font-semibold text-white shadow transition-opacity hover:opacity-90"
                  >
                    Sign up to unlock
                  </a>
                </div>
              }
            </div>
          }
        </div>
      }

      <p class="text-center text-sm text-muted-foreground">
        Already have an account?
        <a routerLink="/login" class="font-medium text-primary hover:underline">Log in</a>
      </p>
    </div>

    <app-bluebook-gate
      [test]="gateTest()"
      [open]="gateItem() !== null"
      [isStarting]="gateItem() !== null && startingId() === gateItem()!.id"
      badgeLabel="Mock Exam"
      (close)="gateItem.set(null)"
      (confirmStart)="start()"
    />
  `,
})
export class TrialCatalogPage {
  private readonly trial = inject(TrialService);
  private readonly router = inject(Router);
  private readonly toasts = inject(ToastService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly ClipboardList = ClipboardList;
  protected readonly Clock = Clock;
  protected readonly BookOpen = BookOpen;
  protected readonly Play = Play;
  protected readonly Lock = Lock;

  private readonly items = signal<TrialCatalogItem[]>([]);
  protected readonly freeCount = signal(0);
  protected readonly isLoading = signal(true);
  protected readonly startingId = signal<number | null>(null);
  protected readonly gateItem = signal<TrialCatalogItem | null>(null);

  protected readonly sortedItems = computed(() =>
    [...this.items()].sort((a, b) => parseTestNumber(a.title) - parseTestNumber(b.title)),
  );

  /** The gate only ever reads these four fields — see `GateTest`. */
  protected readonly gateTest = computed(() => {
    const item = this.gateItem();
    if (!item) return null;
    return {
      id: item.id,
      title: item.title,
      time_limit_minutes: item.time_limit_minutes,
      total_questions: item.question_count,
    };
  });

  constructor() {
    this.trial
      .getCatalog()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (catalog) => {
          this.items.set(catalog.items);
          this.freeCount.set(catalog.free_count);
          this.isLoading.set(false);
        },
        error: () => this.isLoading.set(false),
      });
  }

  protected openGate(item: TrialCatalogItem): void {
    if (!item.is_accessible) return;
    this.gateItem.set(item);
  }

  protected start(): void {
    const item = this.gateItem();
    if (!item || this.startingId() !== null) return;
    this.startingId.set(item.id);
    this.trial
      .start('Mehmon', '', item.id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (res) => {
          try {
            sessionStorage.setItem(`trial_module_${res.token}`, JSON.stringify(res.first_module));
          } catch {
            /* a private window without session storage still gets the exam — see the exam page */
          }
          void this.router.navigate(['/trial/exam'], { queryParams: { token: res.token } });
        },
        error: (err: unknown) => {
          this.toasts.toast({
            variant: 'destructive',
            title: 'Failed to start',
            description: apiErrorMessage(err, 'Something went wrong. Please try again.'),
          });
          this.startingId.set(null);
        },
      });
  }

  protected titleClass(item: TrialCatalogItem): string {
    return cn('text-lg leading-tight pr-16', !item.is_accessible && 'blur-sm select-none');
  }

  protected descriptionClass(item: TrialCatalogItem): string {
    return cn(
      'flex items-center gap-4 mt-2',
      !item.is_accessible && 'blur-sm select-none',
    );
  }

  protected startButtonClass(item: TrialCatalogItem): string {
    return cn(
      'w-full transition-shadow',
      item.is_accessible ? 'btn-premium group-hover:shadow-lg' : 'blur-sm',
    );
  }
}

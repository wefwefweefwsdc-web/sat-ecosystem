import { Component, DestroyRef, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { Router } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { BookOpen, CheckCircle2, ClipboardList, Clock, Lock, Play, RotateCcw, Zap } from 'lucide';
import { Button, CARD, Icon, ToastService } from '@ui';
import { apiErrorMessage } from '@core/api/api-error';
import { ExamService, type Test, type TestAttempt } from '@core/exam';
import { ChunkRecovery } from '@core/router/chunk-recovery';
import { TestService, type MockFolder } from '@core/tests';
import { TestConfigDialog, type TestConfig } from '../exam/test-config-dialog';
import { UpgradeModal } from './upgrade-modal';

/** Port of frontend/src/pages/student/MockExamsPage.tsx. */

/** "Mock 3" sorts before "Mock 10"; anything unnumbered sinks to the bottom. */
function parseTestNumber(title: string): number {
  const m = title.match(/\d+/);
  return m ? parseInt(m[0], 10) : 9999;
}

interface MockCard {
  test: Test;
  locked: boolean;
  /** The best completed score for this test, or undefined if it was never finished. */
  done: { score: number | null } | undefined;
  minutes: number;
  questions: number;
}

@Component({
  selector: 'app-mock-exams-page',
  imports: [Button, CARD, Icon, TestConfigDialog, UpgradeModal],
  template: `
    <div class="space-y-8">
      <div>
        <h1 class="flex items-center gap-2 text-2xl font-bold">
          <svg [appIcon]="ClipboardList" class="h-6 w-6 text-primary"></svg>
          {{ currentFolder()?.title ?? 'Mock Exams' }}
        </h1>
        <p class="mt-1 text-muted-foreground">Full-length timed SAT practice tests</p>
        @if (folders().length > 1) {
          <div class="mt-4 flex flex-wrap gap-2" role="tablist" aria-label="Mock folders">
            <button
              type="button"
              role="tab"
              [attr.aria-selected]="folderId() === null"
              [class]="chipClass(folderId() === null)"
              (click)="pickFolder(null)"
            >
              All
            </button>
            @for (f of folders(); track f.id) {
              <button
                type="button"
                role="tab"
                [attr.aria-selected]="folderId() === f.id"
                [class]="chipClass(folderId() === f.id)"
                (click)="pickFolder(f.id)"
              >
                {{ f.title }}
                <span class="opacity-60">{{ f.test_count }}</span>
              </button>
            }
          </div>
        }
      </div>

      @if (isLoading()) {
        <div class="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          @for (i of skeletons; track i) {
            <div class="skeleton h-48 rounded-xl"></div>
          }
        </div>
      } @else if (cards().length === 0) {
        <div
          class="rounded-2xl border-2 border-dashed border-muted-foreground/20 py-16 text-center"
        >
          <svg
            [appIcon]="ClipboardList"
            class="mx-auto mb-3 h-10 w-10 text-muted-foreground/40"
          ></svg>
          <p class="font-semibold text-muted-foreground">No mock exams available yet</p>
          <p class="mt-1 text-sm text-muted-foreground/60">
            Your teacher will assign mock exams before your test date
          </p>
        </div>
      } @else {
        @for (section of sections(); track section.id) {
        <section class="space-y-3">
        @if (section.title) {
          <h2 class="text-lg font-semibold">{{ section.title }}</h2>
        }
        <div class="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          @for (card of section.cards; track card.test.id; let idx = $index) {
            <div class="relative animate-fade-in" [style.animationDelay]="idx * 55 + 'ms'">
              <div
                appCard
                [class]="'test-card group' + (card.done ? ' ring-1 ring-emerald-400/50' : '')"
              >
                <div class="test-card-badge full">Mock SAT</div>

                <div appCardHeader class="pb-3">
                  <div
                    appCardTitle
                    [class]="
                      'text-lg leading-tight pr-16' + (card.locked ? ' blur-sm select-none' : '')
                    "
                  >
                    {{ card.test.title }}
                  </div>

                  @if (card.done) {
                    <div class="mt-1.5 flex animate-fade-in items-center gap-1.5">
                      <svg [appIcon]="CheckCircle2" class="h-4 w-4 shrink-0 text-emerald-500"></svg>
                      <span class="text-sm font-semibold text-emerald-600 dark:text-emerald-400">
                        Best: {{ card.done.score ?? '—' }}
                      </span>
                    </div>
                  }

                  <div
                    appCardDescription
                    [class]="
                      'flex items-center gap-4 ' +
                      (card.done ? 'mt-1' : 'mt-2') +
                      (card.locked ? ' blur-sm select-none' : '')
                    "
                  >
                    <span class="flex items-center gap-1">
                      <svg [appIcon]="Clock" class="h-3.5 w-3.5"></svg>
                      {{ card.minutes }} min
                    </span>
                    <span class="flex items-center gap-1">
                      <svg [appIcon]="BookOpen" class="h-3.5 w-3.5"></svg>
                      {{ card.questions }} questions
                    </span>
                  </div>
                </div>

                <div appCardContent>
                  <button
                    appButton
                    [class]="
                      'w-full transition-shadow' +
                      (card.locked ? ' blur-sm' : ' btn-premium group-hover:shadow-lg')
                    "
                    [disabled]="card.locked || isLoadingDetails() || startPending()"
                    (click)="card.locked ? null : openTest(card.test)"
                  >
                    {{
                      isLoadingDetails()
                        ? 'Loading…'
                        : card.locked
                          ? 'Locked'
                          : card.done
                            ? 'Retake'
                            : 'Start Exam'
                    }}
                    @if (!card.locked && !isLoadingDetails()) {
                      @if (card.done) {
                        <svg [appIcon]="RotateCcw" class="ml-2 h-4 w-4"></svg>
                      } @else {
                        <svg [appIcon]="Play" class="ml-2 h-4 w-4"></svg>
                      }
                    }
                  </button>
                </div>
              </div>

              @if (card.locked) {
                <div
                  class="absolute inset-0 flex cursor-default flex-col items-center justify-center gap-2 rounded-2xl"
                  style="background: rgba(0,0,0,0.08); backdrop-filter: blur(1px)"
                >
                  <div class="rounded-full bg-background/90 p-3 shadow-md">
                    <svg [appIcon]="Lock" class="h-6 w-6 text-muted-foreground"></svg>
                  </div>
                  <button
                    type="button"
                    class="flex items-center gap-1.5 rounded-full bg-primary px-4 py-1.5 text-xs font-semibold text-white shadow transition-opacity hover:opacity-90"
                    (click)="upgradeOpen.set(true)"
                  >
                    <svg [appIcon]="Zap" class="h-3 w-3"></svg>
                    Rejani yangilash
                  </button>
                </div>
              }
            </div>
          }
        </div>
        </section>
        }
      }

      @if (selectedTest()) {
        <app-test-config-dialog
          [test]="selectedTest()"
          [(open)]="isConfigOpen"
          [isLoading]="startPending()"
          (start)="startExam($event)"
        />
      }

      <app-upgrade-modal [(open)]="upgradeOpen" />
    </div>
  `,
  host: { class: 'contents' },
})
export class MockExamsPage {
  /** `?folder=` — a mock course id, bound by `withComponentInputBinding()`. */
  readonly folder = input<string | undefined>(undefined);

  private readonly tests = inject(TestService);
  private readonly exams = inject(ExamService);
  private readonly toasts = inject(ToastService);
  private readonly router = inject(Router);
  private readonly recovery = inject(ChunkRecovery);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly ClipboardList = ClipboardList;
  protected readonly CheckCircle2 = CheckCircle2;
  protected readonly Clock = Clock;
  protected readonly BookOpen = BookOpen;
  protected readonly Play = Play;
  protected readonly RotateCcw = RotateCcw;
  protected readonly Lock = Lock;
  protected readonly Zap = Zap;
  protected readonly skeletons = [1, 2, 3];

  protected readonly isLoading = signal(true);
  protected readonly isLoadingDetails = signal(false);
  protected readonly startPending = signal(false);
  protected readonly selectedTest = signal<Test | null>(null);
  protected readonly isConfigOpen = signal(false);
  protected readonly upgradeOpen = signal(false);

  private readonly mockTests = signal<Test[]>([]);
  private readonly attempts = signal<TestAttempt[]>([]);
  /** Every mock folder (a mock course), the main one first. */
  protected readonly folders = signal<MockFolder[]>([]);

  protected readonly folderId = computed(() => {
    const n = Number(this.folder());
    return Number.isInteger(n) && n > 0 ? n : null;
  });
  protected readonly currentFolder = computed(() =>
    this.folders().find((f) => f.id === this.folderId()),
  );

  /** Best completed score per test_id. */
  private readonly completionMap = computed(() => {
    const map: Record<number, { score: number | null }> = {};
    for (const a of this.attempts()) {
      if (a.status !== 'completed') continue;
      const cur = map[a.test_id];
      if (!cur || (a.total_score ?? 0) > (cur.score ?? 0)) {
        map[a.test_id] = { score: a.total_score ?? null };
      }
    }
    return map;
  });

  /** Sorted numerically by the number in the title (Mock 1 < Mock 2 < … < unnumbered). */
  protected readonly cards = computed<MockCard[]>(() => {
    const completion = this.completionMap();
    return [...this.mockTests()]
      .sort((a, b) => parseTestNumber(a.title) - parseTestNumber(b.title))
      .map((test) => {
        const locked = !test.is_accessible;
        return {
          test,
          locked,
          done: locked ? undefined : completion[test.id],
          minutes: test.time_limit_minutes || 134,
          questions: test.total_questions || 98,
        };
      });
  });

  /**
   * The cards, one section per folder. "All" with several folders gets a heading per folder;
   * a single folder (picked, or the only one there is) is one untitled grid.
   */
  protected readonly sections = computed(() => {
    const cards = this.cards();
    const folders = this.folders();
    if (this.folderId() !== null || folders.length <= 1) {
      return [{ id: 0, title: '', cards }];
    }
    return folders
      .map((f) => ({
        id: f.id,
        title: f.title,
        cards: cards.filter((c) => c.test.mock_course_id === f.id),
      }))
      .filter((s) => s.cards.length > 0);
  });

  constructor() {
    // Re-reads when ?folder= changes: the chips navigate within this same component.
    effect(() => {
      const folderId = this.folderId();
      untracked(() => this.load(folderId));
    });

    this.exams
      .getAttempts(200)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (res) => this.attempts.set(res.items ?? []),
        error: () => this.attempts.set([]),
      });
  }

  protected chipClass(active: boolean): string {
    return (
      'flex items-center gap-1.5 rounded-full border px-3 py-1 text-sm font-medium transition-colors ' +
      (active
        ? 'border-primary bg-primary text-primary-foreground'
        : 'bg-card text-muted-foreground hover:border-primary/40 hover:text-foreground')
    );
  }

  protected pickFolder(id: number | null): void {
    void this.router.navigate([], { queryParams: { folder: id }, replaceUrl: true });
  }

  private load(folderId: number | null): void {
    this.isLoading.set(true);
    this.tests
      .getMockCourse(folderId ?? undefined)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (res) => {
          this.mockTests.set(res.items);
          this.folders.set(res.folders ?? []);
          this.isLoading.set(false);
        },
        error: () => {
          // A folder that was deleted or is no longer a mock course: show them all instead.
          if (folderId !== null) this.pickFolder(null);
          else this.isLoading.set(false);
        },
      });
  }

  /** The list only carries a summary; the config dialog needs the modules. */
  protected openTest(test: Test): void {
    this.isLoadingDetails.set(true);
    this.tests
      .getTest(test.id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (full) => {
          this.isLoadingDetails.set(false);
          this.selectedTest.set(full);
          this.isConfigOpen.set(true);
        },
        error: () => {
          this.isLoadingDetails.set(false);
          this.toasts.toast({
            variant: 'destructive',
            title: 'Error',
            description: 'Could not load test details.',
          });
        },
      });
  }

  protected startExam(config: TestConfig): void {
    const test = this.selectedTest();
    if (!test) return;
    this.startPending.set(true);
    this.exams
      .startAttempt(test.id, {
        time_multiplier: config.timeMultiplier,
        scope: config.scope,
        selected_module_id: config.selectedModuleId ?? null,
      })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (attempt) => {
          void this.enterExam(attempt.id);
        },
        error: (err) => {
          this.startPending.set(false);
          this.toasts.toast({
            variant: 'destructive',
            title: 'Failed to start',
            description: apiErrorMessage(err, 'Something went wrong'),
          });
        },
      });
  }

  /**
   * Same shape as the dashboard's: the attempt exists by now, so a navigation that does not
   * land must say so rather than leave the pupil on this page wondering. See the longer note
   * on `enterExam` in dashboard-page.ts.
   */
  private async enterExam(attemptId: number): Promise<void> {
    const url = this.router.serializeUrl(this.router.createUrlTree(['/exam', attemptId]));
    let landed = false;
    try {
      landed = (await this.router.navigateByUrl(url)) && this.router.url === url;
    } catch {
      landed = false;
    }
    this.startPending.set(false);
    this.isConfigOpen.set(false);
    if (landed || this.recovery.recovering()) return;
    this.toasts.toast({
      variant: 'destructive',
      title: 'The exam did not open',
      description: 'Reload the page and resume it from "Continue where you left off".',
    });
    // The attempt is live whether or not this tab could open it, so refresh the list that
    // offers to resume it. Same call the constructor makes; there is no shared loader here.
    this.exams
      .getAttempts(200)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({ next: (res) => this.attempts.set(res.items ?? []) });
  }
}

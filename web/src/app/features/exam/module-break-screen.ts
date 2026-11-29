import { Component, DestroyRef, OnInit, computed, inject, input, linkedSignal, output } from '@angular/core';
import { BookOpen, Calculator, Clock, Coffee, Play } from 'lucide';
import { Button, Icon } from '@ui';
import { cn } from '../../lib/utils';

/**
 * Port of frontend/src/components/features/exam/ModuleBreakScreen.tsx — the 10-minute rest
 * between Reading & Writing and Math.
 *
 * The countdown is this screen's own, not the exam store's: the module clock is stopped
 * while the break runs, exactly as in React. When it reaches zero the Math section starts by
 * itself, as it does in Bluebook; "Resume Early" is the only reason to touch the button.
 */
@Component({
  selector: 'app-module-break-screen',
  imports: [Button, Icon],
  template: `
    <div class="exam-container bg-gradient-to-b from-slate-50 to-slate-100">
      <!-- Header -->
      <header class="exam-header">
        <div class="flex items-center gap-4">
          <div class="w-10 h-10 rounded-xl bg-white/10 flex items-center justify-center">
            <svg [appIcon]="Coffee" class="w-5 h-5"></svg>
          </div>
          <div>
            <div class="text-sm font-semibold">Break Time</div>
            <div class="text-xs text-white/60">Between Section 1 and Section 2</div>
          </div>
        </div>

        <div class="flex items-center gap-2 bg-white/10 rounded-full px-5 py-2">
          <svg [appIcon]="Clock" class="w-4 h-4 text-white/60"></svg>
          <span class="exam-timer text-2xl">{{ formattedTime() }}</span>
        </div>

        <div class="w-32"></div>
      </header>

      <!-- Main -->
      <main class="flex-1 flex items-center justify-center p-8">
        <div class="max-w-2xl w-full text-center">
          <div class="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-green-100 text-green-700 mb-6">
            <svg [appIcon]="BookOpen" class="w-4 h-4"></svg>
            <span class="text-sm font-medium">Section 1: Reading and Writing Complete</span>
          </div>

          <div class="bg-white rounded-2xl shadow-lg p-8 mb-8">
            <div class="w-20 h-20 rounded-full bg-blue-50 flex items-center justify-center mx-auto mb-6">
              <svg [appIcon]="Coffee" class="w-10 h-10 text-blue-600"></svg>
            </div>

            <h1 class="text-3xl font-bold text-slate-900 mb-4">
              {{ ended() ? 'Break Ended' : 'Take a Break' }}
            </h1>

            <p class="text-lg text-muted-foreground mb-8 max-w-md mx-auto">
              {{
                ended()
                  ? 'Your break is over. The Math section is starting.'
                  : "You have 10 minutes to rest before starting the Math section. You can resume early if you're ready."
              }}
            </p>

            <!-- Progress -->
            <div class="relative h-2 bg-slate-100 rounded-full mb-4 overflow-hidden">
              <div
                class="absolute inset-y-0 left-0 bg-blue-600 rounded-full transition-all duration-1000"
                [style.width.%]="progressPercent()"
              ></div>
            </div>

            <p class="text-sm text-muted-foreground mb-8">
              {{ ended() ? 'Break complete' : formattedTime() + ' remaining' }}
            </p>

            <!-- Next section -->
            <div class="bg-slate-50 rounded-xl p-6 mb-8">
              <div class="flex items-center justify-center gap-3 mb-4">
                <div class="w-10 h-10 rounded-lg bg-blue-100 flex items-center justify-center">
                  <svg [appIcon]="Calculator" class="w-5 h-5 text-blue-600"></svg>
                </div>
                <div class="text-left">
                  <div class="font-semibold text-slate-900">Up Next: Section 2</div>
                  <div class="text-sm text-muted-foreground">Math</div>
                </div>
              </div>

              <div class="grid grid-cols-2 gap-4 text-sm">
                <div class="bg-white rounded-lg p-3">
                  <div class="text-muted-foreground">Duration</div>
                  <div class="font-semibold">70 minutes</div>
                </div>
                <div class="bg-white rounded-lg p-3">
                  <div class="text-muted-foreground">Questions</div>
                  <div class="font-semibold">44 questions</div>
                </div>
              </div>
            </div>

            <button appButton size="lg" [class]="continueClasses()" (click)="leave()">
              <svg [appIcon]="Play" class="w-5 h-5 mr-2"></svg>
              {{ ended() ? 'Start Math Section' : 'Resume Early' }}
            </button>
          </div>
        </div>
      </main>
    </div>
  `,
  host: { class: 'contents' },
})
export class ModuleBreakScreen implements OnInit {
  readonly breakDuration = input(600);
  readonly continueExam = output<void>();

  protected readonly Coffee = Coffee;
  protected readonly Clock = Clock;
  protected readonly BookOpen = BookOpen;
  protected readonly Calculator = Calculator;
  protected readonly Play = Play;

  /** Seconds left. A linkedSignal so it picks up the bound duration, which a plain
   * `signal(this.breakDuration())` in the constructor could not: signal inputs only carry
   * their bound value from the first change detection on. */
  protected readonly timeRemaining = linkedSignal(() => this.breakDuration());
  protected readonly ended = computed(() => this.timeRemaining() <= 0);

  protected readonly formattedTime = computed(() => {
    const seconds = this.timeRemaining();
    return `${Math.floor(seconds / 60)}:${(seconds % 60).toString().padStart(2, '0')}`;
  });
  protected readonly progressPercent = computed(() => {
    const total = this.breakDuration();
    return total > 0 ? ((total - this.timeRemaining()) / total) * 100 : 100;
  });
  protected readonly continueClasses = computed(() =>
    cn(
      'rounded-full px-8 text-lg',
      this.ended() && 'bg-[hsl(var(--exam-highlight))] hover:bg-[hsl(var(--exam-highlight))]/90 animate-pulse',
    ),
  );

  private readonly destroyRef = inject(DestroyRef);
  /** Set once, so a click racing the last tick cannot start the next module twice. */
  private left = false;

  /**
   * Counted against a deadline rather than by taking one off every second: a browser slows
   * the timers of a tab that is not on screen (Chrome to once a minute), and a counter would
   * stretch the break by however long the pupil looked away. Coming back to the tab ticks at
   * once, so a break that ran out while they were gone moves on the moment they return.
   *
   * In ngOnInit, not the constructor: the bound `breakDuration` is only there from here on.
   */
  ngOnInit(): void {
    const deadline = Date.now() + this.breakDuration() * 1000;
    const tick = () => {
      const remaining = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      this.timeRemaining.set(remaining);
      if (remaining === 0) this.leave();
    };
    const timer = setInterval(tick, 1000);
    document.addEventListener('visibilitychange', tick);
    this.destroyRef.onDestroy(() => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    });
  }

  protected leave(): void {
    if (this.left) return;
    this.left = true;
    this.continueExam.emit();
  }
}

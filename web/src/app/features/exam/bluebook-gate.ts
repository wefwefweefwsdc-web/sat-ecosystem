import {
  Component,
  DestroyRef,
  Injector,
  TemplateRef,
  ViewContainerRef,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { OverlayRef, createGlobalPositionStrategy, createOverlayRef } from '@angular/cdk/overlay';
import { TemplatePortal } from '@angular/cdk/portal';
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  CheckCircle2,
  Clock,
  LoaderCircle,
  Maximize,
  PlayCircle,
  RotateCcw,
  ShieldCheck,
  TriangleAlert,
  X,
} from 'lucide';
import { Button, Checkbox, Icon } from '@ui';

type GateStep = 'rules' | 'fullscreen' | 'start';

/**
 * Deliberately narrower than the full `Test` type — this is every field the gate actually
 * reads, so callers that only have a lightweight item (e.g. the guest trial catalog) don't
 * need to fabricate an entire Test object.
 */
export interface GateTest {
  id: number;
  title: string;
  time_limit_minutes?: number | null;
  total_questions?: number | null;
}

const RULES = [
  'Put away your phone, smartwatch, and any other electronic devices — they are not allowed once testing begins.',
  'Do not talk to or communicate with anyone other than your proctor while the test is in progress.',
  'Only the on-screen calculator (and an approved calculator, if permitted) may be used on Math sections.',
  "Don't leave your seat without permission. Breaks are only allowed between modules.",
  'Each module is timed and will auto-submit the moment time runs out — pace yourself using the on-screen clock.',
  'Attempting to cheat, share questions, or access unauthorized material will result in your score being cancelled.',
];

const STEPS: GateStep[] = ['rules', 'fullscreen', 'start'];

/**
 * Port of frontend/src/components/features/exam/BluebookGate.tsx — the three-step
 * rules → full-screen → start sequence that stands between a student and a mock exam.
 *
 * React's `createPortal(…, document.body)` becomes a CDK overlay, for the same reason: the
 * gate covers the whole viewport and must not be trapped by a transformed ancestor on the
 * page that opened it. It deliberately does **not** reuse `ui/modal-base`, whose overlays
 * close on Escape — here Escape is the browser's own "leave full-screen" key, and closing
 * the gate with it would drop the student out of the flow they are halfway through.
 *
 * `open` stays an input with a `close` output, as in React, because the dashboard's close
 * handler also clears the test it had selected.
 */
@Component({
  selector: 'app-bluebook-gate',
  imports: [Icon, Button, Checkbox],
  template: `
    <ng-template #tpl>
      @if (test(); as test) {
        <div class="fixed inset-0 z-[100] flex flex-col bg-[#0b1b3a] text-white animate-fade-in">
          <!-- Top bar — mirrors Bluebook's fixed navy header -->
          <div
            class="flex items-center justify-between px-5 sm:px-8 py-4 border-b border-white/10 shrink-0"
          >
            <div class="flex items-center gap-2.5">
              <div class="w-8 h-8 rounded-lg bg-white/10 flex items-center justify-center">
                <svg [appIcon]="ShieldCheck" class="w-4.5 h-4.5"></svg>
              </div>
              <div>
                <p
                  class="text-[11px] uppercase tracking-[0.16em] text-blue-200/70 font-bold leading-none"
                >
                  {{ badgeLabel() }}
                </p>
                <p class="text-sm font-semibold mt-1">{{ test.title }}</p>
              </div>
            </div>
            <button
              type="button"
              (click)="handleClose()"
              [disabled]="isStarting()"
              class="w-9 h-9 rounded-full flex items-center justify-center text-white/60 hover:text-white hover:bg-white/10 transition-colors disabled:opacity-40"
              aria-label="Cancel"
            >
              <svg [appIcon]="X" class="w-5 h-5"></svg>
            </button>
          </div>

          <!-- Step indicator -->
          <div class="flex items-center justify-center gap-2 pt-6 shrink-0">
            @for (s of steps; track s; let i = $index) {
              <div class="flex items-center gap-2">
                <!-- The inactive w-1.5/h-1.5 never wins over the base w-2/h-2 in the
                     generated stylesheet; kept because React has it and it is harmless. -->
                <div
                  class="w-2 h-2 rounded-full transition-colors"
                  [class]="s === step() ? 'bg-white' : 'w-1.5 h-1.5 bg-white/25'"
                ></div>
                @if (i < 2) {
                  <div class="w-8 h-px bg-white/15"></div>
                }
              </div>
            }
          </div>

          <!-- Body -->
          <div
            class="flex-1 overflow-y-auto flex items-start sm:items-center justify-center px-5 py-8"
          >
            <div class="w-full max-w-xl">
              @if (step() === 'rules') {
                <div class="animate-fade-in">
                  <h1 class="text-2xl sm:text-3xl font-bold tracking-tight">
                    Testing Rules &amp; Policies
                  </h1>
                  <p class="text-blue-100/70 mt-2 text-sm">
                    Review these rules carefully before you begin. They apply for the entire exam.
                  </p>

                  <ul class="mt-6 space-y-3">
                    @for (rule of rules; track rule) {
                      <li class="flex items-start gap-3 bg-white/[0.06] rounded-xl px-4 py-3">
                        <svg
                          [appIcon]="CheckCircle2"
                          class="w-4 h-4 text-blue-300 mt-0.5 shrink-0"
                        ></svg>
                        <span class="text-sm text-blue-50/90 leading-relaxed">{{ rule }}</span>
                      </li>
                    }
                  </ul>

                  <label class="flex items-center gap-3 mt-6 cursor-pointer select-none">
                    <app-checkbox
                      [(checked)]="agreed"
                      class="border-white/40 data-[state=checked]:bg-blue-500 data-[state=checked]:border-blue-500"
                    />
                    <span class="text-sm text-blue-50/90">
                      I have read and agree to follow these testing rules and policies.
                    </span>
                  </label>
                </div>
              }

              @if (step() === 'fullscreen') {
                <div class="animate-fade-in text-center">
                  <div
                    class="w-16 h-16 rounded-2xl bg-white/10 flex items-center justify-center mx-auto mb-5"
                  >
                    <svg [appIcon]="Maximize" class="w-7 h-7"></svg>
                  </div>
                  <h1 class="text-2xl sm:text-3xl font-bold tracking-tight">
                    Turn On Full-Screen Mode
                  </h1>
                  <p class="text-blue-100/70 mt-2 text-sm max-w-md mx-auto leading-relaxed">
                    Like Bluebook, this exam is best taken in full-screen so nothing else is visible
                    on your screen while you test. Press
                    <kbd
                      class="inline-flex items-center px-1.5 py-0.5 rounded bg-white/15 font-mono font-semibold text-xs mx-0.5"
                      >F11</kbd
                    >
                    on your keyboard to switch.
                  </p>

                  @if (isFullscreen()) {
                    <p
                      class="text-xs text-blue-200/60 mt-6 flex items-center justify-center gap-1.5"
                    >
                      <svg [appIcon]="CheckCircle2" class="w-3.5 h-3.5"></svg>
                      Full-screen is on.
                    </p>
                  } @else {
                    <p class="text-xs text-blue-200/50 mt-6">
                      Not working? You can still continue — just try to avoid switching tabs or
                      windows during the test.
                    </p>
                  }
                </div>
              }

              @if (step() === 'start') {
                <div class="animate-fade-in text-center">
                  <div
                    class="w-16 h-16 rounded-2xl bg-white/10 flex items-center justify-center mx-auto mb-5"
                  >
                    <svg [appIcon]="PlayCircle" class="w-7 h-7"></svg>
                  </div>
                  <h1 class="text-2xl sm:text-3xl font-bold tracking-tight">Ready to Begin</h1>
                  <p class="text-blue-100/70 mt-2 text-sm">
                    You're about to start
                    <span class="font-semibold text-white">{{ test.title }}</span
                    >.
                  </p>

                  <div
                    class="flex items-center justify-center gap-6 mt-6 bg-white/[0.06] rounded-2xl px-6 py-4 mx-auto w-fit"
                  >
                    <div class="flex items-center gap-2 text-sm">
                      <svg [appIcon]="Clock" class="w-4 h-4 text-blue-300"></svg>
                      {{ test.time_limit_minutes || 134 }} min
                    </div>
                    <div class="w-px h-5 bg-white/15"></div>
                    <div class="flex items-center gap-2 text-sm">
                      <svg [appIcon]="BookOpen" class="w-4 h-4 text-blue-300"></svg>
                      {{ questionCount() ?? 98 }} questions
                    </div>
                  </div>

                  @if (startError(); as message) {
                    <div
                      role="alert"
                      class="mt-6 mx-auto max-w-sm rounded-2xl border border-red-400/30 bg-red-500/10 px-5 py-4 text-left"
                    >
                      <div class="flex gap-3">
                        <svg
                          [appIcon]="TriangleAlert"
                          class="w-4 h-4 text-red-300 shrink-0 mt-0.5"
                        ></svg>
                        <div>
                          <p class="text-sm font-semibold text-red-100">The exam did not open</p>
                          <p class="text-sm text-red-100/80 mt-1">{{ message }}</p>
                        </div>
                      </div>
                    </div>
                  } @else {
                    <p class="text-xs text-blue-200/50 mt-6 max-w-sm mx-auto">
                      Once you click Start, the timer begins immediately and cannot be paused. Make
                      sure you're ready before continuing.
                    </p>
                  }
                </div>
              }
            </div>
          </div>

          <!-- Footer navigation — mirrors Bluebook's Back / Next -->
          <div
            class="flex items-center justify-between px-5 sm:px-8 py-5 border-t border-white/10 shrink-0"
          >
            <button
              appButton
              variant="ghost"
              type="button"
              (click)="step.set(step() === 'start' ? 'fullscreen' : 'rules')"
              [disabled]="step() === 'rules' || isStarting()"
              class="text-white/70 hover:text-white hover:bg-white/10 gap-2 disabled:opacity-0"
            >
              <svg [appIcon]="ArrowLeft" class="w-4 h-4"></svg>
              Back
            </button>

            @if (step() !== 'start') {
              <button
                appButton
                type="button"
                (click)="step.set(step() === 'rules' ? 'fullscreen' : 'start')"
                [disabled]="step() === 'rules' && !agreed()"
                class="bg-white text-[#0b1b3a] hover:bg-blue-50 gap-2"
              >
                Next
                <svg [appIcon]="ArrowRight" class="w-4 h-4"></svg>
              </button>
            } @else {
              <div class="flex items-center gap-2">
                @if (startError() && canReload()) {
                  <!-- The second way in, for the case the first way cannot reach: a full page
                       load at /exam/:id, which fetches a fresh index.html and therefore the
                       chunks this deploy actually has. Only offered when there is an attempt to
                       open: a start the server refused has nowhere to go, and a button that
                       does nothing is the failure this whole change exists to stop. -->
                  <button
                    appButton
                    variant="ghost"
                    type="button"
                    (click)="reloadRequested.emit()"
                    [disabled]="isStarting()"
                    class="text-white/70 hover:text-white hover:bg-white/10 gap-2"
                  >
                    <svg [appIcon]="RotateCcw" class="w-4 h-4"></svg>
                    Open the exam
                  </button>
                }
                <button
                  appButton
                  type="button"
                  (click)="confirmStart.emit()"
                  [disabled]="isStarting()"
                  class="bg-emerald-500 text-white hover:bg-emerald-600 gap-2"
                >
                  @if (isStarting()) {
                    <svg [appIcon]="LoaderCircle" class="w-4 h-4 animate-spin"></svg>
                    Starting…
                  } @else {
                    {{ startError() ? 'Try again' : 'Start Exam' }}
                    <svg [appIcon]="ArrowRight" class="w-4 h-4"></svg>
                  }
                </button>
              </div>
            }
          </div>
        </div>
      }
    </ng-template>
  `,
  host: { class: 'contents' },
})
export class BluebookGate {
  readonly test = input<GateTest | null>(null);
  readonly open = input(false);
  readonly isStarting = input(false);
  /**
   * Header eyebrow label. Defaults to "Proctored Mock Exam" — override for contexts (like the
   * no-signup guest trial) where nothing is proctored.
   */
  readonly badgeLabel = input('Proctored Mock Exam');
  /**
   * Why the refusal is rendered here rather than raised as a toast: `ui/toaster` sits at
   * `z-[100]` in normal flow and `.cdk-overlay-container` is `z-index: 1000`, so a toast raised
   * while this gate is up is behind it. Until that is fixed a toast from here is invisible, and
   * even once it is fixed, the place to say "the exam did not open" is the screen the pupil is
   * looking at, beside the button they just pressed.
   */
  readonly startError = input<string | null>(null);
  /** Whether an attempt actually exists to open. See the footer for why this is separate. */
  readonly canReload = input(false);

  readonly close = output<void>();
  readonly confirmStart = output<void>();
  /** The pupil asking for a hard navigation to the exam instead of another in-app attempt. */
  readonly reloadRequested = output<void>();

  protected readonly step = signal<GateStep>('rules');
  protected readonly agreed = signal(false);
  protected readonly isFullscreen = signal(false);

  protected readonly rules = RULES;
  protected readonly steps = STEPS;
  protected readonly ShieldCheck = ShieldCheck;
  protected readonly Maximize = Maximize;
  protected readonly CheckCircle2 = CheckCircle2;
  protected readonly ArrowRight = ArrowRight;
  protected readonly ArrowLeft = ArrowLeft;
  protected readonly X = X;
  protected readonly Clock = Clock;
  protected readonly BookOpen = BookOpen;
  protected readonly LoaderCircle = LoaderCircle;
  protected readonly PlayCircle = PlayCircle;
  protected readonly RotateCcw = RotateCcw;
  protected readonly TriangleAlert = TriangleAlert;

  /**
   * `?? 98`, not `|| 98`. `total_questions` is a computed count, so a 0 means the test really is
   * empty - and showing "98 questions" one click before Start fails is inventing a valid-looking
   * exam. `null` still reads as "the caller does not know" and keeps the placeholder.
   */
  protected readonly questionCount = computed(() => this.test()?.total_questions ?? null);

  private readonly tpl = viewChild<TemplateRef<unknown>>('tpl');
  private readonly injector = inject(Injector);
  private readonly vcr = inject(ViewContainerRef);
  private ref: OverlayRef | null = null;

  /** React's `resetKey`: changes whenever a *different* gate is opened. */
  private readonly resetKey = computed(() => (this.open() ? (this.test()?.id ?? null) : null));

  constructor() {
    // Start each opening at step one, un-agreed, with whatever full-screen state the browser
    // is already in. React did this during render via a prev-key comparison.
    effect(() => {
      this.resetKey();
      untracked(() => {
        if (!this.open()) return;
        this.step.set('rules');
        this.agreed.set(false);
        this.isFullscreen.set(!!document.fullscreenElement);
      });
    });

    // F11 and Escape change full-screen without going through our button.
    const onFullscreenChange = () => this.isFullscreen.set(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', onFullscreenChange);

    effect(() => {
      const tpl = this.tpl();
      if (this.open() && this.test() && tpl) this.attach(tpl);
      else this.detach();
    });

    inject(DestroyRef).onDestroy(() => {
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      this.detach();
    });
  }

  protected handleClose(): void {
    // The only full-screen a student can be in here is one they pressed F11 for themselves, so
    // cancelling the gate must not yank them back out of it.
    this.close.emit();
  }

  private attach(tpl: TemplateRef<unknown>): void {
    if (this.ref) return;
    this.ref = createOverlayRef(this.injector, {
      positionStrategy: createGlobalPositionStrategy(this.injector),
      hasBackdrop: false,
    });
    this.ref.attach(new TemplatePortal(tpl, this.vcr));
  }

  private detach(): void {
    if (!this.ref) return;
    this.ref.dispose();
    this.ref = null;
  }
}

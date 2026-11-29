import {
  Component,
  DestroyRef,
  OnInit,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import { Router } from '@angular/router';
import { AlertCircle, AlertTriangle, Home, LoaderCircle, RefreshCw } from 'lucide';
import { retry } from 'rxjs';
import { apiErrorMessage } from '@core/api/api-error';
import {
  ExamErrorState,
  ExamService,
  ExamStore,
  type SubmitAnswer,
  type SubmitModuleRequest,
  type SubmitModuleResponse,
  type TestModuleWithQuestions,
} from '@core/exam';
import { OnlineStatus } from '@core/online-status';
import { Button, DIALOG, Icon, ToastService } from '@ui';
import { ExamFooter } from './exam-footer';
import { ExamHeader } from './exam-header';
import { ModuleBreakScreen } from './module-break-screen';
import { ModuleResultScreen } from './module-result-screen';
import { QuestionViewer } from './question-viewer';
import { ReviewScreen } from './review-screen';

export type ExamView = 'question' | 'review' | 'break' | 'result';

/** The rest between Reading & Writing and Math, in seconds. */
const BREAK_SECONDS = 600;
/** How long the "press F11" hint stays up. */
const F11_BANNER_MS = 8000;

interface NextModuleData {
  moduleId: number;
  isBreak: boolean;
  breakDuration: number;
}

/**
 * Port of frontend/src/pages/exam/ExamPage.tsx — the state machine the whole exam runs on:
 * fetch the current module, hand it to the store, run the clock, submit, then either break,
 * advance, or finish.
 *
 * Three React mechanisms have Angular counterparts rather than direct ports:
 *
 * - **React Query** → a plain `load()` that drives `loading`/`loadError` signals, with rxjs
 *   `retry(1)` for the one retry the query had. `removeQueries`/`invalidateQueries` were
 *   only ever ways of saying "fetch again", so they are calls to `load()`.
 * - **The error boundary** → `ExamErrorState`, set by the app's ErrorHandler. See
 *   core/exam/exam-error.ts; the fallback it renders is the first branch of this template.
 * - **`useOnlineStatus`** → the `OnlineStatus` root service.
 *
 * Two smaller deviations, both invisible: React refetched on the break branch too and threw
 * the answer away (the break screen ignores it and Continue refetches anyway), so that
 * request is not made here; and `submitModule()` refuses to fire while a submit is already
 * in flight, which stops the auto-submit effect from ever sending a module twice.
 */
@Component({
  selector: 'app-exam-page',
  imports: [
    Icon,
    Button,
    ...DIALOG,
    ExamHeader,
    ExamFooter,
    QuestionViewer,
    ReviewScreen,
    ModuleBreakScreen,
    ModuleResultScreen,
  ],
  template: `
    @if (examError.error(); as crash) {
      <!-- What ExamErrorBoundary rendered when the exam subtree threw. -->
      <div class="min-h-screen bg-background flex items-center justify-center p-4">
        <div class="max-w-md w-full text-center space-y-6">
          <div
            class="w-20 h-20 rounded-full bg-destructive/10 flex items-center justify-center mx-auto"
          >
            <svg [appIcon]="AlertTriangle" class="w-10 h-10 text-destructive"></svg>
          </div>

          <div class="space-y-2">
            <h1 class="text-2xl font-bold">Something went wrong</h1>
            <p class="text-muted-foreground">
              Don't worry! Your answers have been saved automatically. You can try refreshing the
              page or return to the dashboard.
            </p>
          </div>

          <div class="p-4 bg-muted rounded-lg text-left">
            <p class="text-xs font-mono text-muted-foreground break-all">{{ crash.message }}</p>
          </div>

          <div class="flex flex-col sm:flex-row gap-3 justify-center">
            <button appButton variant="outline" (click)="goHomeAfterCrash()">
              <svg [appIcon]="Home" class="w-4 h-4 mr-2"></svg>
              Go to Dashboard
            </button>
            <button appButton (click)="retryAfterCrash()">
              <svg [appIcon]="RefreshCw" class="w-4 h-4 mr-2"></svg>
              Try Again
            </button>
          </div>

          <p class="text-xs text-muted-foreground">
            If this problem persists, please contact support.
          </p>
        </div>
      </div>
    } @else if (isActuallyLoading() && currentView() !== 'break') {
      <div class="exam-container">
        <div class="flex-1 flex items-center justify-center">
          <div class="text-center space-y-4">
            <div
              class="w-16 h-16 rounded-full bg-primary/10 flex items-center justify-center mx-auto"
            >
              <svg [appIcon]="LoaderCircle" class="h-8 w-8 animate-spin text-primary"></svg>
            </div>
            <div>
              <h2 class="text-xl font-semibold">Loading Your Exam</h2>
              <p class="text-muted-foreground mt-1">Please wait while we prepare your test...</p>
            </div>
          </div>
        </div>
      </div>
    } @else if (loadError() || (submitError() && !store.currentModule())) {
      <div class="exam-container">
        <div class="flex-1 flex items-center justify-center">
          <div class="text-center space-y-4 max-w-md mx-auto p-6">
            <div
              class="w-16 h-16 rounded-full bg-destructive/10 flex items-center justify-center mx-auto text-destructive"
            >
              <svg [appIcon]="AlertCircle" class="h-8 w-8"></svg>
            </div>
            <h2 class="text-xl font-semibold">Connection Error</h2>
            <p class="text-muted-foreground">
              We couldn't load the exam data. Please check your connection and try again.
            </p>
            <div class="flex gap-4 justify-center">
              <button appButton variant="outline" (click)="goToDashboard()">Go Dashboard</button>
              <button appButton class="btn-premium" (click)="load()">Retry</button>
            </div>
          </div>
        </div>
      </div>
    } @else if (currentView() === 'break' && nextModuleData(); as breakData) {
      <app-module-break-screen
        [breakDuration]="breakData.breakDuration"
        (continueExam)="continueFromBreak()"
      />
    } @else if (currentView() === 'result' && moduleResult(); as result) {
      <app-module-result-screen
        [result]="result"
        [loading]="submitting()"
        (continueExam)="continueFromResult()"
      />
    } @else if (currentView() === 'review' && store.currentModule()) {
      <app-review-screen
        [submitting]="submitting()"
        (close)="currentView.set('question')"
        (submit)="submitModule()"
      />
    } @else if (!store.currentModule()) {
      <div class="exam-container flex items-center justify-center">
        <svg [appIcon]="LoaderCircle" class="h-10 w-10 animate-spin text-primary"></svg>
      </div>
    } @else {
      <div class="exam-container relative">
        <!-- Transition overlay: submitting, or waiting for the next module -->
        @if ((isTransitioning() || submitting()) && currentView() !== 'break') {
          <div
            class="absolute inset-0 z-[100] bg-white/80 backdrop-blur-sm flex items-center justify-center pointer-events-auto"
          >
            <div class="text-center space-y-4">
              <svg
                [appIcon]="LoaderCircle"
                class="h-12 w-12 animate-spin text-primary mx-auto"
              ></svg>
              <p class="text-lg font-medium text-slate-800">
                {{ submitting() ? 'Submitting Answers...' : 'Preparing Next Module...' }}
              </p>
            </div>
          </div>
        }

        <!-- F11 fullscreen hint -->
        @if (showF11Banner()) {
          <div
            class="bg-blue-600 text-white text-sm py-1.5 flex items-center justify-center gap-3 select-none"
          >
            <span>
              Press
              <kbd
                class="inline-flex items-center px-1.5 py-0.5 rounded bg-white/20 font-mono font-semibold text-xs mx-0.5"
                >F11</kbd
              >
              for fullscreen — all buttons will be visible
            </span>
            <button
              type="button"
              class="opacity-60 hover:opacity-100 text-lg leading-none"
              (click)="showF11Banner.set(false)"
            >
              ×
            </button>
          </div>
        }

        <!-- Offline banner -->
        @if (!online.isOnline()) {
          <div
            class="bg-destructive text-destructive-foreground text-center text-sm py-1 font-medium"
          >
            You are offline. Please reconnect to submit module. Progress is saved.
          </div>
        }

        <app-exam-header (exit)="showExitConfirm.set(true)" />

        <main class="flex-1 overflow-hidden" [style.fontSize.%]="store.zoomLevel() * 100">
          @if (store.currentQuestion(); as question) {
            <app-question-viewer [question]="question" />
          }
        </main>

        <app-exam-footer
          [isLastQuestion]="isLastQuestion()"
          (next)="next()"
          (prev)="prev()"
          (goToReview)="currentView.set('review')"
        />

        <app-dialog [(open)]="showTimeWarning">
          <div appDialogHeader><h2 appDialogTitle>5 Minutes Remaining</h2></div>
          <div class="py-4">
            You have 5 minutes left in this module. Make sure to review your answers.
          </div>
          <div appDialogFooter>
            <button appButton appDialogClose>OK, Got it</button>
          </div>
        </app-dialog>

        <app-dialog [(open)]="showExitConfirm">
          <div appDialogHeader><h2 appDialogTitle>Exit Exam?</h2></div>
          <div class="py-4 text-muted-foreground">
            Are you sure you want to exit? Your progress in this module will be lost.
          </div>
          <div appDialogFooter>
            <button appButton variant="outline" appDialogClose>Cancel</button>
            <button appButton variant="destructive" (click)="confirmExit()">Exit Exam</button>
          </div>
        </app-dialog>
      </div>
    }
  `,
  host: { class: 'contents' },
})
export class ExamPage implements OnInit {
  /** Bound from the `exam/:attemptId` route by withComponentInputBinding(). */
  readonly attemptId = input.required<string>();

  protected readonly store = inject(ExamStore);
  protected readonly online = inject(OnlineStatus);
  protected readonly examError = inject(ExamErrorState);
  private readonly exam = inject(ExamService);
  private readonly toast = inject(ToastService);
  private readonly router = inject(Router);

  protected readonly AlertCircle = AlertCircle;
  protected readonly AlertTriangle = AlertTriangle;
  protected readonly Home = Home;
  protected readonly LoaderCircle = LoaderCircle;
  protected readonly RefreshCw = RefreshCw;

  protected readonly currentView = signal<ExamView>('question');
  protected readonly showTimeWarning = signal(false);
  protected readonly showExitConfirm = signal(false);
  protected readonly showF11Banner = signal(true);
  protected readonly isTransitioning = signal(false);
  protected readonly nextModuleData = signal<NextModuleData | null>(null);
  protected readonly moduleResult = signal<SubmitModuleResponse | null>(null);
  protected readonly submitting = signal(false);
  protected readonly submitError = signal(false);
  protected readonly loading = signal(true);
  protected readonly loadError = signal(false);

  private readonly hasInitialized = signal(false);
  private readonly expectedNextModuleId = signal<number | null>(null);

  /** Seconds spent per question id, accumulated across visits. */
  private readonly questionTimes = signal<Record<number, number>>({});
  private lastQuestionTime = Date.now();

  /**
   * React Query's `isLoading` was only true while there was nothing to show; the same
   * condition here, so a background refetch never blanks a module the user is working on.
   */
  protected readonly isActuallyLoading = computed(
    () => this.loading() && (!this.store.currentModule() || this.expectedNextModuleId() !== null),
  );

  protected readonly isLastQuestion = computed(() => {
    const questions = this.store.questions();
    return questions.length > 0 && this.store.currentQuestionIndex() === questions.length - 1;
  });

  constructor() {
    const destroyRef = inject(DestroyRef);

    // Warn before a tab close or refresh takes the module with it.
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
      return '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);

    const onKeyDown = (event: KeyboardEvent) => this.handleKeyDown(event);
    window.addEventListener('keydown', onKeyDown);

    const bannerTimer = setTimeout(() => this.showF11Banner.set(false), F11_BANNER_MS);

    destroyRef.onDestroy(() => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      window.removeEventListener('keydown', onKeyDown);
      clearTimeout(bannerTimer);
    });

    // Per-question time: charge the time since the last change to the question we are
    // leaving. Depends on the index alone, as the React effect did.
    effect(() => {
      const index = this.store.currentQuestionIndex();
      untracked(() => {
        const question = this.store.currentModule()?.questions[index];
        if (!question) return;
        const now = Date.now();
        const elapsed = Math.round((now - this.lastQuestionTime) / 1000);
        this.questionTimes.update((times) => ({
          ...times,
          [question.id]: (times[question.id] ?? 0) + elapsed,
        }));
        this.lastQuestionTime = now;
      });
    });

    // Warnings at five minutes and one minute.
    effect(() => {
      const left = this.store.timeLeft();
      if (left === 300 || left === 60) untracked(() => this.showTimeWarning.set(true));
    });

    // Out of time: submit whatever is there.
    effect(() => {
      const left = this.store.timeLeft();
      const module = this.store.currentModule();
      if (left === 0 && module) untracked(() => this.submitModule());
    });

    // The offline toast stays up until it is dismissed (React passed Infinity).
    effect(() => {
      if (this.online.isOnline()) return;
      untracked(() =>
        this.toast.toast({
          variant: 'destructive',
          title: 'You are offline',
          description: 'Your progress is saved locally. Please reconnect to submit.',
          duration: 0,
        }),
      );
    });
  }

  ngOnInit(): void {
    // A crash recorded on an earlier visit must not greet the user on this one.
    this.examError.clear();
    this.load();
  }

  /** Fetch the module the server says this attempt is on. */
  protected load(): void {
    this.loading.set(true);
    this.loadError.set(false);
    this.exam
      .getCurrentModule(Number(this.attemptId()))
      .pipe(retry(1))
      .subscribe({
        next: (module) => {
          this.loading.set(false);
          this.onModuleLoaded(module);
        },
        error: () => {
          this.loading.set(false);
          this.loadError.set(true);
        },
      });
  }

  /**
   * Hand the module to the store — but only on a first load or on the transition we asked
   * for. Any other arrival is a refresh of the module already in progress and must not wipe
   * the answers.
   */
  private onModuleLoaded(module: TestModuleWithQuestions): void {
    const knownModuleId = this.store.currentModule()?.id ?? this.store.persistedModuleId();
    const isSameModule = knownModuleId === module.id;
    const expected = this.expectedNextModuleId();
    const shouldInitialize =
      !this.hasInitialized() || (expected !== null && module.id === expected);
    if (!shouldInitialize) return;
    if (this.hasInitialized() && isSameModule) return;

    // Never snap out of the break screen on a first load.
    if (this.currentView() === 'break' && !this.hasInitialized()) this.currentView.set('question');

    this.store.initializeExam(Number(this.attemptId()), module);
    this.hasInitialized.set(true);

    // Only a genuinely new module resets the per-question clocks; a refresh keeps them.
    if (!isSameModule) {
      this.questionTimes.set({});
      this.lastQuestionTime = Date.now();
    }

    this.isTransitioning.set(false);
    this.expectedNextModuleId.set(null);
    if (this.currentView() !== 'break') this.currentView.set('question');
  }

  protected submitModule(): void {
    const module = this.store.currentModule();
    if (!module || module.id === undefined) return;
    if (this.submitting()) return;

    // Charge the question on screen for the time since it was opened.
    const finalTimes = { ...this.questionTimes() };
    const question = module.questions[this.store.currentQuestionIndex()];
    if (question) {
      const elapsed = Math.round((Date.now() - this.lastQuestionTime) / 1000);
      finalTimes[question.id] = (finalTimes[question.id] ?? 0) + elapsed;
    }

    const answers = this.store.answers();
    const flags = this.store.flags();
    const payload: SubmitModuleRequest = {
      module_id: module.id,
      answers: module.questions.map((q): SubmitAnswer => ({
        question_id: q.id,
        answer: answers[q.id] || null,
        is_flagged: !!flags[q.id],
        time_spent_seconds: finalTimes[q.id] || 0,
      })),
      time_spent_seconds: Math.max(0, module.time_limit_minutes * 60 - this.store.timeLeft()),
    };

    this.submitting.set(true);
    this.submitError.set(false);
    this.exam.submitModule(Number(this.attemptId()), payload).subscribe({
      next: (response) => {
        this.submitting.set(false);
        this.onSubmitted(response);
      },
      error: (err: unknown) => {
        this.submitting.set(false);
        this.submitError.set(true);
        // Put the screen back so the user can try again.
        this.isTransitioning.set(false);
        this.expectedNextModuleId.set(null);
        this.toast.toast({
          variant: 'destructive',
          title: 'Submission failed',
          description: apiErrorMessage(err, 'Please check your connection and try again.'),
        });
      },
    });
  }

  private onSubmitted(response: SubmitModuleResponse): void {
    if (response.test_completed) {
      this.store.resetExam();
      void this.router.navigateByUrl(`/results/${this.attemptId()}`);
      return;
    }

    // Drop the module immediately so no stale question can flash through the transition.
    this.store.clearModule();
    this.isTransitioning.set(true);

    // The one break in the test sits between Reading & Writing module 2 and Math module 1.
    const isRWModule2 =
      response.section === 'reading_writing' && response.module_type === 'module_2';
    if (isRWModule2 && response.next_module_id) {
      this.nextModuleData.set({
        moduleId: response.next_module_id,
        isBreak: true,
        breakDuration: BREAK_SECONDS,
      });
      this.currentView.set('break');
      this.isTransitioning.set(false);
      // The expected id is set when they leave the break, not now.
      return;
    }

    if (response.next_module_id) this.expectedNextModuleId.set(response.next_module_id);
    this.currentView.set('question');
    this.load();
  }

  protected continueFromBreak(): void {
    const next = this.nextModuleData();
    if (next) this.expectedNextModuleId.set(next.moduleId);
    this.nextModuleData.set(null);
    this.isTransitioning.set(true);
    this.currentView.set('question');
    this.load();
  }

  /**
   * React kept this "for safety": nothing ever sets `moduleResult`, so the result view is
   * unreachable in this flow. Ported as it stands rather than dropped, so the screen is one
   * assignment away if it is ever wanted.
   */
  protected continueFromResult(): void {
    const result = this.moduleResult();
    if (!result) return;

    if (result.test_completed) {
      this.store.resetExam();
      void this.router.navigateByUrl(`/results/${this.attemptId()}`);
    } else if (result.next_module_id) {
      this.store.clearModule();
      this.expectedNextModuleId.set(result.next_module_id);
      this.isTransitioning.set(true);

      const isRWModule2 = result.section === 'reading_writing' && result.module_type === 'module_2';
      if (isRWModule2) {
        this.nextModuleData.set({
          moduleId: result.next_module_id,
          isBreak: true,
          breakDuration: BREAK_SECONDS,
        });
        this.currentView.set('break');
        this.isTransitioning.set(false);
      } else {
        this.currentView.set('question');
        this.load();
      }
    }

    this.moduleResult.set(null);
  }

  protected next(): void {
    const questions = this.store.questions();
    const index = this.store.currentQuestionIndex();
    if (index < questions.length - 1) this.store.setQuestionIndex(index + 1);
  }

  protected prev(): void {
    const index = this.store.currentQuestionIndex();
    if (index > 0) this.store.setQuestionIndex(index - 1);
  }

  protected confirmExit(): void {
    this.store.resetExam();
    void this.router.navigateByUrl('/dashboard');
  }

  protected goToDashboard(): void {
    void this.router.navigateByUrl('/dashboard');
  }

  /** The boundary's two buttons: both leave through the browser, not the router. */
  protected retryAfterCrash(): void {
    this.examError.clear();
    window.location.reload();
  }

  protected goHomeAfterCrash(): void {
    this.examError.clear();
    window.location.href = '/dashboard';
  }

  /** Arrow keys move between questions; A–D pick an option. */
  private handleKeyDown(event: KeyboardEvent): void {
    const target = event.target;
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return;

    const module = this.store.currentModule();
    const index = this.store.currentQuestionIndex();

    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      event.preventDefault();
      if (module && index < module.questions.length - 1) this.store.setQuestionIndex(index + 1);
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (index > 0) this.store.setQuestionIndex(index - 1);
    }

    if (!module || this.currentView() !== 'question') return;
    if (!['a', 'b', 'c', 'd', 'A', 'B', 'C', 'D'].includes(event.key)) return;
    const question = module.questions[index];
    if (!question?.options) return;
    const optionId = event.key.toUpperCase();
    if (!question.options.some((option) => option.id === optionId)) return;
    event.preventDefault();
    this.store.setAnswer(question.id, optionId);
  }
}

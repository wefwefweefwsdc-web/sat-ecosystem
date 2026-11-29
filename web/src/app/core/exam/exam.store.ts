import { Injectable, computed, effect, signal } from '@angular/core';
import type { TestModuleWithQuestions } from './exam.types';
import type { Highlight, HighlightStore } from './highlights';

/**
 * Port of frontend/src/store/exam.ts (Zustand + persist) — the state of a module in
 * progress, and the reason a student can refresh mid-exam without losing anything.
 *
 * The persisted key ('exam-storage') and its shape are unchanged, so a half-finished
 * module started on the React build resumes on the Angular one during the side-by-side
 * period. As there, the module itself is NOT persisted — only its id: a full module with
 * its questions, passages and image URLs would blow past localStorage's ~5 MB quota. The
 * module is refetched on load and matched against `persistedModuleId` to decide whether
 * this is a resume or a fresh start.
 */
export const STORAGE_KEY = 'exam-storage';

interface PersistedState {
  attemptId: number | null;
  _persistedModuleId: number | null;
  currentQuestionIndex: number;
  answers: Record<number, string>;
  flags: Record<number, boolean>;
  crossedOut: Record<number, string[]>;
  timeLeft: number;
  zoomLevel: number;
  /** Added after the port; optional, so a state saved before it still hydrates. */
  highlights?: Record<string, Highlight[]>;
}

interface Persisted {
  state: Partial<PersistedState>;
  version: number;
}

export const MIN_ZOOM = 0.75;
export const MAX_ZOOM = 1.5;

@Injectable({ providedIn: 'root' })
export class ExamStore implements HighlightStore {
  private readonly _attemptId = signal<number | null>(null);
  private readonly _currentModule = signal<TestModuleWithQuestions | null>(null);
  /** Persisted on its own, because the module it belongs to is not. */
  private readonly _persistedModuleId = signal<number | null>(null);
  private readonly _currentQuestionIndex = signal(0);
  private readonly _answers = signal<Record<number, string>>({});
  private readonly _flags = signal<Record<number, boolean>>({});
  private readonly _crossedOut = signal<Record<number, string[]>>({});
  private readonly _timeLeft = signal(0);
  private readonly _isReviewOpen = signal(false);
  private readonly _zoomLevel = signal(1);
  /** Highlights & Notes, keyed `<questionId>:passage` or `<questionId>:stem`. */
  private readonly _highlights = signal<Record<string, Highlight[]>>({});

  readonly attemptId = this._attemptId.asReadonly();
  readonly currentModule = this._currentModule.asReadonly();
  readonly persistedModuleId = this._persistedModuleId.asReadonly();
  readonly currentQuestionIndex = this._currentQuestionIndex.asReadonly();
  readonly answers = this._answers.asReadonly();
  readonly flags = this._flags.asReadonly();
  readonly crossedOut = this._crossedOut.asReadonly();
  readonly timeLeft = this._timeLeft.asReadonly();
  readonly isReviewOpen = this._isReviewOpen.asReadonly();
  readonly zoomLevel = this._zoomLevel.asReadonly();
  readonly highlights = this._highlights.asReadonly();

  readonly questions = computed(() => this._currentModule()?.questions ?? []);
  readonly currentQuestion = computed(() => this.questions()[this._currentQuestionIndex()]);
  readonly answeredCount = computed(() => {
    const answers = this._answers();
    return this.questions().filter((q) => answers[q.id]).length;
  });

  constructor() {
    this.hydrate();
    effect(() => this.persist());
  }

  /**
   * Called every time the current module arrives from the API. If it is the module we were
   * already on for this attempt, the answers, flags, index and clock are left alone — that
   * is a refresh. Anything else is a new module and starts clean.
   */
  initializeExam(attemptId: number, module: TestModuleWithQuestions): void {
    // After a refresh the module object is gone but its id survived, so check both.
    const currentModuleId = this._currentModule()?.id ?? this._persistedModuleId();
    const isResuming = this._attemptId() === attemptId && currentModuleId === module.id;

    this._attemptId.set(attemptId);
    this._currentModule.set(module);
    this._persistedModuleId.set(module.id ?? null);
    if (!isResuming) {
      this._currentQuestionIndex.set(0);
      this._answers.set({});
      this._flags.set({});
      this._highlights.set({});
      // The server's own clock wins when it offers one; otherwise the module's full limit.
      this._timeLeft.set(module.remaining_seconds ?? module.time_limit_minutes * 60);
    }
    this._isReviewOpen.set(false);
  }

  setAnswer(questionId: number, answer: string): void {
    this._answers.update((answers) => ({ ...answers, [questionId]: answer }));
  }

  toggleFlag(questionId: number): void {
    this._flags.update((flags) => ({ ...flags, [questionId]: !flags[questionId] }));
  }

  /** Bluebook's answer-eliminator: a crossed option stays visible but struck through. */
  toggleCrossOut(questionId: number, optionId: string): void {
    this._crossedOut.update((crossed) => {
      const existing = crossed[questionId] ?? [];
      const updated = existing.includes(optionId)
        ? existing.filter((id) => id !== optionId)
        : [...existing, optionId];
      return { ...crossed, [questionId]: updated };
    });
  }

  /** Bluebook's Highlights & Notes, per passage or stem; an empty list drops the key. */
  setHighlights(key: string, list: Highlight[]): void {
    this._highlights.update((all) => {
      const next = { ...all };
      if (list.length) next[key] = list;
      else delete next[key];
      return next;
    });
  }

  setQuestionIndex(index: number): void {
    this._currentQuestionIndex.set(index);
  }

  tickTimer(): void {
    this._timeLeft.update((left) => Math.max(0, left - 1));
  }

  toggleReview(): void {
    this._isReviewOpen.update((open) => !open);
  }

  setZoomLevel(level: number): void {
    this._zoomLevel.set(Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, level)));
  }

  /** Between modules: drop the module but keep the answers, which are still being submitted. */
  clearModule(): void {
    this._currentModule.set(null);
    this._persistedModuleId.set(null);
    this._currentQuestionIndex.set(0);
    this._crossedOut.set({});
    this._highlights.set({});
    this._isReviewOpen.set(false);
  }

  /** The exam is over or abandoned. The zoom preference outlives it. */
  resetExam(): void {
    this._attemptId.set(null);
    this._currentModule.set(null);
    this._persistedModuleId.set(null);
    this._currentQuestionIndex.set(0);
    this._answers.set({});
    this._flags.set({});
    this._crossedOut.set({});
    this._highlights.set({});
    this._timeLeft.set(0);
    this._isReviewOpen.set(false);
  }

  private hydrate(): void {
    let state: Partial<PersistedState> | undefined;
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      state = raw ? (JSON.parse(raw) as Persisted).state : undefined;
    } catch {
      return;
    }
    if (!state) return;
    this._attemptId.set(state.attemptId ?? null);
    this._persistedModuleId.set(state._persistedModuleId ?? null);
    this._currentQuestionIndex.set(state.currentQuestionIndex ?? 0);
    this._answers.set(state.answers ?? {});
    this._flags.set(state.flags ?? {});
    this._crossedOut.set(state.crossedOut ?? {});
    this._highlights.set(state.highlights ?? {});
    this._timeLeft.set(state.timeLeft ?? 0);
    this._zoomLevel.set(state.zoomLevel ?? 1);
  }

  private persist(): void {
    const data: Persisted = {
      state: {
        attemptId: this._attemptId(),
        _persistedModuleId: this._persistedModuleId(),
        currentQuestionIndex: this._currentQuestionIndex(),
        answers: this._answers(),
        flags: this._flags(),
        crossedOut: this._crossedOut(),
        highlights: this._highlights(),
        timeLeft: this._timeLeft(),
        zoomLevel: this._zoomLevel(),
      },
      version: 0,
    };
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    } catch {
      /* a full or unavailable store must not interrupt an exam */
    }
  }
}

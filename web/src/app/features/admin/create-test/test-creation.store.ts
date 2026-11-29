import { computed, signal } from '@angular/core';
import type { QuestionOption } from '@core/exam/exam.types';
import {
  DEFAULT_TEST_DESCRIPTION,
  DEFAULT_TEST_TITLE,
  SAT_MODULES,
  getAdaptiveModules,
  getDefaultSeparators,
  getQuestionNumberInModule,
  validateQuestion,
  type CreationStep,
  type ModuleDefinition,
  type ModuleWithQuestions,
  type ParsedQuestion,
  type TestMode,
} from './test-creation.types';

/**
 * Port of frontend/src/hooks/useTestCreation.ts.
 *
 * React held one `TestCreationState` object in `useState`; here each field is its own signal
 * and the `useMemo` values are `computed`. No `effect()` is used, so the class can be built
 * with `new` from a field initialiser without an injection context.
 */

const STEP_ORDER: CreationStep[] = ['type', 'upload', 'separate', 'review', 'submit'];

export class TestCreationStore {
  // Workflow
  readonly step = signal<CreationStep>('type');
  readonly testMode = signal<TestMode>('linear');

  // Test metadata
  readonly testTitle = signal(DEFAULT_TEST_TITLE);
  readonly testDescription = signal(DEFAULT_TEST_DESCRIPTION);

  // Files
  readonly jsonFile = signal<File | null>(null);
  readonly pdfFile = signal<File | null>(null);

  // Questions
  readonly questions = signal<ParsedQuestion[]>([]);

  // separators[0] = after which question index RW M1 ends, separators[1] = RW M2, …
  readonly separators = signal<number[]>([]);

  // Current editing state
  readonly currentQuestionIndex = signal(0);
  readonly currentModuleIndex = signal(0);

  // UI state
  readonly sidebarCollapsed = signal(false);

  // Navigation
  goToStep(step: CreationStep): void {
    this.step.set(step);
  }

  /**
   * Kept for parity with the hook. React exported it but the container never called it —
   * every step gates its own Next button instead.
   */
  canProceed(): boolean {
    switch (this.step()) {
      case 'type':
        return true;
      case 'upload':
        return this.questions().length > 0;
      case 'separate':
        return this.separators().length > 0 && this.questions().length > 0;
      case 'review':
        return this.questions().every((q) => validateQuestion(q).valid);
      default:
        return false;
    }
  }

  nextStep(): void {
    const currentIndex = STEP_ORDER.indexOf(this.step());
    if (currentIndex < STEP_ORDER.length - 1) {
      this.step.set(STEP_ORDER[currentIndex + 1]!);
    }
  }

  prevStep(): void {
    const currentIndex = STEP_ORDER.indexOf(this.step());
    if (currentIndex > 0) {
      this.step.set(STEP_ORDER[currentIndex - 1]!);
    }
  }

  /** Normalize question from OCR format */
  normalizeQuestion(q: unknown): ParsedQuestion {
    const raw = q as Record<string, unknown>;

    // Parse options from "A) text" format to {id, text} objects
    let normalizedOptions: QuestionOption[] | undefined;
    if (raw['options'] && Array.isArray(raw['options'])) {
      normalizedOptions = (raw['options'] as (string | QuestionOption)[]).map((opt, i) => {
        if (typeof opt === 'string') {
          const match = opt.match(/^([A-D])[)\.\s:]+\s*(.*)$/i);
          if (match) {
            return { id: match[1]!.toUpperCase(), text: match[2]!.trim() };
          }
          return { id: String.fromCharCode(65 + i), text: opt };
        }
        return opt;
      });
    }

    // Normalize passage from passage_text to passage object
    let passage = raw['passage'] as ParsedQuestion['passage'];
    if (!passage && raw['passage_text']) {
      passage = { content: raw['passage_text'] as string };
    }

    // Normalize question type
    let questionType: 'multiple_choice' | 'student_produced_response' = 'multiple_choice';
    if (raw['question_type']) {
      const type = (raw['question_type'] as string).toLowerCase();
      if (type.includes('student') || type.includes('response') || type.includes('grid')) {
        questionType = 'student_produced_response';
      }
    }

    return {
      id: crypto.randomUUID(),
      question_text: (raw['question_text'] as string) || '',
      question_type: questionType,
      options: normalizedOptions,
      passage,
      correct_answer: raw['correct_answer'] as string[] | undefined,
      explanation: raw['explanation'] as string | undefined,
      domain: raw['domain'] as string | undefined,
      difficulty: raw['difficulty'] as 'easy' | 'medium' | 'hard' | undefined,
      skill_tags: raw['skill_tags'] as string[] | undefined,
      needs_image: raw['needs_image'] as boolean | undefined,
      question_image_url: raw['question_image_url'] as string | undefined,
      chart_title: raw['chart_title'] as string | undefined,
      chart_data: raw['chart_data'] as string | undefined,
      passage_text: raw['passage_text'] as string | undefined,
    };
  }

  parseJsonQuestions = (data: unknown): ParsedQuestion[] => {
    let rawQuestions: unknown[];
    if (Array.isArray(data)) {
      rawQuestions = data;
    } else if (typeof data === 'object' && data !== null && 'questions' in data) {
      const questions = (data as Record<string, unknown>)['questions'];
      rawQuestions = Array.isArray(questions) ? questions : [];
    } else {
      rawQuestions = [];
    }
    return rawQuestions.map((q) => this.normalizeQuestion(q));
  };

  // Questions
  setQuestions(questions: ParsedQuestion[]): void {
    this.questions.set(questions);
    this.separators.set(getDefaultSeparators(questions.length));
    this.currentQuestionIndex.set(0);
  }

  updateQuestion(index: number, updates: Partial<ParsedQuestion>): void {
    this.questions.update((current) => {
      const questions = [...current];
      questions[index] = { ...questions[index]!, ...updates };
      return questions;
    });
  }

  deleteQuestion(index: number): void {
    const questions = this.questions().filter((_, i) => i !== index);
    this.questions.set(questions);
    this.separators.update((seps) => seps.map((sep) => (sep > index ? sep - 1 : sep)));
    this.currentQuestionIndex.update((i) => Math.min(i, questions.length - 1));
  }

  reorderQuestions(fromIndex: number, toIndex: number): void {
    this.questions.update((current) => {
      const questions = [...current];
      const [removed] = questions.splice(fromIndex, 1);
      questions.splice(toIndex, 0, removed!);
      return questions;
    });
  }

  // Separators
  setSeparatorPosition(moduleIndex: number, afterQuestionIndex: number): void {
    const total = this.questions().length;
    this.separators.update((current) => {
      const separators = [...current];
      separators[moduleIndex] = afterQuestionIndex;

      // Ensure subsequent separators are adjusted
      for (let i = moduleIndex + 1; i < separators.length; i++) {
        if (separators[i]! <= separators[i - 1]!) {
          separators[i] = Math.min(separators[i - 1]! + 1, total - 1);
        }
      }

      return separators;
    });
  }

  resetSeparators(): void {
    this.separators.set(getDefaultSeparators(this.questions().length));
  }

  // Current selection
  setCurrentQuestionIndex(index: number): void {
    this.currentQuestionIndex.set(index);
  }

  setCurrentModuleIndex(index: number): void {
    this.currentModuleIndex.set(index);
  }

  // UI
  toggleSidebar(): void {
    this.sidebarCollapsed.update((v) => !v);
  }

  /** Computed: modules based on test mode */
  readonly modules = computed<ModuleDefinition[]>(() =>
    this.testMode() === 'linear' ? SAT_MODULES : getAdaptiveModules(),
  );

  /**
   * Computed: modules with their questions.
   *
   * React wrote `state.testMode === 'linear' ? SAT_MODULES : SAT_MODULES`, so an adaptive test
   * still produces exactly four modules. Kept as-is — the API is the oracle and this is what it
   * has always been sent.
   */
  readonly modulesWithQuestions = computed<ModuleWithQuestions[]>(() => {
    const questions = this.questions();
    if (questions.length === 0) return [];

    const separators = this.separators();
    const result: ModuleWithQuestions[] = [];
    const activeModules = SAT_MODULES; // For linear, use 4 modules

    let startIndex = 0;
    for (let i = 0; i < activeModules.length; i++) {
      const endIndex = i < separators.length ? separators[i]! : questions.length - 1;
      result.push({
        definition: activeModules[i]!,
        questions: questions.slice(startIndex, endIndex + 1),
        startIndex,
        endIndex,
      });
      startIndex = endIndex + 1;
    }

    return result;
  });

  /** Get module info for a question */
  getQuestionModuleInfo(globalIndex: number): {
    moduleIndex: number;
    localNumber: number;
    module: ModuleDefinition;
  } {
    const { moduleIndex, localNumber } = getQuestionNumberInModule(globalIndex, this.separators());
    return {
      moduleIndex,
      localNumber,
      module: SAT_MODULES[moduleIndex] || SAT_MODULES[0]!,
    };
  }

  /** Validation summary */
  readonly validationSummary = computed(() => {
    let valid = 0;
    let needsImage = 0;
    let needsAnswer = 0;

    for (const q of this.questions()) {
      const validation = validateQuestion(q);
      if (validation.valid) valid++;
      if (validation.issues.includes('May need an image')) needsImage++;
      if (validation.issues.includes('Missing correct answer')) needsAnswer++;
    }

    return { total: this.questions().length, valid, needsImage, needsAnswer };
  });

  /** Current question */
  readonly currentQuestion = computed<ParsedQuestion | null>(
    () => this.questions()[this.currentQuestionIndex()] || null,
  );
}

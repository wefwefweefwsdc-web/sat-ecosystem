import { Component, computed, inject, input, signal } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { Sparkles } from 'lucide';
import type { Difficulty, Question, QuestionDomain } from '@core/exam/exam.types';
import { TestService } from '@core/tests/test.service';
import { cn } from '@lib/utils';
import { Icon, ToastService } from '@ui';
import { TestCreationStore } from './test-creation.store';
import type { CreationStep } from './test-creation.types';
import { CreateTestTypeStep } from './type-step';
import { CreateTestUploadStep } from './upload-step';
import { CreateTestModuleSeparatorStep } from './module-separator-step';
import { CreateTestReviewStep } from './review-step';
import { CreateTestSubmitStep } from './submit-step';

/**
 * Port of frontend/src/components/features/admin/TestCreation/index.tsx — /admin/create-test.
 *
 * The container: header with the step pills, the five steps, and `handleSubmit`, which walks
 * the wizard's state into real rows — one test, four modules, then every question (creating a
 * passage first where the OCR gave us passage text or a table). framer-motion's AnimatePresence
 * is dropped; `@switch` swaps the steps.
 */

interface StepDefinition {
  id: CreationStep;
  label: string;
}

const STEPS: StepDefinition[] = [
  { id: 'type', label: 'Test Type' },
  { id: 'upload', label: 'Upload' },
  { id: 'separate', label: 'Modules' },
  { id: 'review', label: 'Review' },
  { id: 'submit', label: 'Submit' },
];

/** The eight enum values the API will accept for `domain`. */
const VALID_DOMAINS: QuestionDomain[] = [
  'craft_and_structure',
  'information_and_ideas',
  'standard_english_conventions',
  'expression_of_ideas',
  'algebra',
  'advanced_math',
  'problem_solving_data_analysis',
  'geometry_trigonometry',
];

/** Edit distance, used to forgive an OCR domain that is nearly right. */
function levenshtein(a: string, b: string): number {
  const matrix: number[][] = [];
  for (let i = 0; i <= b.length; i++) matrix[i] = [i];
  for (let j = 0; j <= a.length; j++) matrix[0]![j] = j;
  for (let i = 1; i <= b.length; i++) {
    for (let j = 1; j <= a.length; j++) {
      matrix[i]![j] =
        b[i - 1] === a[j - 1]
          ? matrix[i - 1]![j - 1]!
          : Math.min(matrix[i - 1]![j - 1]! + 1, matrix[i]![j - 1]! + 1, matrix[i - 1]![j]! + 1);
    }
  }
  return matrix[b.length]![a.length]!;
}

/** "Information and Ideas" → `information_and_ideas`; close misses snap to the nearest domain. */
function mapDomain(d: string | undefined): QuestionDomain | null {
  if (!d) return null;

  const normalized = d.toLowerCase().trim().replace(/[\s-]+/g, '_') as QuestionDomain;

  if (VALID_DOMAINS.includes(normalized)) return normalized;

  let bestMatch = VALID_DOMAINS[0]!;
  let bestDistance = levenshtein(normalized, VALID_DOMAINS[0]!);

  for (const domain of VALID_DOMAINS) {
    const distance = levenshtein(normalized, domain);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestMatch = domain;
    }
  }

  // Close enough: within half the length of the longer of the two strings.
  if (bestDistance <= Math.max(normalized.length, bestMatch.length) * 0.5) {
    console.log(`Domain "${d}" mapped to "${bestMatch}" (distance: ${bestDistance})`);
    return bestMatch;
  }

  console.warn(`Domain "${d}" could not be matched to any valid domain`);
  return null;
}

/**
 * The create payload the API accepts. The shared `Question` type describes what comes back,
 * which has no image URL of its own and never a null domain, so those two are widened here.
 */
interface QuestionCreatePayload extends Omit<Partial<Question>, 'domain'> {
  domain?: QuestionDomain | null;
  question_image_url?: string;
}

/** The five pills across the header, with a rule between the ones already done. */
@Component({
  selector: 'app-create-test-step-indicator',
  host: { class: 'flex items-center gap-1' },
  template: `
    @for (step of steps(); track step.id; let i = $index) {
      <div class="flex items-center">
        @if (i > 0) {
          <div [class]="connectorClass(i)"></div>
        }
        <div [class]="pillClass(step, i)">
          <span [class]="numberClass(step, i)">{{ i + 1 }}</span>
          <span class="hidden sm:inline">{{ step.label }}</span>
        </div>
      </div>
    }
  `,
})
export class CreateTestStepIndicator {
  readonly currentStep = input.required<CreationStep>();
  readonly steps = input.required<StepDefinition[]>();

  private readonly currentIndex = computed(() =>
    this.steps().findIndex((s) => s.id === this.currentStep()),
  );

  protected connectorClass(index: number): string {
    return cn('w-8 h-0.5 mx-1', index < this.currentIndex() ? 'bg-primary' : 'bg-muted');
  }

  protected pillClass(step: StepDefinition, index: number): string {
    return cn(
      'flex items-center gap-2 px-3 py-1.5 rounded-full text-sm font-medium transition-colors',
      step.id === this.currentStep()
        ? 'bg-primary text-primary-foreground'
        : index < this.currentIndex()
          ? 'bg-primary/20 text-primary'
          : 'bg-muted text-muted-foreground',
    );
  }

  protected numberClass(step: StepDefinition, index: number): string {
    return cn(
      'w-5 h-5 rounded-full flex items-center justify-center text-xs',
      step.id === this.currentStep()
        ? 'bg-primary-foreground text-primary'
        : index < this.currentIndex()
          ? 'bg-primary text-primary-foreground'
          : 'bg-muted-foreground/30',
    );
  }
}

@Component({
  selector: 'app-admin-create-test-page',
  imports: [
    CreateTestModuleSeparatorStep,
    CreateTestReviewStep,
    CreateTestStepIndicator,
    CreateTestSubmitStep,
    CreateTestTypeStep,
    CreateTestUploadStep,
    Icon,
  ],
  host: { class: 'h-full bg-background text-foreground flex flex-col overflow-hidden' },
  template: `
    <!-- Header -->
    <header class="h-14 border-b flex items-center justify-between px-6 bg-card shrink-0">
      <div class="flex items-center gap-3">
        <div class="flex items-center gap-2 font-serif font-bold text-xl">
          <svg [appIcon]="Sparkles" class="w-5 h-5 text-primary"></svg>
          <span>Create Test</span>
        </div>
      </div>

      <app-create-test-step-indicator [currentStep]="store.step()" [steps]="steps" />

      <!-- Spacer for balance -->
      <div class="w-32"></div>
    </header>

    <!-- Main content - step components -->
    <main class="flex-1 overflow-hidden">
      @switch (store.step()) {
        @case ('type') {
          <app-create-test-type-step
            [testMode]="store.testMode()"
            [testTitle]="store.testTitle()"
            [testDescription]="store.testDescription()"
            (testModeChange)="store.testMode.set($event)"
            (titleChange)="store.testTitle.set($event)"
            (descriptionChange)="store.testDescription.set($event)"
            (next)="store.nextStep()"
          />
        }
        @case ('upload') {
          <app-create-test-upload-step
            [jsonFile]="store.jsonFile()"
            [pdfFile]="store.pdfFile()"
            [questionsCount]="store.questions().length"
            [parseJsonQuestions]="store.parseJsonQuestions"
            (jsonFileChange)="store.jsonFile.set($event)"
            (pdfFileChange)="store.pdfFile.set($event)"
            (questionsLoaded)="store.setQuestions($event)"
            (next)="store.nextStep()"
            (prev)="store.prevStep()"
          />
        }
        @case ('separate') {
          <app-create-test-module-separator-step
            [questions]="store.questions()"
            [separators]="store.separators()"
            (separatorChange)="store.setSeparatorPosition($event.moduleIndex, $event.afterQuestionIndex)"
            (resetSeparators)="store.resetSeparators()"
            (next)="store.nextStep()"
            (prev)="store.prevStep()"
          />
        }
        @case ('review') {
          <app-create-test-review-step
            [questions]="store.questions()"
            [separators]="store.separators()"
            [pdfFile]="store.pdfFile()"
            [currentQuestionIndex]="store.currentQuestionIndex()"
            [sidebarCollapsed]="store.sidebarCollapsed()"
            (questionUpdate)="store.updateQuestion($event.index, $event.updates)"
            (questionDelete)="store.deleteQuestion($event)"
            (questionsReorder)="store.setQuestions($event)"
            (currentIndexChange)="store.setCurrentQuestionIndex($event)"
            (toggleSidebar)="store.toggleSidebar()"
            (next)="store.nextStep()"
            (prev)="store.prevStep()"
          />
        }
        @case ('submit') {
          <app-create-test-submit-step
            [testTitle]="store.testTitle()"
            [testDescription]="store.testDescription()"
            [testMode]="store.testMode()"
            [questions]="store.questions()"
            [modulesWithQuestions]="store.modulesWithQuestions()"
            [isSubmitting]="isSubmitting()"
            [submitError]="submitError()"
            [createdTestId]="createdTestId()"
            (submit)="handleSubmit()"
            (prev)="store.prevStep()"
          />
        }
      }
    </main>
  `,
})
export class AdminCreateTestPage {
  private readonly tests = inject(TestService);
  private readonly toast = inject(ToastService);

  protected readonly Sparkles = Sparkles;
  protected readonly steps = STEPS;

  protected readonly store = new TestCreationStore();

  protected readonly isSubmitting = signal(false);
  protected readonly submitError = signal<string | null>(null);
  protected readonly createdTestId = signal<number | undefined>(undefined);

  /**
   * Create the test, then its modules in order, then each module's questions. Sequential on
   * purpose: a module needs its test's id and a question needs its module's id, and the whole
   * thing is one admin sitting at one screen, not a hot path.
   */
  protected async handleSubmit(): Promise<void> {
    this.isSubmitting.set(true);
    this.submitError.set(null);

    try {
      const createdTest = await firstValueFrom(
        this.tests.createTest({
          title: this.store.testTitle(),
          description: this.store.testDescription() || undefined,
          test_type: 'full_test',
          is_published: false,
          is_premium: false,
        }),
      );

      const modules = this.store.modulesWithQuestions();
      for (let i = 0; i < modules.length; i++) {
        const mwq = modules[i]!;
        const createdModule = await firstValueFrom(
          this.tests.createModule(createdTest.id, {
            section: mwq.definition.section,
            module: mwq.definition.module,
            difficulty: mwq.definition.difficulty,
            time_limit_minutes: mwq.definition.timeLimit,
            order_index: i,
          }),
        );

        for (let j = 0; j < mwq.questions.length; j++) {
          const q = mwq.questions[j]!;

          // Options decide the type, whatever the OCR called it.
          const hasOptions = !!q.options && q.options.length > 0;
          const detectedQuestionType = hasOptions
            ? 'multiple_choice'
            : 'student_produced_response';

          // A passage row is created when there is passage text, a table, or both.
          let passageId: number | undefined;
          const passageContent = q.passage_text || q.passage?.content;
          const chartData = q.chart_data;
          const chartTitle = q.chart_title;

          if (passageContent || chartData) {
            let fullPassageContent = passageContent || '';
            if (chartData) {
              // The chart title belongs inside the content, not in the passage's title column.
              if (fullPassageContent) fullPassageContent += '\n\n';
              if (chartTitle) fullPassageContent += `<strong>${chartTitle}</strong>\n\n`;
              fullPassageContent += chartData;
            }

            try {
              const createdPassage = await firstValueFrom(
                this.tests.createPassage({ title: undefined, content: fullPassageContent }),
              );
              passageId = createdPassage.id;
            } catch (passageError) {
              console.warn('Failed to create passage for question', j + 1, passageError);
              // Continue without passage if creation fails
            }
          }

          const questionPayload: QuestionCreatePayload = {
            question_number: j + 1,
            question_text: q.question_text,
            question_type: detectedQuestionType,
            options: hasOptions ? q.options : undefined,
            correct_answer: q.correct_answer || [],
            explanation: q.explanation,
            difficulty: (q.difficulty || 'medium').toLowerCase() as Difficulty,
            domain: mapDomain(q.domain),
            question_image_url: q.question_image_url || undefined,
            skill_tags: q.skill_tags,
            passage_id: passageId,
          };

          await firstValueFrom(
            this.tests.createQuestion(createdModule.id!, questionPayload as Partial<Question>),
          );
        }
      }

      this.createdTestId.set(createdTest.id);
      this.toast.toast({
        title: 'Test Created!',
        description: `Successfully created "${this.store.testTitle()}" with ${this.store.questions().length} questions.`,
      });
    } catch (error) {
      console.error('Failed to create test:', error);

      const errorMessage = this.extractErrorMessage(error);
      this.submitError.set(errorMessage);
      this.toast.toast({ title: 'Error', description: errorMessage, variant: 'destructive' });
    } finally {
      this.isSubmitting.set(false);
    }
  }

  /**
   * A 422 from FastAPI carries a list of field errors; this keeps the field path in the
   * message ("body.questions.0.domain: …") so a bad OCR field is findable.
   */
  private extractErrorMessage(error: unknown): string {
    if (!(error instanceof HttpErrorResponse)) return 'Failed to create test';

    const detail = (error.error as { detail?: unknown } | null | undefined)?.detail;
    if (!detail) return 'Failed to create test';

    if (Array.isArray(detail)) {
      return detail
        .map((e) => {
          const item = e as { loc?: unknown[]; msg?: string };
          return `${item.loc?.join('.')}: ${item.msg}`;
        })
        .join(', ');
    }
    if (typeof detail === 'string') return detail;
    return JSON.stringify(detail);
  }
}

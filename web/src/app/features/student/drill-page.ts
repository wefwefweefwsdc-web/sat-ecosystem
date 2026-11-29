import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { DomSanitizer, type SafeResourceUrl } from '@angular/platform-browser';
import { Router } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  ArrowLeft,
  BarChart2,
  Calculator as CalculatorIcon,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Home,
  Lightbulb,
  Sparkles,
  Target,
  X,
} from 'lucide';
import { Button, Icon, RichContent, SafeImage, ToastService } from '@ui';
import {
  DrillService,
  type DrillAnswer,
  type DrillQuestion,
  type DrillQuestionResult,
  type DrillResult,
  type DrillSession,
} from '@core/drills';
import type { QuestionContext } from '@core/ai-chat';
import { AiChatPanel } from '../exam/ai-chat-panel';
import { Calculator } from '../exam/calculator';
import { cn, getFullImageUrl } from '../../lib/utils';
import { optionImageStyle } from '@lib/option-image';

/** Port of frontend/src/pages/student/DrillPage.tsx. */

const DOMAIN_LABELS: Record<string, string> = {
  craft_and_structure: 'Craft & Structure',
  information_and_ideas: 'Information & Ideas',
  standard_english_conventions: 'Standard English',
  expression_of_ideas: 'Expression of Ideas',
  algebra: 'Algebra',
  advanced_math: 'Advanced Math',
  problem_solving_data_analysis: 'Problem Solving',
  geometry_trigonometry: 'Geometry & Trig',
};

const MATH_DOMAINS = new Set([
  'algebra',
  'advanced_math',
  'problem_solving_data_analysis',
  'geometry_trigonometry',
]);

/** The drill gets the same seconds-per-question the real section gives, rounded up to a minute. */
function calculateDrillTime(session: DrillSession): number {
  const count = session.question_count;

  if (session.section === 'reading_writing') return Math.ceil((32 / 27) * count) * 60;
  if (session.section === 'math') return Math.ceil((35 / 22) * count) * 60;

  // Mixed / daily / weak-areas: weight by the domains the questions actually carry.
  const mathCount = (session.questions ?? []).filter((q) =>
    MATH_DOMAINS.has(q.domain ?? ''),
  ).length;
  const rwCount = count - mathCount;
  const totalSec = Math.ceil((35 / 22) * mathCount + (32 / 27) * rwCount) * 60;
  return totalSec || Math.ceil(1.3 * count) * 60;
}

function domainLabel(domain: string): string {
  return DOMAIN_LABELS[domain] || domain;
}

function formatClock(seconds: number): string {
  const m = Math.floor(seconds / 60)
    .toString()
    .padStart(2, '0');
  const s = (seconds % 60).toString().padStart(2, '0');
  return `${m}:${s}`;
}

type DrillMode = 'practice' | 'result';

@Component({
  selector: 'app-drill-page',
  imports: [Button, Icon, RichContent, SafeImage, AiChatPanel, Calculator],
  template: `
    @if (!session()) {
      <div class="flex items-center justify-center py-20 text-muted-foreground">Loading...</div>
    } @else if (resultView(); as data) {
      <!-- ── Result view ───────────────────────────────────────────────── -->
      <div [class]="resultShellClasses()">
        <div class="min-w-0 flex-1 space-y-6">
          <div class="flex items-center gap-4">
            <button appButton variant="ghost" size="icon" (click)="goDashboard()">
              <svg [appIcon]="ArrowLeft" class="h-5 w-5"></svg>
            </button>
            <div>
              <h1 class="text-2xl font-bold">Drill Complete!</h1>
              <p class="text-sm text-muted-foreground">
                {{ data.correct_count }}/{{ data.total_questions }} correct ({{ data.accuracy }}%)
              </p>
            </div>
          </div>

          <div [class]="scoreCardClasses()">
            <div [class]="scoreNumberClasses()">{{ data.accuracy }}%</div>
            <div class="text-muted-foreground">
              {{ data.correct_count }} correct out of {{ data.total_questions }}
            </div>
          </div>

          @if (domainRows().length > 0) {
            <div class="space-y-4 rounded-xl border bg-card p-5">
              <div class="flex items-center gap-2 text-sm font-semibold">
                <svg [appIcon]="BarChart2" class="h-4 w-4 text-primary"></svg>
                Performance by Domain
              </div>
              <div class="space-y-3">
                @for (row of domainRows(); track row.domain) {
                  <div class="space-y-1">
                    <div class="flex justify-between text-sm">
                      <span class="text-muted-foreground">{{ row.label }}</span>
                      <span [class]="row.valueClasses">
                        {{ row.correct }}/{{ row.total }} ({{ row.rounded }}%)
                      </span>
                    </div>
                    <div class="h-2 overflow-hidden rounded-full bg-muted">
                      <div [class]="row.barClasses" [style.width.%]="row.accuracy"></div>
                    </div>
                  </div>
                }
              </div>
            </div>
          }

          <div class="space-y-4 rounded-xl border bg-card p-5">
            <div class="flex items-center justify-between">
              <div class="text-sm font-semibold">Review Questions</div>
              <button
                appButton
                variant="ghost"
                size="sm"
                (click)="showExplanations.set(!showExplanations())"
              >
                {{ showExplanations() ? 'Hide' : 'Show' }} Explanations
              </button>
            </div>

            <div class="flex flex-wrap gap-1.5">
              @for (pill of resultPills(); track pill.id) {
                <button type="button" [class]="pill.classes" (click)="currentIndex.set(pill.index)">
                  {{ pill.number }}
                </button>
              }
            </div>
          </div>

          @if (resultQuestion(); as question) {
            <div class="overflow-hidden rounded-xl border bg-card">
              <div class="flex items-center gap-3 border-b bg-muted/30 px-6 py-4">
                <span class="font-semibold">Q{{ currentIndex() + 1 }}</span>
                @if (question.domain) {
                  <span class="rounded bg-muted px-2 py-1 text-xs">{{ resultDomain() }}</span>
                }
                <div class="ml-auto flex items-center gap-2">
                  <span [class]="resultVerdictClasses()">
                    {{ question.is_correct ? '✓ Correct' : '✗ Wrong' }}
                  </span>
                  <button
                    type="button"
                    class="flex items-center gap-1.5 rounded-full bg-brand-100 px-3 py-1 text-xs font-semibold text-brand-800 transition-colors hover:bg-brand-100/70"
                    (click)="aiOpen.set(true)"
                  >
                    <svg [appIcon]="Sparkles" class="h-3 w-3"></svg>
                    AI Help
                  </button>
                </div>
              </div>

              <div class="space-y-4 p-6">
                @if (question.passage; as passage) {
                  <div class="mb-4 rounded-lg border-l-4 border-primary/30 bg-muted/40 p-4">
                    @if (passage.title) {
                      <p class="mb-2 text-xs font-semibold text-muted-foreground">
                        {{ passage.title }}
                      </p>
                    }
                    <app-rich-content [content]="passage.content" class="text-sm leading-relaxed" />
                  </div>
                }

                <app-rich-content [content]="question.question_text" class="text-lg" />

                <!-- Correct answer — always visible, which is what a grid-in needs -->
                <div [class]="answerLineClasses()">
                  @if (question.is_correct) {
                    <svg [appIcon]="Check" class="h-4 w-4 shrink-0 text-green-600"></svg>
                    <span>Your answer was correct</span>
                  } @else {
                    <svg [appIcon]="X" class="h-4 w-4 shrink-0 text-red-500"></svg>
                    <span>
                      Your answer: <strong>{{ question.user_answer ?? 'No answer' }}</strong> ·
                      Correct: <strong>{{ question.correct_answer.join(' / ') }}</strong>
                    </span>
                  }
                </div>

                @if (resultOptions(); as options) {
                  <div class="space-y-2">
                    @for (option of options; track option.id) {
                      <div [class]="option.rowClasses">
                        <span [class]="option.markerClasses">{{ option.id }}</span>
                        <div class="flex-1">
                          @if (option.imageUrl) {
                            <app-safe-image
                              [src]="option.imageUrl"
                              [alt]="option.imageAlt"
                              class="mb-2 rounded-lg border"
                              [style]="option.imageStyle"
                              fallbackClass="h-24 w-40 mb-2"
                            />
                          }
                          <app-rich-content [content]="option.text" />
                        </div>
                        <div class="flex items-center gap-2">
                          @if (option.isCorrect) {
                            <svg [appIcon]="Check" class="h-4 w-4 text-green-600"></svg>
                          }
                          @if (option.isUser && !option.isCorrect) {
                            <svg [appIcon]="X" class="h-4 w-4 text-red-500"></svg>
                          }
                          @if (option.isUser) {
                            <span class="text-xs text-muted-foreground">yours</span>
                          }
                        </div>
                      </div>
                    }
                  </div>
                }

                @if (showExplanations() && question.explanation) {
                  <div class="mt-4 rounded-lg border border-blue-200 bg-blue-50 p-4">
                    <div class="mb-2 flex items-center gap-2 text-blue-700">
                      <svg [appIcon]="Lightbulb" class="h-4 w-4"></svg>
                      <span class="font-semibold">Explanation</span>
                    </div>
                    <app-rich-content [content]="question.explanation" class="text-blue-900/80" />
                  </div>
                }

                @if (showExplanations()) {
                  @if (videoUrl(); as embed) {
                    <div class="mt-4 overflow-hidden rounded-xl border border-blue-200">
                      <iframe
                        width="100%"
                        height="315"
                        [src]="embed"
                        title="Video Explanation"
                        allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                        allowfullscreen
                        class="aspect-video w-full"
                      ></iframe>
                    </div>
                  }
                }
              </div>

              <div class="flex items-center justify-between border-t px-6 py-4">
                <button
                  appButton
                  variant="ghost"
                  [disabled]="currentIndex() === 0"
                  (click)="goPrev()"
                >
                  <svg [appIcon]="ChevronLeft" class="mr-1 h-4 w-4"></svg>
                  Previous
                </button>
                <span class="text-sm text-muted-foreground">
                  {{ currentIndex() + 1 }} of {{ data.questions.length }}
                </span>
                <button
                  appButton
                  variant="ghost"
                  [disabled]="currentIndex() >= data.questions.length - 1"
                  (click)="goNext(data.questions.length)"
                >
                  Next
                  <svg [appIcon]="ChevronRight" class="ml-1 h-4 w-4"></svg>
                </button>
              </div>
            </div>
          }

          <div class="flex gap-3">
            <button appButton variant="outline" class="flex-1" (click)="goDashboard()">
              <svg [appIcon]="Home" class="mr-2 h-4 w-4"></svg>
              Back to Dashboard
            </button>
            <button appButton class="btn-premium flex-1" (click)="practiceAgain()">
              <svg [appIcon]="Target" class="mr-2 h-4 w-4"></svg>
              Practice Again
            </button>
          </div>
        </div>

        @if (aiOpen()) {
          <div class="sticky top-4 hidden w-72 shrink-0 self-start lg:block">
            <app-ai-chat-panel
              [context]="aiContext()"
              class="h-[calc(100vh-5rem)]"
              (close)="aiOpen.set(false)"
            />
          </div>
        }
      </div>
    } @else {
      <!-- ── Practice view ─────────────────────────────────────────────── -->
      <div class="mx-auto max-w-4xl space-y-6">
        <div class="flex items-center justify-between">
          <div class="flex items-center gap-4">
            <button appButton variant="ghost" size="icon" (click)="goDashboard()">
              <svg [appIcon]="ArrowLeft" class="h-5 w-5"></svg>
            </button>
            <div>
              <h1 class="text-xl font-bold">Practice Drill</h1>
              <p class="text-sm text-muted-foreground">
                {{ answeredCount() }}/{{ totalQuestions() }} answered
              </p>
            </div>
          </div>
          <div class="flex items-center gap-3">
            <div [class]="clockClasses()">
              <svg [appIcon]="Clock" class="h-4 w-4"></svg>
              {{ clock() }}
            </div>
            @if (showCalculatorButton()) {
              <button
                appButton
                variant="outline"
                size="sm"
                [class]="calculatorOpen() ? 'bg-muted' : ''"
                (click)="calculatorOpen.set(!calculatorOpen())"
              >
                <svg [appIcon]="CalculatorIcon" class="mr-1.5 h-4 w-4"></svg>
                Calculator
              </button>
            }
            <button appButton class="btn-premium" [disabled]="submitting()" (click)="submitDrill()">
              {{ submitting() ? 'Submitting...' : 'Submit Drill' }}
            </button>
          </div>
        </div>

        <div class="h-2 overflow-hidden rounded-full bg-muted">
          <div class="h-full bg-primary transition-all" [style.width.%]="progress()"></div>
        </div>

        <div class="flex flex-wrap gap-1.5">
          @for (pill of practicePills(); track pill.id) {
            <button type="button" [class]="pill.classes" (click)="currentIndex.set(pill.index)">
              {{ pill.number }}
            </button>
          }
        </div>

        @if (currentQuestion(); as question) {
          <div class="overflow-hidden rounded-xl border bg-card">
            <div class="flex items-center gap-3 border-b bg-muted/30 px-6 py-4">
              <span class="font-semibold">Question {{ currentIndex() + 1 }}</span>
              @if (question.domain) {
                <span class="rounded bg-muted px-2 py-1 text-xs">{{ practiceDomain() }}</span>
              }
              @if (question.difficulty) {
                <span [class]="difficultyClasses()">{{ question.difficulty }}</span>
              }
            </div>

            <div class="space-y-4 p-6">
              @if (question.passage; as passage) {
                <div class="mb-4 rounded-lg border-l-4 border-primary/30 bg-muted/40 p-4">
                  @if (passage.title) {
                    <p class="mb-2 text-xs font-semibold text-muted-foreground">
                      {{ passage.title }}
                    </p>
                  }
                  <app-rich-content [content]="passage.content" class="text-sm leading-relaxed" />
                </div>
              }

              <app-rich-content [content]="question.question_text" class="text-lg" />

              @if (question.question_image_url) {
                <app-safe-image
                  [src]="imageUrl(question.question_image_url)"
                  alt=""
                  class="max-w-full rounded-lg"
                  fallbackClass="h-40 w-full"
                />
              }

              @if (practiceOptions(); as options) {
                <div class="space-y-2 pt-4">
                  @for (option of options; track option.id) {
                    <div class="flex items-center gap-2">
                      <button
                        type="button"
                        [class]="option.buttonClasses"
                        (click)="choose(question.id, option.id)"
                      >
                        <span [class]="option.markerClasses">{{ option.id }}</span>
                        <app-rich-content [content]="option.text" [class]="option.textClasses" />
                      </button>
                      <button
                        type="button"
                        [class]="option.crossClasses"
                        [title]="option.crossed ? 'Undo cross-out' : 'Cross out this option'"
                        (click)="toggleCrossOut(question.id, option.id)"
                      >
                        @if (option.crossed) {
                          <span class="text-[10px]">undo</span>
                        } @else {
                          <span class="line-through">{{ option.id }}</span>
                        }
                      </button>
                    </div>
                  }
                </div>
              } @else {
                <div class="space-y-3 pt-4">
                  <label class="block text-sm font-medium text-muted-foreground">Your Answer</label>
                  <input
                    type="text"
                    class="h-14 w-48 rounded-xl border-2 text-center font-mono text-2xl outline-none transition-all focus:border-primary focus:ring-2 focus:ring-primary/20"
                    placeholder="Enter answer"
                    [value]="answerFor(question.id)"
                    (input)="onGridIn(question.id, $event)"
                  />
                  <p class="text-xs text-muted-foreground">
                    Enter your numerical answer. Use "/" for fractions (e.g., 3/4)
                  </p>
                </div>
              }
            </div>

            <div class="flex items-center justify-between border-t px-6 py-4">
              <button
                appButton
                variant="ghost"
                [disabled]="currentIndex() === 0"
                (click)="goPrev()"
              >
                <svg [appIcon]="ChevronLeft" class="mr-1 h-4 w-4"></svg>
                Previous
              </button>
              <button
                appButton
                variant="ghost"
                [disabled]="currentIndex() >= totalQuestions() - 1"
                (click)="goNext(totalQuestions())"
              >
                Next
                <svg [appIcon]="ChevronRight" class="ml-1 h-4 w-4"></svg>
              </button>
            </div>
          </div>
        }

        <app-calculator [(open)]="calculatorOpen" />
      </div>
    }
  `,
  host: { class: 'contents' },
})
export class DrillPage {
  private readonly drills = inject(DrillService);
  private readonly toast = inject(ToastService);
  private readonly router = inject(Router);
  private readonly sanitizer = inject(DomSanitizer);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly ArrowLeft = ArrowLeft;
  protected readonly BarChart2 = BarChart2;
  protected readonly CalculatorIcon = CalculatorIcon;
  protected readonly Check = Check;
  protected readonly ChevronLeft = ChevronLeft;
  protected readonly ChevronRight = ChevronRight;
  protected readonly Clock = Clock;
  protected readonly Home = Home;
  protected readonly Lightbulb = Lightbulb;
  protected readonly Sparkles = Sparkles;
  protected readonly Target = Target;
  protected readonly X = X;

  protected readonly mode = signal<DrillMode>('practice');
  protected readonly session = signal<DrillSession | null>(null);
  protected readonly result = signal<DrillResult | null>(null);
  protected readonly currentIndex = signal(0);
  protected readonly answers = signal<Record<number, string>>({});
  protected readonly crossedOut = signal<Record<number, string[]>>({});
  protected readonly showExplanations = signal(true);
  protected readonly timeLeft = signal(30 * 60);
  protected readonly aiOpen = signal(false);
  protected readonly calculatorOpen = signal(false);
  protected readonly submitting = signal(false);

  private timer: ReturnType<typeof setInterval> | null = null;
  /** The clock fires the submit once; a stalled request must not queue a second one. */
  private autoSubmitted = false;

  protected readonly totalQuestions = computed(() => this.session()?.questions.length ?? 0);
  protected readonly answeredCount = computed(() => Object.keys(this.answers()).length);
  protected readonly progress = computed(() => {
    const total = this.totalQuestions();
    return total > 0 ? (this.answeredCount() / total) * 100 : 0;
  });
  protected readonly clock = computed(() => formatClock(this.timeLeft()));

  protected readonly currentQuestion = computed<DrillQuestion | undefined>(
    () => this.session()?.questions[this.currentIndex()],
  );
  protected readonly resultQuestion = computed<DrillQuestionResult | undefined>(
    () => this.result()?.questions[this.currentIndex()],
  );

  /** The result view only exists once a submission has come back. */
  protected readonly resultView = computed(() => (this.mode() === 'result' ? this.result() : null));

  protected readonly resultShellClasses = computed(() =>
    cn('flex items-start gap-6', !this.aiOpen() && 'mx-auto max-w-4xl'),
  );

  protected readonly scoreCardClasses = computed(() => {
    const accuracy = this.result()?.accuracy ?? 0;
    return cn(
      'rounded-2xl border-2 p-6 text-center',
      accuracy >= 80
        ? 'border-green-200 bg-green-50'
        : accuracy >= 60
          ? 'border-blue-200 bg-blue-50'
          : accuracy >= 40
            ? 'border-amber-200 bg-amber-50'
            : 'border-red-200 bg-red-50',
    );
  });

  protected readonly scoreNumberClasses = computed(() => {
    const accuracy = this.result()?.accuracy ?? 0;
    return cn(
      'mb-2 text-5xl font-bold',
      accuracy >= 80
        ? 'text-green-600'
        : accuracy >= 60
          ? 'text-blue-600'
          : accuracy >= 40
            ? 'text-amber-600'
            : 'text-red-600',
    );
  });

  /** Weakest domain first, on a copy — React sorted the response array in place. */
  protected readonly domainRows = computed(() =>
    [...(this.result()?.domain_breakdown ?? [])]
      .sort((a, b) => a.accuracy - b.accuracy)
      .map((row) => ({
        domain: row.domain,
        label: domainLabel(row.domain),
        correct: row.correct,
        total: row.total,
        accuracy: row.accuracy,
        rounded: Math.round(row.accuracy),
        valueClasses: cn(
          'font-semibold',
          row.accuracy >= 70
            ? 'text-green-600'
            : row.accuracy >= 50
              ? 'text-amber-600'
              : 'text-red-500',
        ),
        barClasses: cn(
          'h-full rounded-full',
          row.accuracy >= 70 ? 'bg-green-500' : row.accuracy >= 50 ? 'bg-amber-500' : 'bg-red-500',
        ),
      })),
  );

  protected readonly resultPills = computed(() =>
    (this.result()?.questions ?? []).map((question, index) => ({
      id: question.id,
      index,
      number: index + 1,
      classes: cn(
        'h-9 w-9 rounded-lg border-2 text-sm font-semibold transition-all',
        question.is_correct
          ? 'border-green-300 bg-green-50 text-green-700'
          : 'border-red-300 bg-red-50 text-red-600',
        this.currentIndex() === index && 'ring-2 ring-primary ring-offset-2',
      ),
    })),
  );

  protected readonly practicePills = computed(() => {
    const answers = this.answers();
    return (this.session()?.questions ?? []).map((question, index) => ({
      id: question.id,
      index,
      number: index + 1,
      classes: cn(
        'h-9 w-9 rounded-lg border-2 text-sm font-semibold transition-all',
        answers[question.id]
          ? 'border-primary bg-primary/10 text-primary'
          : 'border-border text-muted-foreground',
        this.currentIndex() === index && 'ring-2 ring-primary ring-offset-2',
      ),
    }));
  });

  protected readonly resultDomain = computed(() => {
    const domain = this.resultQuestion()?.domain;
    return domain ? domainLabel(domain) : '';
  });
  protected readonly practiceDomain = computed(() => {
    const domain = this.currentQuestion()?.domain;
    return domain ? domainLabel(domain) : '';
  });

  protected readonly difficultyClasses = computed(() => {
    const difficulty = this.currentQuestion()?.difficulty;
    return cn(
      'rounded px-2 py-1 text-xs',
      difficulty === 'easy' && 'bg-green-100 text-green-700',
      difficulty === 'medium' && 'bg-amber-100 text-amber-700',
      difficulty === 'hard' && 'bg-red-100 text-red-700',
    );
  });

  protected readonly resultVerdictClasses = computed(() =>
    cn(
      'rounded-full px-3 py-1 text-xs font-semibold',
      this.resultQuestion()?.is_correct ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-600',
    ),
  );

  protected readonly answerLineClasses = computed(() =>
    cn(
      'flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium',
      this.resultQuestion()?.is_correct
        ? 'border border-green-200 bg-green-50 text-green-800'
        : 'border border-red-200 bg-red-50 text-red-800',
    ),
  );

  protected readonly resultOptions = computed(() => {
    const question = this.resultQuestion();
    if (!question?.options) return null;
    return question.options.map((option) => {
      const isCorrect = question.correct_answer.includes(option.id);
      const isUser = question.user_answer === option.id;
      const plain = !isCorrect && !isUser;
      return {
        id: option.id,
        text: option.text,
        imageUrl: option.image_url ? getFullImageUrl(option.image_url) : null,
        imageAlt: option.image_alt || `Option ${option.id}`,
        imageStyle: optionImageStyle(option.image_width),
        isCorrect,
        isUser,
        rowClasses: cn(
          'flex items-center gap-3 rounded-lg border-2 p-3',
          isCorrect && 'border-green-300 bg-green-50',
          isUser && !isCorrect && 'border-red-300 bg-red-50',
          plain && 'border-border',
        ),
        markerClasses: cn(
          'flex h-8 w-8 items-center justify-center rounded-lg text-sm font-bold',
          isCorrect && 'bg-green-500 text-white',
          isUser && !isCorrect && 'bg-red-500 text-white',
          plain && 'bg-muted',
        ),
      };
    });
  });

  /** Null for a grid-in, which gets the free-text box instead. */
  protected readonly practiceOptions = computed(() => {
    const question = this.currentQuestion();
    if (!question) return null;
    if (question.question_type === 'student_produced_response') return null;
    if (!question.options || question.options.length === 0) return null;
    const selected = this.answers()[question.id];
    const crossed = this.crossedOut()[question.id] ?? [];
    return question.options.map((option) => {
      const isCrossed = crossed.includes(option.id);
      const isSelected = selected === option.id;
      return {
        id: option.id,
        text: option.text,
        crossed: isCrossed,
        buttonClasses: cn(
          'flex flex-1 items-center gap-3 rounded-lg border-2 p-4 text-left transition-all',
          isCrossed
            ? 'cursor-default border-border opacity-40'
            : isSelected
              ? 'border-primary bg-primary/5 hover:border-primary'
              : 'border-border hover:border-primary/50',
        ),
        markerClasses: cn(
          'flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-sm font-bold transition-all',
          isCrossed
            ? 'bg-muted text-muted-foreground line-through'
            : isSelected
              ? 'bg-primary text-primary-foreground'
              : 'bg-muted',
        ),
        textClasses: cn('flex-1', isCrossed && 'text-muted-foreground line-through'),
        crossClasses: cn(
          'flex h-8 w-8 shrink-0 items-center justify-center rounded-full border-2 text-xs font-bold transition-all',
          isCrossed
            ? 'border-muted-foreground/40 text-[10px] font-normal text-primary'
            : 'border-muted-foreground/40 text-muted-foreground hover:border-destructive/60 hover:text-destructive',
        ),
      };
    });
  });

  /** Math drills get Desmos; so does any mixed drill sitting on a math question. */
  protected readonly showCalculatorButton = computed(
    () =>
      this.session()?.section === 'math' || MATH_DOMAINS.has(this.currentQuestion()?.domain ?? ''),
  );

  protected readonly clockClasses = computed(() => {
    const left = this.timeLeft();
    return cn(
      'flex items-center gap-1.5 rounded-lg border px-3 py-1.5 font-mono text-sm font-semibold',
      left <= 60
        ? 'animate-pulse border-red-300 bg-red-50 text-red-600'
        : left <= 300
          ? 'border-amber-300 bg-amber-50 text-amber-600'
          : 'border-border bg-muted text-foreground',
    );
  });

  protected readonly videoUrl = computed<SafeResourceUrl | null>(() => {
    const url = this.resultQuestion()?.explanation_video_url;
    if (!url) return null;
    const embed = url
      .replace('watch?v=', 'embed/')
      .replace('youtu.be/', 'youtube.com/embed/')
      .split('&')[0];
    return this.sanitizer.bypassSecurityTrustResourceUrl(embed);
  });

  protected readonly aiContext = computed<QuestionContext>(() => {
    const question = this.resultQuestion();
    return {
      question_text: question?.question_text ?? '',
      options: question?.options,
      correct_answer: question?.correct_answer,
      explanation: question?.explanation,
      domain: question?.domain,
      user_answer: question?.user_answer,
      is_correct: question?.is_correct,
      passage_title: question?.passage?.title,
      passage_content: question?.passage?.content,
      question_image_url: question?.question_image_url,
    };
  });

  constructor() {
    // The drill is handed over in sessionStorage by whoever started it; without one there is
    // nothing to practise.
    const stored = sessionStorage.getItem('drill_session');
    if (stored) {
      try {
        const parsed = JSON.parse(stored) as DrillSession;
        this.session.set(parsed);
        this.timeLeft.set(calculateDrillTime(parsed));
        this.startTimer();
      } catch {
        void this.router.navigate(['/dashboard']);
      }
    } else {
      void this.router.navigate(['/dashboard']);
    }

    this.destroyRef.onDestroy(() => this.stopTimer());
  }

  protected imageUrl(url: string): string {
    return getFullImageUrl(url);
  }

  protected answerFor(questionId: number): string {
    return this.answers()[questionId] || '';
  }

  protected choose(questionId: number, optionId: string): void {
    if ((this.crossedOut()[questionId] ?? []).includes(optionId)) return;
    this.answers.update((answers) => ({ ...answers, [questionId]: optionId }));
  }

  protected onGridIn(questionId: number, event: Event): void {
    const value = (event.target as HTMLInputElement).value;
    this.answers.update((answers) => ({ ...answers, [questionId]: value }));
  }

  /** Crossing out the option you had picked clears the pick, as in Bluebook. */
  protected toggleCrossOut(questionId: number, optionId: string): void {
    const existing = this.crossedOut()[questionId] ?? [];
    const updated = existing.includes(optionId)
      ? existing.filter((id) => id !== optionId)
      : [...existing, optionId];
    if (updated.includes(optionId) && this.answers()[questionId] === optionId) {
      this.answers.update((answers) => ({ ...answers, [questionId]: '' }));
    }
    this.crossedOut.update((crossed) => ({ ...crossed, [questionId]: updated }));
  }

  protected goPrev(): void {
    this.currentIndex.update((i) => Math.max(0, i - 1));
  }

  protected goNext(total: number): void {
    this.currentIndex.update((i) => Math.min(total - 1, i + 1));
  }

  protected goDashboard(): void {
    void this.router.navigate(['/dashboard']);
  }

  /** React reset the state and then navigated away anyway; a new drill is configured there. */
  protected practiceAgain(): void {
    this.mode.set('practice');
    this.result.set(null);
    this.answers.set({});
    this.currentIndex.set(0);
    void this.router.navigate(['/dashboard']);
  }

  protected submitDrill(): void {
    const session = this.session();
    if (!session || this.submitting()) return;
    const answers = this.answers();
    const payload: DrillAnswer[] = session.questions.map((question) => ({
      question_id: question.id,
      answer: answers[question.id] || null,
    }));
    this.submitting.set(true);
    this.drills
      .submitDrill(payload)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (data) => {
          this.submitting.set(false);
          this.stopTimer();
          this.result.set(data);
          this.mode.set('result');
          this.currentIndex.set(0);
          sessionStorage.removeItem('drill_session');
        },
        error: () => {
          this.submitting.set(false);
          this.toast.toast({
            variant: 'destructive',
            title: 'Submission failed',
            description: 'Please try again.',
          });
        },
      });
  }

  private startTimer(): void {
    this.stopTimer();
    this.timer = setInterval(() => {
      const left = this.timeLeft();
      if (left <= 1) {
        this.timeLeft.set(0);
        this.stopTimer();
        this.onTimeUp();
        return;
      }
      this.timeLeft.set(left - 1);
    }, 1000);
  }

  private onTimeUp(): void {
    if (this.autoSubmitted || this.mode() !== 'practice' || !this.session()) return;
    this.autoSubmitted = true;
    this.toast.toast({ title: 'Time is up!', description: 'Drill submitted automatically.' });
    this.submitDrill();
  }

  private stopTimer(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }
}

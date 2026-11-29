import { Component, computed, input, output } from '@angular/core';
import { BarChart2, Check, ChevronRight, Target, X, Zap } from 'lucide';
import type { ModuleDomainBreakdown, QuestionResult, SubmitModuleResponse } from '@core/exam';
import { Button, Icon } from '@ui';
import { cn } from '../../lib/utils';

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

/**
 * Port of frontend/src/components/features/exam/ModuleResultScreen.tsx — the card between
 * two modules: how the one just submitted went.
 *
 * React took an optional `onReviewAnswers` callback and hid the "Review All" button when it
 * was absent; ExamPage never passed one. Here that is `showReviewAll`, defaulting to false,
 * so the rendered DOM is the same.
 */
@Component({
  selector: 'app-module-result-screen',
  imports: [Button, Icon],
  template: `
    <div class="min-h-screen bg-gradient-to-b from-muted/30 to-background flex items-center justify-center p-4">
      <div class="w-full max-w-2xl space-y-6 animate-fade-in">
        <!-- Header -->
        <div class="text-center space-y-2">
          <div
            class="inline-flex items-center gap-2 px-3 py-1.5 bg-primary/10 rounded-full text-sm font-medium text-primary"
          >
            <svg [appIcon]="BarChart2" class="w-4 h-4"></svg>
            {{ sectionLabel() }} • {{ moduleLabel() }}
          </div>
          <h1 class="text-3xl font-bold tracking-tight">Module Complete!</h1>
        </div>

        <!-- Score -->
        <div [class]="cn('rounded-2xl border-2 p-8 text-center', performance().bg)">
          <div [class]="cn('text-6xl font-bold tracking-tight mb-2', performance().color)">{{ accuracy() }}%</div>
          <div [class]="cn('text-lg font-semibold mb-4', performance().color)">{{ performance().label }}</div>

          <div class="flex justify-center gap-8 text-sm">
            <div class="flex items-center gap-2">
              <div class="w-8 h-8 rounded-full bg-green-500 text-white flex items-center justify-center">
                <svg [appIcon]="Check" class="w-4 h-4"></svg>
              </div>
              <div class="text-left">
                <div class="font-bold text-lg">{{ correctCount() }}</div>
                <div class="text-muted-foreground text-xs">Correct</div>
              </div>
            </div>
            <div class="flex items-center gap-2">
              <div class="w-8 h-8 rounded-full bg-red-500 text-white flex items-center justify-center">
                <svg [appIcon]="X" class="w-4 h-4"></svg>
              </div>
              <div class="text-left">
                <div class="font-bold text-lg">{{ incorrectCount() }}</div>
                <div class="text-muted-foreground text-xs">Wrong</div>
              </div>
            </div>
            @if (skippedCount() > 0) {
              <div class="flex items-center gap-2">
                <div
                  class="w-8 h-8 rounded-full bg-muted text-muted-foreground flex items-center justify-center font-bold"
                >
                  —
                </div>
                <div class="text-left">
                  <div class="font-bold text-lg">{{ skippedCount() }}</div>
                  <div class="text-muted-foreground text-xs">Skipped</div>
                </div>
              </div>
            }
          </div>
        </div>

        <!-- Domains -->
        @if (domains().length > 0) {
          <div class="bg-card rounded-2xl border p-6 space-y-4">
            <div class="flex items-center gap-2 text-sm font-semibold text-foreground">
              <svg [appIcon]="Target" class="w-4 h-4 text-primary"></svg>
              Performance by Domain
            </div>
            <div class="space-y-3">
              @for (domain of domains(); track domain.domain) {
                <div class="space-y-1.5">
                  <div class="flex justify-between text-sm">
                    <span class="text-muted-foreground">{{ domainLabel(domain.domain) }}</span>
                    <span [class]="domainTextClasses(domain.accuracy)">
                      {{ domain.correct }}/{{ domain.total }} ({{ round(domain.accuracy) }}%)
                    </span>
                  </div>
                  <div class="h-2 rounded-full bg-muted overflow-hidden">
                    <div [class]="domainBarClasses(domain.accuracy)" [style.width.%]="domain.accuracy"></div>
                  </div>
                </div>
              }
            </div>
          </div>
        }

        <!-- Question summary -->
        <div class="bg-card rounded-2xl border p-6 space-y-4">
          <div class="flex items-center justify-between">
            <div class="flex items-center gap-2 text-sm font-semibold text-foreground">
              <svg [appIcon]="Zap" class="w-4 h-4 text-primary"></svg>
              Question Summary
            </div>
            @if (showReviewAll()) {
              <button appButton variant="ghost" size="sm" (click)="reviewAnswers.emit()">
                Review All
                <svg [appIcon]="ChevronRight" class="w-4 h-4 ml-1"></svg>
              </button>
            }
          </div>
          <div class="flex flex-wrap gap-1.5">
            @for (question of result().question_results; track question.id; let i = $index) {
              <div [class]="questionChipClasses(question)">{{ i + 1 }}</div>
            }
          </div>
          <div class="flex gap-4 text-xs text-muted-foreground">
            <span class="flex items-center gap-1"><span class="w-3 h-3 rounded bg-green-500"></span> Correct</span>
            <span class="flex items-center gap-1"><span class="w-3 h-3 rounded bg-red-500"></span> Wrong</span>
            <span class="flex items-center gap-1"><span class="w-3 h-3 rounded bg-muted border"></span> Skipped</span>
          </div>
        </div>

        <!-- Actions -->
        <div class="flex flex-col sm:flex-row gap-3">
          <button
            appButton
            class="flex-1 h-12 text-base btn-premium"
            [disabled]="loading()"
            (click)="continueExam.emit()"
          >
            {{ loading() ? 'Loading...' : result().test_completed ? 'View Final Results' : 'Continue to Next Module' }}
            <svg [appIcon]="ChevronRight" class="w-5 h-5 ml-2"></svg>
          </button>
        </div>
      </div>
    </div>
  `,
  host: { class: 'contents' },
})
export class ModuleResultScreen {
  readonly result = input.required<SubmitModuleResponse>();
  readonly loading = input(false);
  readonly showReviewAll = input(false);
  readonly continueExam = output<void>();
  readonly reviewAnswers = output<void>();

  protected readonly cn = cn;
  protected readonly round = Math.round;

  protected readonly BarChart2 = BarChart2;
  protected readonly Check = Check;
  protected readonly X = X;
  protected readonly Target = Target;
  protected readonly Zap = Zap;
  protected readonly ChevronRight = ChevronRight;

  protected readonly accuracy = computed(() => {
    const score = this.result().module_score;
    return score.total > 0 ? Math.round((score.correct / score.total) * 100) : 0;
  });

  protected readonly sectionLabel = computed(() =>
    this.result().section === 'reading_writing' ? 'Reading & Writing' : 'Math',
  );
  protected readonly moduleLabel = computed(() =>
    this.result().module_type === 'module_1' ? 'Module 1' : 'Module 2',
  );

  protected readonly correctCount = computed(
    () => this.result().question_results.filter((q) => q.is_correct).length,
  );
  protected readonly incorrectCount = computed(
    () => this.result().question_results.filter((q) => !q.is_correct && q.user_answer !== null).length,
  );
  protected readonly skippedCount = computed(
    () => this.result().question_results.filter((q) => q.user_answer === null).length,
  );

  /** Weakest domain first, as in React — but on a copy, so the response is not mutated. */
  protected readonly domains = computed(() =>
    [...this.result().domain_breakdown].sort((a, b) => a.accuracy - b.accuracy),
  );

  protected readonly performance = computed(() => {
    const accuracy = this.accuracy();
    if (accuracy >= 80) return { label: 'Excellent!', color: 'text-green-600', bg: 'bg-green-50 border-green-200' };
    if (accuracy >= 60) return { label: 'Good Job!', color: 'text-blue-600', bg: 'bg-blue-50 border-blue-200' };
    if (accuracy >= 40)
      return { label: 'Keep Practicing', color: 'text-amber-600', bg: 'bg-amber-50 border-amber-200' };
    return { label: 'Room to Improve', color: 'text-red-600', bg: 'bg-red-50 border-red-200' };
  });

  protected domainLabel(domain: ModuleDomainBreakdown['domain']): string {
    return DOMAIN_LABELS[domain] || domain;
  }

  protected domainTextClasses(accuracy: number): string {
    return cn(
      'font-semibold',
      accuracy >= 70 ? 'text-green-600' : accuracy >= 50 ? 'text-amber-600' : 'text-red-500',
    );
  }

  protected domainBarClasses(accuracy: number): string {
    return cn(
      'h-full rounded-full transition-all',
      accuracy >= 70 ? 'bg-green-500' : accuracy >= 50 ? 'bg-amber-500' : 'bg-red-500',
    );
  }

  protected questionChipClasses(question: QuestionResult): string {
    return cn(
      'w-9 h-9 rounded-lg flex items-center justify-center text-sm font-semibold border-2 transition-all',
      question.is_correct && 'bg-green-50 border-green-300 text-green-700',
      !question.is_correct && question.user_answer !== null && 'bg-red-50 border-red-300 text-red-600',
      question.user_answer === null && 'bg-muted border-border text-muted-foreground',
    );
  }
}

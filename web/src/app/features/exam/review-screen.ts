import { Component, DestroyRef, computed, inject, input, output, signal } from '@angular/core';
import { AlertCircle, ArrowLeft, CheckCircle2, ChevronRight, Circle, Flag, Loader2 } from 'lucide';
import { ExamStore } from '@core/exam';
import { Button, DIALOG, Icon } from '@ui';
import { cn } from '../../lib/utils';

/**
 * Port of frontend/src/components/features/exam/ReviewScreen.tsx — "Check Your Work": the
 * last screen of a module, with its own header, footer and clock.
 *
 * It runs a second one-second `tickTimer` interval of its own, as React did: the exam header
 * is not mounted while this screen is up, so without it the module clock would stop.
 */
@Component({
  selector: 'app-review-screen',
  imports: [Button, Icon, ...DIALOG],
  template: `
    @if (store.currentModule(); as module) {
      <div class="exam-container bg-slate-50">
        <!-- Header -->
        <header class="exam-header">
          <div class="flex items-center gap-4">
            <button appButton variant="ghost" size="sm" class="text-white hover:bg-white/10 gap-2" (click)="close.emit()">
              <svg [appIcon]="ArrowLeft" class="w-4 h-4"></svg>
              Back to Questions
            </button>
            <div class="h-6 w-px bg-white/20"></div>
            <div>
              <div class="text-sm font-medium">
                {{
                  module.section === 'reading_writing' ? 'Section 1: Reading and Writing' : 'Section 2: Math'
                }}
              </div>
              <div class="text-xs text-white/60">{{ module.module === 'module_1' ? 'Module 1' : 'Module 2' }}</div>
            </div>
          </div>

          <div class="flex items-center gap-2 bg-white/10 rounded-full px-4 py-1.5">
            <span [class]="timerClasses()">{{ formattedTime() }}</span>
          </div>

          <!-- Spacer, so the timer stays centred -->
          <div class="w-32"></div>
        </header>

        <!-- Main -->
        <main class="flex-1 overflow-y-auto">
          <div class="max-w-4xl mx-auto p-8">
            <div class="text-center mb-8">
              <h1 class="text-2xl font-bold text-slate-900">Check Your Work</h1>
              <p class="text-muted-foreground mt-2">
                Review your answers before submitting. Click any question to return to it.
              </p>
            </div>

            <!-- Stats -->
            <div class="grid grid-cols-3 gap-4 mb-8">
              <div class="bg-white rounded-xl p-6 border shadow-sm text-center">
                <div class="flex items-center justify-center gap-2 mb-2">
                  <svg [appIcon]="CheckCircle2" class="w-5 h-5 text-green-600"></svg>
                  <span class="text-sm font-medium text-green-600">Answered</span>
                </div>
                <div class="text-3xl font-bold text-slate-900">{{ answeredCount() }}</div>
                <div class="text-sm text-muted-foreground">of {{ totalQuestions() }}</div>
              </div>

              <div class="bg-white rounded-xl p-6 border shadow-sm text-center">
                <div class="flex items-center justify-center gap-2 mb-2">
                  <svg [appIcon]="Circle" class="w-5 h-5 text-slate-400"></svg>
                  <span class="text-sm font-medium text-slate-600">Unanswered</span>
                </div>
                <div class="text-3xl font-bold text-slate-900">{{ unansweredCount() }}</div>
                <div class="text-sm text-muted-foreground">questions</div>
              </div>

              <div class="bg-white rounded-xl p-6 border shadow-sm text-center">
                <div class="flex items-center justify-center gap-2 mb-2">
                  <svg [appIcon]="Flag" class="w-5 h-5 text-red-500 fill-current"></svg>
                  <span class="text-sm font-medium text-red-600">For Review</span>
                </div>
                <div class="text-3xl font-bold text-slate-900">{{ flaggedCount() }}</div>
                <div class="text-sm text-muted-foreground">flagged</div>
              </div>
            </div>

            <!-- Question grid -->
            <div class="bg-white rounded-xl border shadow-sm p-6 mb-8">
              <h2 class="font-semibold text-lg mb-4">Question Overview</h2>
              <div class="grid grid-cols-9 sm:grid-cols-10 md:grid-cols-14 gap-2">
                @for (item of items(); track item.id) {
                  <button
                    type="button"
                    [class]="itemClasses(item)"
                    [title]="
                      'Question ' +
                      (item.index + 1) +
                      (item.isAnswered ? ' - Answered' : ' - Unanswered') +
                      (item.isFlagged ? ' - Flagged' : '')
                    "
                    (click)="goTo(item.index)"
                  >
                    {{ item.index + 1 }}
                  </button>
                }
              </div>

              <!-- Legend -->
              <div
                class="flex items-center justify-center gap-6 mt-6 pt-6 border-t text-sm text-muted-foreground"
              >
                <div class="flex items-center gap-2">
                  <div class="w-5 h-5 rounded border-2 bg-[hsl(var(--exam-header))]"></div>
                  <span>Answered</span>
                </div>
                <div class="flex items-center gap-2">
                  <div class="w-5 h-5 rounded border-2"></div>
                  <span>Unanswered</span>
                </div>
                <div class="flex items-center gap-2">
                  <div class="w-5 h-5 rounded border-2 relative">
                    <div class="absolute -top-1 -right-1 w-2.5 h-2.5 bg-red-500 rounded-full"></div>
                  </div>
                  <span>For Review</span>
                </div>
              </div>
            </div>

            @if (unansweredCount() > 0) {
              <div class="bg-amber-50 border border-amber-200 rounded-xl p-6 mb-8">
                <div class="flex items-start gap-3">
                  <svg [appIcon]="AlertCircle" class="w-5 h-5 text-amber-600 mt-0.5 shrink-0"></svg>
                  <div>
                    <h3 class="font-semibold text-amber-900">Unanswered Questions</h3>
                    <p class="text-sm text-amber-700 mt-1">
                      Questions {{ unansweredList() }} have not been answered.
                    </p>
                  </div>
                </div>
              </div>
            }

            @if (flaggedCount() > 0) {
              <div class="bg-red-50 border border-red-200 rounded-xl p-6 mb-8">
                <div class="flex items-start gap-3">
                  <svg [appIcon]="Flag" class="w-5 h-5 text-red-600 fill-current mt-0.5 shrink-0"></svg>
                  <div>
                    <h3 class="font-semibold text-red-900">Flagged for Review</h3>
                    <p class="text-sm text-red-700 mt-1">
                      Questions {{ flaggedList() }} are flagged for review.
                    </p>
                  </div>
                </div>
              </div>
            }
          </div>
        </main>

        <!-- Footer -->
        <footer class="exam-footer">
          <button appButton variant="outline" class="rounded-full px-6" (click)="close.emit()">
            <svg [appIcon]="ArrowLeft" class="w-4 h-4 mr-2"></svg>
            Return to Questions
          </button>

          <div class="text-sm text-muted-foreground">
            {{ answeredCount() }} of {{ totalQuestions() }} answered
          </div>

          <button
            appButton
            class="rounded-full px-6 bg-[hsl(var(--exam-highlight))] hover:bg-[hsl(var(--exam-highlight))]/90"
            [disabled]="submitting()"
            (click)="onSubmitClick()"
          >
            @if (submitting()) {
              <svg [appIcon]="Loader2" class="w-4 h-4 mr-2 animate-spin"></svg>
              Submitting...
            } @else {
              Submit Module
              <svg [appIcon]="ChevronRight" class="w-4 h-4 ml-2"></svg>
            }
          </button>
        </footer>

        <!-- Submit confirmation -->
        <app-dialog [(open)]="confirmOpen" class="sm:max-w-md">
          <div appDialogHeader>
            <h2 appDialogTitle class="flex items-center gap-2">
              <svg [appIcon]="AlertCircle" class="w-5 h-5 text-amber-500"></svg>
              Submit Module?
            </h2>
            <div appDialogDescription>
              <div class="space-y-3 pt-4">
                @if (unansweredCount() > 0) {
                  <div class="flex items-center gap-2 p-3 bg-amber-50 rounded-lg text-amber-800">
                    <svg [appIcon]="AlertCircle" class="w-4 h-4 shrink-0"></svg>
                    <span>
                      You have <strong>{{ unansweredCount() }}</strong> unanswered
                      {{ unansweredCount() === 1 ? 'question' : 'questions' }}.
                    </span>
                  </div>
                }
                @if (flaggedCount() > 0) {
                  <div class="flex items-center gap-2 p-3 bg-red-50 rounded-lg text-red-800">
                    <svg [appIcon]="Flag" class="w-4 h-4 shrink-0 fill-current"></svg>
                    <span>
                      You have <strong>{{ flaggedCount() }}</strong>
                      {{ flaggedCount() === 1 ? 'question' : 'questions' }} marked for review.
                    </span>
                  </div>
                }
                <p class="text-muted-foreground text-sm">
                  Are you sure you want to submit this module? You cannot go back after submitting.
                </p>
              </div>
            </div>
          </div>

          <div appDialogFooter class="gap-2 sm:gap-0">
            <button appButton variant="outline" (click)="confirmOpen.set(false)">Continue Testing</button>
            <button
              appButton
              class="bg-[hsl(var(--exam-highlight))] hover:bg-[hsl(var(--exam-highlight))]/90"
              [disabled]="submitting()"
              (click)="confirmSubmit()"
            >
              @if (submitting()) {
                <svg [appIcon]="Loader2" class="w-4 h-4 mr-2 animate-spin"></svg>
                Submitting...
              } @else {
                Submit Module
              }
            </button>
          </div>
        </app-dialog>
      </div>
    }
  `,
  host: { class: 'contents' },
})
export class ReviewScreen {
  readonly submitting = input(false);
  readonly close = output<void>();
  readonly submit = output<void>();

  protected readonly store = inject(ExamStore);

  protected readonly ArrowLeft = ArrowLeft;
  protected readonly CheckCircle2 = CheckCircle2;
  protected readonly Circle = Circle;
  protected readonly Flag = Flag;
  protected readonly AlertCircle = AlertCircle;
  protected readonly Loader2 = Loader2;
  protected readonly ChevronRight = ChevronRight;

  protected readonly confirmOpen = signal(false);

  protected readonly items = computed(() => {
    const answers = this.store.answers();
    const flags = this.store.flags();
    const current = this.store.currentQuestionIndex();
    return this.store.questions().map((question, index) => ({
      id: question.id,
      index,
      isAnswered: !!answers[question.id],
      isFlagged: !!flags[question.id],
      isCurrent: index === current,
    }));
  });

  protected readonly totalQuestions = computed(() => this.items().length);
  protected readonly answeredCount = computed(() => this.items().filter((i) => i.isAnswered).length);
  protected readonly flaggedCount = computed(() => this.items().filter((i) => i.isFlagged).length);
  protected readonly unansweredCount = computed(() => this.totalQuestions() - this.answeredCount());

  protected readonly unansweredList = computed(() =>
    this.items()
      .filter((i) => !i.isAnswered)
      .map((i) => i.index + 1)
      .join(', '),
  );
  protected readonly flaggedList = computed(() =>
    this.items()
      .filter((i) => i.isFlagged)
      .map((i) => i.index + 1)
      .join(', '),
  );

  protected readonly formattedTime = computed(() => {
    const seconds = this.store.timeLeft();
    return `${Math.floor(seconds / 60)}:${(seconds % 60).toString().padStart(2, '0')}`;
  });
  protected readonly timerClasses = computed(() => {
    const left = this.store.timeLeft();
    return cn('exam-timer', left <= 60 && 'critical', left > 60 && left <= 300 && 'warning');
  });

  constructor() {
    const timer = setInterval(() => this.store.tickTimer(), 1000);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  protected itemClasses(item: { isAnswered: boolean; isFlagged: boolean; isCurrent: boolean }): string {
    return cn(
      'exam-navigator-item hover:scale-105 transition-transform',
      item.isAnswered && 'answered',
      item.isFlagged && 'flagged',
      item.isCurrent && 'current',
    );
  }

  protected goTo(index: number): void {
    this.store.setQuestionIndex(index);
    this.close.emit();
  }

  protected onSubmitClick(): void {
    if (this.unansweredCount() > 0 || this.flaggedCount() > 0) {
      this.confirmOpen.set(true);
    } else {
      this.submit.emit();
    }
  }

  protected confirmSubmit(): void {
    this.confirmOpen.set(false);
    this.submit.emit();
  }
}

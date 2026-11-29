import { Component, computed, inject, input, output, signal } from '@angular/core';
import { ChevronLeft, ChevronUp, Flag } from 'lucide';
import { AuthStore } from '@core/auth';
import { ExamStore } from '@core/exam';
import { BugReport } from '@core/support';
import { Icon } from '@ui';
import { cn } from '../../lib/utils';
import { QuestionNavigator } from './question-navigator';

/**
 * The live exam's footer, laid out like Bluebook: the pupil's name on the left, the
 * "Question N of M" pill in the centre that opens the navigator above it, and Back / Next on
 * the right. On the last question Next goes to the review page, as Bluebook's does. Beside the
 * name, "Report a bug" opens Domla's report form — the only thing Domla does during a test.
 */
@Component({
  selector: 'app-exam-footer',
  imports: [Icon, QuestionNavigator],
  template: `
    <footer class="bb-chrome bb-footer select-none">
      <div class="min-w-0 flex items-center gap-2">
        <span class="min-w-0 font-bold text-sm sm:text-base truncate">{{ auth.user()?.full_name || 'Student' }}</span>
        @if (auth.isAuthenticated()) {
          <button
            type="button"
            class="bb-pill-outline shrink-0 inline-flex items-center gap-1"
            aria-label="Report a bug"
            title="Report a bug (not for help with answers)"
            (click)="bugReport.open()"
          >
            <svg [appIcon]="Flag" class="w-3.5 h-3.5"></svg>
            <span class="hidden md:inline">Report a bug</span>
          </button>
        }
      </div>

      <button
        type="button"
        class="bb-nav-pill"
        aria-haspopup="dialog"
        [attr.aria-expanded]="navigatorOpen()"
        (click)="navigatorOpen.set(!navigatorOpen())"
      >
        <span class="hidden sm:inline">Question {{ store.currentQuestionIndex() + 1 }} of {{ totalQuestions() }}</span>
        <span class="sm:hidden">{{ store.currentQuestionIndex() + 1 }} / {{ totalQuestions() }}</span>
        <svg
          [appIcon]="ChevronUp"
          [class]="cn('w-4 h-4 transition-transform', navigatorOpen() && 'rotate-180')"
        ></svg>
      </button>

      <div class="flex items-center justify-end gap-1.5 sm:gap-2">
        @if (store.currentQuestionIndex() > 0) {
          <button type="button" class="bb-btn" aria-label="Back" (click)="prev.emit()">
            <svg [appIcon]="ChevronLeft" class="w-4 h-4 sm:hidden"></svg>
            <span class="hidden sm:inline">Back</span>
          </button>
        }
        @if (isLastQuestion()) {
          <button type="button" class="bb-btn" (click)="goToReview.emit()">Next</button>
        } @else {
          <button type="button" class="bb-btn" (click)="next.emit()">Next</button>
        }
      </div>
    </footer>

    <app-question-navigator [(open)]="navigatorOpen" (goToReview)="goToReview.emit()" />
  `,
  host: { class: 'contents' },
})
export class ExamFooter {
  readonly isLastQuestion = input(false);
  readonly next = output<void>();
  readonly prev = output<void>();
  readonly goToReview = output<void>();

  protected readonly store = inject(ExamStore);
  protected readonly auth = inject(AuthStore);
  protected readonly bugReport = inject(BugReport);
  protected readonly cn = cn;
  protected readonly ChevronLeft = ChevronLeft;
  protected readonly ChevronUp = ChevronUp;
  protected readonly Flag = Flag;

  protected readonly navigatorOpen = signal(false);
  protected readonly totalQuestions = computed(() => this.store.questions().length);
}

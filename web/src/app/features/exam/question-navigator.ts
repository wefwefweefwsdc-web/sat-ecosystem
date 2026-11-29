import { Component, computed, inject, model, output } from '@angular/core';
import { Bookmark, MapPin, X } from 'lucide';
import { ExamStore } from '@core/exam';
import { Icon } from '@ui';
import { cn } from '../../lib/utils';

/**
 * The Bluebook-style question navigator: a panel that rises above the footer's
 * "Question N of M" pill, one dashed box per question — solid once answered, a pin over the
 * current one, a bookmark on those marked for review. Clicking a box jumps there and closes.
 */
@Component({
  selector: 'app-question-navigator',
  imports: [Icon],
  template: `
    @if (open() && store.currentModule()) {
      <div class="fixed inset-0 z-40" aria-hidden="true" (click)="open.set(false)"></div>
      <div class="fixed inset-x-0 bottom-[4.75rem] z-50 flex justify-center px-4 pointer-events-none">
        <div class="bb-nav-panel pointer-events-auto w-full max-w-[560px]" role="dialog" aria-label="Question navigator">
          <div class="flex items-center justify-between gap-4 px-5 pt-4 pb-3">
            <h2 class="text-base font-bold">{{ title() }}</h2>
            <button
              type="button"
              class="p-1.5 rounded-md hover:bg-black/5"
              aria-label="Close navigator"
              (click)="open.set(false)"
            >
              <svg [appIcon]="X" class="w-5 h-5"></svg>
            </button>
          </div>

          <div class="bb-nav-legend flex flex-wrap items-center justify-center gap-x-6 gap-y-2 px-5 py-2.5 text-sm">
            <span class="flex items-center gap-1.5"><svg [appIcon]="MapPin" class="w-4 h-4"></svg> Current</span>
            <span class="flex items-center gap-1.5"><span class="bb-legend-box"></span> Unanswered</span>
            <span class="flex items-center gap-1.5">
              <svg [appIcon]="Bookmark" class="w-4 h-4 text-red-600 fill-current"></svg> For Review
            </span>
          </div>

          <div class="bb-nav-grid">
            @for (item of items(); track item.id) {
              <button
                type="button"
                [class]="boxClasses(item)"
                [attr.aria-current]="item.isCurrent ? 'step' : null"
                [attr.aria-label]="
                  'Question ' +
                  (item.index + 1) +
                  (item.isAnswered ? ', answered' : ', unanswered') +
                  (item.isFlagged ? ', marked for review' : '')
                "
                (click)="goTo(item.index)"
              >
                @if (item.isCurrent) {
                  <svg [appIcon]="MapPin" class="bb-nav-pin"></svg>
                }
                {{ item.index + 1 }}
                @if (item.isFlagged) {
                  <svg [appIcon]="Bookmark" class="bb-nav-flag"></svg>
                }
              </button>
            }
          </div>

          <div class="flex justify-center px-5 pb-5">
            <button type="button" class="bb-review-btn" (click)="onReview()">Go to Review Page</button>
          </div>
        </div>
      </div>
    }
  `,
  host: { class: 'contents', '(document:keydown.escape)': 'open.set(false)' },
})
export class QuestionNavigator {
  readonly open = model(false);
  readonly goToReview = output<void>();

  protected readonly store = inject(ExamStore);
  protected readonly X = X;
  protected readonly MapPin = MapPin;
  protected readonly Bookmark = Bookmark;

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

  protected readonly title = computed(() => {
    const module = this.store.currentModule();
    if (!module) return '';
    const n = module.module === 'module_1' ? 1 : 2;
    return module.section === 'reading_writing'
      ? `Section 1, Module ${n}: Reading and Writing Questions`
      : `Section 2, Module ${n}: Math Questions`;
  });

  protected boxClasses(item: { isAnswered: boolean; isCurrent: boolean }): string {
    return cn('bb-nav-box', item.isAnswered && 'answered', item.isCurrent && 'current');
  }

  protected goTo(index: number): void {
    this.store.setQuestionIndex(index);
    this.open.set(false);
  }

  protected onReview(): void {
    this.open.set(false);
    this.goToReview.emit();
  }
}

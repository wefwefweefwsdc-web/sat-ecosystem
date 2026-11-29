import {
  Component,
  DestroyRef,
  ElementRef,
  computed,
  inject,
  input,
  signal,
  viewChild,
} from '@angular/core';
import { BookOpen, Bookmark, ChevronLeft, ChevronRight, Maximize2, X } from 'lucide';
import { ExamStore, type QuestionStudentView } from '@core/exam';
import { Button, Icon, RichContent, SafeImage } from '@ui';
import { cn, getFullImageUrl } from '../../lib/utils';
import { optionImageStyle } from '@lib/option-image';
import { HighlightRoot } from './highlighter';
import { HighlightToolbar } from './highlight-toolbar';

/** Keys that may be pressed in the grid-in box even though they are not digits. */
const GRID_IN_CONTROL_KEYS = ['Backspace', 'Delete', 'ArrowLeft', 'ArrowRight', 'Tab'];

/**
 * What a grid-in box keeps of what was typed. The box opens the phone's full keyboard, because the
 * numbers-only keypad (inputmode="decimal") has no minus or slash on iPhone or Samsung, and an
 * Android keyboard sends keydown as "Unidentified", so the key filter cannot be the only check.
 * A comma is taken as a decimal point and a typographic minus or dash as "-".
 */
function cleanGridIn(raw: string): string {
  return raw
    .replace(/,/g, '.')
    .replace(/[−–—]/g, '-')
    .replace(/[^0-9./-]/g, '')
    .slice(0, 6);
}

/**
 * The Bluebook split pane: passage on the left, question on the right, a draggable divider with
 * a black handle between them. The question side opens with Bluebook's grey bar (number box,
 * Mark for Review, the ABC eliminator), then the stem and the bordered option cards; with the
 * eliminator on, each card gets a crossed-out letter beside it.
 *
 * The pane width is a signal bound to `style.width.%`, exactly as React bound it to state:
 * unlike the calculator's drag, this one is cheap (two elements, no iframe) and the React
 * original re-rendered on every mousemove too, so the behaviour matches without a
 * direct-to-DOM shortcut.
 */
@Component({
  selector: 'app-question-viewer',
  imports: [Button, Icon, RichContent, SafeImage, HighlightRoot, HighlightToolbar],
  template: `
    @if (passageFullscreen() && passage(); as full) {
      <!-- Fullscreen passage -->
      <div class="fixed inset-0 z-50 bg-background flex flex-col">
        <div class="flex items-center justify-between px-6 py-4 border-b bg-muted/30 shrink-0">
          <div class="flex items-center gap-3">
            <svg [appIcon]="BookOpen" class="w-5 h-5 text-blue-600"></svg>
            <span class="font-semibold">Passage</span>
            @if (full.title) {
              <span class="text-muted-foreground">•</span>
              <span class="text-muted-foreground">{{ full.title }}</span>
            }
          </div>
          <button appButton variant="outline" size="sm" (click)="passageFullscreen.set(false)">
            <svg [appIcon]="X" class="w-4 h-4 mr-2"></svg>
            Close
          </button>
        </div>

        <div class="flex-1 overflow-y-auto px-8 py-6">
          <div class="max-w-3xl mx-auto">
            @if (full.source) {
              <p class="text-sm text-muted-foreground italic mb-6">{{ full.source }}</p>
            }
            <app-rich-content
              [content]="full.content"
              [appHighlightRoot]="question().id + ':passage'"
              class="exam-passage text-lg leading-relaxed"
            />
          </div>
        </div>
      </div>
    } @else {
      <div #container [class]="containerClasses()">
        <!-- Left pane: passage -->
        @if (passage(); as p) {
          <section class="exam-pane relative flex flex-col" [style.width.%]="leftPaneWidth()" style="min-width: 0" aria-label="Passage">
            <button type="button" class="bb-expand" title="Expand passage" aria-label="Expand passage" (click)="passageFullscreen.set(true)">
              <svg [appIcon]="Maximize2" class="w-4 h-4"></svg>
            </button>
            <div class="flex-1 overflow-y-auto px-6 sm:px-10 py-8">
              @if (p.title) {
                <p class="font-semibold mb-1 pr-8">{{ p.title }}</p>
              }
              @if (p.source) {
                <p class="text-sm text-muted-foreground italic mb-4 pr-8">{{ p.source }}</p>
              }
              <app-rich-content [content]="p.content" [appHighlightRoot]="question().id + ':passage'" class="exam-passage" />
            </div>
          </section>

          <!-- Divider -->
          <div
            [class]="cn('bb-divider', resizing() && 'active')"
            (mousedown)="onResizeStart($event)"
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize panels"
          >
            <div class="bb-handle">
              <svg [appIcon]="ChevronLeft" class="w-3 h-3 -mr-0.5"></svg>
              <svg [appIcon]="ChevronRight" class="w-3 h-3 -ml-0.5"></svg>
            </div>
          </div>
        }

        <!-- Right pane: question -->
        <section
          [class]="cn('exam-pane flex flex-col', !passage() && 'mx-auto max-w-3xl')"
          [style.width.%]="passage() ? 100 - leftPaneWidth() : 100"
          style="min-width: 0"
          aria-label="Question"
        >
          <div class="bb-qbar">
            <span class="bb-qnum">{{ store.currentQuestionIndex() + 1 }}</span>
            <button type="button" [class]="cn('bb-mark', isFlagged() && 'on')" [attr.aria-pressed]="isFlagged()" aria-label="Mark for Review" (click)="store.toggleFlag(question().id)">
              <svg [appIcon]="Bookmark" class="w-5 h-5"></svg>
              <span class="hidden sm:inline">Mark for Review</span>
            </button>
            @if (!isGridIn() && question().options) {
              <button
                type="button"
                [class]="cn('bb-abc ml-auto', eliminationMode() && 'on')"
                [attr.aria-pressed]="eliminationMode()"
                title="Cross out answer choices"
                aria-label="ABC answer choice eliminator"
                (click)="eliminationMode.set(!eliminationMode())"
              >
                ABC
              </button>
            }
          </div>

          <div class="flex-1 overflow-y-auto px-5 sm:px-8 py-6">
            <div class="mb-6">
              @if (question().question_image_url) {
                <app-safe-image
                  [src]="questionImage()"
                  [alt]="question().question_image_alt || 'Question image'"
                  class="max-h-64 max-w-full object-contain rounded-lg border mb-4"
                  fallbackClass="h-32 w-full mb-4"
                />
              }
              <app-rich-content
                [content]="question().question_text"
                [appHighlightRoot]="question().id + ':stem'"
                class="exam-question-text"
              />
            </div>

            @if (isMathSection() && isGridIn()) {
              <div class="bb-note mb-6">
                <p class="font-semibold mb-1">Student-produced response</p>
                <p>
                  Enter your answer in the box. You can enter up to 5 characters for a positive answer and 6
                  characters (including the negative sign) for a negative answer. Answers can be integers,
                  decimals, or fractions.
                </p>
              </div>
            }

            @if (!isGridIn() && question().options) {
              <div class="space-y-3 max-w-2xl">
                @for (option of question().options; track option.id) {
                  <div class="flex items-center gap-2">
                    <div
                      [class]="optionClasses(option.id)"
                      role="button"
                      tabindex="0"
                      [attr.aria-pressed]="answer() === option.id"
                      (click)="select(option.id)"
                      (keydown)="onOptionKeydown($event, option.id)"
                    >
                      <span class="bb-letter">{{ option.id }}</span>
                      <div class="flex-1 min-w-0">
                        @if (option.image_url) {
                          <app-safe-image
                            [src]="imageUrl(option.image_url)"
                            [alt]="option.image_alt || 'Option ' + option.id"
                            class="rounded-lg border mb-2"
                            [style]="optionImageStyle(option.image_width)"
                            fallbackClass="w-40 h-24 mb-2"
                          />
                        }
                        <app-rich-content [content]="option.text" class="exam-option-text" />
                      </div>
                    </div>

                    <!-- Bluebook's eliminator: a crossed-out letter beside each card while ABC is on -->
                    @if (eliminationMode()) {
                      <div class="w-12 flex justify-center shrink-0">
                        <!-- One button that stays in the DOM, so keyboard focus survives a cross-out or undo -->
                        <button
                          type="button"
                          [class]="isCrossed(option.id) ? 'bb-undo' : 'bb-elim'"
                          [title]="isCrossed(option.id) ? 'Remove cross-out' : 'Cross out this option'"
                          [attr.aria-label]="(isCrossed(option.id) ? 'Remove cross-out from option ' : 'Cross out option ') + option.id"
                          (click)="store.toggleCrossOut(question().id, option.id)"
                        >{{ isCrossed(option.id) ? 'Undo' : option.id }}</button>
                      </div>
                    }
                  </div>
                }
              </div>
            } @else {
              <label class="block space-y-2">
                <span class="block text-sm font-semibold">Your answer</span>
                <input
                  type="text"
                  class="bb-grid-input block"
                  maxlength="6"
                  placeholder="Type your answer"
                  inputmode="text"
                  autocomplete="off"
                  autocapitalize="off"
                  autocorrect="off"
                  spellcheck="false"
                  enterkeyhint="done"
                  aria-label="Your answer"
                  [value]="answer() || ''"
                  (keydown)="onGridInKeydown($event)"
                  (input)="onGridInInput($event)"
                />
              </label>
              @if (answer()) {
                <p class="mt-3 text-sm">Answer Preview: <span class="font-semibold tabular-nums">{{ answer() }}</span></p>
              }
              <p class="mt-2 text-xs text-muted-foreground">Examples: 5, -3, 0.75, 3/4, 1.5</p>
            }
          </div>
        </section>
      </div>
    }
    <app-highlight-toolbar />
  `,
  host: { class: 'contents' },
})
export class QuestionViewer {
  protected readonly optionImageStyle = optionImageStyle;
  readonly question = input.required<QuestionStudentView>();

  protected readonly store = inject(ExamStore);
  protected readonly cn = cn;

  protected readonly BookOpen = BookOpen;
  protected readonly Bookmark = Bookmark;
  protected readonly ChevronLeft = ChevronLeft;
  protected readonly ChevronRight = ChevronRight;
  protected readonly Maximize2 = Maximize2;
  protected readonly X = X;

  private readonly container = viewChild<ElementRef<HTMLElement>>('container');

  protected readonly leftPaneWidth = signal(50);
  protected readonly resizing = signal(false);
  protected readonly passageFullscreen = signal(false);
  /** Bluebook's ABC switch. Local to the page: cross-outs persist in the store, the switch does not. */
  protected readonly eliminationMode = signal(false);

  protected readonly passage = computed(() => this.question().passage ?? null);
  protected readonly isMathSection = computed(() => this.store.currentModule()?.section === 'math');
  protected readonly isGridIn = computed(
    () => this.question().question_type === 'student_produced_response',
  );

  protected readonly answer = computed(() => this.store.answers()[this.question().id]);
  protected readonly isFlagged = computed(() => !!this.store.flags()[this.question().id]);

  protected readonly questionImage = computed(() => getFullImageUrl(this.question().question_image_url) || '');

  protected readonly containerClasses = computed(() =>
    cn('exam-content bb-zoom h-full bg-white', this.resizing() && 'select-none'),
  );

  constructor() {
    inject(DestroyRef).onDestroy(() => this.stopResize());
  }

  protected imageUrl(url: string | null | undefined): string {
    return getFullImageUrl(url) || '';
  }

  protected isCrossed(optionId: string): boolean {
    return this.store.crossedOut()[this.question().id]?.includes(optionId) ?? false;
  }

  /** A crossed-out option keeps any answer it had but stops looking selected, as in Bluebook. */
  protected optionClasses(optionId: string): string {
    const crossed = this.isCrossed(optionId);
    return cn('bb-option flex-1', this.answer() === optionId && !crossed && 'selected', crossed && 'crossed');
  }

  /** Choosing a crossed-out option un-crosses it first. Never clears an answer. */
  protected select(optionId: string): void {
    const id = this.question().id;
    if (this.isCrossed(optionId)) this.store.toggleCrossOut(id, optionId);
    this.store.setAnswer(id, optionId);
  }

  protected onOptionKeydown(event: KeyboardEvent, optionId: string): void {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      this.select(optionId);
    }
  }

  /** Digits, a dot, a slash and a minus only; everything else is swallowed. */
  protected onGridInKeydown(event: KeyboardEvent): void {
    if (!/[0-9.,/-]/.test(event.key) && !GRID_IN_CONTROL_KEYS.includes(event.key)) {
      event.preventDefault();
    }
  }

  protected onGridInInput(event: Event): void {
    const box = event.target as HTMLInputElement;
    const value = cleanGridIn(box.value);
    if (box.value !== value) box.value = value;
    this.store.setAnswer(this.question().id, value);
  }

  protected onResizeStart(event: MouseEvent): void {
    event.preventDefault();
    this.resizing.set(true);
    document.addEventListener('mousemove', this.onMouseMove);
    document.addEventListener('mouseup', this.onMouseUp);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  }

  private readonly onMouseMove = (event: MouseEvent): void => {
    const element = this.container()?.nativeElement;
    if (!element) return;
    const rect = element.getBoundingClientRect();
    const width = ((event.clientX - rect.left) / rect.width) * 100;
    this.leftPaneWidth.set(Math.min(Math.max(width, 25), 75));
  };

  private readonly onMouseUp = (): void => this.stopResize();

  private stopResize(): void {
    this.resizing.set(false);
    document.removeEventListener('mousemove', this.onMouseMove);
    document.removeEventListener('mouseup', this.onMouseUp);
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
  }
}

import {
  Component,
  DestroyRef,
  ElementRef,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { Router } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  BookOpen,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Eye,
  EyeOff,
  Flag,
  Grid3X3,
  GripVertical,
  Highlighter,
  LogOut,
  Maximize2,
  MoreHorizontal,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide';
import { Button, DROPDOWN_MENU, Icon, RichContent } from '@ui';
import { ModuleBreakScreen } from '../exam/module-break-screen';
import { ExamHighlighter, HIGHLIGHT_STORE, HighlightRoot, MemoryHighlightStore } from '../exam/highlighter';
import { HighlightToolbar } from '../exam/highlight-toolbar';
import { TrialService, type TrialModuleInfo, type TrialQuestion } from '@core/trial';
import { apiErrorMessage } from '@core/api/api-error';
import { cn } from '@lib/utils';

/**
 * Port of frontend/src/pages/TrialExamPage.tsx — `/trial/exam?token=…`.
 *
 * A self-contained exam surface: unlike `features/exam/exam-page.ts` it has no store, no
 * attempt id and no calculator — a guest's whole session is the opaque token in the URL plus
 * the module description parked in sessionStorage. The chrome is deliberately the same CSS
 * (`exam-header`, `exam-option`, `footer-nav-dot`, …) so a trial looks like the real thing.
 *
 * Two deviations from React, both timer bugs:
 *
 *  1. React's `useCountdown` reset only when the *number* of seconds changed
 *     (`useEffect(…, [initial])`). Module 1 and module 2 of a section have the same limit, so
 *     the reset never fired between them and module 2 inherited whatever was left of module
 *     1 — the student silently lost their time. Here every module starts its own clock.
 *  2. The countdown kept running through the ten-minute break between sections, so a student
 *     who submitted Reading & Writing with less than ten minutes to spare had the expiry
 *     handler re-submit that finished module from the break screen. The clock stops for the
 *     break and the next module starts it again.
 */

type Phase = 'loading' | 'exam' | 'submitting' | 'error';

/** The progress ring is 36px with a 3px stroke, so its radius and circumference are fixed. */
const RING_RADIUS = (36 - 3) / 2;
const RING_CIRCUMFERENCE = RING_RADIUS * 2 * Math.PI;

/** How many dots the footer strip shows before it starts scrolling around the current one. */
const MAX_DOTS = 15;

const GRID_IN_KEYS = ['Backspace', 'Delete', 'ArrowLeft', 'ArrowRight', 'Tab'];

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

interface NavDot {
  index: number;
  isAnswered: boolean;
  isFlagged: boolean;
  isCurrent: boolean;
}

@Component({
  selector: 'app-trial-exam-page',
  imports: [NgTemplateOutlet, Icon, Button, RichContent, ModuleBreakScreen, HighlightRoot, HighlightToolbar, ...DROPDOWN_MENU],
  // The guest has no ExamStore attempt: their highlights live as long as this page does.
  providers: [ExamHighlighter, { provide: HIGHLIGHT_STORE, useClass: MemoryHighlightStore }],
  host: {
    class: 'contents',
    '(window:keydown)': 'onKeydown($event)',
    '(document:mousemove)': 'onResizeMove($event)',
    '(document:mouseup)': 'onResizeEnd()',
  },
  template: `
    @if (showBreak()) {
      <app-module-break-screen [breakDuration]="600" (continueExam)="breakContinue()" />
    } @else if (phase() === 'error') {
      <div class="exam-container">
        <div class="flex flex-1 items-center justify-center">
          <div class="max-w-md space-y-4 p-8 text-center">
            <div class="text-5xl">⚠️</div>
            <h2 class="text-xl font-semibold">Something went wrong</h2>
            <p class="text-muted-foreground">{{ error() }}</p>
            <button appButton type="button" (click)="goHome()">Back to Homepage</button>
          </div>
        </div>
      </div>
    } @else if (isLoadingScreen()) {
      <div class="exam-container">
        <div class="flex flex-1 items-center justify-center">
          <div class="space-y-4 text-center">
            <div class="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-primary/10">
              <div
                class="h-8 w-8 animate-spin rounded-full border-4 border-primary/30 border-t-primary"
              ></div>
            </div>
            <p class="text-muted-foreground">Loading your exam…</p>
          </div>
        </div>
      </div>
    } @else if (isPassageFullscreen() && currentQ()?.passage) {
      <div class="exam-container relative">
        @if (phase() === 'submitting') {
          <ng-container *ngTemplateOutlet="submitting" />
        }
        @if (currentQ(); as q) {
        <div class="fixed inset-0 z-50 flex flex-col bg-background">
          <div class="flex shrink-0 items-center justify-between border-b bg-muted/30 px-6 py-4">
            <div class="flex items-center gap-3">
              <svg [appIcon]="BookOpen" class="h-5 w-5 text-blue-600"></svg>
              <span class="font-semibold">Passage</span>
              @if (q.passage?.title) {
                <span class="text-muted-foreground">•</span>
                <span class="text-muted-foreground">{{ q.passage.title }}</span>
              }
            </div>
            <button
              appButton
              type="button"
              variant="outline"
              size="sm"
              (click)="isPassageFullscreen.set(false)"
            >
              <svg [appIcon]="X" class="mr-2 h-4 w-4"></svg>Close
            </button>
          </div>
          <div class="flex-1 overflow-y-auto px-8 py-6">
            <div class="mx-auto max-w-3xl">
              @if (q.passage?.title) {
                <p class="mb-2 font-semibold">{{ q.passage.title }}</p>
              }
              <app-rich-content
                [content]="q.passage?.content || ''"
                [appHighlightRoot]="q.id + ':passage'"
                class="exam-passage text-lg leading-relaxed"
              />
            </div>
          </div>
        </div>
        }
      </div>
    } @else {
      <div class="exam-container relative" [style.fontSize.%]="zoomLevel() * 100">
        @if (phase() === 'submitting') {
          <ng-container *ngTemplateOutlet="submitting" />
        }

        <!-- Question navigator slide-over -->
        @if (isNavigatorOpen()) {
          <div class="fixed inset-0 z-50 flex">
            <div class="flex-1 bg-black/40" (click)="isNavigatorOpen.set(false)"></div>
            <div
              class="flex w-80 animate-in flex-col border-l bg-background shadow-xl slide-in-from-right"
            >
              <div class="flex items-center justify-between border-b px-5 py-4">
                <h3 class="font-semibold">Question Navigator</h3>
                <button
                  appButton
                  type="button"
                  variant="ghost"
                  size="icon"
                  (click)="isNavigatorOpen.set(false)"
                >
                  <svg [appIcon]="X" class="h-4 w-4"></svg>
                </button>
              </div>
              <div class="flex gap-4 border-b bg-muted/30 px-4 py-3 text-sm">
                <span class="flex items-center gap-1.5">
                  <span
                    class="inline-block h-3 w-3 rounded-full bg-[hsl(var(--exam-highlight))]"
                  ></span>
                  {{ answeredCount() }} answered
                </span>
                <span class="flex items-center gap-1.5">
                  <span class="inline-block h-3 w-3 rounded-full bg-muted-foreground/30"></span>
                  {{ totalQ() - answeredCount() }} left
                </span>
              </div>
              <div class="flex-1 overflow-y-auto p-4">
                <div class="grid grid-cols-5 gap-2">
                  @for (q of questions(); track q.id; let i = $index) {
                    <button
                      type="button"
                      [class]="navButtonClass(q, i)"
                      (click)="goToQuestion(i)"
                    >
                      {{ i + 1 }}
                    </button>
                  }
                </div>
              </div>
              <div class="space-y-2 border-t p-4">
                <button
                  appButton
                  type="button"
                  variant="outline"
                  class="w-full"
                  (click)="isNavigatorOpen.set(false)"
                >
                  Return to Question
                </button>
                @if (isLast()) {
                  <button appButton type="button" class="w-full" (click)="submitFromNavigator()">
                    Submit Module
                  </button>
                }
              </div>
            </div>
          </div>
        }

        <!-- F11 fullscreen hint -->
        @if (showF11Banner()) {
          <div
            class="relative z-10 flex select-none items-center justify-center gap-3 bg-blue-600 py-1.5 text-sm text-white"
          >
            <span>
              Press
              <kbd
                class="mx-0.5 inline-flex items-center rounded bg-white/20 px-1.5 py-0.5 font-mono text-xs font-semibold"
                >F11</kbd
              >
              for fullscreen — all buttons will be visible
            </span>
            <button
              type="button"
              class="text-lg leading-none opacity-60 hover:opacity-100"
              (click)="showF11Banner.set(false)"
            >
              ×
            </button>
          </div>
        }

        <!-- Header -->
        <header class="exam-header select-none">
          <div class="flex items-center gap-4">
            <div class="relative">
              <div class="module-progress-ring" style="width: 36px; height: 36px">
                <svg width="36" height="36">
                  <circle class="track" cx="18" cy="18" [attr.r]="ringRadius" />
                  <circle
                    class="fill"
                    cx="18"
                    cy="18"
                    [attr.r]="ringRadius"
                    [attr.stroke-dasharray]="ringCircumference"
                    [attr.stroke-dashoffset]="ringOffset()"
                  />
                </svg>
              </div>
              <div class="absolute inset-0 flex items-center justify-center">
                <span class="text-[10px] font-bold text-white">{{ answeredCount() }}</span>
              </div>
            </div>
            <div>
              <div class="exam-header-section flex items-center gap-2 font-semibold">
                <svg [appIcon]="BookOpen" class="h-4 w-4 text-white/70"></svg>
                {{ sectionLabel() }}
              </div>
              <div class="flex items-center gap-2 text-xs text-white/60">
                <span>{{ moduleLabel() }}</span>
                <span class="text-white/40">•</span>
                <span>{{ answeredCount() }}/{{ totalQ() }} answered</span>
                <span class="text-white/40">•</span>
                <span
                  class="rounded bg-white/10 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-white/70"
                >
                  Trial
                </span>
              </div>
            </div>
          </div>

          <!-- Timer -->
          <div class="flex items-center gap-3">
            <button
              type="button"
              class="exam-tools-button"
              aria-label="Toggle timer"
              (click)="isTimerVisible.set(!isTimerVisible())"
            >
              @if (isTimerVisible()) {
                <svg [appIcon]="Eye" class="h-4 w-4"></svg>
              } @else {
                <svg [appIcon]="EyeOff" class="h-4 w-4"></svg>
              }
            </button>
            <div [class]="timerBoxClass()">
              <svg [appIcon]="Clock" class="h-4 w-4 text-white/60"></svg>
              <span [class]="timerTextClass()">
                {{ isTimerVisible() ? formattedTime() : '--:--' }}
              </span>
            </div>
          </div>

          <!-- Progress bar -->
          <div class="absolute bottom-0 left-0 right-0 h-1 bg-white/10">
            <div
              class="h-full bg-white/30 transition-all duration-300"
              [style.width.%]="progress()"
            ></div>
          </div>

          <!-- Tools -->
          <div class="flex items-center gap-1">
            <div
              class="mr-2 hidden items-center gap-2 rounded-full bg-white/10 px-3 py-1.5 text-xs font-medium text-white/80 lg:flex"
            >
              Q{{ currentIdx() + 1 }}/{{ totalQ() }}
            </div>
            <button
              #hlButton
              type="button"
              data-hl-button
              [class]="hlButtonClass()"
              title="Highlights &amp; Notes"
              [attr.aria-pressed]="!!hl.active()"
              (mousedown)="$event.preventDefault()"
              (click)="hl.fromButton(hlButton)"
            >
              <svg [appIcon]="Highlighter" class="h-4 w-4"></svg>
              <span class="hidden sm:inline">Highlights &amp; Notes</span>
            </button>
            <app-dropdown-menu align="end" contentClass="w-52">
              <button appDropdownTrigger type="button" class="exam-tools-button">
                <svg [appIcon]="MoreHorizontal" class="h-4 w-4"></svg>
                <span class="hidden sm:inline">More</span>
              </button>
              <button
                appDropdownMenuItem
                type="button"
                class="gap-2"
                [disabled]="zoomLevel() >= 1.5"
                (click)="zoomIn()"
              >
                <svg [appIcon]="ZoomIn" class="h-4 w-4"></svg>Zoom In
              </button>
              <button
                appDropdownMenuItem
                type="button"
                class="gap-2"
                [disabled]="zoomLevel() <= 0.75"
                (click)="zoomOut()"
              >
                <svg [appIcon]="ZoomOut" class="h-4 w-4"></svg>Zoom Out
              </button>
              <app-dropdown-menu-separator />
              <button
                appDropdownMenuItem
                type="button"
                class="gap-2 text-destructive"
                (click)="goHome()"
              >
                <svg [appIcon]="LogOut" class="h-4 w-4"></svg>Exit Trial
              </button>
            </app-dropdown-menu>
          </div>
        </header>

        <!-- Question content -->
        <main class="flex-1 overflow-hidden">
          @if (currentQ(); as q) {
            <div #container [class]="contentClass()">
              @if (q.passage) {
                <div
                  class="exam-pane exam-pane-left flex flex-col"
                  [style.width.%]="leftPaneWidth()"
                  style="min-width: 0"
                >
                  <div
                    class="flex shrink-0 items-center justify-between border-b bg-blue-50/70 px-5 py-3"
                  >
                    <div class="flex items-center gap-2">
                      <svg [appIcon]="BookOpen" class="h-4 w-4 text-blue-600"></svg>
                      <span class="text-sm font-semibold text-blue-900">Passage</span>
                    </div>
                    <button
                      appButton
                      type="button"
                      variant="ghost"
                      size="icon"
                      class="h-8 w-8 text-blue-600 hover:bg-blue-100"
                      (click)="isPassageFullscreen.set(true)"
                    >
                      <svg [appIcon]="Maximize2" class="h-4 w-4"></svg>
                    </button>
                  </div>
                  <div class="flex-1 overflow-hidden">
                    <div class="flex h-full flex-col">
                      @if (q.passage.title) {
                        <div class="shrink-0 border-b bg-muted/30 px-6 py-4">
                          <p class="font-semibold text-foreground">{{ q.passage.title }}</p>
                        </div>
                      }
                      <div class="flex-1 overflow-y-auto px-6 py-5">
                        <app-rich-content [content]="q.passage.content" [appHighlightRoot]="q.id + ':passage'" class="exam-passage" />
                      </div>
                    </div>
                  </div>
                </div>

                <!-- Divider -->
                <div
                  [class]="dividerClass()"
                  role="separator"
                  aria-orientation="vertical"
                  (mousedown)="onResizeStart($event)"
                >
                  <div class="flex flex-col gap-0.5 opacity-40">
                    <svg [appIcon]="GripVertical" class="h-4 w-4"></svg>
                  </div>
                </div>
              }

              <!-- Right pane — question -->
              <div [class]="questionPaneClass()" [style.width]="questionPaneWidth()" style="min-width: 0">
                <div class="flex h-full flex-col">
                  <div
                    class="flex shrink-0 items-center justify-between border-b bg-muted/30 px-5 py-3"
                  >
                    <div class="flex items-center gap-3">
                      <div class="exam-question-number">{{ currentIdx() + 1 }}</div>
                      <div class="flex flex-col">
                        <span class="text-sm font-semibold text-foreground">
                          {{ paneSectionLabel() }}
                        </span>
                        <span class="text-xs capitalize text-muted-foreground">
                          {{ paneSectionLabel() }}
                        </span>
                      </div>
                    </div>
                    <button type="button" [class]="flagButtonClass(q)" (click)="toggleFlag(q.id)">
                      <svg [appIcon]="Flag" [class]="flagIconClass(q)"></svg>
                      <span class="hidden sm:inline">
                        {{ flags()[q.id] ? 'Marked' : 'Mark for Review' }}
                      </span>
                    </button>
                  </div>

                  <!-- Question body -->
                  <div class="flex-1 overflow-y-auto px-6 py-5">
                    <div class="mb-6">
                      @if (q.question_image_url) {
                        <img
                          [src]="q.question_image_url"
                          alt="Question"
                          class="mb-4 max-h-64 max-w-full rounded-lg border object-contain"
                        />
                      }
                      <app-rich-content [content]="q.question_text" [appHighlightRoot]="q.id + ':stem'" class="exam-question-text" />
                    </div>

                    @if (isMath() && isGridIn()) {
                      <div class="exam-directions mb-6">
                        <div class="exam-directions-title">Directions</div>
                        <div class="exam-directions-text">
                          Enter your answer in the box. Answers can be integers, decimals, or
                          fractions.
                        </div>
                      </div>
                    }

                    <div class="max-w-2xl space-y-3">
                      @if (!isGridIn() && q.options) {
                        @for (opt of q.options; track opt.id) {
                          <div class="flex items-center gap-3">
                            <div
                              [class]="optionClass(q, opt.id)"
                              role="button"
                              tabindex="0"
                              (click)="selectOption(q.id, opt.id)"
                              (keydown)="onOptionKeydown($event, q.id, opt.id)"
                            >
                              <div [class]="optionLetterClass(q, opt.id)">{{ opt.id }}</div>
                              <div class="min-w-0 flex-1">
                                @if (opt.image_url) {
                                  <img
                                    [src]="opt.image_url"
                                    [alt]="'Option ' + opt.id"
                                    class="mb-2 max-w-xs rounded-lg border"
                                  />
                                }
                                <app-rich-content [content]="opt.text" class="exam-option-text" />
                              </div>
                              @if (isSelected(q, opt.id) && !isCrossed(q, opt.id)) {
                                <div
                                  class="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[hsl(var(--exam-highlight))]"
                                >
                                  <svg [appIcon]="Check" class="h-4 w-4 text-white"></svg>
                                </div>
                              }
                            </div>
                            <button
                              type="button"
                              class="exam-crossout-btn"
                              [title]="isCrossed(q, opt.id) ? 'Remove cross-out' : 'Cross out'"
                              (click)="toggleCross(q.id, opt.id)"
                            >
                              @if (isCrossed(q, opt.id)) {
                                <span class="exam-crossout-undo">Undo</span>
                              } @else {
                                <span class="exam-crossout-icon">{{ opt.id }}</span>
                              }
                            </button>
                          </div>
                        }
                      } @else {
                        <div class="space-y-4">
                          <label class="block text-sm font-medium text-muted-foreground">
                            Your Answer
                          </label>
                          <input
                            type="text"
                            class="exam-grid-input"
                            placeholder="Type your answer"
                            inputmode="text"
                            autocomplete="off"
                            autocapitalize="off"
                            autocorrect="off"
                            spellcheck="false"
                            enterkeyhint="done"
                            maxlength="6"
                            [value]="answers()[q.id] || ''"
                            (keydown)="onGridInKeydown($event)"
                            (input)="onGridInInput(q.id, $event)"
                          />
                          <p class="text-xs text-muted-foreground">Examples: 5, -3, 0.75, 3/4</p>
                        </div>
                      }
                    </div>
                  </div>
                </div>
              </div>
            </div>
          }
        </main>

        <!-- Footer -->
        <footer class="exam-footer select-none">
          <div class="flex items-center gap-3">
            <div
              class="flex h-8 w-8 items-center justify-center rounded-full bg-primary text-sm font-semibold text-primary-foreground"
            >
              T
            </div>
            <div class="hidden sm:block">
              <div class="text-sm font-medium">Trial Exam</div>
              <div class="text-xs text-muted-foreground">
                {{ answeredCount() }}/{{ totalQ() }} answered
              </div>
            </div>
          </div>

          <div class="flex items-center gap-3">
            <div class="footer-question-nav hidden md:flex">
              @for (dot of visibleDots(); track dot.index) {
                <button
                  type="button"
                  [class]="dotClass(dot)"
                  [title]="'Question ' + (dot.index + 1)"
                  (click)="currentIdx.set(dot.index)"
                ></button>
              }
            </div>
            <button
              appButton
              type="button"
              variant="ghost"
              size="sm"
              class="gap-2 font-medium hover:bg-muted"
              (click)="isNavigatorOpen.set(true)"
            >
              <svg [appIcon]="Grid3X3" class="h-4 w-4"></svg>
              <span class="hidden sm:inline">Q{{ currentIdx() + 1 }}/{{ totalQ() }}</span>
              <span class="sm:hidden">{{ currentIdx() + 1 }}/{{ totalQ() }}</span>
            </button>
          </div>

          <div class="flex items-center gap-2">
            <button
              appButton
              type="button"
              variant="outline"
              size="sm"
              class="rounded-full px-4"
              [disabled]="currentIdx() === 0"
              (click)="prev()"
            >
              <svg [appIcon]="ChevronLeft" class="mr-1 h-4 w-4"></svg>
              <span class="hidden sm:inline">Back</span>
            </button>
            @if (isLast()) {
              <button
                appButton
                type="button"
                size="sm"
                class="rounded-full px-4 bg-[hsl(var(--exam-highlight))] hover:bg-[hsl(var(--exam-highlight))]/90"
                [disabled]="phase() === 'submitting'"
                (click)="submitModule()"
              >
                <span class="hidden sm:inline">Review &amp; Submit</span>
                <span class="sm:hidden">Submit</span>
                <svg [appIcon]="ChevronRight" class="ml-1 h-4 w-4"></svg>
              </button>
            } @else {
              <button
                appButton
                type="button"
                size="sm"
                class="rounded-full px-4 bg-[hsl(var(--exam-highlight))] hover:bg-[hsl(var(--exam-highlight))]/90"
                (click)="next()"
              >
                Next <svg [appIcon]="ChevronRight" class="ml-1 h-4 w-4"></svg>
              </button>
            }
          </div>
        </footer>
      </div>
    }

    <app-highlight-toolbar />

    <ng-template #submitting>
      <div
        class="pointer-events-auto absolute inset-0 z-[100] flex items-center justify-center bg-white/80 backdrop-blur-sm"
      >
        <div class="space-y-4 text-center">
          <div
            class="mx-auto h-12 w-12 animate-spin rounded-full border-4 border-primary/30 border-t-primary"
          ></div>
          <p class="text-lg font-medium text-slate-800">Submitting answers…</p>
        </div>
      </div>
    </ng-template>
  `,
})
export class TrialExamPage {
  private readonly trial = inject(TrialService);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  protected readonly hl = inject(ExamHighlighter);
  protected readonly hlButtonClass = computed(() => cn('exam-tools-button', this.hl.active() && 'bg-white/20'));

  /** `?token=` — bound by `withComponentInputBinding()`. */
  readonly token = input('');

  protected readonly BookOpen = BookOpen;
  protected readonly Check = Check;
  protected readonly ChevronLeft = ChevronLeft;
  protected readonly ChevronRight = ChevronRight;
  protected readonly Clock = Clock;
  protected readonly Eye = Eye;
  protected readonly EyeOff = EyeOff;
  protected readonly Flag = Flag;
  protected readonly Grid3X3 = Grid3X3;
  protected readonly GripVertical = GripVertical;
  protected readonly Highlighter = Highlighter;
  protected readonly LogOut = LogOut;
  protected readonly Maximize2 = Maximize2;
  protected readonly MoreHorizontal = MoreHorizontal;
  protected readonly X = X;
  protected readonly ZoomIn = ZoomIn;
  protected readonly ZoomOut = ZoomOut;

  protected readonly ringRadius = RING_RADIUS;
  protected readonly ringCircumference = RING_CIRCUMFERENCE;

  private readonly container = viewChild<ElementRef<HTMLDivElement>>('container');

  protected readonly moduleInfo = signal<TrialModuleInfo | null>(null);
  protected readonly questions = signal<TrialQuestion[]>([]);
  protected readonly answers = signal<Record<number, string | null>>({});
  protected readonly flags = signal<Record<number, boolean>>({});
  protected readonly crossedOut = signal<Record<number, string[]>>({});
  protected readonly currentIdx = signal(0);
  protected readonly phase = signal<Phase>('loading');
  protected readonly error = signal('');
  protected readonly zoomLevel = signal(1);
  protected readonly isTimerVisible = signal(true);
  protected readonly isNavigatorOpen = signal(false);
  protected readonly isPassageFullscreen = signal(false);
  protected readonly showBreak = signal(false);
  protected readonly showF11Banner = signal(true);
  protected readonly timeLeft = signal(0);

  private readonly pendingNextModule = signal<TrialModuleInfo | null>(null);

  // Pane resize
  protected readonly leftPaneWidth = signal(50);
  protected readonly isResizing = signal(false);

  private timerId: ReturnType<typeof setInterval> | null = null;

  protected readonly totalQ = computed(() => this.questions().length);
  protected readonly answeredCount = computed(() => {
    const answers = this.answers();
    return this.questions().filter((q) => answers[q.id] != null).length;
  });
  protected readonly progress = computed(() =>
    this.totalQ() > 0 ? (this.answeredCount() / this.totalQ()) * 100 : 0,
  );
  protected readonly ringOffset = computed(
    () => RING_CIRCUMFERENCE - (this.progress() / 100) * RING_CIRCUMFERENCE,
  );
  protected readonly currentQ = computed<TrialQuestion | null>(
    () => this.questions()[this.currentIdx()] ?? null,
  );
  protected readonly isLast = computed(() => this.currentIdx() === this.totalQ() - 1);
  protected readonly isGridIn = computed(
    () => this.currentQ()?.question_type === 'student_produced_response',
  );
  protected readonly isMath = computed(() => this.moduleInfo()?.section === 'math');
  protected readonly sectionLabel = computed(() =>
    this.isMath() ? 'Section 2: Math' : 'Section 1: Reading and Writing',
  );
  /** The pane header repeats the plain section name, twice, exactly as React did. */
  protected readonly paneSectionLabel = computed(() =>
    this.isMath() ? 'Math' : 'Reading & Writing',
  );
  protected readonly moduleLabel = computed(() =>
    this.moduleInfo()?.module === 'module_1' ? 'Module 1 of 2' : 'Module 2 of 2',
  );
  protected readonly formattedTime = computed(() => {
    const s = Math.max(0, this.timeLeft());
    return `${Math.floor(s / 60)}:${(s % 60).toString().padStart(2, '0')}`;
  });
  private readonly timerState = computed(() =>
    this.timeLeft() <= 60 ? 'critical' : this.timeLeft() <= 300 ? 'warning' : '',
  );

  protected readonly isLoadingScreen = computed(
    () =>
      this.phase() === 'loading' ||
      !this.moduleInfo() ||
      (this.questions().length === 0 && this.phase() !== 'submitting'),
  );

  protected readonly navDots = computed<NavDot[]>(() => {
    const answers = this.answers();
    const flags = this.flags();
    const current = this.currentIdx();
    return this.questions().map((q, i) => ({
      index: i,
      isAnswered: answers[q.id] != null,
      isFlagged: !!flags[q.id],
      isCurrent: i === current,
    }));
  });
  protected readonly visibleDots = computed(() => {
    const dots = this.navDots();
    if (dots.length <= MAX_DOTS) return dots;
    const start = Math.max(
      0,
      Math.min(this.currentIdx() - Math.floor(MAX_DOTS / 2), dots.length - MAX_DOTS),
    );
    return dots.slice(start, start + MAX_DOTS);
  });

  constructor() {
    // The module the guest is on lives in sessionStorage, not the URL: it is a whole object,
    // and it has to survive a refresh mid-exam.
    effect(() => {
      const token = this.token();
      untracked(() => {
        if (!token) {
          this.fail('Invalid trial link');
          return;
        }
        let saved: string | null = null;
        try {
          saved = sessionStorage.getItem(`trial_module_${token}`);
        } catch {
          saved = null;
        }
        if (!saved) {
          this.fail('Trial session not found. Please start from the homepage.');
          return;
        }
        this.loadModule(JSON.parse(saved) as TrialModuleInfo);
      });
    });

    const bannerId = setTimeout(() => this.showF11Banner.set(false), 8000);

    // While a drag is live the cursor must stay `col-resize` even over text.
    effect((onCleanup) => {
      if (!this.isResizing()) return;
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';
      onCleanup(() => {
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
      });
    });

    this.destroyRef.onDestroy(() => {
      clearTimeout(bannerId);
      this.stopTimer();
    });
  }

  // ── Loading ────────────────────────────────────────────────────────────────

  private loadModule(module: TrialModuleInfo): void {
    this.moduleInfo.set(module);
    this.phase.set('loading');
    this.currentIdx.set(0);
    this.answers.set({});
    this.flags.set({});
    this.crossedOut.set({});
    this.isPassageFullscreen.set(false);
    this.startTimer((module.time_limit_minutes || 32) * 60);

    this.trial
      .getQuestions(this.token(), module.id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (qs) => {
          this.questions.set(qs);
          this.phase.set('exam');
        },
        error: (err: unknown) => this.fail(apiErrorMessage(err, 'Request failed')),
      });
  }

  private fail(message: string): void {
    this.stopTimer();
    this.error.set(message);
    this.phase.set('error');
  }

  // ── Timer ──────────────────────────────────────────────────────────────────

  private startTimer(seconds: number): void {
    this.stopTimer();
    this.timeLeft.set(seconds);
    this.timerId = setInterval(() => {
      const left = this.timeLeft() - 1;
      this.timeLeft.set(left);
      if (left <= 0) {
        this.stopTimer();
        this.submitModule();
      }
    }, 1000);
  }

  private stopTimer(): void {
    if (this.timerId === null) return;
    clearInterval(this.timerId);
    this.timerId = null;
  }

  // ── Submission ─────────────────────────────────────────────────────────────

  protected submitModule(): void {
    const module = this.moduleInfo();
    if (!module || this.phase() === 'submitting') return;
    this.phase.set('submitting');
    const answers = this.answers();
    const payload = this.questions().map((q) => ({
      question_id: q.id,
      answer: answers[q.id] ?? null,
    }));

    this.trial
      .submitModule(this.token(), module.id, payload)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (res) => {
          if (res.status === 'done') {
            this.stopTimer();
            this.clearSavedModule();
            void this.router.navigate(['/trial/results'], {
              queryParams: { token: this.token() },
            });
            return;
          }
          const next = res.next_module;
          if (!next) return;
          if (module.section === 'reading_writing' && next.section === 'math') {
            // The ten-minute break: park the next module and stop the clock (see the class doc).
            this.stopTimer();
            this.pendingNextModule.set(next);
            this.showBreak.set(true);
            this.phase.set('exam');
          } else {
            this.saveModule(next);
            this.loadModule(next);
          }
        },
        error: (err: unknown) => this.fail(apiErrorMessage(err, 'Request failed')),
      });
  }

  protected submitFromNavigator(): void {
    this.isNavigatorOpen.set(false);
    this.submitModule();
  }

  protected breakContinue(): void {
    const next = this.pendingNextModule();
    if (!next) return;
    this.saveModule(next);
    this.showBreak.set(false);
    this.pendingNextModule.set(null);
    this.loadModule(next);
  }

  private saveModule(module: TrialModuleInfo): void {
    try {
      sessionStorage.setItem(`trial_module_${this.token()}`, JSON.stringify(module));
    } catch {
      /* a private window still finishes the exam; only a reload would lose it */
    }
  }

  private clearSavedModule(): void {
    try {
      sessionStorage.removeItem(`trial_module_${this.token()}`);
    } catch {
      /* nothing to clear */
    }
  }

  // ── Navigation and answering ───────────────────────────────────────────────

  protected goHome(): void {
    void this.router.navigate(['/']);
  }

  protected goToQuestion(index: number): void {
    this.currentIdx.set(index);
    this.isNavigatorOpen.set(false);
  }

  protected prev(): void {
    this.currentIdx.update((i) => Math.max(0, i - 1));
  }

  protected next(): void {
    this.currentIdx.update((i) => i + 1);
  }

  protected zoomIn(): void {
    this.zoomLevel.update((z) => Math.min(1.5, z + 0.25));
  }

  protected zoomOut(): void {
    this.zoomLevel.update((z) => Math.max(0.75, z - 0.25));
  }

  protected selectOption(questionId: number, optionId: string): void {
    this.answers.update((prev) => ({ ...prev, [questionId]: optionId }));
  }

  protected onOptionKeydown(event: KeyboardEvent, questionId: number, optionId: string): void {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    this.selectOption(questionId, optionId);
  }

  protected toggleFlag(questionId: number): void {
    this.flags.update((prev) => ({ ...prev, [questionId]: !prev[questionId] }));
  }

  protected toggleCross(questionId: number, optionId: string): void {
    this.crossedOut.update((prev) => {
      const current = prev[questionId] ?? [];
      return {
        ...prev,
        [questionId]: current.includes(optionId)
          ? current.filter((x) => x !== optionId)
          : [...current, optionId],
      };
    });
  }

  protected onGridInKeydown(event: KeyboardEvent): void {
    if (!/[0-9.,/-]/.test(event.key) && !GRID_IN_KEYS.includes(event.key)) event.preventDefault();
  }

  protected onGridInInput(questionId: number, event: Event): void {
    const box = event.target as HTMLInputElement;
    const value = cleanGridIn(box.value);
    if (box.value !== value) box.value = value;
    this.answers.update((prev) => ({ ...prev, [questionId]: value }));
  }

  protected onKeydown(event: KeyboardEvent): void {
    // Typing a highlight's note must not page through the questions.
    const t = event.target;
    if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || (t instanceof HTMLElement && t.isContentEditable)) return;
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      this.currentIdx.update((i) => Math.min(i + 1, this.totalQ() - 1));
    }
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      this.currentIdx.update((i) => Math.max(i - 1, 0));
    }
    if (['a', 'b', 'c', 'd', 'A', 'B', 'C', 'D'].includes(event.key) && this.phase() === 'exam') {
      const q = this.currentQ();
      const opt = q?.options?.find((o) => o.id === event.key.toUpperCase());
      if (q && opt) {
        event.preventDefault();
        this.selectOption(q.id, opt.id);
      }
    }
  }

  // ── Pane resize ────────────────────────────────────────────────────────────

  protected onResizeStart(event: MouseEvent): void {
    event.preventDefault();
    this.isResizing.set(true);
  }

  protected onResizeMove(event: MouseEvent): void {
    if (!this.isResizing()) return;
    const el = this.container()?.nativeElement;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const width = ((event.clientX - rect.left) / rect.width) * 100;
    this.leftPaneWidth.set(Math.min(Math.max(width, 25), 75));
  }

  protected onResizeEnd(): void {
    if (this.isResizing()) this.isResizing.set(false);
  }

  // ── Class helpers ──────────────────────────────────────────────────────────

  protected isSelected(q: TrialQuestion, optionId: string): boolean {
    return this.answers()[q.id] === optionId;
  }

  protected isCrossed(q: TrialQuestion, optionId: string): boolean {
    return (this.crossedOut()[q.id] ?? []).includes(optionId);
  }

  protected timerBoxClass(): string {
    return cn('timer-enhanced', this.timerState());
  }

  protected timerTextClass(): string {
    return cn('exam-timer', this.timerState());
  }

  protected contentClass(): string {
    return cn('exam-content h-full', this.isResizing() && 'select-none');
  }

  protected dividerClass(): string {
    return cn(
      'w-2 bg-slate-200 hover:bg-blue-400 cursor-col-resize flex-shrink-0 flex items-center justify-center transition-colors',
      this.isResizing() && 'bg-blue-500',
    );
  }

  protected questionPaneClass(): string {
    return cn('exam-pane flex flex-col', !this.currentQ()?.passage && 'mx-auto max-w-3xl');
  }

  protected questionPaneWidth(): string {
    return this.currentQ()?.passage ? `${100 - this.leftPaneWidth()}%` : '100%';
  }

  protected flagButtonClass(q: TrialQuestion): string {
    return cn('exam-flag-button', this.flags()[q.id] && 'flagged');
  }

  protected flagIconClass(q: TrialQuestion): string {
    return cn('w-4 h-4', this.flags()[q.id] && 'fill-current');
  }

  protected optionClass(q: TrialQuestion, optionId: string): string {
    return cn(
      'exam-option flex-1',
      this.isSelected(q, optionId) && 'selected',
      this.isCrossed(q, optionId) && 'exam-option-crossed',
    );
  }

  protected optionLetterClass(q: TrialQuestion, optionId: string): string {
    return cn('exam-option-letter', this.isSelected(q, optionId) && 'selected');
  }

  protected navButtonClass(q: TrialQuestion, i: number): string {
    const isCurrent = i === this.currentIdx();
    const answered = this.answers()[q.id] != null;
    const flagged = !!this.flags()[q.id];
    return cn(
      'h-9 w-full rounded-md text-sm font-medium border transition-colors',
      isCurrent && 'border-primary bg-primary text-primary-foreground',
      !isCurrent &&
        answered &&
        'border-[hsl(var(--exam-highlight))] bg-[hsl(var(--exam-highlight))]/10 text-[hsl(var(--exam-highlight))]',
      !isCurrent && flagged && 'border-red-400 bg-red-50 text-red-600',
      !isCurrent && !answered && !flagged && 'border-border bg-muted/50 text-muted-foreground',
    );
  }

  protected dotClass(dot: NavDot): string {
    return cn(
      'footer-nav-dot',
      dot.isAnswered && 'answered',
      !dot.isAnswered && 'unanswered',
      dot.isFlagged && 'flagged',
      dot.isCurrent && 'current',
    );
  }
}

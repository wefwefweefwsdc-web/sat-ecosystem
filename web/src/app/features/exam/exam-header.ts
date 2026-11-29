import { Component, DestroyRef, computed, inject, output, signal } from '@angular/core';
import {
  BookOpen,
  Calculator as CalculatorIcon,
  ChevronDown,
  Clock,
  EllipsisVertical,
  HelpCircle,
  LogOut,
  PenLine,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide';
import { ExamStore, MAX_ZOOM, MIN_ZOOM } from '@core/exam';
import { DROPDOWN_MENU, Icon } from '@ui';
import { cn } from '../../lib/utils';
import { Calculator } from './calculator';
import { HelpModal } from './help-modal';
import { ReferenceSheet } from './reference-sheet';
import { ExamHighlighter } from './highlighter';

/** What "Directions" opens, per section — written for this platform, not copied from the College Board. */
const DIRECTIONS = {
  reading_writing:
    'Each question comes with one or more short passages, sometimes with a table or graph. ' +
    'Read the passage and the question carefully, then pick the single best answer. ' +
    'Every question in this section is multiple choice with four options.',
  math:
    'These questions test key math skills. You may use the calculator on any question. ' +
    'Unless a question says otherwise, variables are real numbers and figures are drawn to scale and lie in a plane. ' +
    'For multiple-choice questions pick the single best answer; for the others, type your answer in the box ' +
    '(up to 5 characters, or 6 for a negative answer).',
} as const;

/**
 * The live exam's header, laid out like Bluebook: section and module on the left with a
 * Directions toggle, the module clock in the centre with Hide/Show, and the tools on the right
 * (Highlights & Notes; Calculator and Reference in Math; More for Help, zoom and Exit).
 *
 * The clock lives here: this component owns the one-second interval that drives `tickTimer()`,
 * and ReviewScreen owns an identical one while it is on screen.
 */
@Component({
  selector: 'app-exam-header',
  imports: [Icon, Calculator, HelpModal, ReferenceSheet, ...DROPDOWN_MENU],
  template: `
    <header class="bb-chrome bb-header select-none">
      <!-- Left: section and module, with the directions toggle -->
      <div class="min-w-0">
        <div class="font-bold text-sm sm:text-base leading-tight truncate">{{ sectionLabel() }}</div>
        <button
          type="button"
          class="mt-0.5 inline-flex items-center gap-1 text-sm font-semibold hover:underline underline-offset-2"
          [attr.aria-expanded]="directionsOpen()"
          (click)="directionsOpen.set(!directionsOpen())"
        >
          Directions
          <svg
            [appIcon]="ChevronDown"
            [class]="cn('w-4 h-4 transition-transform', directionsOpen() && 'rotate-180')"
          ></svg>
        </button>
      </div>

      <!-- Centre: the module clock -->
      <div class="flex flex-col items-center gap-1">
        @if (timerVisible()) {
          <span [class]="'bb-timer ' + timerClass()" role="timer">{{ formattedTime() }}</span>
        } @else {
          <svg [appIcon]="Clock" class="w-5 h-5" aria-label="Timer hidden"></svg>
        }
        <button
          type="button"
          class="bb-pill-outline"
          [attr.aria-label]="timerVisible() ? 'Hide timer' : 'Show timer'"
          (click)="timerVisible.set(!timerVisible())"
        >
          {{ timerVisible() ? 'Hide' : 'Show' }}
        </button>
      </div>

      <!-- Right: tools -->
      <div class="flex items-center justify-end gap-0.5 sm:gap-1">
        <button
          #hlButton
          type="button"
          data-hl-button
          [class]="cn('bb-tool', hl.active() && 'on')"
          title="Highlights &amp; Notes"
          [attr.aria-pressed]="!!hl.active()"
          (mousedown)="$event.preventDefault()"
          (click)="hl.fromButton(hlButton)"
        >
          <svg [appIcon]="PenLine" class="w-5 h-5"></svg>
          <span class="hidden md:inline">Highlights &amp; Notes</span>
        </button>

        @if (isMath()) {
          <button
            type="button"
            [class]="cn('bb-tool', calculatorOpen() && 'on')"
            aria-label="Calculator"
            (click)="calculatorOpen.set(!calculatorOpen())"
          >
            <svg [appIcon]="CalculatorIcon" class="w-5 h-5"></svg>
            <span class="hidden lg:inline">Calculator</span>
          </button>

          <button type="button" class="bb-tool" aria-label="Reference" (click)="referenceOpen.set(true)">
            <svg [appIcon]="BookOpen" class="w-5 h-5"></svg>
            <span class="hidden lg:inline">Reference</span>
          </button>
        }

        <app-dropdown-menu align="end" contentClass="w-56">
          <button appDropdownTrigger type="button" class="bb-tool" aria-label="More">
            <svg [appIcon]="EllipsisVertical" class="w-5 h-5"></svg>
            <span class="hidden md:inline">More</span>
          </button>
          <button appDropdownMenuItem type="button" class="gap-2 w-full" (click)="helpOpen.set(true)">
            <svg [appIcon]="HelpCircle" class="w-4 h-4"></svg>
            Help
          </button>
          <button
            appDropdownMenuItem
            type="button"
            class="gap-2 w-full"
            [disabled]="zoom() >= MAX_ZOOM"
            (click)="zoomIn()"
          >
            <svg [appIcon]="ZoomIn" class="w-4 h-4"></svg>
            Zoom In @if (zoom() < MAX_ZOOM) {({{ zoomPercent() }}%)}
          </button>
          <button
            appDropdownMenuItem
            type="button"
            class="gap-2 w-full"
            [disabled]="zoom() <= MIN_ZOOM"
            (click)="zoomOut()"
          >
            <svg [appIcon]="ZoomOut" class="w-4 h-4"></svg>
            Zoom Out @if (zoom() > MIN_ZOOM) {({{ zoomPercent() }}%)}
          </button>
          <app-dropdown-menu-separator />
          <button appDropdownMenuItem type="button" class="gap-2 w-full text-destructive" (click)="exit.emit()">
            <svg [appIcon]="LogOut" class="w-4 h-4"></svg>
            Exit Test
          </button>
        </app-dropdown-menu>
      </div>

      @if (directionsOpen()) {
        <div class="fixed inset-0 z-40" aria-hidden="true" (click)="directionsOpen.set(false)"></div>
        <div
          class="absolute left-3 right-3 sm:left-6 sm:right-auto sm:w-[36rem] top-full mt-2 z-50 rounded-xl bg-white shadow-2xl border p-5 text-sm leading-relaxed select-text"
          role="dialog"
          aria-label="Directions"
        >
          <div class="flex items-start justify-between gap-4 mb-2">
            <h2 class="font-bold text-base">Directions</h2>
            <button
              type="button"
              class="p-1 rounded-md hover:bg-black/5"
              aria-label="Close directions"
              (click)="directionsOpen.set(false)"
            >
              <svg [appIcon]="X" class="w-4 h-4"></svg>
            </button>
          </div>
          <p>{{ directions() }}</p>
        </div>
      }
    </header>

    <app-calculator [(open)]="calculatorOpen" />
    <app-reference-sheet [(open)]="referenceOpen" />
    <app-help-modal [(open)]="helpOpen" />
  `,
  host: { class: 'contents', '(document:keydown.escape)': 'directionsOpen.set(false)' },
})
export class ExamHeader {
  readonly exit = output<void>();

  protected readonly store = inject(ExamStore);
  protected readonly hl = inject(ExamHighlighter);
  protected readonly cn = cn;
  protected readonly MIN_ZOOM = MIN_ZOOM;
  protected readonly MAX_ZOOM = MAX_ZOOM;

  protected readonly BookOpen = BookOpen;
  protected readonly CalculatorIcon = CalculatorIcon;
  protected readonly ChevronDown = ChevronDown;
  protected readonly Clock = Clock;
  protected readonly EllipsisVertical = EllipsisVertical;
  protected readonly HelpCircle = HelpCircle;
  protected readonly LogOut = LogOut;
  protected readonly PenLine = PenLine;
  protected readonly X = X;
  protected readonly ZoomIn = ZoomIn;
  protected readonly ZoomOut = ZoomOut;

  protected readonly timerVisible = signal(true);
  protected readonly calculatorOpen = signal(false);
  protected readonly referenceOpen = signal(false);
  protected readonly helpOpen = signal(false);
  protected readonly directionsOpen = signal(false);

  protected readonly zoom = this.store.zoomLevel;
  protected readonly zoomPercent = computed(() => Math.round(this.zoom() * 100));

  protected readonly isMath = computed(() => this.store.currentModule()?.section === 'math');
  protected readonly sectionLabel = computed(() => {
    const module = this.store.currentModule();
    if (!module) return 'Loading...';
    const n = module.module === 'module_1' ? 1 : 2;
    return module.section === 'reading_writing'
      ? `Section 1, Module ${n}: Reading and Writing`
      : `Section 2, Module ${n}: Math`;
  });
  protected readonly directions = computed(() =>
    this.isMath() ? DIRECTIONS.math : DIRECTIONS.reading_writing,
  );

  protected readonly timerClass = computed(() => {
    const left = this.store.timeLeft();
    if (left <= 60) return 'critical';
    if (left <= 300) return 'warning';
    return '';
  });
  protected readonly formattedTime = computed(() => {
    const seconds = this.store.timeLeft();
    return `${Math.floor(seconds / 60)}:${(seconds % 60).toString().padStart(2, '0')}`;
  });

  constructor() {
    const timer = setInterval(() => this.store.tickTimer(), 1000);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  protected zoomIn(): void {
    if (this.zoom() < MAX_ZOOM) this.store.setZoomLevel(this.zoom() + 0.25);
  }

  protected zoomOut(): void {
    if (this.zoom() > MIN_ZOOM) this.store.setZoomLevel(this.zoom() - 0.25);
  }
}

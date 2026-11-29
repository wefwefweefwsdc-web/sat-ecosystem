import { Component, DestroyRef, ElementRef, computed, effect, inject, model, signal } from '@angular/core';
import { ArrowDownRight, GripHorizontal, Maximize2, Minimize2, X as CloseIcon } from 'lucide';
import { Button, Icon } from '@ui';
import { cn } from '../../lib/utils';

/**
 * Port of frontend/src/components/features/exam/Calculator.tsx — Desmos in a draggable,
 * resizable panel, the way Bluebook does it.
 *
 * Graphing only. Bluebook gives the student one calculator — Desmos' graphing one, which
 * does everything the scientific one does — so the Scientific/Graphing tabs React had are
 * gone rather than offering a mode the real exam has no equivalent for.
 *
 * Two things are deliberately unchanged from React:
 *  - the panel is hidden with `display: none` rather than removed, so the Desmos iframe
 *    keeps its state (and the entered expressions) across open and close;
 *  - while dragging, left/top are written straight onto the element instead of through a
 *    binding. The bound `position` signal only changes on mouse-up, so Angular never fights
 *    those writes — the same reason React kept a ref for the live value.
 */
/**
 * Bigger than the React default (480x580): with only the graphing embed left, the panel is
 * sized for a graph rather than for a keypad. One constant so the opening effect, the
 * initial signal and the re-centring maths cannot drift apart.
 */
const DEFAULT_SIZE = { width: 560, height: 640 };

@Component({
  selector: 'app-calculator',
  imports: [Button, Icon],
  template: `
    <!-- Draggable Header -->
    <div
      class="h-12 bg-muted/50 border-b flex items-center justify-between px-3 cursor-grab active:cursor-grabbing select-none"
      (mousedown)="onDragStart($event)"
    >
      <div class="flex items-center gap-2">
        <svg [appIcon]="GripHorizontal" class="w-4 h-4 text-muted-foreground"></svg>
        <span class="font-semibold text-sm">Graphing Calculator (Desmos)</span>
      </div>
      <div class="flex items-center gap-1" (mousedown)="$event.stopPropagation()">
        <button appButton variant="ghost" size="icon" class="h-7 w-7" (click)="minimized.set(!minimized())">
          <svg [appIcon]="minimized() ? Maximize2 : Minimize2" class="w-3.5 h-3.5"></svg>
        </button>
        <button
          appButton
          variant="ghost"
          size="icon"
          class="h-7 w-7 hover:bg-destructive/10 hover:text-destructive"
          (click)="open.set(false)"
        >
          <svg [appIcon]="CloseIcon" class="w-4 h-4"></svg>
        </button>
      </div>
    </div>

    @if (!minimized()) {
      <div class="flex-1 h-[calc(100%-48px)] flex flex-col relative">
        <div class="flex-1 relative">
          <iframe
            src="https://www.desmos.com/calculator"
            title="Desmos Graphing Calculator"
            class="absolute inset-0 w-full h-full border-0"
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
          ></iframe>
          <!-- Drag/resize shield: stops the iframe eating mouse events while moving -->
          @if (dragging() || resizing()) {
            <div class="absolute inset-0 z-10"></div>
          }
        </div>
      </div>

      <!-- Resize Handle -->
      <div
        class="absolute bottom-0 right-0 w-6 h-6 cursor-nwse-resize flex items-end justify-end p-0.5 z-10 opacity-50 hover:opacity-100"
        (mousedown)="onResizeStart($event)"
      >
        <svg [appIcon]="ArrowDownRight" class="w-4 h-4 text-primary"></svg>
      </div>
    }
  `,
  host: {
    '[class]': 'classes()',
    '[style.left.px]': 'position().x',
    '[style.top.px]': 'position().y',
    '[style.width.px]': 'minimized() ? null : size().width',
    '[style.height.px]': 'minimized() ? null : size().height',
    '[style.display]': 'open() ? null : "none"',
  },
})
export class Calculator {
  readonly open = model(false);

  protected readonly GripHorizontal = GripHorizontal;
  protected readonly Maximize2 = Maximize2;
  protected readonly Minimize2 = Minimize2;
  protected readonly CloseIcon = CloseIcon;
  protected readonly ArrowDownRight = ArrowDownRight;

  protected readonly minimized = signal(false);
  protected readonly position = signal({ x: 100, y: 80 });
  protected readonly size = signal({ ...DEFAULT_SIZE });
  protected readonly dragging = signal(false);
  protected readonly resizing = signal(false);

  private readonly el = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private dragOffset = { x: 0, y: 0 };
  /** The live position during a drag; synced into the signal on mouse-up. */
  private livePosition = { x: 100, y: 80 };

  protected readonly classes = computed(() =>
    cn(
      'fixed z-50 bg-card border-2 border-border rounded-xl shadow-2xl overflow-hidden',
      this.minimized() ? 'w-72 h-12' : '',
      this.dragging() && 'cursor-grabbing',
    ),
  );

  constructor() {
    // Opening re-centres the panel and restores its default size, as in React.
    effect(() => {
      if (!this.open()) return;
      this.minimized.set(false);
      const next = { x: Math.max(50, (window.innerWidth - DEFAULT_SIZE.width) / 2), y: 80 };
      this.position.set(next);
      this.livePosition = next;
      this.size.set({ ...DEFAULT_SIZE });
    });
    inject(DestroyRef).onDestroy(() => this.unlisten());
  }

  protected onDragStart(event: MouseEvent): void {
    if (this.minimized()) return;
    const rect = this.el.getBoundingClientRect();
    this.dragOffset = { x: event.clientX - rect.left, y: event.clientY - rect.top };
    this.dragging.set(true);
    this.listen();
  }

  protected onResizeStart(event: MouseEvent): void {
    event.stopPropagation();
    this.resizing.set(true);
    this.listen();
  }

  private listen(): void {
    document.addEventListener('mousemove', this.onMouseMove);
    document.addEventListener('mouseup', this.onMouseUp);
  }

  private readonly onMouseMove = (event: MouseEvent): void => {
    if (this.dragging()) {
      const x = Math.max(0, Math.min(window.innerWidth - this.size().width, event.clientX - this.dragOffset.x));
      const y = Math.max(0, Math.min(window.innerHeight - 40, event.clientY - this.dragOffset.y));
      // Straight to the DOM — a signal write here would re-render on every mousemove.
      this.el.style.left = `${x}px`;
      this.el.style.top = `${y}px`;
      this.livePosition = { x, y };
    } else if (this.resizing()) {
      const rect = this.el.getBoundingClientRect();
      this.size.set({
        width: Math.max(300, event.clientX - rect.left),
        height: Math.max(400, event.clientY - rect.top),
      });
    }
  };

  private readonly onMouseUp = (): void => {
    if (this.dragging()) this.position.set(this.livePosition);
    this.dragging.set(false);
    this.resizing.set(false);
    this.unlisten();
  };

  private unlisten(): void {
    document.removeEventListener('mousemove', this.onMouseMove);
    document.removeEventListener('mouseup', this.onMouseUp);
  }
}

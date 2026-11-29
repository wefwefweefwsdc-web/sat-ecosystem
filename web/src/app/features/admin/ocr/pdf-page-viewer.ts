import {
  Component,
  DestroyRef,
  ElementRef,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ApiClient } from '@core/api/api-client';

/** One figure box on a rendered page. `bbox` is `[x1, y1, x2, y2]`, normalised to 0-1. */
export interface PageFigureBox {
  bbox: number[];
  question_ref: number | null;
}

interface Size {
  w: number;
  h: number;
}

/**
 * Port of frontend/src/components/features/ocr/PDFPageViewer.tsx.
 *
 * The left half of the review workstation: the page the question was read off, so the reviewer
 * can check the extraction against the paper rather than against their memory of it.
 *
 * Three things here are less obvious than they look:
 *
 *  - The image is fetched, not linked. `/ocr/jobs/{id}/page-image/{n}` is behind the admin
 *    guard, and an `<img src>` would be a request the browser makes on its own, without the
 *    bearer token. So it goes through `ApiClient.blob()` and becomes an object URL — which then
 *    has to be revoked by hand, both when the page changes and when the component goes away.
 *
 *  - Zoom 1 means "fit", not "100% of the pixels". The image is first scaled down to the
 *    largest size that fits the viewport (`fitted`), and the zoom transform is applied on top
 *    of that. A page render is ~1700px tall; at true 100% the reviewer would open onto a corner
 *    of it.
 *
 *  - The figure overlays are positioned in percentages of the fitted box, so they follow the
 *    image through every zoom and pan without a single recalculation.
 */
@Component({
  selector: 'app-ocr-pdf-page-viewer',
  host: { class: 'flex flex-col h-full bg-gray-100 dark:bg-gray-900 min-h-0' },
  template: `
    <!-- Toolbar -->
    <div
      class="flex shrink-0 items-center justify-between border-b bg-white px-3 py-2 text-sm dark:bg-gray-800"
    >
      <div class="flex items-center gap-2">
        <button
          type="button"
          [disabled]="pageNumber() <= 1"
          class="rounded px-2 py-1 hover:bg-gray-100 disabled:opacity-30 dark:hover:bg-gray-700"
          (click)="pageChange.emit(pageNumber() - 1)"
        >
          &#8592;
        </button>
        <span class="text-gray-600 dark:text-gray-300">
          Page {{ pageNumber() }}{{ totalPages() ? ' / ' + totalPages() : '' }}
        </span>
        <button
          type="button"
          [disabled]="totalPages() ? pageNumber() >= totalPages()! : false"
          class="rounded px-2 py-1 hover:bg-gray-100 disabled:opacity-30 dark:hover:bg-gray-700"
          (click)="pageChange.emit(pageNumber() + 1)"
        >
          &#8594;
        </button>
      </div>
      <div class="flex items-center gap-2">
        <button
          type="button"
          class="rounded px-2 py-1 hover:bg-gray-100 dark:hover:bg-gray-700"
          (click)="stepZoom(-0.25)"
        >
          &#8722;
        </button>
        <span class="w-12 text-center text-gray-500">{{ zoomPercent() }}%</span>
        <button
          type="button"
          class="rounded px-2 py-1 hover:bg-gray-100 dark:hover:bg-gray-700"
          (click)="stepZoom(0.25)"
        >
          +
        </button>
        <button
          type="button"
          class="rounded px-2 py-1 text-xs hover:bg-gray-100 dark:hover:bg-gray-700"
          (click)="resetView()"
        >
          Fit
        </button>
      </div>
    </div>

    <!-- Viewport: the image is never larger than this at zoom 1 -->
    <div
      #viewport
      class="flex min-h-0 flex-1 cursor-grab items-center justify-center overflow-hidden active:cursor-grabbing"
      (wheel)="onWheel($event)"
      (mousedown)="onMouseDown($event)"
      (mousemove)="onMouseMove($event)"
      (mouseup)="stopDragging()"
      (mouseleave)="stopDragging()"
    >
      @if (blobUrl(); as src) {
        @if (fitted(); as box) {
          <div
            class="relative"
            [style.width.px]="box.w"
            [style.height.px]="box.h"
            [style.transform]="transform()"
            [style.transformOrigin]="'center center'"
            [style.transition]="isDragging() ? 'none' : 'transform 0.15s ease-out'"
            [style.willChange]="'transform'"
          >
            <img
              [src]="src"
              [alt]="'Page ' + pageNumber()"
              class="block h-full w-full select-none"
              draggable="false"
              (load)="readNaturalSize($event)"
            />
            <!-- Figure overlays, positioned relative to the fitted image -->
            @for (fig of figures(); track $index) {
              <div
                [class]="figureClass(fig)"
                [style.left.%]="fig.bbox[0] * 100"
                [style.top.%]="fig.bbox[1] * 100"
                [style.width.%]="(fig.bbox[2] - fig.bbox[0]) * 100"
                [style.height.%]="(fig.bbox[3] - fig.bbox[1]) * 100"
              ></div>
            }
          </div>
        } @else {
          <!-- Loaded, but the natural size is not known yet: render it out of sight to read it -->
          <img
            [src]="src"
            alt=""
            class="pointer-events-none absolute h-0 w-0 opacity-0"
            (load)="readNaturalSize($event)"
          />
          <div class="animate-pulse text-gray-400">Loading page...</div>
        }
      } @else if (imageError()) {
        <div class="text-gray-500">Failed to load page image</div>
      } @else {
        <div class="animate-pulse text-gray-400">Loading page...</div>
      }
    </div>
  `,
})
export class OcrPdfPageViewer {
  /** An API path, not a URL — see the class comment on why it is fetched rather than linked. */
  readonly imageUrl = input.required<string>();
  readonly figures = input<PageFigureBox[]>([]);
  readonly activeFigure = input<number | null>(null);
  readonly pageNumber = input.required<number>();
  readonly totalPages = input<number | undefined>(undefined);
  readonly pageChange = output<number>();

  private readonly api = inject(ApiClient);
  private readonly destroyRef = inject(DestroyRef);
  private readonly viewport = viewChild<ElementRef<HTMLDivElement>>('viewport');

  protected readonly zoom = signal(1);
  protected readonly pan = signal<{ x: number; y: number }>({ x: 0, y: 0 });
  protected readonly isDragging = signal(false);
  private dragStart = { x: 0, y: 0 };
  protected readonly blobUrl = signal<string | null>(null);
  protected readonly imageError = signal(false);
  private readonly imgNatural = signal<Size | null>(null);
  private readonly containerSize = signal<Size | null>(null);

  protected readonly zoomPercent = computed(() => Math.round(this.zoom() * 100));
  protected readonly transform = computed(() => {
    const { x, y } = this.pan();
    return `translate(${x}px, ${y}px) scale(${this.zoom()})`;
  });

  /**
   * The largest the page can be drawn while still fitting entirely inside the viewport. Null
   * until both measurements exist, which is what puts the "Loading page..." state on screen.
   */
  protected readonly fitted = computed<Size | null>(() => {
    const natural = this.imgNatural();
    const container = this.containerSize();
    if (!natural || !container) return null;
    const scale = Math.min(container.w / natural.w, container.h / natural.h);
    return { w: natural.w * scale, h: natural.h * scale };
  });

  constructor() {
    // The viewport is a flex child of a flex child, so its height only exists once the browser
    // has laid the page out — and it changes again whenever the window does.
    effect((onCleanup) => {
      const element = this.viewport()?.nativeElement;
      if (!element) return;
      const observer = new ResizeObserver(([entry]) => {
        this.containerSize.set({ w: entry.contentRect.width, h: entry.contentRect.height });
      });
      observer.observe(element);
      onCleanup(() => observer.disconnect());
    });

    // One fetch per page. The cleanup both cancels a request whose answer is no longer wanted
    // and revokes the object URL it may already have produced; without the revoke, a long review
    // session would hold every page it had ever looked at in memory.
    effect((onCleanup) => {
      const path = this.imageUrl();
      let cancelled = false;
      let created: string | null = null;

      this.blobUrl.set(null);
      this.imageError.set(false);
      this.imgNatural.set(null);
      this.zoom.set(1);
      this.pan.set({ x: 0, y: 0 });

      this.api
        .blob(path)
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe({
          next: (blob) => {
            if (cancelled) return;
            created = URL.createObjectURL(blob);
            this.blobUrl.set(created);
          },
          error: () => {
            if (!cancelled) this.imageError.set(true);
          },
        });

      onCleanup(() => {
        cancelled = true;
        if (created) URL.revokeObjectURL(created);
      });
    });
  }

  protected figureClass(fig: PageFigureBox): string {
    const active = this.activeFigure() === fig.question_ref;
    return `absolute border-2 rounded-sm pointer-events-none ${
      active ? 'border-blue-500 bg-blue-500/10' : 'border-blue-300/50'
    }`;
  }

  protected readNaturalSize(event: Event): void {
    const img = event.target as HTMLImageElement;
    this.imgNatural.set({ w: img.naturalWidth, h: img.naturalHeight });
  }

  protected onWheel(event: WheelEvent): void {
    event.preventDefault();
    this.stepZoom(event.deltaY > 0 ? -0.1 : 0.1);
  }

  protected stepZoom(delta: number): void {
    this.zoom.update((prev) => Math.max(0.5, Math.min(5, prev + delta)));
  }

  protected onMouseDown(event: MouseEvent): void {
    const { x, y } = this.pan();
    this.dragStart = { x: event.clientX - x, y: event.clientY - y };
    this.isDragging.set(true);
  }

  protected onMouseMove(event: MouseEvent): void {
    if (!this.isDragging()) return;
    this.pan.set({ x: event.clientX - this.dragStart.x, y: event.clientY - this.dragStart.y });
  }

  protected stopDragging(): void {
    this.isDragging.set(false);
  }

  protected resetView(): void {
    this.zoom.set(1);
    this.pan.set({ x: 0, y: 0 });
  }
}

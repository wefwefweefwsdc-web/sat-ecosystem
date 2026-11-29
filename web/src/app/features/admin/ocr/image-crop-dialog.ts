import {
  Component,
  DestroyRef,
  ElementRef,
  computed,
  effect,
  inject,
  input,
  model,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { firstValueFrom } from 'rxjs';
import { Check, Loader2, X, ZoomIn, ZoomOut } from 'lucide';
import { Button, DIALOG, Icon, ToastService } from '@ui';
import { ApiClient } from '@core/api/api-client';
import { OcrService } from '@core/ocr';

/** A rectangle in the image's own pixels — what the canvas needs to cut the crop out. */
interface PixelCrop {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A rectangle in screen pixels relative to the displayed image — what the mouse produces. */
interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Cut `crop` (in natural image pixels) out of `src` and hand back a JPEG. Same canvas dance as
 * the React `getCroppedImg`, quality 0.9 included — the server stores whatever arrives, so the
 * quality is decided here and nowhere else.
 */
function cropToJpeg(src: string, crop: PixelCrop): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const image = document.createElement('img');
    image.addEventListener('load', () => {
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        reject(new Error('No 2d context'));
        return;
      }
      canvas.width = crop.width;
      canvas.height = crop.height;
      ctx.drawImage(
        image,
        crop.x,
        crop.y,
        crop.width,
        crop.height,
        0,
        0,
        crop.width,
        crop.height,
      );
      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error('Canvas to Blob failed'))),
        'image/jpeg',
        0.9,
      );
    });
    image.addEventListener('error', () => reject(new Error('Failed to decode page image')));
    image.setAttribute('crossOrigin', 'anonymous');
    image.src = src;
  });
}

/**
 * Port of frontend/src/components/features/ocr/ImageCropDialog.tsx.
 *
 * A question that refers to "the graph above" needs the graph. The extractor marks those with
 * `needs_image`; this dialog is how a reviewer gets one: open the page it came from, drag a box
 * round the figure, save, and the crop is uploaded and attached to the question.
 *
 * **Documented deviation.** React used `react-easy-crop`, which shows a *fixed* crop window
 * (4:3, since the component passed `aspect={undefined}` and that library's default is 4/3) and
 * has you drag the image around behind it. Here the box is drawn directly on the page with the
 * mouse, at whatever shape the figure is. The result is the same — a JPEG of a region of the
 * page at full render resolution — but a wide table no longer has to be cropped as though it
 * were a square, and no third-party cropper is added to the bundle. Page navigation and the
 * 0.5x-3x zoom are kept as they were.
 *
 * The page image is fetched rather than linked for the same reason as in the page viewer: the
 * endpoint is admin-guarded, so the browser cannot be trusted to ask for it on its own.
 */
@Component({
  selector: 'app-ocr-image-crop-dialog',
  imports: [Button, DIALOG, Icon],
  template: `
    <app-dialog
      [(open)]="open"
      class="flex h-[85vh] max-w-4xl flex-col gap-0 p-0"
    >
      <div appDialogHeader class="shrink-0 border-b px-6 py-4">
        <h2 appDialogTitle>Crop Image from PDF</h2>
        <p appDialogDescription>
          Select the graph, chart, or diagram area to attach to the question.
        </p>
      </div>

      <!-- Page navigation and zoom -->
      <div class="flex items-center justify-between border-b bg-muted/30 px-6 py-3">
        <div class="flex items-center gap-2">
          <button
            appButton
            variant="outline"
            size="sm"
            [disabled]="page() <= 1 || isLoadingPage()"
            (click)="page.set(max(1, page() - 1))"
          >
            Previous
          </button>
          <span class="px-3 text-sm font-medium">
            Page {{ page() }} of {{ totalPages() }}
          </span>
          <button
            appButton
            variant="outline"
            size="sm"
            [disabled]="page() >= totalPages() || isLoadingPage()"
            (click)="page.set(min(totalPages(), page() + 1))"
          >
            Next
          </button>
        </div>

        <div class="flex items-center gap-2">
          <button
            appButton
            variant="outline"
            size="sm"
            [disabled]="zoom() <= 0.5"
            (click)="setZoom(zoom() - 0.25)"
          >
            <svg [appIcon]="ZoomOut" class="h-4 w-4"></svg>
          </button>
          <span class="w-14 text-center text-sm font-medium">{{ zoomPercent() }}%</span>
          <button
            appButton
            variant="outline"
            size="sm"
            [disabled]="zoom() >= 3"
            (click)="setZoom(zoom() + 0.25)"
          >
            <svg [appIcon]="ZoomIn" class="h-4 w-4"></svg>
          </button>
        </div>
      </div>

      <!-- Crop area -->
      <div class="relative flex-1 overflow-auto bg-slate-900">
        @if (isLoadingPage()) {
          <div class="absolute inset-0 flex items-center justify-center">
            <svg [appIcon]="Loader2" class="h-8 w-8 animate-spin text-white"></svg>
            <span class="ml-2 text-white">Loading page...</span>
          </div>
        } @else if (pageImageUrl(); as src) {
          <div class="flex min-h-full min-w-full items-start justify-center p-4">
            <div
              #stage
              class="relative cursor-crosshair select-none"
              (mousedown)="startSelection($event)"
              (mousemove)="extendSelection($event)"
              (mouseup)="endSelection()"
              (mouseleave)="endSelection()"
            >
              <img
                #image
                [src]="src"
                alt="PDF page"
                class="block max-w-none select-none"
                draggable="false"
                [style.width.px]="displayWidth()"
                (load)="onImageLoad()"
              />
              @if (selection(); as sel) {
                <div
                  class="pointer-events-none absolute border-2 border-blue-400 bg-blue-400/10"
                  [style.left.px]="sel.x"
                  [style.top.px]="sel.y"
                  [style.width.px]="sel.w"
                  [style.height.px]="sel.h"
                ></div>
                <!-- Everything outside the box is dimmed, so the eye goes to the crop -->
                <div
                  class="pointer-events-none absolute inset-0 bg-slate-900/50"
                  [style.clipPath]="maskPath(sel)"
                ></div>
              } @else {
                <div
                  class="pointer-events-none absolute inset-x-0 top-2 text-center text-xs text-white/70"
                >
                  Drag to select the figure
                </div>
              }
            </div>
          </div>
        } @else {
          <div class="absolute inset-0 flex items-center justify-center text-white">
            <p>Failed to load page. Please try again.</p>
          </div>
        }
      </div>

      <div appDialogFooter class="border-t px-6 py-4">
        <button appButton variant="outline" [disabled]="isUploading()" (click)="open.set(false)">
          <svg [appIcon]="X" class="mr-2 h-4 w-4"></svg>
          Cancel
        </button>
        <button appButton [disabled]="isUploading() || !selection()" (click)="save()">
          @if (isUploading()) {
            <svg [appIcon]="Loader2" class="mr-2 h-4 w-4 animate-spin"></svg>
            Saving...
          } @else {
            <svg [appIcon]="Check" class="mr-2 h-4 w-4"></svg>
            Save &amp; Attach
          }
        </button>
      </div>
    </app-dialog>
  `,
})
export class OcrImageCropDialog {
  readonly open = model(false);
  readonly jobId = input.required<number>();
  readonly questionId = input.required<number>();
  /** The page the question was extracted from — where the figure most likely is. */
  readonly pageNumber = input.required<number>();
  readonly totalPages = input.required<number>();

  readonly imageSaved = output<{ questionId: number; imageUrl: string }>();

  private readonly api = inject(ApiClient);
  private readonly ocr = inject(OcrService);
  private readonly toast = inject(ToastService);
  private readonly destroyRef = inject(DestroyRef);

  private readonly image = viewChild<ElementRef<HTMLImageElement>>('image');

  protected readonly Check = Check;
  protected readonly Loader2 = Loader2;
  protected readonly X = X;
  protected readonly ZoomIn = ZoomIn;
  protected readonly ZoomOut = ZoomOut;

  protected readonly page = signal(1);
  protected readonly zoom = signal(1);
  protected readonly pageImageUrl = signal<string | null>(null);
  protected readonly isLoadingPage = signal(false);
  protected readonly isUploading = signal(false);
  protected readonly selection = signal<Rect | null>(null);

  /** The image's own width at zoom 1, measured on load; the zoom scales it from there. */
  private readonly naturalDisplayWidth = signal(0);
  private dragOrigin: { x: number; y: number } | null = null;

  protected readonly zoomPercent = computed(() => Math.round(this.zoom() * 100));
  /** Null until the image has loaded, so the `width` style is simply absent until then. */
  protected readonly displayWidth = computed(() => {
    const width = this.naturalDisplayWidth();
    return width > 0 ? width * this.zoom() : null;
  });

  protected readonly max = Math.max;
  protected readonly min = Math.min;

  constructor() {
    // Opening the dialog starts from the question's own page, with nothing selected.
    effect(() => {
      if (!this.open()) return;
      this.page.set(this.pageNumber());
      this.zoom.set(1);
      this.selection.set(null);
    });

    // One fetch per page; the object URL is revoked when the page changes or the dialog closes.
    effect((onCleanup) => {
      const jobId = this.jobId();
      const page = this.page();
      if (!this.open()) return;

      let cancelled = false;
      let created: string | null = null;
      this.pageImageUrl.set(null);
      this.selection.set(null);
      this.isLoadingPage.set(true);

      this.api
        .blob(this.ocr.pageImagePath(jobId, page))
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe({
          next: (blob) => {
            if (cancelled) return;
            created = URL.createObjectURL(blob);
            this.pageImageUrl.set(created);
            this.isLoadingPage.set(false);
          },
          error: () => {
            if (cancelled) return;
            this.isLoadingPage.set(false);
            this.toast.toast({
              title: 'Error',
              description: 'Failed to load PDF page. Please try again.',
              variant: 'destructive',
            });
          },
        });

      onCleanup(() => {
        cancelled = true;
        if (created) URL.revokeObjectURL(created);
      });
    });
  }

  protected onImageLoad(): void {
    const img = this.image()?.nativeElement;
    if (!img) return;
    // Read the intrinsic width once, then drive the displayed width from the zoom. Reading
    // clientWidth instead would feed the zoom back into itself.
    this.naturalDisplayWidth.set(img.naturalWidth);
    // A page render is ~1200px wide; start it whole rather than at true pixel size.
    const available = img.parentElement?.parentElement?.clientWidth ?? img.naturalWidth;
    if (available > 0 && img.naturalWidth > available) {
      this.naturalDisplayWidth.set(available - 32);
    }
  }

  protected setZoom(value: number): void {
    this.zoom.set(Math.max(0.5, Math.min(3, value)));
    this.selection.set(null);
  }

  protected startSelection(event: MouseEvent): void {
    const img = this.image()?.nativeElement;
    if (!img) return;
    event.preventDefault();
    const rect = img.getBoundingClientRect();
    this.dragOrigin = { x: event.clientX - rect.left, y: event.clientY - rect.top };
    this.selection.set({ x: this.dragOrigin.x, y: this.dragOrigin.y, w: 0, h: 0 });
  }

  protected extendSelection(event: MouseEvent): void {
    const origin = this.dragOrigin;
    const img = this.image()?.nativeElement;
    if (!origin || !img) return;
    const rect = img.getBoundingClientRect();
    const x = Math.max(0, Math.min(rect.width, event.clientX - rect.left));
    const y = Math.max(0, Math.min(rect.height, event.clientY - rect.top));
    this.selection.set({
      x: Math.min(origin.x, x),
      y: Math.min(origin.y, y),
      w: Math.abs(x - origin.x),
      h: Math.abs(y - origin.y),
    });
  }

  protected endSelection(): void {
    if (!this.dragOrigin) return;
    this.dragOrigin = null;
    // A click with no drag is not a crop — drop it so the Save button stays disabled.
    const sel = this.selection();
    if (sel && (sel.w < 8 || sel.h < 8)) this.selection.set(null);
  }

  /** Punch the selection out of the dimming overlay: outer rect, then the box, wound backwards. */
  protected maskPath(sel: Rect): string {
    const right = sel.x + sel.w;
    const bottom = sel.y + sel.h;
    return (
      `polygon(0 0, 100% 0, 100% 100%, 0 100%, 0 0, ` +
      `${sel.x}px ${sel.y}px, ${sel.x}px ${bottom}px, ${right}px ${bottom}px, ` +
      `${right}px ${sel.y}px, ${sel.x}px ${sel.y}px)`
    );
  }

  protected async save(): Promise<void> {
    const src = this.pageImageUrl();
    const sel = this.selection();
    const img = this.image()?.nativeElement;
    if (!src || !sel || !img) {
      this.toast.toast({
        title: 'No Selection',
        description: 'Please select an area to crop.',
        variant: 'destructive',
      });
      return;
    }

    // The box was drawn on the scaled image; the crop has to be cut from the full-size one.
    const scale = img.naturalWidth / img.clientWidth;
    const crop: PixelCrop = {
      x: Math.round(sel.x * scale),
      y: Math.round(sel.y * scale),
      width: Math.round(sel.w * scale),
      height: Math.round(sel.h * scale),
    };

    this.isUploading.set(true);
    try {
      const blob = await cropToJpeg(src, crop);
      const questionId = this.questionId();
      const result = await firstValueFrom(this.ocr.uploadQuestionImage(questionId, blob));
      this.toast.toast({
        title: 'Image Saved',
        description: 'The cropped image has been attached to the question.',
      });
      this.imageSaved.emit({ questionId, imageUrl: result.question_image_url });
      this.open.set(false);
    } catch {
      this.toast.toast({
        title: 'Upload Failed',
        description: 'Could not save the cropped image. Please try again.',
        variant: 'destructive',
      });
    } finally {
      this.isUploading.set(false);
    }
  }
}

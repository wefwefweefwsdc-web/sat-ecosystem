import { Component, computed, input, output, signal } from '@angular/core';
import { AlertCircle, FileText, Loader2, Upload } from 'lucide';
import { Icon } from '@ui';
import { cn } from '@lib/utils';

/**
 * Port of frontend/src/components/features/ocr/UploadZone.tsx.
 *
 * react-dropzone is replaced by the three DOM events it was wrapping. Dropping a file is
 * `dragover` (which must be cancelled, or the browser navigates to the file instead),
 * `dragleave` and `drop`; clicking is a hidden `<input type="file">`. The drag counter is the
 * one subtlety: `dragleave` fires when the pointer crosses into a *child* element, so counting
 * enters and leaves is what keeps the highlight from flickering over the inner text.
 */
@Component({
  selector: 'app-ocr-upload-zone',
  imports: [Icon],
  template: `
    <div [class]="userClass()">
      <div
        [class]="zoneClasses()"
        (click)="picker.click()"
        (dragenter)="onDragEnter($event)"
        (dragover)="onDragOver($event)"
        (dragleave)="onDragLeave($event)"
        (drop)="onDrop($event)"
      >
        <input
          #picker
          type="file"
          accept="application/pdf,.pdf"
          class="hidden"
          [disabled]="isUploading()"
          (change)="onPicked($event)"
        />

        <div class="flex flex-col items-center justify-center gap-4 text-center">
          @if (isUploading()) {
            <svg [appIcon]="Loader2" class="h-12 w-12 animate-spin text-primary"></svg>
            <div>
              <p class="text-lg font-medium">Uploading...</p>
              <p class="text-sm text-muted-foreground">Please wait</p>
            </div>
          } @else if (isDragActive()) {
            <svg [appIcon]="Upload" class="h-12 w-12 text-primary"></svg>
            <p class="text-lg font-medium">Drop your PDF here</p>
          } @else {
            <svg [appIcon]="FileText" class="h-12 w-12 text-muted-foreground"></svg>
            <div>
              <p class="text-lg font-medium">Drag &amp; drop your SAT PDF here</p>
              <p class="text-sm text-muted-foreground">
                or click to browse (max {{ maxSizeMB() }}MB)
              </p>
            </div>
          }
        </div>
      </div>

      @if (error(); as message) {
        <div class="mt-3 flex items-center gap-2 text-sm text-destructive">
          <svg [appIcon]="AlertCircle" class="h-4 w-4"></svg>
          {{ message }}
        </div>
      }
    </div>
  `,
})
export class OcrUploadZone {
  readonly isUploading = input(false);
  readonly maxSizeMB = input(100);
  readonly userClass = input<string>('', { alias: 'class' });
  readonly upload = output<File>();

  protected readonly AlertCircle = AlertCircle;
  protected readonly FileText = FileText;
  protected readonly Loader2 = Loader2;
  protected readonly Upload = Upload;

  protected readonly error = signal<string | null>(null);
  /** Enters minus leaves. Above zero means the pointer is somewhere inside the zone. */
  private readonly dragDepth = signal(0);
  protected readonly isDragActive = computed(() => this.dragDepth() > 0);

  protected zoneClasses = computed(() =>
    cn(
      'relative border-2 border-dashed rounded-lg p-8 transition-all cursor-pointer',
      'hover:border-primary hover:bg-primary/5',
      this.isDragActive() && 'border-primary bg-primary/10',
      this.isUploading() && 'opacity-50 cursor-not-allowed',
      this.error() && 'border-destructive',
    ),
  );

  protected onDragEnter(event: DragEvent): void {
    event.preventDefault();
    if (this.isUploading()) return;
    this.dragDepth.update((d) => d + 1);
  }

  protected onDragOver(event: DragEvent): void {
    // Without this the browser opens the dropped file in the tab. The drop never reaches us.
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
  }

  protected onDragLeave(event: DragEvent): void {
    event.preventDefault();
    this.dragDepth.update((d) => Math.max(0, d - 1));
  }

  protected onDrop(event: DragEvent): void {
    event.preventDefault();
    this.dragDepth.set(0);
    if (this.isUploading()) return;
    const file = event.dataTransfer?.files?.[0];
    if (file) this.accept(file);
  }

  protected onPicked(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    // Clear it, or picking the same file twice in a row fires no change event.
    input.value = '';
    if (file) this.accept(file);
  }

  /** The same two checks the React version made before handing the file up. */
  private accept(file: File): void {
    this.error.set(null);

    if (!file.name.toLowerCase().endsWith('.pdf')) {
      this.error.set('Please upload a PDF file');
      return;
    }
    if (file.size / (1024 * 1024) > this.maxSizeMB()) {
      this.error.set(`File too large. Maximum size is ${this.maxSizeMB()}MB`);
      return;
    }
    this.upload.emit(file);
  }

  /** The page calls this when the upload it started came back with an error. */
  showError(message: string): void {
    this.error.set(message);
  }
}

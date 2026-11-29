import { Component, computed, inject, input, output, signal } from '@angular/core';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Check,
  FileJson,
  FileText,
  Upload,
  type IconNode,
} from 'lucide';
import { cn } from '@lib/utils';
import { Button, Icon, ToastService } from '@ui';
import type { ParsedQuestion } from './test-creation.types';

/**
 * Port of frontend/src/components/features/admin/TestCreation/UploadStep.tsx.
 *
 * react-dropzone becomes the native drag events plus a hidden file input, the same pattern
 * the OCR import page already uses. Everything else — the double JSON.parse with the
 * backslash-repair fallback, the toasts, the two status cards — is unchanged.
 */

@Component({
  selector: 'app-create-test-file-status',
  imports: [Icon],
  host: { '[class]': 'classes()' },
  template: `
    <div [class]="tileClass()">
      @if (file()) {
        <svg [appIcon]="Check" class="w-5 h-5"></svg>
      } @else {
        <svg [appIcon]="icon()" class="w-5 h-5"></svg>
      }
    </div>
    <div class="flex-1 min-w-0">
      <div class="font-medium text-sm">{{ label() }}</div>
      <div class="text-xs text-muted-foreground truncate">
        @if (file(); as picked) {
          {{ shortName(picked) }}
          @if (extra()) {
            <span class="ml-1 text-green-600">({{ extra() }})</span>
          }
        } @else {
          Not uploaded
        }
      </div>
    </div>
  `,
})
export class CreateTestFileStatus {
  readonly label = input.required<string>();
  readonly file = input.required<File | null>();
  readonly icon = input.required<IconNode>();
  readonly extra = input<string | undefined>(undefined);

  protected readonly Check = Check;

  protected readonly classes = computed(() =>
    cn(
      'flex items-center gap-3 p-4 rounded-xl border w-56 text-left transition-all',
      this.file() ? 'bg-green-50 border-green-200' : 'bg-card border-border',
    ),
  );

  protected readonly tileClass = computed(() =>
    cn(
      'w-10 h-10 rounded-lg flex items-center justify-center',
      this.file() ? 'bg-green-500 text-white' : 'bg-muted',
    ),
  );

  protected shortName(file: File): string {
    return file.name.length > 15 ? `${file.name.slice(0, 15)}...` : file.name;
  }
}

@Component({
  selector: 'app-create-test-upload-step',
  imports: [Button, Icon, CreateTestFileStatus],
  host: { class: 'h-full flex flex-col items-center justify-center p-8' },
  template: `
    <div class="w-full max-w-2xl space-y-8">
      <!-- Header -->
      <div class="text-center space-y-2">
        <h1 class="text-3xl font-bold tracking-tight">Upload Files</h1>
        <p class="text-muted-foreground">Drop the OCR output JSON and source PDF to continue</p>
      </div>

      <!-- Dropzone. The picker sits outside it so its own click cannot re-enter the handler. -->
      <input
        #picker
        type="file"
        class="hidden"
        accept=".json,.pdf,application/json,application/pdf"
        multiple
        (change)="onPicked($event)"
      />
      <div
        [class]="dropzoneClass()"
        (click)="picker.click()"
        (dragenter)="onDragEnter($event)"
        (dragover)="onDragOver($event)"
        (dragleave)="onDragLeave($event)"
        (drop)="onDrop($event)"
      >
        <div class="flex justify-center mb-6">
          <div [class]="circleClass()">
            <svg [appIcon]="Upload" class="w-8 h-8 text-muted-foreground"></svg>
          </div>
        </div>

        <h2 class="text-2xl font-bold mb-3 text-center">
          @if (isDragActive()) {
            Drop files here...
          } @else {
            Drop your JSON &amp; PDF here
          }
        </h2>
        <p class="text-muted-foreground text-center mb-6">or click to browse your files</p>

        <!-- File status indicators -->
        <div class="flex gap-4 justify-center">
          <app-create-test-file-status
            label="Questions JSON"
            [file]="jsonFile()"
            [icon]="FileJson"
            [extra]="jsonExtra()"
          />
          <app-create-test-file-status label="Source PDF" [file]="pdfFile()" [icon]="FileText" />
        </div>
      </div>

      <!-- Validation message -->
      @if (jsonFile() && questionsCount() === 0) {
        <div
          class="flex items-center gap-2 text-amber-600 bg-amber-50 border border-amber-200 rounded-lg p-3"
        >
          <svg [appIcon]="AlertCircle" class="w-5 h-5 shrink-0"></svg>
          <span class="text-sm">No questions found in the JSON file. Please check the format.</span>
        </div>
      }

      <!-- Navigation -->
      <div class="flex justify-between">
        <button appButton variant="outline" size="lg" class="gap-2" (click)="prev.emit()">
          <svg [appIcon]="ArrowLeft" class="w-5 h-5"></svg>
          Back
        </button>

        <button
          appButton
          size="lg"
          class="gap-2 px-8"
          [disabled]="questionsCount() === 0"
          (click)="next.emit()"
        >
          Separate Modules
          <svg [appIcon]="ArrowRight" class="w-5 h-5"></svg>
        </button>
      </div>
    </div>
  `,
})
export class CreateTestUploadStep {
  readonly jsonFile = input.required<File | null>();
  readonly pdfFile = input.required<File | null>();
  readonly questionsCount = input.required<number>();
  readonly parseJsonQuestions = input.required<(data: unknown) => ParsedQuestion[]>();

  readonly jsonFileChange = output<File | null>();
  readonly pdfFileChange = output<File | null>();
  readonly questionsLoaded = output<ParsedQuestion[]>();
  readonly next = output<void>();
  readonly prev = output<void>();

  private readonly toast = inject(ToastService);

  protected readonly AlertCircle = AlertCircle;
  protected readonly ArrowLeft = ArrowLeft;
  protected readonly ArrowRight = ArrowRight;
  protected readonly FileJson = FileJson;
  protected readonly FileText = FileText;
  protected readonly Upload = Upload;

  private readonly dragDepth = signal(0);
  protected readonly isDragActive = computed(() => this.dragDepth() > 0);

  protected readonly jsonExtra = computed(() =>
    this.questionsCount() > 0 ? `${this.questionsCount()} questions` : undefined,
  );

  protected readonly dropzoneClass = computed(() =>
    cn(
      'border-2 border-dashed rounded-3xl p-12 transition-all cursor-pointer group',
      this.isDragActive()
        ? 'border-primary bg-primary/5 scale-[1.02]'
        : 'border-border hover:border-primary/50 hover:bg-muted/30',
    ),
  );

  protected readonly circleClass = computed(() =>
    cn(
      'w-20 h-20 rounded-full bg-muted flex items-center justify-center transition-transform',
      this.isDragActive() ? 'scale-110' : 'group-hover:scale-110',
    ),
  );

  protected onDragEnter(event: DragEvent): void {
    event.preventDefault();
    this.dragDepth.update((d) => d + 1);
  }

  protected onDragOver(event: DragEvent): void {
    event.preventDefault();
  }

  protected onDragLeave(event: DragEvent): void {
    event.preventDefault();
    this.dragDepth.update((d) => Math.max(0, d - 1));
  }

  protected onDrop(event: DragEvent): void {
    event.preventDefault();
    this.dragDepth.set(0);
    const files = Array.from(event.dataTransfer?.files ?? []);
    this.acceptFiles(files);
  }

  protected onPicked(event: Event): void {
    const input = event.target as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    // Clearing lets the same file be picked again and still fire `change`.
    input.value = '';
    this.acceptFiles(files);
  }

  private acceptFiles(files: File[]): void {
    for (const file of files) {
      if (file.type === 'application/json' || file.name.endsWith('.json')) {
        this.jsonFileChange.emit(file);
        void this.readJson(file);
      } else if (file.type === 'application/pdf' || file.name.endsWith('.pdf')) {
        this.pdfFileChange.emit(file);
        this.toast.toast({ title: 'PDF Ready', description: file.name });
      }
    }
  }

  private async readJson(file: File): Promise<void> {
    try {
      const raw = await file.text();
      let data: unknown;
      try {
        data = JSON.parse(raw);
      } catch {
        // OCR output sometimes contains lone backslashes (LaTeX); double them and retry.
        data = JSON.parse(raw.replace(/\\(?![\\"])/g, '\\\\'));
      }
      const questions = this.parseJsonQuestions()(data);
      this.questionsLoaded.emit(questions);
      this.toast.toast({
        title: 'Questions Loaded',
        description: `Found ${questions.length} questions in the file.`,
      });
    } catch (e) {
      console.error('JSON parse error:', e);
      this.toast.toast({
        title: 'Invalid JSON',
        description: 'Could not parse the JSON file. Please check the format.',
        variant: 'destructive',
      });
    }
  }
}

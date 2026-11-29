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
  untracked,
  viewChild,
} from '@angular/core';
import { DomSanitizer, type SafeHtml } from '@angular/platform-browser';
import { CdkDrag, CdkDragHandle, CdkDropList, moveItemInArray, type CdkDragDrop } from '@angular/cdk/drag-drop';
import { firstValueFrom } from 'rxjs';
import DOMPurify from 'dompurify';
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Crop,
  FileJson,
  FileText,
  GripVertical,
  HelpCircle,
  Image as ImageIcon,
  PanelLeft,
  PanelLeftClose,
  Sparkles,
  Trash2,
  Upload,
  Zap,
  ZoomIn,
  ZoomOut,
} from 'lucide';
import type { Question, QuestionOption } from '@core/exam/exam.types';
import { AdminService } from '@core/admin/admin.service';
import { QuestionService } from '@core/questions';
import { apiErrorMessage } from '@core/api/api-error';
import { cn } from '@lib/utils';
import { Badge, Button, DIALOG, Icon, Input, Label, ScrollArea, Switch, Textarea, ToastService } from '@ui';
import { QuestionEditor, type ExtendedQuestion } from './test-builder/question-editor';

/**
 * Port of frontend/src/pages/admin/ImportQuestionsPage.tsx — `/admin/import`, the screen an
 * admin uses to turn one OCR JSON dump plus the original exam PDF into a module's worth of
 * questions: read the batch, fix each question against the page it came from, crop the graphs
 * the OCR could not read, then push the whole batch at one module.
 *
 * Three libraries the React page leaned on are not here:
 *
 *  - `react-pdf` is `pdfjs-dist` used directly. React rendered with `renderTextLayer={false}`
 *    and `renderAnnotationLayer={false}`, so it only ever drew the page canvas — which is all
 *    of react-pdf this screen was using. The worker is the same `/pdf.worker.min.mjs` that
 *    already sits in `web/public`.
 *  - `react-dropzone` is the three DOM events it wraps, exactly as in the OCR upload zone.
 *  - `react-easy-crop` is a drag-a-rectangle overlay, the same deviation already documented in
 *    features/admin/ocr/image-crop-dialog.ts: react-easy-crop pans a fixed 4:3 window over the
 *    image, which is the wrong shape for a wide data table.
 *
 * **One fixed bug.** React's `handleSubmit` built each option as
 * `{ id: ..., text: opt }` where `opt` is already a `{id, text}` object, so every imported
 * option's text was the option object itself. The contract types `options` as an array of
 * records, so nothing rejected it — the questions just imported with unreadable choices.
 * Here it sends `text: opt.text`, and carries the option's image through as well.
 */

/** The loose shape the OCR JSON arrives in, before it becomes a real `Question`. */
interface ImportQuestion {
  passage_text?: string;
  question_text: string;
  question_type?: string;
  options?: QuestionOption[];
  correct_answer?: string[];
  explanation?: string;
  domain?: string;
  difficulty?: string;
  skill_tags?: string[];
  needs_image?: boolean;
  question_image_url?: string;
  chart_title?: string;
  chart_data?: string;
  passage?: {
    title?: string;
    content: string;
    source?: string;
    author?: string;
  };
}

type CropDestination = 'question' | 'passage' | 'optionA' | 'optionB' | 'optionC' | 'optionD';

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Tailwind's scanner reads .ts files, so these arbitrary variants have to live in a string
 * literal — written into the template an `&` would have to be escaped and the scanner would
 * never see the class. Copied verbatim from ImportQuestionsPage.tsx:702.
 */
const CHART_TABLE_CLASS =
  'overflow-x-auto [&_table]:w-full [&_table]:border-collapse [&_th]:bg-muted [&_th]:px-3 ' +
  '[&_th]:py-2 [&_th]:text-left [&_th]:text-xs [&_th]:font-semibold [&_th]:border ' +
  '[&_td]:px-3 [&_td]:py-1.5 [&_td]:text-sm [&_td]:border';

const IMAGE_KEYWORDS = [
  'graph',
  'chart',
  'figure',
  'diagram',
  'table',
  'image',
  'picture',
  'bar',
  'line graph',
  'scatterplot',
  'histogram',
];

/** Cut `crop` (in the image's own pixels) out of `src` and hand back a JPEG. */
function cropToJpeg(src: string, crop: Rect): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const image = document.createElement('img');
    image.addEventListener('load', () => {
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        reject(new Error('No 2d context'));
        return;
      }
      canvas.width = crop.w;
      canvas.height = crop.h;
      ctx.drawImage(image, crop.x, crop.y, crop.w, crop.h, 0, 0, crop.w, crop.h);
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error('Canvas is empty'));
      }, 'image/jpeg');
    });
    image.addEventListener('error', () => reject(new Error('Could not read the page image')));
    image.setAttribute('crossOrigin', 'anonymous');
    image.src = src;
  });
}

/** Turn `["A) text", …]` or `[{id, text}, …]` into the editor's option objects. */
function normalizeQuestion(raw: Record<string, unknown>): ImportQuestion {
  const q = raw as unknown as ImportQuestion & { options?: unknown };

  let options: QuestionOption[] | undefined = undefined;
  if (Array.isArray(q.options)) {
    options = (q.options as Array<string | QuestionOption>).map((opt, i) => {
      if (typeof opt === 'string') {
        const match = /^([A-D])[)\.\s:]+\s*(.*)$/i.exec(opt);
        if (match) return { id: match[1]!.toUpperCase(), text: match[2]!.trim() };
        return { id: String.fromCharCode(65 + i), text: opt };
      }
      return opt;
    });
  }

  let passage = q.passage;
  if (!passage && q.passage_text) passage = { content: q.passage_text };

  return {
    ...(q as ImportQuestion),
    options,
    passage,
    chart_title: q.chart_title || '',
    chart_data: q.chart_data || '',
  };
}

/** One row of the left-hand question list. Reorderable, selectable, deletable. */
@Component({
  selector: 'app-import-question-item',
  imports: [Button, Icon, CdkDragHandle],
  host: {
    '[class]': 'classes()',
    '(click)': 'pick.emit()',
  },
  template: `
    @if (!collapsed()) {
      <div cdkDragHandle class="text-muted-foreground/30 hover:text-foreground cursor-grab p-1">
        <svg [appIcon]="GripVertical" class="w-3 h-3"></svg>
      </div>
    }

    @if (collapsed()) {
      <div class="flex items-center justify-center w-full gap-1">
        <span class="font-bold">{{ index() + 1 }}</span>
        @if (needsAnswer()) {
          <svg [appIcon]="HelpCircle" class="w-3 h-3 text-red-500"></svg>
        }
        @if (hasImage()) {
          <svg [appIcon]="ImageIcon" class="w-3 h-3 text-green-500"></svg>
        }
        @if (needsImage()) {
          <svg [appIcon]="AlertTriangle" class="w-3 h-3 text-amber-500"></svg>
        }
      </div>
    } @else {
      <div class="truncate flex-1">Q{{ index() + 1 }}: {{ preview() }}...</div>
      @if (needsAnswer()) {
        <svg [appIcon]="HelpCircle" class="w-3.5 h-3.5 text-red-500 shrink-0"></svg>
      }
      @if (hasImage()) {
        <svg [appIcon]="ImageIcon" class="w-3.5 h-3.5 text-green-500 shrink-0"></svg>
      }
      @if (needsImage()) {
        <svg [appIcon]="AlertTriangle" class="w-3.5 h-3.5 text-amber-500 shrink-0"></svg>
      }
      <button
        appButton
        variant="ghost"
        size="icon"
        class="h-6 w-6 opacity-0 group-hover:opacity-100 transition-opacity ml-auto"
        (click)="requestDelete($event)"
      >
        <svg [appIcon]="Trash2" class="w-3 h-3 text-red-500"></svg>
      </button>
    }
  `,
})
export class ImportQuestionItem {
  readonly question = input.required<ImportQuestion>();
  readonly index = input.required<number>();
  readonly isSelected = input.required<boolean>();
  readonly hasImage = input.required<boolean>();
  readonly needsImage = input.required<boolean>();
  readonly needsAnswer = input.required<boolean>();
  readonly collapsed = input.required<boolean>();
  readonly pick = output<void>();
  readonly remove = output<void>();

  protected readonly GripVertical = GripVertical;
  protected readonly HelpCircle = HelpCircle;
  protected readonly ImageIcon = ImageIcon;
  protected readonly AlertTriangle = AlertTriangle;
  protected readonly Trash2 = Trash2;

  protected readonly preview = computed(() => this.question().question_text.substring(0, 18));

  protected readonly classes = computed(() =>
    cn(
      'flex items-center gap-2 p-2 rounded-lg cursor-pointer text-sm group relative border border-transparent',
      this.isSelected()
        ? 'bg-primary/10 border-primary/20 text-primary font-medium'
        : 'hover:bg-muted',
      this.needsAnswer()
        ? 'border-red-500/40 bg-red-500/10'
        : this.needsImage()
          ? 'border-amber-500/40 bg-amber-500/10'
          : '',
    ),
  );

  protected requestDelete(event: Event): void {
    event.stopPropagation();
    this.remove.emit();
  }
}

@Component({
  selector: 'app-admin-import-questions-page',
  imports: [
    Badge,
    Button,
    Icon,
    ImportQuestionItem,
    Input,
    Label,
    QuestionEditor,
    ScrollArea,
    Switch,
    Textarea,
    CdkDrag,
    CdkDropList,
    ...DIALOG,
  ],
  host: { class: 'h-full bg-background text-foreground flex flex-col overflow-hidden' },
  template: `
    <!-- Header -->
    <header class="h-12 border-b flex items-center justify-between px-4 bg-card shrink-0">
      <div class="flex items-center gap-2 font-serif font-bold text-xl">
        <svg [appIcon]="Sparkles" class="w-5 h-5 text-primary"></svg>
        <span>AI Import</span>
      </div>
      <div class="flex items-center gap-4">
        @if (step() === 'review') {
          <div class="flex items-center gap-2">
            <label appLabel class="whitespace-nowrap">Module ID:</label>
            <input
              appInput
              class="w-20 bg-background"
              placeholder="123"
              [value]="moduleId()"
              (input)="moduleId.set($any($event.target).value)"
            />
          </div>
          <span appBadge variant="outline" class="font-mono h-8 px-3">
            {{ pendingReview() }} Pending Review
          </span>
          <button appButton class="btn-premium" [disabled]="isSubmitting()" (click)="submit()">
            @if (isSubmitting()) {
              Importing...
            } @else {
              <svg [appIcon]="Zap" class="w-4 h-4 mr-2"></svg> Import All
            }
          </button>
        }
      </div>
    </header>

    <main class="flex-1 overflow-hidden relative">
      @if (step() === 'upload') {
        <div class="h-full flex flex-col items-center justify-center p-8 text-center animate-fade-in">
          <div
            [class]="dropzoneClasses()"
            (click)="picker.click()"
            (dragenter)="onDragEnter($event)"
            (dragover)="onDragOver($event)"
            (dragleave)="onDragLeave($event)"
            (drop)="onDrop($event)"
          >
            <input
              #picker
              type="file"
              multiple
              accept="application/json,.json,application/pdf,.pdf"
              class="hidden"
              (change)="onPicked($event)"
            />
            <div class="flex justify-center mb-6">
              <div
                class="w-20 h-20 rounded-full bg-muted flex items-center justify-center group-hover:scale-110 transition-transform"
              >
                <svg [appIcon]="Upload" class="w-8 h-8 text-muted-foreground"></svg>
              </div>
            </div>
            <h2 class="text-3xl font-bold mb-4">Drop your JSON &amp; PDF here</h2>
            <p class="text-muted-foreground mb-8">
              Upload the OCR output and the original exam PDF.
            </p>

            <div class="flex gap-4 justify-center">
              <div [class]="jsonCardClass()">
                <div [class]="jsonIconClass()">
                  @if (jsonFile()) {
                    <svg [appIcon]="Check" class="w-5 h-5"></svg>
                  } @else {
                    <svg [appIcon]="FileJson" class="w-5 h-5"></svg>
                  }
                </div>
                <div>
                  <div class="font-medium text-sm">Questions</div>
                  <div class="text-xs text-muted-foreground">
                    {{ jsonFile() ? 'Ready' : 'Missing' }}
                  </div>
                </div>
              </div>

              <div [class]="pdfCardClass()">
                <div [class]="pdfIconClass()">
                  @if (pdfFile()) {
                    <svg [appIcon]="Check" class="w-5 h-5"></svg>
                  } @else {
                    <svg [appIcon]="FileText" class="w-5 h-5"></svg>
                  }
                </div>
                <div>
                  <div class="font-medium text-sm">Source PDF</div>
                  <div class="text-xs text-muted-foreground">
                    {{ pdfFile() ? 'Ready' : 'Missing' }}
                  </div>
                </div>
              </div>
            </div>
          </div>

          <button
            appButton
            size="lg"
            class="mt-8 px-12 h-14 text-lg btn-premium shadow-xl shadow-primary/20"
            [disabled]="!jsonFile() || !pdfFile()"
            (click)="startReview()"
          >
            Start Review Protocol
          </button>
        </div>
      } @else {
        <div class="h-full grid grid-cols-[auto_minmax(320px,400px)_1fr] overflow-hidden">
          <!-- Left: Question List Sidebar -->
          <div [class]="sidebarClasses()">
            <div
              class="h-12 px-3 border-b flex items-center justify-between bg-muted/30 shrink-0"
            >
              @if (!sidebarCollapsed()) {
                <span class="text-sm font-medium">{{ questions().length }} Questions</span>
              }
              <button
                appButton
                variant="ghost"
                size="icon"
                class="h-8 w-8 ml-auto"
                (click)="sidebarCollapsed.set(!sidebarCollapsed())"
              >
                @if (sidebarCollapsed()) {
                  <svg [appIcon]="PanelLeft" class="w-4 h-4"></svg>
                } @else {
                  <svg [appIcon]="PanelLeftClose" class="w-4 h-4"></svg>
                }
              </button>
            </div>
            <div appScrollArea class="flex-1">
              <div class="p-1.5 space-y-0.5" cdkDropList (cdkDropListDropped)="dropQuestion($event)">
                @for (q of questions(); track qIds()[$index] ?? $index) {
                  <app-import-question-item
                    cdkDrag
                    [cdkDragDisabled]="sidebarCollapsed()"
                    [question]="q"
                    [index]="$index"
                    [isSelected]="$index === currentQuestionIndex()"
                    [hasImage]="questionHasImage(q)"
                    [needsImage]="questionNeedsImage(q)"
                    [needsAnswer]="questionNeedsAnswer(q)"
                    [collapsed]="sidebarCollapsed()"
                    (pick)="currentQuestionIndex.set($index)"
                    (remove)="deleteQuestion($index)"
                  />
                }
              </div>
            </div>
          </div>

          <!-- Center: Question Editor Panel -->
          <div class="border-r bg-card flex flex-col overflow-hidden">
            <div class="p-4 border-b flex items-center justify-between bg-muted/20">
              <button appButton variant="ghost" size="icon" (click)="goPrevious()">
                <svg [appIcon]="ChevronLeft" class="w-5 h-5"></svg>
              </button>
              <div class="text-center">
                <div class="font-bold">Question {{ currentQuestionIndex() + 1 }}</div>
                <div class="text-xs text-muted-foreground">of {{ questions().length }}</div>
              </div>
              <button appButton variant="ghost" size="icon" (click)="goNext()">
                <svg [appIcon]="ChevronRight" class="w-5 h-5"></svg>
              </button>
            </div>

            <div appScrollArea class="flex-1">
              @if (currentQuestion(); as current) {
                <div class="p-6 space-y-6">
                  @if (current.needs_image && !current.question_image_url) {
                    <div
                      class="bg-amber-500/10 text-amber-600 border border-amber-500/20 rounded-lg p-3 flex items-start gap-3"
                    >
                      <svg [appIcon]="AlertCircle" class="w-5 h-5 shrink-0 mt-0.5"></svg>
                      <div class="text-sm">
                        <div class="font-semibold">Missing Graph Detected</div>
                        <p class="opacity-90">The text implies a visual is needed. Check PDF.</p>
                      </div>
                    </div>
                  }
                  @if (current.question_image_url) {
                    <div
                      class="bg-green-500/10 text-green-600 border border-green-500/20 rounded-lg p-3 flex items-center gap-3"
                    >
                      <svg [appIcon]="CheckCircle2" class="w-5 h-5 shrink-0"></svg>
                      <div class="text-sm font-semibold">Image Attached</div>
                    </div>
                  }

                  <div class="space-y-4">
                    <div class="space-y-2">
                      <label appLabel>Question Text</label>
                      <textarea
                        appTextarea
                        class="min-h-[100px] font-serif leading-relaxed"
                        [value]="current.question_text || ''"
                        (input)="updateField('question_text', $any($event.target).value)"
                      ></textarea>
                    </div>

                    @if (current.chart_title || current.chart_data) {
                      <div class="space-y-2">
                        <label appLabel>Table/Chart</label>
                        <div class="bg-muted/30 rounded-lg p-3 border">
                          @if (current.chart_title) {
                            <div
                              class="font-semibold text-sm mb-2 text-center border-b pb-2"
                            >
                              {{ current.chart_title }}
                            </div>
                          }
                          @if (current.chart_data) {
                            <div [class]="chartTableClass" [innerHTML]="chartHtml()"></div>
                          }
                        </div>
                      </div>
                    }

                    @if (current.question_image_url; as imageUrl) {
                      <div class="space-y-2">
                        <div class="flex items-center justify-between">
                          <label appLabel>Attached Image</label>
                          <div class="flex gap-1">
                            <button
                              appButton
                              variant="outline"
                              size="sm"
                              class="h-7"
                              [disabled]="isCapturingPage() || isCropping()"
                              (click)="startCrop()"
                            >
                              <svg [appIcon]="Crop" class="w-3.5 h-3.5 mr-1"></svg> Replace
                            </button>
                            <button
                              appButton
                              variant="ghost"
                              size="sm"
                              class="text-destructive hover:text-destructive h-7"
                              (click)="removeImage()"
                            >
                              <svg [appIcon]="Trash2" class="w-3.5 h-3.5 mr-1"></svg> Remove
                            </button>
                          </div>
                        </div>
                        <div class="rounded-lg border overflow-hidden">
                          <img
                            [src]="imageUrl"
                            alt="Question Graph"
                            class="w-full object-contain max-h-40 bg-muted/30"
                          />
                        </div>
                      </div>
                    } @else {
                      <button
                        appButton
                        variant="outline"
                        class="w-full h-12 border-dashed"
                        [disabled]="isCapturingPage() || isCropping()"
                        (click)="startCrop()"
                      >
                        @if (isCapturingPage()) {
                          Capturing PDF...
                        } @else {
                          <svg [appIcon]="Crop" class="w-4 h-4 mr-2"></svg> Crop Graph from Page
                          {{ currentPage() }}
                        }
                      </button>
                    }

                    <div class="grid grid-cols-2 gap-3 text-sm">
                      <div class="bg-muted/50 rounded-lg p-3">
                        <span class="text-muted-foreground block text-xs mb-1">Domain</span>
                        <span class="font-medium">{{ current.domain || 'Not Set' }}</span>
                      </div>
                      <div class="bg-muted/50 rounded-lg p-3">
                        <span class="text-muted-foreground block text-xs mb-1">Difficulty</span>
                        <span class="font-medium capitalize">
                          {{ current.difficulty || 'Medium' }}
                        </span>
                      </div>
                    </div>

                    @if (currentOptions().length) {
                      <div class="space-y-2">
                        <label appLabel class="text-xs text-muted-foreground">Options</label>
                        <div class="space-y-1">
                          @for (opt of currentOptions(); track $index) {
                            <div [class]="optionClass(opt)">
                              <span class="font-bold w-6">{{ opt.id }}.</span>
                              <span class="flex-1 truncate">{{ opt.text || '(No text)' }}</span>
                            </div>
                          }
                        </div>
                      </div>
                    }

                    <div class="flex items-center justify-between p-3 bg-muted/30 rounded-lg">
                      <span class="text-sm">Needs Image?</span>
                      <app-switch
                        [checked]="current.needs_image || false"
                        (checkedChange)="updateField('needs_image', $event)"
                      />
                    </div>

                    <button appButton class="w-full h-12" (click)="isEditorOpen.set(true)">
                      <svg [appIcon]="Sparkles" class="w-4 h-4 mr-2"></svg> Edit Full Details
                    </button>
                  </div>
                </div>
              }
            </div>

            <!-- Full Question Editor Dialog -->
            <app-dialog [(open)]="isEditorOpen" class="max-w-5xl h-[85vh] flex flex-col p-0 gap-0">
              <div appDialogHeader class="px-6 py-4 border-b shrink-0">
                <h2 appDialogTitle>Edit Question {{ currentQuestionIndex() + 1 }}</h2>
              </div>
              <div class="flex-1 overflow-auto p-6">
                <!-- @if, not bare projection: see the note on editorSeed below. -->
                @if (isEditorOpen()) {
                  <app-question-editor
                    [initialQuestion]="editorSeed()"
                    (save)="handleEditorSave($event)"
                  />
                }
              </div>
            </app-dialog>

            <!-- Image Destination Picker -->
            <app-dialog [(open)]="showDestinationPicker" class="max-w-md">
              <div appDialogHeader>
                <h2 appDialogTitle>Where to place this image?</h2>
              </div>
              <div class="grid grid-cols-2 gap-3 pt-4">
                <button
                  appButton
                  variant="outline"
                  class="h-20 flex-col gap-2"
                  (click)="applyImageTo('question')"
                >
                  <svg [appIcon]="FileText" class="w-6 h-6"></svg>
                  <span>Question</span>
                </button>
                <button
                  appButton
                  variant="outline"
                  class="h-20 flex-col gap-2"
                  (click)="applyImageTo('passage')"
                >
                  <svg [appIcon]="FileJson" class="w-6 h-6"></svg>
                  <span>Passage</span>
                </button>
                @for (opt of currentOptions(); track opt.id) {
                  <button
                    appButton
                    variant="outline"
                    class="h-16 flex-col gap-1"
                    (click)="applyImageToOption(opt.id)"
                  >
                    <span class="font-bold text-lg">{{ opt.id }}</span>
                    <span class="text-xs text-muted-foreground truncate max-w-full px-2">
                      {{ optionPreview(opt) }}...
                    </span>
                  </button>
                }
              </div>
              <button appButton variant="ghost" class="mt-2" (click)="cancelDestination()">
                Cancel
              </button>
            </app-dialog>
          </div>

          <!-- Right: PDF Viewer -->
          <div class="bg-muted/20 flex flex-col overflow-hidden">
            <div
              class="h-12 border-b bg-background/50 backdrop-blur flex items-center justify-between px-4 shrink-0"
            >
              <div class="flex items-center gap-2">
                <button appButton variant="ghost" size="icon" (click)="previousPage()">
                  <svg [appIcon]="ChevronLeft" class="w-4 h-4"></svg>
                </button>
                <span class="text-sm font-medium w-20 text-center">
                  Page {{ currentPage() }} of {{ numPages() }}
                </span>
                <button appButton variant="ghost" size="icon" (click)="nextPage()">
                  <svg [appIcon]="ChevronRight" class="w-4 h-4"></svg>
                </button>
              </div>
              <div class="flex items-center gap-2">
                <button appButton variant="ghost" size="icon" (click)="setZoom(zoom() - 0.25)">
                  <svg [appIcon]="ZoomOut" class="w-4 h-4"></svg>
                </button>
                <span class="text-sm font-medium w-12 text-center">{{ zoomPercent() }}%</span>
                <button appButton variant="ghost" size="icon" (click)="setZoom(zoom() + 0.25)">
                  <svg [appIcon]="ZoomIn" class="w-4 h-4"></svg>
                </button>
              </div>
            </div>

            <div class="flex-1 overflow-auto p-8 flex justify-center relative bg-slate-900/5">
              @if (!isCropping()) {
                @if (isRendering()) {
                  <div class="p-10 animate-pulse">Loading PDF...</div>
                }
                <canvas #pdfCanvas class="shadow-2xl rounded-sm bg-white h-fit"></canvas>
              }

              @if (isCropping()) {
                @if (pageImageSrc(); as src) {
                <div class="absolute inset-0 z-50 bg-black/80 flex flex-col">
                  <div class="relative flex-1 overflow-auto">
                    <div class="flex min-h-full min-w-full items-start justify-center p-4">
                      <div
                        class="relative cursor-crosshair select-none"
                        (mousedown)="startSelection($event)"
                        (mousemove)="extendSelection($event)"
                        (mouseup)="endSelection()"
                        (mouseleave)="endSelection()"
                      >
                        <img
                          #cropImage
                          [src]="src"
                          alt="PDF page"
                          class="block max-w-none select-none"
                          draggable="false"
                          [style.width.px]="cropDisplayWidth()"
                          (load)="onCropImageLoad()"
                        />
                        @if (selection(); as sel) {
                          <div
                            class="pointer-events-none absolute border-2 border-blue-400 bg-blue-400/10"
                            [style.left.px]="sel.x"
                            [style.top.px]="sel.y"
                            [style.width.px]="sel.w"
                            [style.height.px]="sel.h"
                          ></div>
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
                  </div>
                  <div
                    class="h-20 bg-background border-t flex items-center justify-end px-8 gap-4 shrink-0"
                  >
                    <button appButton variant="ghost" (click)="cancelCrop()">Cancel</button>
                    <button
                      appButton
                      class="btn-premium"
                      [disabled]="isUploadingImage()"
                      (click)="saveCrop()"
                    >
                      @if (isUploadingImage()) {
                        Uploading...
                      } @else {
                        <svg [appIcon]="Check" class="w-4 h-4 mr-2"></svg> Save Crop
                      }
                    </button>
                  </div>
                </div>
                }
              }
            </div>
          </div>
        </div>
      }
    </main>
  `,
})
export class AdminImportQuestionsPage {
  private readonly admin = inject(AdminService);
  private readonly questionsApi = inject(QuestionService);
  private readonly toast = inject(ToastService);
  private readonly sanitizer = inject(DomSanitizer);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly Sparkles = Sparkles;
  protected readonly Zap = Zap;
  protected readonly Upload = Upload;
  protected readonly Check = Check;
  protected readonly FileJson = FileJson;
  protected readonly FileText = FileText;
  protected readonly PanelLeft = PanelLeft;
  protected readonly PanelLeftClose = PanelLeftClose;
  protected readonly ChevronLeft = ChevronLeft;
  protected readonly ChevronRight = ChevronRight;
  protected readonly AlertCircle = AlertCircle;
  protected readonly CheckCircle2 = CheckCircle2;
  protected readonly Crop = Crop;
  protected readonly Trash2 = Trash2;
  protected readonly ZoomIn = ZoomIn;
  protected readonly ZoomOut = ZoomOut;
  protected readonly chartTableClass = CHART_TABLE_CLASS;

  protected readonly step = signal<'upload' | 'review'>('upload');
  protected readonly jsonFile = signal<File | null>(null);
  protected readonly pdfFile = signal<File | null>(null);
  protected readonly questions = signal<ImportQuestion[]>([]);
  /** Stable keys so a reordered row keeps its DOM node, the way React's `qIds` did. */
  protected readonly qIds = signal<string[]>([]);
  protected readonly currentQuestionIndex = signal(0);
  protected readonly isEditorOpen = signal(false);
  protected readonly sidebarCollapsed = signal(false);
  protected readonly moduleId = signal('');
  protected readonly isSubmitting = signal(false);

  protected readonly numPages = signal(0);
  protected readonly currentPage = signal(1);
  protected readonly zoom = signal(1);
  protected readonly isRendering = signal(false);
  protected readonly isCropping = signal(false);
  protected readonly isCapturingPage = signal(false);
  protected readonly isUploadingImage = signal(false);
  protected readonly pageImageSrc = signal<string | null>(null);
  protected readonly selection = signal<Rect | null>(null);
  protected readonly showDestinationPicker = signal(false);
  private readonly pendingCropUrl = signal<string | null>(null);
  private readonly cropNaturalWidth = signal(0);

  private readonly dragDepth = signal(0);
  protected readonly isDragActive = computed(() => this.dragDepth() > 0);

  private readonly pdfCanvas = viewChild<ElementRef<HTMLCanvasElement>>('pdfCanvas');
  private readonly cropImage = viewChild<ElementRef<HTMLImageElement>>('cropImage');

  /** The loaded document, and a token so a stale render can tell it has been superseded. */
  private pdfDoc: PdfDocument | null = null;
  private renderToken = 0;
  private dragOrigin: { x: number; y: number } | null = null;

  protected readonly currentQuestion = computed(
    () => this.questions()[this.currentQuestionIndex()],
  );
  protected readonly currentOptions = computed(() => this.currentQuestion()?.options ?? []);
  protected readonly pendingReview = computed(
    () => this.questions().filter((q) => q.needs_image && !q.question_image_url).length,
  );
  protected readonly zoomPercent = computed(() => Math.round(this.zoom() * 100));
  /** The page was captured at scale 2.0; show it at the same size the viewer shows. */
  protected readonly cropDisplayWidth = computed(() =>
    Math.round((this.cropNaturalWidth() / 2) * this.zoom()),
  );

  protected readonly chartHtml = computed<SafeHtml>(() => {
    const raw = this.currentQuestion()?.chart_data ?? '';
    return this.sanitizer.bypassSecurityTrustHtml(DOMPurify.sanitize(raw));
  });

  /**
   * The editor re-seeds itself from this on every open - but only because the `@if` above it
   * destroys and rebuilds it. A dialog does NOT build its children fresh on its own: app-dialog
   * projects them, and projected nodes are constructed with this view whether the overlay is
   * open or not. Ungated, QuestionEditor's one-shot seed effect was spent on whichever question
   * happened to be current when the page rendered, and every later open showed that one.
   *
   * The cast is the honest one: an OCR batch has not been validated yet, so its domain,
   * difficulty and question_type are plain strings and its passage has no id.
   */
  protected readonly editorSeed = computed<Partial<Question> | undefined>(() => {
    const q = this.currentQuestion();
    if (!q) return undefined;
    return {
      question_text: q.question_text,
      question_type: q.question_type,
      options: q.options,
      correct_answer: q.correct_answer,
      explanation: q.explanation,
      domain: q.domain,
      difficulty: q.difficulty,
      passage: q.passage,
    } as unknown as Partial<Question>;
  });

  protected readonly dropzoneClasses = computed(() =>
    cn(
      'border-2 border-dashed rounded-3xl p-16 w-full max-w-2xl transition-all cursor-pointer group',
      this.isDragActive()
        ? 'border-primary bg-primary/5 scale-102'
        : 'border-border hover:border-primary/50 hover:bg-muted/30',
    ),
  );
  protected readonly jsonCardClass = computed(() =>
    cn(
      'flex items-center gap-3 p-4 rounded-xl border w-48 text-left transition-all',
      this.jsonFile() ? 'bg-green-500/10 border-green-500/50' : 'bg-card',
    ),
  );
  protected readonly jsonIconClass = computed(() =>
    cn(
      'w-10 h-10 rounded-lg flex items-center justify-center',
      this.jsonFile() ? 'bg-green-500 text-white' : 'bg-muted',
    ),
  );
  protected readonly pdfCardClass = computed(() =>
    cn(
      'flex items-center gap-3 p-4 rounded-xl border w-48 text-left transition-all',
      this.pdfFile() ? 'bg-blue-500/10 border-blue-500/50' : 'bg-card',
    ),
  );
  protected readonly pdfIconClass = computed(() =>
    cn(
      'w-10 h-10 rounded-lg flex items-center justify-center',
      this.pdfFile() ? 'bg-blue-500 text-white' : 'bg-muted',
    ),
  );
  protected readonly sidebarClasses = computed(() =>
    cn(
      'border-r bg-card flex flex-col overflow-hidden transition-all duration-200',
      this.sidebarCollapsed() ? 'w-14' : 'w-56',
    ),
  );

  constructor() {
    // Draw whenever the page, the zoom or the canvas itself changes.
    effect(() => {
      const canvas = this.pdfCanvas()?.nativeElement;
      const page = this.currentPage();
      const zoom = this.zoom();
      if (!canvas || !this.pdfDoc) return;
      untracked(() => void this.renderPage(canvas, page, zoom));
    });

    this.destroyRef.onDestroy(() => {
      void this.pdfDoc?.destroy();
      this.pdfDoc = null;
    });
  }

  // ---------------------------------------------------------------- file intake

  protected onDragEnter(event: DragEvent): void {
    event.preventDefault();
    this.dragDepth.update((d) => d + 1);
  }

  protected onDragOver(event: DragEvent): void {
    // Without this the browser opens the dropped file instead of handing it over.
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
    const files = event.dataTransfer?.files;
    if (files) this.acceptFiles(Array.from(files));
  }

  protected onPicked(event: Event): void {
    const input = event.target as HTMLInputElement;
    const files = input.files ? Array.from(input.files) : [];
    // Clear it, or picking the same file twice in a row fires no change event.
    input.value = '';
    this.acceptFiles(files);
  }

  private acceptFiles(files: File[]): void {
    for (const file of files) {
      const name = file.name.toLowerCase();
      if (file.type === 'application/json' || name.endsWith('.json')) {
        this.jsonFile.set(file);
        void this.readJson(file);
      } else if (file.type === 'application/pdf' || name.endsWith('.pdf')) {
        this.pdfFile.set(file);
        this.toast.toast({ title: 'PDF Ready', description: file.name });
      }
    }
  }

  private async readJson(file: File): Promise<void> {
    try {
      const text = await file.text();
      const data: unknown = JSON.parse(text);
      const raw: Array<Record<string, unknown>> = Array.isArray(data)
        ? (data as Array<Record<string, unknown>>)
        : (((data as { questions?: Array<Record<string, unknown>> }).questions ?? []) as Array<
            Record<string, unknown>
          >);
      const parsed = raw.map(normalizeQuestion);
      this.questions.set(parsed);
      this.qIds.set(parsed.map(() => crypto.randomUUID()));
      this.toast.toast({
        title: 'JSON Parsed',
        description: `Found ${parsed.length} questions.`,
      });
    } catch {
      this.toast.toast({
        title: 'Error',
        description: 'Invalid JSON file',
        variant: 'destructive',
      });
    }
  }

  protected startReview(): void {
    const pdf = this.pdfFile();
    if (!this.questions().length || !pdf) return;
    // React's handleStartReview: both files are required, then jump to the first gap.
    this.step.set('review');
    const firstNeed = this.questions().findIndex((q) => q.needs_image && !q.question_image_url);
    if (firstNeed !== -1) this.currentQuestionIndex.set(firstNeed);
    void this.loadPdf(pdf);
  }

  // ---------------------------------------------------------------- flags

  protected questionNeedsImage(q: ImportQuestion): boolean {
    const text = `${q.question_text} ${q.passage_text || ''} ${q.passage?.content || ''}`.toLowerCase();
    const mentionsImage = IMAGE_KEYWORDS.some((kw) => text.includes(kw));
    const hasImage = !!(q.question_image_url || q.passage?.content?.includes('<img'));
    return mentionsImage && !hasImage;
  }

  protected questionHasImage(q: ImportQuestion): boolean {
    return !!(
      q.question_image_url ||
      q.passage?.content?.includes('<img') ||
      q.options?.some((o) => o.image_url)
    );
  }

  protected questionNeedsAnswer(q: ImportQuestion): boolean {
    if (!q.correct_answer || q.correct_answer.length === 0) return true;
    const answer = q.correct_answer[0];
    return answer === undefined || answer === '' || answer.includes('NEED_ANSWER');
  }

  protected optionClass(opt: QuestionOption): string {
    return cn(
      'px-3 py-2 rounded-lg border text-sm flex items-center gap-2',
      this.currentQuestion()?.correct_answer?.includes(opt.id)
        ? 'bg-green-50 border-green-300'
        : 'bg-muted/30',
    );
  }

  protected optionPreview(opt: QuestionOption): string {
    return opt.text?.slice(0, 15) || 'Option';
  }

  // ---------------------------------------------------------------- list editing

  protected goPrevious(): void {
    this.currentQuestionIndex.update((i) => Math.max(0, i - 1));
  }

  protected goNext(): void {
    this.currentQuestionIndex.update((i) => Math.min(this.questions().length - 1, i + 1));
  }

  protected dropQuestion(event: CdkDragDrop<unknown>): void {
    if (event.previousIndex === event.currentIndex) return;
    const questions = [...this.questions()];
    const ids = [...this.qIds()];
    moveItemInArray(questions, event.previousIndex, event.currentIndex);
    moveItemInArray(ids, event.previousIndex, event.currentIndex);
    this.questions.set(questions);
    this.qIds.set(ids);
  }

  protected deleteQuestion(index: number): void {
    const questions = [...this.questions()];
    const ids = [...this.qIds()];
    questions.splice(index, 1);
    ids.splice(index, 1);
    this.questions.set(questions);
    this.qIds.set(ids);
    if (this.currentQuestionIndex() >= questions.length) {
      this.currentQuestionIndex.set(Math.max(0, questions.length - 1));
    }
  }

  protected updateField<K extends keyof ImportQuestion>(
    field: K,
    value: ImportQuestion[K],
  ): void {
    this.patchCurrent({ [field]: value } as Partial<ImportQuestion>);
  }

  private patchCurrent(patch: Partial<ImportQuestion>): void {
    const index = this.currentQuestionIndex();
    this.questions.update((list) =>
      list.map((q, i) => (i === index ? { ...q, ...patch } : q)),
    );
  }

  protected removeImage(): void {
    this.patchCurrent({ question_image_url: undefined, needs_image: true });
  }

  protected handleEditorSave(data: ExtendedQuestion): void {
    this.patchCurrent({
      question_text: data.question_text || '',
      question_type: data.question_type,
      options: data.options,
      correct_answer: data.correct_answer,
      explanation: data.explanation,
      domain: data.domain,
      difficulty: data.difficulty,
      passage: data.passage as ImportQuestion['passage'],
    });
    this.isEditorOpen.set(false);
    this.toast.toast({ title: 'Question Updated', description: 'Changes saved.' });
  }

  // ---------------------------------------------------------------- pdf

  private async loadPdf(file: File): Promise<void> {
    this.isRendering.set(true);
    try {
      const { getDocument, GlobalWorkerOptions } = await import('pdfjs-dist');
      // The same worker file the React build shipped, served from web/public.
      GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs';
      const buffer = await file.arrayBuffer();
      const doc = await getDocument({ data: buffer }).promise;
      this.pdfDoc = doc as unknown as PdfDocument;
      this.numPages.set(doc.numPages);
      const canvas = this.pdfCanvas()?.nativeElement;
      if (canvas) await this.renderPage(canvas, this.currentPage(), this.zoom());
    } catch (error) {
      console.error(error);
      this.toast.toast({
        title: 'Error',
        description: 'Failed to open the PDF',
        variant: 'destructive',
      });
    } finally {
      this.isRendering.set(false);
    }
  }

  /**
   * react-pdf drew the page at `scale = zoom` with both extra layers switched off, so a bare
   * canvas render is the same picture. The token guards against a fast click-through leaving
   * an older page painted on top of a newer one.
   */
  private async renderPage(canvas: HTMLCanvasElement, page: number, zoom: number): Promise<void> {
    const doc = this.pdfDoc;
    if (!doc) return;
    const token = ++this.renderToken;
    this.isRendering.set(true);
    try {
      const pdfPage = await doc.getPage(page);
      if (token !== this.renderToken) return;
      const viewport = pdfPage.getViewport({ scale: zoom });
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      canvas.style.width = `${Math.floor(viewport.width)}px`;
      canvas.style.height = `${Math.floor(viewport.height)}px`;
      await pdfPage.render({ canvas, viewport }).promise;
    } catch (error) {
      if (token === this.renderToken) console.error(error);
    } finally {
      if (token === this.renderToken) this.isRendering.set(false);
    }
  }

  protected previousPage(): void {
    this.currentPage.update((p) => Math.max(1, p - 1));
  }

  protected nextPage(): void {
    this.currentPage.update((p) => Math.min(this.numPages(), p + 1));
  }

  protected setZoom(value: number): void {
    this.zoom.set(Math.max(0.5, Math.min(3, value)));
    this.selection.set(null);
  }

  // ---------------------------------------------------------------- cropping

  protected async startCrop(): Promise<void> {
    const doc = this.pdfDoc;
    if (!doc) return;
    this.isCapturingPage.set(true);
    try {
      // High res for cropping, exactly as React did — the crop is cut from these pixels.
      const pdfPage = await doc.getPage(this.currentPage());
      const viewport = pdfPage.getViewport({ scale: 2.0 });
      const canvas = document.createElement('canvas');
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      await pdfPage.render({ canvas, viewport }).promise;
      this.selection.set(null);
      this.cropNaturalWidth.set(0);
      this.pageImageSrc.set(canvas.toDataURL('image/jpeg'));
      this.isCropping.set(true);
    } catch (error) {
      console.error(error);
      this.toast.toast({
        title: 'Error',
        description: 'Failed to capture PDF page for cropping',
        variant: 'destructive',
      });
    } finally {
      this.isCapturingPage.set(false);
    }
  }

  protected cancelCrop(): void {
    this.isCropping.set(false);
    this.pageImageSrc.set(null);
    this.selection.set(null);
  }

  protected onCropImageLoad(): void {
    const img = this.cropImage()?.nativeElement;
    if (img) this.cropNaturalWidth.set(img.naturalWidth);
  }

  protected startSelection(event: MouseEvent): void {
    const img = this.cropImage()?.nativeElement;
    if (!img) return;
    event.preventDefault();
    const rect = img.getBoundingClientRect();
    this.dragOrigin = { x: event.clientX - rect.left, y: event.clientY - rect.top };
    this.selection.set({ x: this.dragOrigin.x, y: this.dragOrigin.y, w: 0, h: 0 });
  }

  protected extendSelection(event: MouseEvent): void {
    const origin = this.dragOrigin;
    const img = this.cropImage()?.nativeElement;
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
    const sel = this.selection();
    if (sel && (sel.w < 8 || sel.h < 8)) this.selection.set(null);
  }

  /** Punch the selection out of the dimming overlay: outer rect, then the box, wound backwards. */
  protected maskPath(sel: Rect): string {
    const right = sel.x + sel.w;
    const bottom = sel.y + sel.h;
    return (
      'polygon(0 0, 100% 0, 100% 100%, 0 100%, 0 0, ' +
      `${sel.x}px ${sel.y}px, ${sel.x}px ${bottom}px, ${right}px ${bottom}px, ` +
      `${right}px ${sel.y}px, ${sel.x}px ${sel.y}px)`
    );
  }

  protected async saveCrop(): Promise<void> {
    const src = this.pageImageSrc();
    const sel = this.selection();
    const img = this.cropImage()?.nativeElement;
    if (!src || !sel || !img) return;

    this.isUploadingImage.set(true);
    try {
      // The box was drawn on the scaled image; the crop is cut from the full-size one.
      const scale = img.naturalWidth / img.clientWidth;
      const blob = await cropToJpeg(src, {
        x: Math.round(sel.x * scale),
        y: Math.round(sel.y * scale),
        w: Math.round(sel.w * scale),
        h: Math.round(sel.h * scale),
      });
      const file = new File([blob], `crop_${this.cropName()}.jpg`, { type: 'image/jpeg' });
      const { url } = await firstValueFrom(this.admin.uploadImage(file));

      this.pendingCropUrl.set(url);
      this.isCropping.set(false);
      this.pageImageSrc.set(null);
      this.selection.set(null);
      this.showDestinationPicker.set(true);
    } catch (error) {
      console.error(error);
      this.toast.toast({
        title: 'Upload Failed',
        description: 'Could not upload image',
        variant: 'destructive',
      });
    } finally {
      this.isUploadingImage.set(false);
    }
  }

  private cropName(): string {
    return `${this.currentPage()}_${this.currentQuestionIndex() + 1}`;
  }

  protected applyImageTo(destination: CropDestination): void {
    const url = this.pendingCropUrl();
    if (!url) return;
    const current = this.currentQuestion();
    if (!current) return;

    if (destination === 'question') {
      this.patchCurrent({ question_image_url: url, needs_image: false });
    } else if (destination === 'passage') {
      const tag = `<img src="${url}" alt="Passage image" class="max-w-full rounded-lg my-2" />`;
      const passage = current.passage;
      this.patchCurrent({
        passage: passage
          ? { ...passage, content: `${tag}\n\n${passage.content || ''}` }
          : { content: tag },
      });
    }

    this.pendingCropUrl.set(null);
    this.showDestinationPicker.set(false);
    this.toast.toast({ title: 'Image Applied', description: `Added to ${destination}` });
  }

  protected applyImageToOption(optionId: string): void {
    const url = this.pendingCropUrl();
    const current = this.currentQuestion();
    if (!url || !current?.options) return;
    // React indexed by letter: A → 0, B → 1, … Matching on the id itself is the same thing
    // for a normal A-D question and survives a question whose options are ordered oddly.
    const options = current.options.map((opt) =>
      opt.id === optionId ? { ...opt, image_url: url } : opt,
    );
    this.patchCurrent({ options });
    this.pendingCropUrl.set(null);
    this.showDestinationPicker.set(false);
    this.toast.toast({ title: 'Image Applied', description: `Added to option${optionId}` });
  }

  protected cancelDestination(): void {
    this.showDestinationPicker.set(false);
    this.pendingCropUrl.set(null);
  }

  // ---------------------------------------------------------------- submit

  protected async submit(): Promise<void> {
    const moduleId = this.moduleId();
    if (!moduleId) {
      this.toast.toast({
        title: 'Module ID Required',
        description: 'Please enter the target Module ID.',
        variant: 'destructive',
      });
      return;
    }
    this.isSubmitting.set(true);
    try {
      const questions = this.questions();
      await firstValueFrom(
        this.questionsApi.bulkImport({
          module_id: parseInt(moduleId, 10),
          questions: questions.map((q) => ({
            question_text: q.question_text,
            question_type: q.question_type?.toLowerCase() || 'multiple_choice',
            options: (q.options ?? []).map((opt, i) => ({
              id: String.fromCharCode(65 + i),
              text: opt.text,
              image_url: opt.image_url,
            })),
            correct_answer: q.correct_answer || [],
            explanation: q.explanation,
            domain: q.domain || null,
            difficulty: q.difficulty || null,
            question_image_url: q.question_image_url,
          })),
        }),
      );
      this.toast.toast({
        title: 'Success!',
        description: `Imported ${questions.length} questions.`,
      });
    } catch (error) {
      console.error(error);
      this.toast.toast({
        title: 'Import Failed',
        description: apiErrorMessage(error, 'Unknown error'),
        variant: 'destructive',
      });
    } finally {
      this.isSubmitting.set(false);
    }
  }
}

/** The slice of pdfjs this screen uses, kept local so the import can stay dynamic. */
interface PdfDocument {
  numPages: number;
  getPage(n: number): Promise<PdfPage>;
  destroy(): Promise<void>;
}

interface PdfPage {
  getViewport(options: { scale: number }): { width: number; height: number };
  render(options: {
    canvas: HTMLCanvasElement;
    viewport: { width: number; height: number };
  }): { promise: Promise<void> };
}

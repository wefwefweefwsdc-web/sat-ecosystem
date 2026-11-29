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
import {
  CdkDrag,
  CdkDragHandle,
  CdkDropList,
  moveItemInArray,
  type CdkDragDrop,
} from '@angular/cdk/drag-drop';
import { firstValueFrom } from 'rxjs';
import DOMPurify from 'dompurify';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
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
  ZoomIn,
  ZoomOut,
} from 'lucide';
import type { Question, QuestionOption } from '@core/exam/exam.types';
import { AdminService } from '@core/admin/admin.service';
import { cn } from '@lib/utils';
import {
  Badge,
  Button,
  DIALOG,
  Icon,
  Label,
  RichContent,
  ScrollArea,
  Switch,
  Textarea,
  ToastService,
} from '@ui';
import { QuestionEditor, type ExtendedQuestion } from '../test-builder/question-editor';
import {
  SAT_MODULES,
  validateQuestion,
  type ModuleDefinition,
  type ParsedQuestion,
} from './test-creation.types';

/**
 * Port of frontend/src/components/features/admin/TestCreation/ReviewStep.tsx.
 *
 * Same three library swaps the OCR import page already made:
 *  - `react-pdf` is `pdfjs-dist` loaded dynamically and painted onto a bare canvas, which is
 *    what react-pdf did once both extra layers were switched off.
 *  - `react-easy-crop` is a drag-box drawn over the captured page; the crop is cut from the
 *    full-resolution capture, so the uploaded JPEG is identical.
 *  - `@dnd-kit` is CDK DragDrop. Each ParsedQuestion already carries a UUID, so the rows track
 *    by `q.id` and keep their DOM node across a reorder.
 *
 * One structural difference: React wrapped every row plus its module header in a `<div>`, which
 * made `first:mt-0` fire on every header. Here the header is a sibling of the row (CDK needs its
 * drag items to be siblings), so the class string behaves the way it reads — no margin above the
 * first module, a small gap above the rest.
 */

type CropDestination = 'question' | 'passage' | 'optionA' | 'optionB' | 'optionC' | 'optionD';

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface QuestionRow {
  question: ParsedQuestion;
  index: number;
  module: ModuleDefinition;
  localNum: number;
  showModuleHeader: boolean;
  hasImage: boolean;
  needsImage: boolean;
  needsAnswer: boolean;
}

/**
 * Tailwind's scanner reads .ts files, so these arbitrary variants have to live in a string
 * literal — written into the template an `&` would have to be escaped and the scanner would
 * never see the class. Copied verbatim from ReviewStep.tsx:540.
 */
const CHART_TABLE_CLASS =
  'overflow-x-auto [&_table]:w-full [&_table]:border-collapse [&_th]:bg-muted [&_th]:px-3 ' +
  '[&_th]:py-2 [&_th]:text-left [&_th]:text-xs [&_th]:font-semibold [&_th]:border ' +
  '[&_td]:px-3 [&_td]:py-1.5 [&_td]:text-sm [&_td]:border';

/** Which SAT module a global question index falls in, and its number inside that module. */
function getModuleForQuestion(
  index: number,
  separators: number[],
): { module: ModuleDefinition; localNum: number } {
  let moduleIndex = 0;
  for (let i = 0; i < separators.length; i++) {
    if (index <= separators[i]!) {
      moduleIndex = i;
      break;
    }
    if (i === separators.length - 1) {
      moduleIndex = i + 1;
    }
  }
  const start = moduleIndex === 0 ? 0 : separators[moduleIndex - 1]! + 1;
  return {
    module: SAT_MODULES[moduleIndex] || SAT_MODULES[0]!,
    localNum: index - start + 1,
  };
}

function questionNeedsImage(q: ParsedQuestion): boolean {
  return validateQuestion(q).issues.includes('May need an image');
}

function questionHasImage(q: ParsedQuestion): boolean {
  return !!(
    q.question_image_url ||
    q.passage?.content?.includes('<img') ||
    q.options?.some((o) => o.image_url)
  );
}

function questionNeedsAnswer(q: ParsedQuestion): boolean {
  return (
    !q.correct_answer ||
    q.correct_answer.length === 0 ||
    !!q.correct_answer[0]?.includes('NEED_ANSWER') ||
    q.correct_answer[0] === ''
  );
}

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

/** One row of the left-hand question list. Reorderable, selectable, deletable. */
@Component({
  selector: 'app-create-test-review-item',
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
        <span [class]="collapsedNumberClass()">Q{{ localNumber() }}</span>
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
      <div [class]="numberTileClass()">Q{{ localNumber() }}</div>
      <div class="truncate flex-1 text-xs">{{ preview() }}...</div>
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
export class CreateTestReviewItem {
  readonly question = input.required<ParsedQuestion>();
  readonly localNumber = input.required<number>();
  readonly module = input.required<ModuleDefinition>();
  readonly isSelected = input.required<boolean>();
  readonly hasImage = input.required<boolean>();
  readonly needsImage = input.required<boolean>();
  readonly needsAnswer = input.required<boolean>();
  readonly collapsed = input.required<boolean>();

  readonly pick = output<void>();
  readonly remove = output<void>();

  protected readonly AlertTriangle = AlertTriangle;
  protected readonly GripVertical = GripVertical;
  protected readonly HelpCircle = HelpCircle;
  protected readonly ImageIcon = ImageIcon;
  protected readonly Trash2 = Trash2;

  protected readonly preview = computed(() => this.question().question_text.substring(0, 25));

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

  protected readonly collapsedNumberClass = computed(() =>
    cn('font-bold text-xs', this.module().color),
  );

  protected readonly numberTileClass = computed(() =>
    cn(
      'w-8 h-6 rounded text-xs font-bold flex items-center justify-center shrink-0',
      this.module().bgColor,
      this.module().color,
    ),
  );

  protected requestDelete(event: Event): void {
    event.stopPropagation();
    this.remove.emit();
  }
}

@Component({
  selector: 'app-create-test-review-step',
  imports: [
    Badge,
    Button,
    CdkDrag,
    CdkDropList,
    CreateTestReviewItem,
    Icon,
    Label,
    QuestionEditor,
    RichContent,
    ScrollArea,
    Switch,
    Textarea,
    ...DIALOG,
  ],
  host: { class: 'h-full flex flex-col' },
  template: `
    <!-- Header -->
    <div class="h-12 border-b flex items-center justify-between px-4 bg-card shrink-0">
      <div class="flex items-center gap-4">
        <button appButton variant="ghost" size="sm" class="gap-1" (click)="prev.emit()">
          <svg [appIcon]="ArrowLeft" class="w-4 h-4"></svg>
          Back
        </button>
        <div class="h-6 w-px bg-border"></div>
        <span class="text-sm text-muted-foreground">Review &amp; Edit Questions</span>
      </div>
      <div class="flex items-center gap-3">
        <span appBadge variant="outline" class="font-mono">
          {{ needAnswersCount() }} need answers
        </span>
        <span appBadge variant="outline" class="font-mono">
          {{ mayNeedImagesCount() }} may need images
        </span>
        <button appButton size="sm" class="gap-1" (click)="next.emit()">
          Continue to Submit
          <svg [appIcon]="ArrowRight" class="w-4 h-4"></svg>
        </button>
      </div>
    </div>

    <!-- Main content -->
    <div class="flex-1 grid grid-cols-[auto_minmax(320px,400px)_1fr] overflow-hidden">
      <!-- Left: Question sidebar -->
      <div [class]="sidebarClasses()">
        <div class="h-10 px-3 border-b flex items-center justify-between bg-muted/30 shrink-0">
          @if (!sidebarCollapsed()) {
            <span class="text-sm font-medium">{{ questions().length }} Questions</span>
          }
          <button
            appButton
            variant="ghost"
            size="icon"
            class="h-8 w-8 ml-auto"
            (click)="toggleSidebar.emit()"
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
            @for (row of rows(); track row.question.id) {
              @if (row.showModuleHeader && !sidebarCollapsed()) {
                <div [class]="moduleHeaderClass(row.module)">{{ row.module.shortLabel }}</div>
              }
              <app-create-test-review-item
                cdkDrag
                [cdkDragDisabled]="sidebarCollapsed()"
                [question]="row.question"
                [localNumber]="row.localNum"
                [module]="row.module"
                [isSelected]="row.index === currentQuestionIndex()"
                [hasImage]="row.hasImage"
                [needsImage]="row.needsImage"
                [needsAnswer]="row.needsAnswer"
                [collapsed]="sidebarCollapsed()"
                (pick)="currentIndexChange.emit(row.index)"
                (remove)="questionDelete.emit(row.index)"
              />
            }
          </div>
        </div>
      </div>

      <!-- Center: Question editor panel -->
      <div class="border-r bg-card flex flex-col overflow-hidden">
        <div class="p-4 border-b flex items-center justify-between bg-muted/20">
          <button appButton variant="ghost" size="icon" (click)="goPrevious()">
            <svg [appIcon]="ChevronLeft" class="w-5 h-5"></svg>
          </button>
          <div class="text-center">
            <div class="font-bold">{{ currentLabel() }}</div>
            <div class="text-xs text-muted-foreground">
              {{ currentQuestionIndex() + 1 }} of {{ questions().length }}
            </div>
          </div>
          <button appButton variant="ghost" size="icon" (click)="goNext()">
            <svg [appIcon]="ChevronRight" class="w-5 h-5"></svg>
          </button>
        </div>

        <div appScrollArea class="flex-1">
          @if (currentQuestion(); as current) {
            <div class="p-6 space-y-6">
              <!-- Status banners -->
              @if (currentNeedsAnswer()) {
                <div
                  class="bg-red-50 text-red-600 border border-red-200 rounded-lg p-3 flex items-start gap-3"
                >
                  <svg [appIcon]="HelpCircle" class="w-5 h-5 shrink-0 mt-0.5"></svg>
                  <div class="text-sm">
                    <div class="font-semibold">Missing Correct Answer</div>
                    <p class="opacity-90">Please set the correct answer for this question.</p>
                  </div>
                </div>
              }

              @if (currentNeedsImage() && !current.question_image_url) {
                <div
                  class="bg-amber-50 text-amber-600 border border-amber-200 rounded-lg p-3 flex items-start gap-3"
                >
                  <svg [appIcon]="AlertTriangle" class="w-5 h-5 shrink-0 mt-0.5"></svg>
                  <div class="text-sm">
                    <div class="font-semibold">May Need Image</div>
                    <p class="opacity-90">The text references a graph or figure.</p>
                  </div>
                </div>
              }

              <!-- Question text -->
              <div class="space-y-2">
                <label appLabel>Question Text</label>
                <textarea
                  appTextarea
                  class="min-h-[100px] font-serif leading-relaxed"
                  [value]="current.question_text || ''"
                  (input)="patchCurrent({ question_text: $any($event.target).value })"
                ></textarea>
              </div>

              <!-- Chart/Table display -->
              @if (current.chart_title || current.chart_data) {
                <div class="space-y-2">
                  <label appLabel>Table/Chart</label>
                  <div class="bg-muted/30 rounded-lg p-3 border">
                    @if (current.chart_title; as chartTitle) {
                      <div class="font-semibold text-sm mb-2 text-center border-b pb-2">
                        {{ chartTitle }}
                      </div>
                    }
                    @if (current.chart_data) {
                      <div [class]="chartTableClass" [innerHTML]="chartHtml()"></div>
                    }
                  </div>
                </div>
              }

              <!-- Attached image -->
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
                        <svg [appIcon]="Crop" class="w-3.5 h-3.5 mr-1"></svg>
                        Replace
                      </button>
                      <button
                        appButton
                        variant="ghost"
                        size="sm"
                        class="text-destructive hover:text-destructive h-7"
                        (click)="removeImage()"
                      >
                        <svg [appIcon]="Trash2" class="w-3.5 h-3.5 mr-1"></svg>
                        Remove
                      </button>
                    </div>
                  </div>
                  <div class="rounded-lg border overflow-hidden">
                    <img
                      [src]="imageUrl"
                      alt="Question"
                      class="w-full object-contain max-h-40 bg-muted/30"
                    />
                  </div>
                </div>
              }

              <!-- Crop button -->
              @if (!current.question_image_url && pdfFile()) {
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
                    <svg [appIcon]="Crop" class="w-4 h-4 mr-2"></svg>
                    Crop Image from Page {{ currentPage() }}
                  }
                </button>
              }

              <!-- Quick info -->
              <div class="grid grid-cols-2 gap-3 text-sm">
                <div class="bg-muted/50 rounded-lg p-3">
                  <span class="text-muted-foreground block text-xs mb-1">Domain</span>
                  <span class="font-medium capitalize">{{ domainLabel(current) }}</span>
                </div>
                <div class="bg-muted/50 rounded-lg p-3">
                  <span class="text-muted-foreground block text-xs mb-1">Difficulty</span>
                  <span class="font-medium capitalize">{{ current.difficulty || 'Medium' }}</span>
                </div>
              </div>

              <!-- Options preview -->
              @if (currentOptions().length > 0) {
                <div class="space-y-2">
                  <label appLabel class="text-xs text-muted-foreground">Options</label>
                  <div class="space-y-1">
                    @for (opt of currentOptions(); track $index) {
                      <div [class]="optionClass(current, opt)">
                        <span class="font-bold w-6">{{ opt.id }}.</span>
                        <div class="flex-1 min-w-0 overflow-hidden">
                          <app-rich-content
                            [content]="opt.text || '(No text)'"
                            class="text-sm"
                            [inline]="true"
                          />
                        </div>
                        @if (opt.image_url) {
                          <svg [appIcon]="ImageIcon" class="w-4 h-4 text-blue-500"></svg>
                        }
                      </div>
                    }
                  </div>
                </div>
              }

              <!-- Needs image toggle -->
              <div class="flex items-center justify-between p-3 bg-muted/30 rounded-lg">
                <span class="text-sm">Needs Image?</span>
                <app-switch
                  [checked]="current.needs_image || false"
                  (checkedChange)="patchCurrent({ needs_image: $event })"
                />
              </div>

              <!-- Edit full details button -->
              <button appButton class="w-full h-12" (click)="isEditorOpen.set(true)">
                <svg [appIcon]="Sparkles" class="w-4 h-4 mr-2"></svg>
                Edit Full Details
              </button>
            </div>
          }
        </div>
      </div>

      <!-- Right: PDF viewer -->
      <div class="bg-muted/20 flex flex-col overflow-hidden">
        <!-- PDF toolbar -->
        <div
          class="h-12 border-b bg-background/50 backdrop-blur flex items-center justify-between px-4 shrink-0"
        >
          <div class="flex items-center gap-2">
            <button appButton variant="ghost" size="icon" (click)="previousPage()">
              <svg [appIcon]="ChevronLeft" class="w-4 h-4"></svg>
            </button>
            <span class="text-sm font-medium w-24 text-center">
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

        <!-- PDF canvas -->
        <div class="flex-1 overflow-auto p-8 flex justify-center relative bg-slate-900/5">
          @if (!isCropping()) {
            @if (!pdfFile()) {
              <div class="flex items-center justify-center h-full text-muted-foreground">
                No PDF uploaded
              </div>
            } @else {
              @if (isRendering()) {
                <div class="p-10 animate-pulse">Loading PDF...</div>
              }
              <canvas #pdfCanvas class="shadow-2xl rounded-sm bg-white h-fit"></canvas>
            }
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
                  <button appButton [disabled]="isUploadingImage()" (click)="saveCrop()">
                    @if (isUploadingImage()) {
                      Uploading...
                    } @else {
                      <svg [appIcon]="Check" class="w-4 h-4 mr-2"></svg>
                      Save Crop
                    }
                  </button>
                </div>
              </div>
            }
          }
        </div>
      </div>
    </div>

    <!-- Full Question Editor Dialog -->
    <app-dialog [(open)]="isEditorOpen" class="max-w-5xl h-[85vh] flex flex-col p-0 gap-0">
      <div appDialogHeader class="px-6 py-4 border-b shrink-0">
        <h2 appDialogTitle>Edit Question</h2>
      </div>
      <div class="flex-1 overflow-auto p-6">
        <!--
          The outer @if is the load-bearing one. app-dialog projects its children, and projected
          nodes are constructed with this view whether the overlay is open or not, so guarding on
          the seed alone only stopped an *undefined* first seed - it never stopped the editor
          being built early and spending its one-shot seed on the wrong question. Nested rather
          than a single and-ed condition so the "as seed" alias keeps its narrow type.
        -->
        @if (isEditorOpen()) {
          @if (editorSeed(); as seed) {
            <app-question-editor [initialQuestion]="seed" (save)="handleEditorSave($event)" />
          }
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
      <button appButton variant="ghost" class="mt-2" (click)="cancelDestination()">Cancel</button>
    </app-dialog>
  `,
})
export class CreateTestReviewStep {
  readonly questions = input.required<ParsedQuestion[]>();
  readonly separators = input.required<number[]>();
  readonly pdfFile = input.required<File | null>();
  readonly currentQuestionIndex = input.required<number>();
  readonly sidebarCollapsed = input.required<boolean>();

  readonly questionUpdate = output<{ index: number; updates: Partial<ParsedQuestion> }>();
  readonly questionDelete = output<number>();
  readonly questionsReorder = output<ParsedQuestion[]>();
  readonly currentIndexChange = output<number>();
  readonly toggleSidebar = output<void>();
  readonly next = output<void>();
  readonly prev = output<void>();

  private readonly admin = inject(AdminService);
  private readonly toast = inject(ToastService);
  private readonly sanitizer = inject(DomSanitizer);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly AlertTriangle = AlertTriangle;
  protected readonly ArrowLeft = ArrowLeft;
  protected readonly ArrowRight = ArrowRight;
  protected readonly Check = Check;
  protected readonly ChevronLeft = ChevronLeft;
  protected readonly ChevronRight = ChevronRight;
  protected readonly Crop = Crop;
  protected readonly FileJson = FileJson;
  protected readonly FileText = FileText;
  protected readonly HelpCircle = HelpCircle;
  protected readonly ImageIcon = ImageIcon;
  protected readonly PanelLeft = PanelLeft;
  protected readonly PanelLeftClose = PanelLeftClose;
  protected readonly Sparkles = Sparkles;
  protected readonly Trash2 = Trash2;
  protected readonly ZoomIn = ZoomIn;
  protected readonly ZoomOut = ZoomOut;
  protected readonly chartTableClass = CHART_TABLE_CLASS;

  // PDF state
  protected readonly numPages = signal(0);
  protected readonly currentPage = signal(1);
  protected readonly zoom = signal(1);
  protected readonly isRendering = signal(false);

  // Cropping state
  protected readonly isCropping = signal(false);
  protected readonly isCapturingPage = signal(false);
  protected readonly isUploadingImage = signal(false);
  protected readonly pageImageSrc = signal<string | null>(null);
  protected readonly selection = signal<Rect | null>(null);
  private readonly cropNaturalWidth = signal(0);

  // Destination picker
  protected readonly showDestinationPicker = signal(false);
  private readonly pendingCropUrl = signal<string | null>(null);

  // Editor dialog
  protected readonly isEditorOpen = signal(false);

  private readonly pdfCanvas = viewChild<ElementRef<HTMLCanvasElement>>('pdfCanvas');
  private readonly cropImage = viewChild<ElementRef<HTMLImageElement>>('cropImage');

  private pdfDoc: PdfDocument | null = null;
  private renderToken = 0;
  private dragOrigin: { x: number; y: number } | null = null;

  protected readonly currentQuestion = computed<ParsedQuestion | undefined>(
    () => this.questions()[this.currentQuestionIndex()],
  );
  protected readonly currentOptions = computed(() => this.currentQuestion()?.options ?? []);

  protected readonly currentNeedsAnswer = computed(() => {
    const q = this.currentQuestion();
    return q ? questionNeedsAnswer(q) : false;
  });
  protected readonly currentNeedsImage = computed(() => {
    const q = this.currentQuestion();
    return q ? questionNeedsImage(q) : false;
  });

  protected readonly needAnswersCount = computed(
    () => this.questions().filter((q) => questionNeedsAnswer(q)).length,
  );
  protected readonly mayNeedImagesCount = computed(
    () => this.questions().filter((q) => questionNeedsImage(q)).length,
  );

  protected readonly rows = computed<QuestionRow[]>(() => {
    const separators = this.separators();
    return this.questions().map((question, index) => {
      const { module, localNum } = getModuleForQuestion(index, separators);
      const prevModule = index > 0 ? getModuleForQuestion(index - 1, separators).module : null;
      return {
        question,
        index,
        module,
        localNum,
        showModuleHeader: !prevModule || prevModule.id !== module.id,
        hasImage: questionHasImage(question),
        needsImage: questionNeedsImage(question),
        needsAnswer: questionNeedsAnswer(question),
      };
    });
  });

  protected readonly currentLabel = computed(() => {
    const { module, localNum } = getModuleForQuestion(
      this.currentQuestionIndex(),
      this.separators(),
    );
    return `${module.shortLabel} Q${localNum}`;
  });

  protected readonly sidebarClasses = computed(() =>
    cn(
      'border-r bg-card flex flex-col overflow-hidden transition-all duration-200',
      this.sidebarCollapsed() ? 'w-14' : 'w-56',
    ),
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
   * The dialog's children are built fresh on every open, so the editor re-seeds itself from
   * this each time. The cast is the honest one: an OCR batch has not been validated yet, so
   * its domain, difficulty and question_type are plain strings and its passage has no id.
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

  constructor() {
    // Open (or close) the document whenever the file itself changes.
    effect(() => {
      const file = this.pdfFile();
      untracked(() => void this.openPdf(file));
    });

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

  // ---------------------------------------------------------------- questions

  protected patchCurrent(updates: Partial<ParsedQuestion>): void {
    this.questionUpdate.emit({ index: this.currentQuestionIndex(), updates });
  }

  protected removeImage(): void {
    this.patchCurrent({ question_image_url: undefined, needs_image: true });
  }

  protected goPrevious(): void {
    this.currentIndexChange.emit(Math.max(0, this.currentQuestionIndex() - 1));
  }

  protected goNext(): void {
    this.currentIndexChange.emit(
      Math.min(this.questions().length - 1, this.currentQuestionIndex() + 1),
    );
  }

  protected dropQuestion(event: CdkDragDrop<unknown>): void {
    if (event.previousIndex === event.currentIndex) return;
    const questions = [...this.questions()];
    moveItemInArray(questions, event.previousIndex, event.currentIndex);
    this.questionsReorder.emit(questions);
  }

  protected moduleHeaderClass(module: ModuleDefinition): string {
    return cn(
      'px-2 py-1 text-xs font-semibold mt-2 first:mt-0 rounded',
      module.bgColor,
      module.color,
    );
  }

  protected optionClass(question: ParsedQuestion, option: QuestionOption): string {
    return cn(
      'px-3 py-2 rounded-lg border text-sm flex items-center gap-2',
      question.correct_answer?.includes(option.id)
        ? 'bg-green-500 border-green-600 text-white font-semibold'
        : 'bg-muted/30',
    );
  }

  protected domainLabel(question: ParsedQuestion): string {
    return question.domain?.replace(/_/g, ' ') || 'Not Set';
  }

  protected optionPreview(option: QuestionOption): string {
    return option.text?.slice(0, 15) || 'Option';
  }

  protected handleEditorSave(data: ExtendedQuestion): void {
    this.patchCurrent({
      question_text: data.question_text || '',
      question_type: data.question_type as 'multiple_choice' | 'student_produced_response',
      options: data.options,
      correct_answer: data.correct_answer,
      explanation: data.explanation,
      domain: data.domain,
      difficulty: data.difficulty,
      passage: data.passage as ParsedQuestion['passage'],
    });
    this.isEditorOpen.set(false);
    this.toast.toast({ title: 'Question Updated', description: 'Changes saved.' });
  }

  // ---------------------------------------------------------------- pdf

  private async openPdf(file: File | null): Promise<void> {
    void this.pdfDoc?.destroy();
    this.pdfDoc = null;
    this.numPages.set(0);
    this.currentPage.set(1);
    if (!file) return;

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
        description: 'Failed to capture PDF page',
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
      const file = new File([blob], `crop_${Date.now()}.jpg`, { type: 'image/jpeg' });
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

  protected applyImageTo(destination: CropDestination): void {
    const url = this.pendingCropUrl();
    const current = this.currentQuestion();
    if (!url || !current) return;

    if (destination === 'question') {
      this.patchCurrent({ question_image_url: url, needs_image: false });
    } else if (destination === 'passage') {
      const tag = `<img src="${url}" alt="Passage image" class="max-w-full rounded-lg my-2" />`;
      const passage = current.passage;
      this.patchCurrent({
        passage: passage
          ? { ...passage, content: `${tag}\n\n${passage.content || ''}` }
          : { content: `${tag}\n\n` },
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

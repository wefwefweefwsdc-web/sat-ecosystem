import {
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import Image from '@tiptap/extension-image';
import Underline from '@tiptap/extension-underline';
import Subscript from '@tiptap/extension-subscript';
import Superscript from '@tiptap/extension-superscript';
import {
  Bold,
  Italic,
  List,
  ListOrdered,
  Quote,
  Redo,
  Strikethrough,
  Undo,
  ImagePlus,
  Underline as UnderlineIcon,
  Subscript as SubscriptIcon,
  Superscript as SuperscriptIcon,
  Loader2,
  ChartSpline,
  PencilRuler,
} from 'lucide';
import { AdminService } from '@core/admin';
import { Button, Icon, Input, POPOVER, Separator, Toggle, ToastService } from '@ui';
import { FigureDialog, isFigureSrc, type FigureDialogResult } from './figure-dialog';

/**
 * Port of frontend/src/components/features/admin/TestBuilder/QuestionEditor/RichTextEditor.tsx.
 *
 * TipTap's core is framework-agnostic, so the same editor and the same extension list are
 * used here; only the React binding (`useEditor` / `<EditorContent>`) is replaced by an
 * element this component owns. `version` is bumped on every TipTap transaction, which is what
 * makes the toolbar's active states recompute — React re-rendered the whole toolbar instead.
 */

/** Image extension with a resizable width attribute — carried over unchanged. */
const ResizableImage = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      width: {
        default: null,
        parseHTML: (el: HTMLElement) => el.getAttribute('width') || el.style.width || null,
        renderHTML: (attrs: Record<string, unknown>) => {
          if (!attrs['width']) return {};
          return {
            width: attrs['width'],
            style: `width:${attrs['width']};max-width:100%;height:auto;`,
          };
        },
      },
    };
  },
});

interface SizePreset {
  label: string;
  value: string;
}

const SIZE_PRESETS: SizePreset[] = [
  { label: '25%', value: '25%' },
  { label: '50%', value: '50%' },
  { label: '75%', value: '75%' },
  { label: '100%', value: '100%' },
];

@Component({
  selector: 'app-rich-text-editor',
  imports: [Button, FigureDialog, Icon, Input, Separator, Toggle, ...POPOVER],
  host: { class: 'block' },
  template: `
    <div class="border rounded-md">
      <!-- Toolbar -->
      <div class="flex items-center gap-1 p-1 border-b bg-muted/50 flex-wrap">
        <button
          appToggle
          size="sm"
          title="Bold"
          [pressed]="isActive('bold')"
          (pressedChange)="run('bold')"
        >
          <svg [appIcon]="Bold" class="h-4 w-4"></svg>
        </button>
        <button
          appToggle
          size="sm"
          title="Italic"
          [pressed]="isActive('italic')"
          (pressedChange)="run('italic')"
        >
          <svg [appIcon]="Italic" class="h-4 w-4"></svg>
        </button>
        <button
          appToggle
          size="sm"
          title="Underline"
          [pressed]="isActive('underline')"
          (pressedChange)="run('underline')"
        >
          <svg [appIcon]="UnderlineIcon" class="h-4 w-4"></svg>
        </button>
        <button
          appToggle
          size="sm"
          title="Strikethrough"
          [pressed]="isActive('strike')"
          (pressedChange)="run('strike')"
        >
          <svg [appIcon]="Strikethrough" class="h-4 w-4"></svg>
        </button>

        <app-separator orientation="vertical" class="h-6 mx-1" />

        <button
          appToggle
          size="sm"
          title="Subscript"
          [pressed]="isActive('subscript')"
          (pressedChange)="run('subscript')"
        >
          <svg [appIcon]="SubscriptIcon" class="h-4 w-4"></svg>
        </button>
        <button
          appToggle
          size="sm"
          title="Superscript"
          [pressed]="isActive('superscript')"
          (pressedChange)="run('superscript')"
        >
          <svg [appIcon]="SuperscriptIcon" class="h-4 w-4"></svg>
        </button>

        <app-separator orientation="vertical" class="h-6 mx-1" />

        <button
          appToggle
          size="sm"
          title="Bullet List"
          [pressed]="isActive('bulletList')"
          (pressedChange)="run('bulletList')"
        >
          <svg [appIcon]="List" class="h-4 w-4"></svg>
        </button>
        <button
          appToggle
          size="sm"
          title="Numbered List"
          [pressed]="isActive('orderedList')"
          (pressedChange)="run('orderedList')"
        >
          <svg [appIcon]="ListOrdered" class="h-4 w-4"></svg>
        </button>
        <button
          appToggle
          size="sm"
          title="Block Quote"
          [pressed]="isActive('blockquote')"
          (pressedChange)="run('blockquote')"
        >
          <svg [appIcon]="Quote" class="h-4 w-4"></svg>
        </button>

        <app-separator orientation="vertical" class="h-6 mx-1" />

        <!-- Image insert -->
        <app-popover [(open)]="isImagePopoverOpen" align="start" contentClass="w-80">
          <button
            appPopoverTrigger
            appToggle
            size="sm"
            title="Insert Image"
            [pressed]="imagePressed()"
            (pressedChange)="imagePressed.set(false)"
          >
            @if (uploading()) {
              <svg [appIcon]="Loader2" class="h-4 w-4 animate-spin"></svg>
            } @else {
              <svg [appIcon]="ImagePlus" class="h-4 w-4"></svg>
            }
          </button>
          <div class="space-y-4">
            <div class="space-y-2">
              <label class="text-sm font-medium">Image URL</label>
              <div class="flex gap-2">
                <input
                  appInput
                  class="flex-1"
                  placeholder="https://…"
                  [value]="imageUrl()"
                  (input)="imageUrl.set($any($event.target).value)"
                />
                <button appButton size="sm" [disabled]="!imageUrl()" (click)="addImageFromUrl()">
                  Add
                </button>
              </div>
            </div>
            <div class="relative">
              <div class="absolute inset-0 flex items-center"><span class="w-full border-t"></span></div>
              <div class="relative flex justify-center text-xs uppercase">
                <span class="bg-popover px-2 text-muted-foreground">Or</span>
              </div>
            </div>
            <div>
              <input
                #fileInput
                type="file"
                accept="image/*"
                class="hidden"
                (change)="handleFileUpload($event)"
              />
              <button
                appButton
                variant="outline"
                class="w-full"
                [disabled]="uploading()"
                (click)="fileInput.click()"
              >
                @if (uploading()) {
                  <svg [appIcon]="Loader2" class="h-4 w-4 mr-2 animate-spin"></svg>
                } @else {
                  <svg [appIcon]="ImagePlus" class="h-4 w-4 mr-2"></svg>
                }
                Upload from Computer
              </button>
            </div>
          </div>
        </app-popover>

        <!-- Figure insert: a graph, chart or diagram drawn from JSON -->
        <button
          appToggle
          size="sm"
          title="Insert figure (graph, chart or diagram)"
          [pressed]="figureOpen()"
          (pressedChange)="openFigureDialog(null)"
        >
          <svg [appIcon]="ChartSpline" class="h-4 w-4"></svg>
        </button>

        <!-- Image size controls — shown only when an image is selected -->
        @if (isImageSelected()) {
          <app-separator orientation="vertical" class="h-6 mx-1" />
          <span class="text-xs text-muted-foreground font-medium px-1">Size:</span>
          @for (preset of sizePresets; track preset.value) {
            <button
              type="button"
              [title]="'Set image width to ' + preset.value"
              class="px-2 py-1 text-xs rounded border hover:bg-muted font-mono transition-colors"
              (click)="setImageWidth(preset.value)"
            >
              {{ preset.label }}
            </button>
          }
          <button
            type="button"
            title="Reset to original size"
            class="px-2 py-1 text-xs rounded border hover:bg-muted transition-colors"
            (click)="setImageWidth(null)"
          >
            Auto
          </button>
          @if (selectedFigureSrc(); as selectedFigure) {
            <button
              type="button"
              title="Change this figure's JSON"
              class="inline-flex items-center gap-1 px-2 py-1 text-xs rounded border hover:bg-muted transition-colors"
              (click)="openFigureDialog(selectedFigure)"
            >
              <svg [appIcon]="PencilRuler" class="h-3 w-3"></svg>
              Edit figure
            </button>
          }
        }

        <app-separator orientation="vertical" class="h-6 mx-1" />

        <button
          appToggle
          size="sm"
          title="Undo"
          [disabled]="!canUndo()"
          (pressedChange)="undo()"
        >
          <svg [appIcon]="Undo" class="h-4 w-4"></svg>
        </button>
        <button
          appToggle
          size="sm"
          title="Redo"
          [disabled]="!canRedo()"
          (pressedChange)="redo()"
        >
          <svg [appIcon]="Redo" class="h-4 w-4"></svg>
        </button>
      </div>

      <div #mount class="p-2"></div>
    </div>

    <app-figure-dialog
      [(open)]="figureOpen"
      [initialSrc]="figureSrc()"
      (figureSubmit)="saveFigure($event)"
    />
  `,
})
export class RichTextEditor {
  private readonly admin = inject(AdminService);
  private readonly toast = inject(ToastService);
  private readonly destroyRef = inject(DestroyRef);

  readonly content = input<string>('');
  readonly minHeight = input<string>('150px');
  readonly contentChange = output<string>();

  protected readonly Bold = Bold;
  protected readonly Italic = Italic;
  protected readonly UnderlineIcon = UnderlineIcon;
  protected readonly Strikethrough = Strikethrough;
  protected readonly SubscriptIcon = SubscriptIcon;
  protected readonly SuperscriptIcon = SuperscriptIcon;
  protected readonly List = List;
  protected readonly ListOrdered = ListOrdered;
  protected readonly Quote = Quote;
  protected readonly ImagePlus = ImagePlus;
  protected readonly Loader2 = Loader2;
  protected readonly Undo = Undo;
  protected readonly Redo = Redo;
  protected readonly ChartSpline = ChartSpline;
  protected readonly PencilRuler = PencilRuler;

  protected readonly sizePresets = SIZE_PRESETS;

  protected readonly imageUrl = signal('');
  protected readonly isImagePopoverOpen = signal(false);
  /** Radix kept the trigger's own pressed state pinned to false; this does the same. */
  protected readonly imagePressed = signal(false);
  protected readonly uploading = signal(false);
  /** The figure dialog, and the figure it was opened on (null when adding a new one). */
  protected readonly figureOpen = signal(false);
  protected readonly figureSrc = signal<string | null>(null);

  private readonly mount = viewChild.required<ElementRef<HTMLElement>>('mount');

  /** Bumped by every TipTap transaction so the toolbar's computed state recomputes. */
  private readonly version = signal(0);
  private editor: Editor | null = null;
  /** What we last wrote out, so the incoming-content effect does not fight the typist. */
  private lastEmitted = '';

  protected readonly isImageSelected = computed(() => {
    this.version();
    return this.editor?.isActive('image') ?? false;
  });
  /** The selected image's src when it is a drawn figure, which the figure dialog can reopen. */
  protected readonly selectedFigureSrc = computed(() => {
    this.version();
    const src = this.selectedImageAttrs()?.['src'];
    return typeof src === 'string' && isFigureSrc(src) ? src : null;
  });
  protected readonly canUndo = computed(() => {
    this.version();
    return this.editor?.can().undo() ?? false;
  });
  protected readonly canRedo = computed(() => {
    this.version();
    return this.editor?.can().redo() ?? false;
  });

  constructor() {
    afterNextRender(() => {
      const editor = new Editor({
        element: this.mount().nativeElement,
        extensions: [
          StarterKit,
          ResizableImage.configure({
            inline: true,
            allowBase64: true,
            HTMLAttributes: { class: 'rounded-lg my-2 max-w-full' },
          }),
          Underline,
          Subscript,
          Superscript,
        ],
        content: this.content(),
        onUpdate: ({ editor: e }) => {
          this.lastEmitted = e.getHTML();
          this.contentChange.emit(this.lastEmitted);
          this.version.update((v) => v + 1);
        },
        onTransaction: () => this.version.update((v) => v + 1),
        editorProps: {
          attributes: {
            class:
              'w-full rounded-md bg-transparent px-3 py-2 text-sm focus-visible:outline-none prose prose-sm max-w-none',
            style: `min-height: ${this.minHeight()}`,
          },
        },
      });
      this.editor = editor;
      this.version.update((v) => v + 1);
    });

    // React's useEffect([content, editor]): an externally-changed value is pushed in without
    // firing onUpdate, so loading a question into the editor does not look like an edit.
    effect(() => {
      const next = this.content();
      const editor = this.editor;
      this.version();
      if (!editor) return;
      if (next === this.lastEmitted) return;
      if (next === editor.getHTML()) return;
      this.lastEmitted = next;
      editor.commands.setContent(next, { emitUpdate: false });
    });

    this.destroyRef.onDestroy(() => {
      this.editor?.destroy();
      this.editor = null;
    });
  }

  protected isActive(name: string): boolean {
    this.version();
    return this.editor?.isActive(name) ?? false;
  }

  protected run(mark: string): void {
    const editor = this.editor;
    if (!editor) return;
    const chain = editor.chain().focus();
    switch (mark) {
      case 'bold':
        chain.toggleBold().run();
        break;
      case 'italic':
        chain.toggleItalic().run();
        break;
      case 'underline':
        chain.toggleUnderline().run();
        break;
      case 'strike':
        chain.toggleStrike().run();
        break;
      case 'subscript':
        chain.toggleSubscript().run();
        break;
      case 'superscript':
        chain.toggleSuperscript().run();
        break;
      case 'bulletList':
        chain.toggleBulletList().run();
        break;
      case 'orderedList':
        chain.toggleOrderedList().run();
        break;
      case 'blockquote':
        chain.toggleBlockquote().run();
        break;
      default:
        break;
    }
  }

  protected undo(): void {
    this.editor?.chain().focus().undo().run();
  }

  protected redo(): void {
    this.editor?.chain().focus().redo().run();
  }

  protected addImageFromUrl(): void {
    const url = this.imageUrl();
    const editor = this.editor;
    if (url && editor) {
      editor.chain().focus().setImage({ src: url }).run();
      this.imageUrl.set('');
      this.isImagePopoverOpen.set(false);
    }
  }

  protected handleFileUpload(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    const editor = this.editor;
    if (!file || !editor) return;
    input.value = '';

    this.uploading.set(true);
    this.admin.uploadImage(file).subscribe({
      next: (res) => {
        this.uploading.set(false);
        editor.chain().focus().setImage({ src: res.url }).run();
        this.isImagePopoverOpen.set(false);
      },
      error: () => {
        // Fall back to base64, exactly as the React editor did.
        const reader = new FileReader();
        reader.onload = (ev) => {
          const base64 = ev.target?.result as string;
          editor.chain().focus().setImage({ src: base64 }).run();
          this.isImagePopoverOpen.set(false);
          this.uploading.set(false);
        };
        reader.onerror = () => {
          this.uploading.set(false);
          this.toast.toast({
            title: 'Upload failed',
            description: 'Could not upload image.',
            variant: 'destructive',
          });
        };
        reader.readAsDataURL(file);
      },
    });
  }

  protected setImageWidth(width: string | null): void {
    const editor = this.editor;
    if (!editor) return;
    editor.chain().focus().updateAttributes('image', { width }).run();
  }

  protected openFigureDialog(src: string | null): void {
    this.figureSrc.set(src);
    this.figureOpen.set(true);
  }

  /**
   * The figure the dialog opened on is redrawn in place; otherwise the new one goes in at its
   * natural width. A width picked as a percentage is the admin's and stays.
   */
  protected saveFigure(figure: FigureDialogResult): void {
    const editor = this.editor;
    if (!editor) return;
    const editing = this.figureSrc();
    const selected = this.selectedImageAttrs();
    if (editing !== null && selected?.['src'] === editing) {
      const width = selected['width'];
      const keepWidth = typeof width === 'string' && width.trim().endsWith('%');
      editor
        .chain()
        .focus()
        .updateAttributes('image', {
          src: figure.src,
          alt: figure.alt,
          width: keepWidth ? width : String(figure.width),
          // An imported figure carries the height it was first drawn at; the new drawing has its own.
          height: null,
        })
        .run();
      return;
    }
    // After the selection, not over it: a selected picture is not swapped out for a new figure.
    const at = editor.state.selection.to;
    editor
      .chain()
      .focus()
      .insertContentAt(at, {
        type: 'image',
        attrs: { src: figure.src, alt: figure.alt, width: String(figure.width) },
      })
      .run();
  }

  /**
   * The attributes of the one image the selection is, or null. Exactly one: updateAttributes
   * rewrites every image in the selection, and a figure's new src belongs to that figure only.
   */
  private selectedImageAttrs(): Readonly<Record<string, unknown>> | null {
    const editor = this.editor;
    if (!editor) return null;
    const { from, to } = editor.state.selection;
    const node = editor.state.doc.nodeAt(from);
    return to - from === 1 && node?.type.name === 'image' ? node.attrs : null;
  }
}

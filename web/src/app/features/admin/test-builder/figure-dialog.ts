import { Component, computed, effect, inject, input, model, output, signal, untracked } from '@angular/core';
import { AlertCircle, ClipboardCopy, RotateCcw } from 'lucide';
import {
  decodeFigureSpec,
  FIGURE_GROUPS,
  FIGURE_PROMPT,
  FIGURE_TEMPLATES,
  isSvgDataUrl,
  renderFigure,
  type FigureGroup,
  type FigureOk,
} from '@figures';
import { cn } from '@lib/utils';
import { Button, DIALOG, Icon, Label, Textarea, ToastService } from '@ui';

/**
 * Draws a figure (a graph, chart, plot or diagram) from the JSON spec the figures module reads,
 * so an admin can add or change one by hand instead of uploading a photo of it.
 *
 * What comes out is everything an `<img>` needs: an SVG data URL with the spec embedded in it,
 * the alt text, and the width it was drawn at. Opening the dialog on an image that is one of
 * these figures reads the spec back out of the image, so the same figure can be changed later.
 */

export type FigureDialogMode = 'content' | 'option';

export interface FigureDialogResult {
  /** `data:image/svg+xml;base64,…` with the spec embedded. */
  src: string;
  /** Plain-words description, already safe inside an attribute. */
  alt: string;
  /** The width it was drawn at, in px. */
  width: number;
}

/** True when an image `src` is a drawn figure this dialog can open again. */
export function isFigureSrc(src: string | null | undefined): src is string {
  return !!src && isSvgDataUrl(src) && decodeFigureSpec(src) !== null;
}

/** What "Copy AI prompt" puts on the clipboard: one instruction line, then the figure rules. */
const AI_PROMPT =
  'Write the figure in the attached picture as one JSON object that follows these rules. Reply with the JSON only.\n\n' +
  FIGURE_PROMPT;

interface GalleryCard {
  id: string;
  name: string;
  hint: string;
  json: string;
  thumb: string | null;
}

interface GallerySection {
  group: FigureGroup;
  cards: GalleryCard[];
}

/**
 * The template gallery, drawn once per page load and only when a figure dialog first opens:
 * thirty small SVGs are cheap to keep, not free to draw.
 */
let galleryCache: GallerySection[] | null = null;

function gallery(): GallerySection[] {
  galleryCache ??= FIGURE_GROUPS.map((group) => ({
    group,
    cards: FIGURE_TEMPLATES.filter((t) => t.group === group).map((t) => {
      const drawn = renderFigure(t.spec);
      return {
        id: t.id,
        name: t.name,
        hint: t.hint,
        json: JSON.stringify(t.spec, null, 2),
        thumb: drawn.ok ? drawn.dataUrl : null,
      };
    }),
  })).filter((section) => section.cards.length > 0);
  return galleryCache;
}

/** An AI reply often arrives inside a markdown code fence; the spec is what is inside it. */
function unfence(text: string): string {
  const m = /^```[\w-]*[ \t]*\r?\n([\s\S]*?)\r?\n?```$/.exec(text);
  return m?.[1] ?? text;
}

let nextId = 0;

@Component({
  selector: 'app-figure-dialog',
  imports: [Button, Icon, Label, Textarea, ...DIALOG],
  host: { class: 'contents' },
  template: `
    <app-dialog
      [(open)]="open"
      class="max-w-5xl h-[90vh] max-h-[56rem] flex flex-col gap-0 p-0 overflow-hidden"
    >
      @if (open()) {
        <div appDialogHeader class="px-6 py-4 pr-12 border-b shrink-0">
          <h2 appDialogTitle class="text-xl">{{ heading() }}</h2>
          <p appDialogDescription>{{ description() }}</p>
        </div>

        <div
          class="flex-1 min-h-0 overflow-y-auto md:overflow-hidden md:grid md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] md:grid-rows-[minmax(0,1fr)]"
        >
          <!-- Template gallery -->
          <section
            aria-label="Figure templates"
            class="max-h-64 overflow-y-auto border-b bg-muted/20 p-4 md:max-h-none md:border-b-0 md:border-r"
          >
            <p class="text-xs text-muted-foreground mb-3">
              Start from a template. Clicking one replaces the JSON on the right.
            </p>
            @for (section of sections(); track section.group) {
              <div class="mb-4 last:mb-0">
                <h3 class="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-2">
                  {{ section.group }}
                </h3>
                <div class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-2 lg:grid-cols-3 gap-2">
                  @for (card of section.cards; track card.id) {
                    <button
                      type="button"
                      [title]="card.hint"
                      [class]="cardClass(card.id)"
                      (click)="useTemplate(card)"
                    >
                      <span
                        class="flex h-20 w-full items-center justify-center overflow-hidden rounded border bg-white p-1"
                      >
                        @if (card.thumb) {
                          <img [src]="card.thumb" alt="" class="max-h-full max-w-full object-contain" />
                        }
                      </span>
                      <span class="mt-1.5 block text-xs font-medium leading-tight">{{ card.name }}</span>
                    </button>
                  }
                </div>
              </div>
            }
          </section>

          <!-- JSON and preview -->
          <section class="flex min-w-0 flex-col gap-4 p-4 md:overflow-y-auto">
            <div class="space-y-2">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <label appLabel class="text-sm font-semibold" [attr.for]="jsonId">Figure JSON</label>
                <div class="flex flex-wrap items-center gap-2">
                  @if (canRestore()) {
                    <button appButton type="button" variant="ghost" size="sm" (click)="restore()">
                      <svg [appIcon]="RotateCcw" class="h-3.5 w-3.5 mr-1.5"></svg>
                      Restore figure
                    </button>
                  }
                  <button appButton type="button" variant="outline" size="sm" (click)="copyPrompt()">
                    <svg [appIcon]="ClipboardCopy" class="h-3.5 w-3.5 mr-1.5"></svg>
                    Copy AI prompt
                  </button>
                </div>
              </div>
              <p class="text-xs text-muted-foreground">
                Have a picture of the figure? Copy the AI prompt, send it to an AI chat together with
                the picture, and paste the JSON it replies with here.
              </p>
              <textarea
                appTextarea
                rows="14"
                spellcheck="false"
                autocomplete="off"
                class="font-mono text-xs md:text-xs leading-5 resize-y"
                [id]="jsonId"
                [placeholder]="placeholder"
                [value]="text()"
                (input)="text.set($any($event.target).value)"
              ></textarea>
            </div>

            <div class="space-y-2">
              <div class="flex items-center justify-between gap-2">
                <span class="text-sm font-semibold">Preview</span>
                @if (drawn(); as figure) {
                  <span class="text-xs text-muted-foreground">
                    {{ figure.width }} &times; {{ figure.height }} px
                  </span>
                }
              </div>
              @if (drawn(); as figure) {
                <div class="flex justify-center overflow-auto rounded-md border bg-white p-3">
                  <img
                    [src]="figure.dataUrl"
                    [alt]="figure.alt"
                    [attr.width]="figure.width"
                    class="max-w-full h-auto"
                  />
                </div>
                <div class="space-y-1">
                  <p class="text-xs font-medium text-muted-foreground">Read aloud as</p>
                  <p class="rounded-md bg-muted/40 px-3 py-2 text-sm">{{ figure.alt }}</p>
                </div>
              } @else {
                @if (problem(); as message) {
                  <div
                    role="alert"
                    class="flex items-start gap-2 rounded-md border border-destructive/20 bg-destructive/10 p-3 text-sm text-destructive"
                  >
                    <svg [appIcon]="AlertCircle" class="h-4 w-4 shrink-0 mt-0.5"></svg>
                    <div class="min-w-0 space-y-1">
                      <p class="font-medium">This figure cannot be drawn yet.</p>
                      <p class="break-words">{{ message }}</p>
                    </div>
                  </div>
                } @else {
                  <div
                    class="rounded-md border border-dashed p-6 text-center text-sm text-muted-foreground"
                  >
                    Pick a template, or paste figure JSON, and it is drawn here.
                  </div>
                }
              }
            </div>
          </section>
        </div>

        <div appDialogFooter class="px-6 py-4 border-t shrink-0 gap-2 sm:gap-0">
          <button appButton type="button" variant="outline" (click)="open.set(false)">Cancel</button>
          <button
            appButton
            type="button"
            class="min-w-[140px]"
            [disabled]="!drawn()"
            (click)="submit()"
          >
            {{ submitLabel() }}
          </button>
        </div>
      }
    </app-dialog>
  `,
})
export class FigureDialog {
  private readonly toast = inject(ToastService);

  readonly open = model(false);
  /** The image being changed. A drawn figure opens with its JSON; anything else opens empty. */
  readonly initialSrc = input<string | null>(null);
  /** Width for a spec that gives none: OPTION_FIGURE_WIDTH for an answer choice. */
  readonly defaultWidth = input<number | undefined>(undefined);
  /** `option` titles the dialog for an answer choice instead of the question text. */
  readonly mode = input<FigureDialogMode>('content');
  /** The answer choice's letter, for the title in `option` mode. */
  readonly choiceId = input<string | null>(null);
  readonly figureSubmit = output<FigureDialogResult>();

  protected readonly AlertCircle = AlertCircle;
  protected readonly ClipboardCopy = ClipboardCopy;
  protected readonly RotateCcw = RotateCcw;

  protected readonly jsonId = `figure-json-${++nextId}`;
  protected readonly placeholder = 'Paste figure JSON here, e.g. {"type": "bar_chart", ...}';

  protected readonly text = signal('');
  /** The opened figure's JSON, pretty-printed; empty when adding a new one. */
  private readonly original = signal('');

  protected readonly editing = computed(() => this.original() !== '');
  protected readonly canRestore = computed(() => this.editing() && this.text() !== this.original());
  protected readonly sections = computed(() => gallery());
  /** The template whose JSON is in the editor untouched, highlighted in the gallery. */
  private readonly activeId = computed(() => {
    const text = this.text();
    for (const section of this.sections()) {
      for (const card of section.cards) if (card.json === text) return card.id;
    }
    return null;
  });

  private readonly result = computed(() => {
    const text = this.text().trim();
    if (!text) return null;
    return renderFigure(unfence(text), { defaultWidth: this.defaultWidth() });
  });
  protected readonly drawn = computed<FigureOk | null>(() => {
    const result = this.result();
    return result && result.ok ? result : null;
  });
  /** What is wrong with the JSON, as a sentence. */
  protected readonly problem = computed(() => {
    const result = this.result();
    if (!result || result.ok) return null;
    const error = result.error.trim();
    return error.charAt(0).toUpperCase() + error.slice(1);
  });

  protected readonly heading = computed(() => {
    if (this.mode() === 'option') {
      const id = this.choiceId();
      return id ? `Answer choice ${id} figure` : 'Answer choice figure';
    }
    return this.editing() ? 'Edit figure' : 'Add figure';
  });
  protected readonly description = computed(() =>
    this.mode() === 'option'
      ? 'Drawn as this answer choice’s picture, narrow enough for the choices to stack.'
      : 'A graph, chart or diagram drawn from JSON. It is saved as a picture in the text and opens here again to be changed.',
  );
  protected readonly submitLabel = computed(() => (this.editing() ? 'Update figure' : 'Insert figure'));

  constructor() {
    // Every opening starts afresh: from the figure being changed, or from nothing.
    effect(() => {
      if (!this.open()) return;
      const src = this.initialSrc();
      untracked(() => {
        const spec = src ? decodeFigureSpec(src) : null;
        const json = spec ? JSON.stringify(spec, null, 2) : '';
        this.original.set(json);
        this.text.set(json);
      });
    });
  }

  protected cardClass(id: string): string {
    return cn(
      'flex flex-col rounded-lg border p-1.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
      this.activeId() === id
        ? 'border-primary bg-primary/5'
        : 'border-border bg-background hover:border-muted-foreground/30',
    );
  }

  protected useTemplate(card: GalleryCard): void {
    this.text.set(card.json);
  }

  protected restore(): void {
    this.text.set(this.original());
  }

  /** "Copied" only once the browser has actually taken the text. */
  protected async copyPrompt(): Promise<void> {
    try {
      await navigator.clipboard.writeText(AI_PROMPT);
      this.toast.toast({
        title: 'AI prompt copied',
        description: 'Send it to an AI chat with a picture of the figure, then paste the JSON it replies with.',
      });
    } catch {
      this.toast.toast({
        variant: 'destructive',
        title: 'Could not copy',
        description: 'The browser blocked the clipboard.',
      });
    }
  }

  protected submit(): void {
    const figure = this.drawn();
    if (!figure) return;
    this.figureSubmit.emit({ src: figure.dataUrl, alt: figure.alt, width: figure.width });
    this.open.set(false);
  }
}

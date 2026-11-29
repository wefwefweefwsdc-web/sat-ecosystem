import { Component, computed, effect, inject, input, model, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { AlertCircle, Braces, Copy, Download } from 'lucide';
import { ApiClient } from '@core/api/api-client';
import { apiErrorMessage } from '@core/api/api-error';
import { Button, DIALOG, Icon, Switch, Textarea, ToastService } from '@ui';

/** The parts of an exported test this dialog counts; the rest is passed through untouched. */
interface ExportedTest {
  title: string;
  modules: {
    questions: {
      tables?: unknown[];
      figures?: unknown[];
      images?: unknown[];
      question_image_url?: string;
      options?: { figure?: unknown; image_url?: string }[] | null;
    }[];
  }[];
}

interface Counts {
  modules: number;
  questions: number;
  tables: number;
  figures: number;
  photos: number;
}

function countOf(doc: ExportedTest): Counts {
  const qs = doc.modules.flatMap((m) => m.questions);
  const options = qs.flatMap((q) => q.options ?? []);
  return {
    modules: doc.modules.length,
    questions: qs.length,
    tables: qs.reduce((n, q) => n + (q.tables?.length ?? 0), 0),
    figures: qs.reduce((n, q) => n + (q.figures?.length ?? 0), 0) + options.filter((o) => o.figure).length,
    photos:
      qs.reduce((n, q) => n + (q.images?.length ?? 0) + (q.question_image_url ? 1 : 0), 0) +
      options.filter((o) => o.image_url).length,
  };
}

/** A file name from the test's title: `SAT Practice #3` → `sat-practice-3.json`. */
function fileName(title: string, id: number): string {
  const slug = title
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return `${slug || `test-${id}`}.json`;
}

/** The JSON is ASCII but for the odd letter, so its length is near enough its size. */
function sizeLabel(chars: number): string {
  const kb = chars / 1024;
  return kb < 1024 ? `${Math.max(1, Math.round(kb))} KB` : `${(kb / 1024).toFixed(1)} MB`;
}

/**
 * "Get JSON" — any test as the document JSON Import takes (`GET /import/tests/:id/json`), to copy
 * or download, change (by hand or with an AI) and import again as a new draft.
 */
@Component({
  selector: 'app-test-json-dialog',
  imports: [Button, Icon, RouterLink, Switch, Textarea, ...DIALOG],
  host: { class: 'contents' },
  template: `
    <app-dialog [(open)]="open" class="max-w-3xl h-[85vh] max-h-[48rem] flex flex-col gap-0 p-0 overflow-hidden">
      @if (open()) {
        <div appDialogHeader class="px-6 py-4 pr-12 border-b shrink-0">
          <h2 appDialogTitle class="text-xl flex items-center gap-2">
            <svg [appIcon]="Braces" class="h-5 w-5 text-muted-foreground"></svg>
            Test as JSON
          </h2>
          <p appDialogDescription class="truncate">{{ testTitle() }}</p>
        </div>

        <div class="flex-1 min-h-0 flex flex-col gap-3 px-6 py-4">
          @if (error(); as message) {
            <div class="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">
              <svg [appIcon]="AlertCircle" class="mt-0.5 h-4 w-4 shrink-0"></svg>
              <span>{{ message }}</span>
            </div>
          } @else {
            <div class="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
              @if (counts(); as c) {
                <span class="text-muted-foreground tabular-nums">
                  {{ c.modules }} {{ c.modules === 1 ? 'module' : 'modules' }} ·
                  {{ c.questions }} {{ c.questions === 1 ? 'question' : 'questions' }}
                  @if (c.tables) { · {{ c.tables }} {{ c.tables === 1 ? 'table' : 'tables' }} }
                  @if (c.figures) { · {{ c.figures }} {{ c.figures === 1 ? 'figure' : 'figures' }} }
                  @if (photoCount()) { · {{ photoCount() }} {{ photoCount() === 1 ? 'photo' : 'photos' }} }
                  · {{ size() }}
                </span>
              } @else {
                <span class="text-muted-foreground">Loading…</span>
              }
              @if (photoCount()) {
                <label class="ml-auto flex items-center gap-2 cursor-pointer select-none">
                  <app-switch [checked]="includePhotos()" (checkedChange)="includePhotos.set($event)" [disabled]="loading()" />
                  Include photos
                </label>
              }
            </div>
            @if (photoCount() && !includePhotos()) {
              <p class="text-xs text-muted-foreground -mt-1">
                Photos are left out as [IMAGE: …] notes, which keeps the JSON small enough to paste into an AI chat.
                Importing it gives a copy without them. Figures always stay, as their JSON.
              </p>
            }
            <textarea
              appTextarea
              readonly
              spellcheck="false"
              aria-label="The test as JSON"
              class="flex-1 min-h-0 resize-none font-mono text-xs leading-relaxed"
              [class.opacity-50]="loading()"
              [value]="text()"
            ></textarea>
            <p class="text-xs text-muted-foreground">
              Paste it into <a routerLink="/admin/json-import" class="underline underline-offset-2" (click)="open.set(false)">JSON Import</a>
              to make an editable copy — the original test is not changed.
            </p>
          }
        </div>

        <div appDialogFooter class="px-6 py-4 border-t shrink-0 gap-2 sm:gap-2">
          <button appButton type="button" variant="outline" [disabled]="!ready()" (click)="download()">
            <svg [appIcon]="Download" class="mr-2 h-4 w-4"></svg>
            Download .json
          </button>
          <button appButton type="button" class="min-w-[140px]" [disabled]="!ready()" (click)="copy()">
            <svg [appIcon]="Copy" class="mr-2 h-4 w-4"></svg>
            Copy JSON
          </button>
        </div>
      }
    </app-dialog>
  `,
})
export class TestJsonDialog {
  private readonly api = inject(ApiClient);
  private readonly toast = inject(ToastService);

  readonly open = model(false);
  readonly testId = input<number | null>(null);
  readonly testTitle = input('');

  protected readonly AlertCircle = AlertCircle;
  protected readonly Braces = Braces;
  protected readonly Copy = Copy;
  protected readonly Download = Download;

  protected readonly includePhotos = signal(true);
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  private readonly doc = signal<ExportedTest | null>(null);
  /** Photos in the test, from the last export that carried them; a photo-less export has none to count. */
  protected readonly photoCount = signal(0);

  protected readonly text = computed(() => {
    const doc = this.doc();
    return doc ? JSON.stringify(doc, null, 2) : '';
  });
  protected readonly counts = computed(() => {
    const doc = this.doc();
    return doc ? countOf(doc) : null;
  });
  protected readonly size = computed(() => sizeLabel(this.text().length));
  protected readonly ready = computed(() => !!this.doc() && !this.loading() && !this.error());

  /** Which request answered last, so a slow photos-on reply cannot land after a photos-off one. */
  private request = 0;

  constructor() {
    // A different test starts with photos on again.
    effect(() => {
      this.testId();
      untracked(() => {
        this.includePhotos.set(true);
        this.photoCount.set(0);
        this.doc.set(null);
      });
    });
    effect(() => {
      const id = this.testId();
      const photos = this.includePhotos();
      if (!this.open() || id === null) return;
      untracked(() => this.load(id, photos));
    });
  }

  private load(id: number, photos: boolean): void {
    const ticket = ++this.request;
    this.loading.set(true);
    this.error.set(null);
    this.api.get<ExportedTest>(`/import/tests/${id}/json`, photos ? undefined : { photos: 0 }).subscribe({
      next: (doc) => {
        if (ticket !== this.request) return;
        this.doc.set(doc);
        if (photos) this.photoCount.set(countOf(doc).photos);
        this.loading.set(false);
      },
      error: (err) => {
        if (ticket !== this.request) return;
        this.error.set(apiErrorMessage(err, 'Could not export this test.'));
        this.loading.set(false);
      },
    });
  }

  /** "Copied" only once the browser has actually taken the text. */
  protected async copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(this.text());
      this.toast.toast({ title: 'JSON copied', description: `${this.size()} on the clipboard.` });
    } catch {
      this.toast.toast({
        variant: 'destructive',
        title: 'Could not copy',
        description: 'The browser blocked the clipboard — use Download instead.',
      });
    }
  }

  protected download(): void {
    const id = this.testId();
    if (id === null) return;
    const url = URL.createObjectURL(new Blob([this.text()], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName(this.testTitle() || this.doc()?.title || '', id);
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
}

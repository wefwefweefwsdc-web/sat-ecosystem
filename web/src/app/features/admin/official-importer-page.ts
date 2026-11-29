import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  AlertCircle,
  BookMarked,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardCopy,
  Upload,
} from 'lucide';
import { Badge, Button, CARD, Icon, ToastService } from '@ui';
import { ApiClient } from '@core/api/api-client';

/**
 * Port of frontend/src/pages/admin/OfficialImporterPage.tsx — `/admin/official-importer`.
 *
 * The schema query was `enabled: schemaOpen` in React, so it fires the first time the panel is
 * opened and is cached afterwards; here the fetch is guarded by "have we got it already".
 */

interface OfficialStats {
  total: number;
  platform: number;
  official: number;
}

interface OfficialSchema {
  prompt: string;
  domains: Record<string, string[]>;
  example: object;
}

interface ImportResult {
  imported: number;
  skipped: number;
  errors: string[];
}

@Component({
  selector: 'app-admin-official-importer-page',
  imports: [Badge, Button, Icon, ...CARD],
  host: { class: 'block' },
  template: `
    <div class="mx-auto max-w-4xl space-y-6">
      <!-- Header -->
      <div>
        <div class="mb-1 flex items-center gap-3">
          <div class="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-100">
            <svg [appIcon]="BookMarked" class="h-5 w-5 text-emerald-700"></svg>
          </div>
          <div>
            <h1 class="text-2xl font-bold">Official Questions Importer</h1>
            <p class="text-sm text-muted-foreground">
              Import real College Board SAT questions from JSON
            </p>
          </div>
        </div>
      </div>

      <!-- Stats -->
      <div class="grid grid-cols-3 gap-4">
        <div appCard>
          <div appCardContent class="pb-4 pt-4">
            <p class="mb-1 text-xs uppercase text-muted-foreground">Total Questions</p>
            <p class="text-3xl font-bold">{{ stats()?.total ?? '—' }}</p>
          </div>
        </div>
        <div appCard>
          <div appCardContent class="pb-4 pt-4">
            <p class="mb-1 text-xs uppercase text-muted-foreground">Platform Questions</p>
            <p class="text-3xl font-bold text-slate-600">{{ stats()?.platform ?? '—' }}</p>
          </div>
        </div>
        <div appCard class="border-emerald-200 bg-emerald-50/40">
          <div appCardContent class="pb-4 pt-4">
            <p class="mb-1 text-xs font-medium uppercase text-emerald-700">Official SAT</p>
            <p class="text-3xl font-bold text-emerald-700">{{ stats()?.official ?? '—' }}</p>
          </div>
        </div>
      </div>

      <!-- AI Prompt / Schema -->
      <div appCard>
        <button
          type="button"
          class="flex w-full items-center justify-between px-6 py-4 text-left transition-colors hover:bg-muted/30"
          (click)="toggleSchema()"
        >
          <div>
            <p class="font-semibold">AI Prompt &amp; JSON Schema</p>
            <p class="text-sm text-muted-foreground">
              Copy this prompt → give ChatGPT/Claude the SAT PDF + prompt → paste the JSON below
            </p>
          </div>
          <svg
            [appIcon]="schemaOpen() ? ChevronUp : ChevronDown"
            class="h-4 w-4 text-muted-foreground"
          ></svg>
        </button>

        @if (schemaOpen()) {
          <div class="space-y-4 border-t px-6 py-4">
            @if (schema(); as s) {
              <div class="relative">
                <pre
                  class="max-h-72 overflow-x-auto overflow-y-auto whitespace-pre-wrap rounded-lg bg-muted/60 p-4 font-mono text-xs"
                  >{{ s.prompt }}</pre
                >
                <button
                  appButton
                  size="sm"
                  variant="outline"
                  class="absolute right-2 top-2 gap-1.5"
                  (click)="copyPrompt()"
                >
                  <svg [appIcon]="ClipboardCopy" class="h-3.5 w-3.5"></svg>
                  Copy Prompt
                </button>
              </div>

              <div>
                <p class="mb-2 text-sm font-semibold">Domains &amp; Official Topics</p>
                <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  @for (entry of domainEntries(); track entry.domain) {
                    <div class="rounded-lg bg-muted/40 p-3">
                      <p class="mb-1.5 text-xs font-semibold capitalize text-primary">
                        {{ entry.label }}
                      </p>
                      <div class="flex flex-wrap gap-1">
                        @for (t of entry.topics; track t) {
                          <span appBadge variant="secondary" class="text-xs">{{ t }}</span>
                        }
                      </div>
                    </div>
                  }
                </div>
              </div>

              <div>
                <p class="mb-2 text-sm font-semibold">Example JSON</p>
                <pre
                  class="max-h-60 overflow-x-auto overflow-y-auto whitespace-pre-wrap rounded-lg bg-muted/60 p-4 font-mono text-xs"
                  >{{ exampleJson() }}</pre
                >
              </div>
            } @else {
              <div class="flex items-center justify-center py-8">
                <div class="h-6 w-6 animate-spin rounded-full border-b-2 border-primary"></div>
              </div>
            }
          </div>
        }
      </div>

      <!-- Import Panel -->
      <div appCard>
        <div appCardHeader>
          <h2 appCardTitle class="flex items-center gap-2">
            <svg [appIcon]="Upload" class="h-5 w-5"></svg>
            Import JSON
          </h2>
          <p appCardDescription>
            Paste the JSON output from ChatGPT/Claude here. Must match the schema above.
          </p>
        </div>
        <div appCardContent class="space-y-4">
          <textarea
            class="h-64 w-full resize-y rounded-lg border border-border bg-muted/40 p-4 font-mono text-xs focus:outline-none focus:ring-2 focus:ring-primary/40"
            [placeholder]="jsonPlaceholder"
            [value]="jsonText()"
            (input)="jsonText.set($any($event.target).value)"
            spellcheck="false"
          ></textarea>

          <button
            appButton
            class="w-full gap-2"
            (click)="runImport()"
            [disabled]="!jsonText().trim() || importing()"
          >
            <svg [appIcon]="Upload" class="h-4 w-4"></svg>
            {{ importing() ? 'Importing…' : 'Import Questions' }}
          </button>

          <!-- Result -->
          @if (lastResult(); as r) {
            <div [class]="resultClass(r)">
              <div class="flex items-center gap-2">
                @if (r.imported > 0) {
                  <svg [appIcon]="CheckCircle2" class="h-5 w-5 text-emerald-600"></svg>
                } @else {
                  <svg [appIcon]="AlertCircle" class="h-5 w-5 text-red-600"></svg>
                }
                <p class="text-sm font-semibold">
                  {{
                    r.imported > 0
                      ? r.imported + ' questions imported successfully'
                      : 'Import completed with issues'
                  }}
                </p>
              </div>
              @if (r.skipped > 0) {
                <p class="text-sm text-muted-foreground">{{ r.skipped }} questions skipped</p>
              }
              @if (r.errors.length > 0) {
                <div class="mt-2">
                  <p class="mb-1 text-xs font-semibold text-red-700">Errors:</p>
                  <ul class="space-y-1">
                    @for (e of r.errors; track $index) {
                      <li class="rounded bg-red-50 px-2 py-1 font-mono text-xs text-red-600">
                        {{ e }}
                      </li>
                    }
                  </ul>
                </div>
              }
            </div>
          }
        </div>
      </div>
    </div>
  `,
})
export class AdminOfficialImporterPage {
  private readonly api = inject(ApiClient);
  private readonly toast = inject(ToastService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly AlertCircle = AlertCircle;
  protected readonly BookMarked = BookMarked;
  protected readonly CheckCircle2 = CheckCircle2;
  protected readonly ChevronDown = ChevronDown;
  protected readonly ChevronUp = ChevronUp;
  protected readonly ClipboardCopy = ClipboardCopy;
  protected readonly Upload = Upload;

  /** A field, not a template literal: the placeholder is a brace-heavy JSON sketch. */
  protected readonly jsonPlaceholder =
    '{\n  "questions": [\n    {\n      "section": "math",\n      "domain": "algebra",\n      ...\n    }\n  ]\n}';

  protected readonly stats = signal<OfficialStats | null>(null);
  protected readonly schema = signal<OfficialSchema | null>(null);
  protected readonly schemaOpen = signal(false);
  protected readonly jsonText = signal('');
  protected readonly importing = signal(false);
  protected readonly lastResult = signal<ImportResult | null>(null);

  protected readonly exampleJson = computed(() =>
    JSON.stringify(this.schema()?.example ?? {}, null, 2),
  );

  /** `Object.entries` plus React's `domain.replace(/_/g, ' ')`, precomputed for the template. */
  protected readonly domainEntries = computed(() =>
    Object.entries(this.schema()?.domains ?? {}).map(([domain, topics]) => ({
      domain,
      label: domain.replace(/_/g, ' '),
      topics,
    })),
  );

  constructor() {
    this.loadStats();
  }

  private loadStats(): void {
    this.api
      .get<OfficialStats>('/admin/official-questions/stats')
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({ next: (s) => this.stats.set(s) });
  }

  protected toggleSchema(): void {
    const next = !this.schemaOpen();
    this.schemaOpen.set(next);
    if (next && !this.schema()) {
      this.api
        .get<OfficialSchema>('/admin/official-questions/schema')
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe({ next: (s) => this.schema.set(s) });
    }
  }

  protected copyPrompt(): void {
    const prompt = this.schema()?.prompt;
    if (!prompt) return;
    void navigator.clipboard.writeText(prompt);
    this.toast.toast({ title: 'Prompt copied to clipboard' });
  }

  protected runImport(): void {
    if (this.importing()) return;

    let parsed: object;
    try {
      parsed = JSON.parse(this.jsonText()) as object;
    } catch {
      this.toast.toast({
        variant: 'destructive',
        title: 'Import failed',
        description: 'Invalid JSON — check your syntax and try again.',
      });
      return;
    }

    this.importing.set(true);
    this.api
      .post<ImportResult>('/admin/official-questions/import', parsed)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (result) => {
          this.importing.set(false);
          this.lastResult.set(result);
          this.loadStats();
          if (result.imported > 0) {
            this.toast.toast({
              title: `Imported ${result.imported} questions`,
              description: result.skipped > 0 ? `${result.skipped} skipped` : undefined,
            });
            this.jsonText.set('');
          } else {
            this.toast.toast({
              variant: 'destructive',
              title: 'Nothing imported',
              description: result.errors[0] || 'Check the errors below.',
            });
          }
        },
        error: (err: unknown) => {
          this.importing.set(false);
          this.toast.toast({
            variant: 'destructive',
            title: 'Import failed',
            description: err instanceof Error ? err.message : undefined,
          });
        },
      });
  }

  protected resultClass(r: ImportResult): string {
    const tone =
      r.imported > 0 ? 'border-emerald-200 bg-emerald-50/40' : 'border-red-200 bg-red-50/40';
    return `space-y-2 rounded-lg border p-4 ${tone}`;
  }
}

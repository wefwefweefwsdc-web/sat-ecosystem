import { Component, DestroyRef, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Router } from '@angular/router';
import { HttpErrorResponse } from '@angular/common/http';
import { CheckCircle, ChevronDown, ChevronUp, Copy, FileJson, Wand2 } from 'lucide';
import { Badge, Button, CARD, Icon, Textarea, ToastService } from '@ui';
import { ApiClient } from '@core/api/api-client';

/**
 * `/admin/json-import` — began as a port of frontend/src/pages/admin/JsonImportPage.tsx.
 *
 * Paste the JSON an AI produced from a SAT PDF, import it as a draft test, then open it in
 * the test builder. The three-step card layout is the React one; the copied prompt now carries
 * every worked example `GET /import/schema` returns, including the table and figure ones, and
 * the instructions card says how tables and figures travel.
 */

interface ImportResult {
  test_id: number;
  title: string;
  modules_created: number;
  questions_created: number;
  status: string;
  message: string;
}

interface SchemaResponse {
  prompt: string;
  schema: object;
  example_rw_question: object;
  example_math_grid_in: object;
  example_math_multiple_choice?: object;
  example_rw_question_with_underline?: object;
  example_rw_question_with_table?: object;
  example_rw_question_with_graph?: object;
  example_math_question_with_figure?: object;
  example_math_question_with_figure_choices?: object;
}

@Component({
  selector: 'app-admin-json-import-page',
  imports: [Badge, Button, Icon, Textarea, ...CARD],
  host: { class: 'block' },
  template: `
    <div class="mx-auto w-full max-w-4xl space-y-6 p-6">
      <div>
        <h1 class="flex items-center gap-2 text-2xl font-bold">
          <svg [appIcon]="FileJson" class="h-6 w-6 text-primary"></svg>
          Import Test from JSON
        </h1>
        <p class="mt-1 text-muted-foreground">
          Share a SAT PDF with an AI, paste the JSON output here, review it in Test Builder, then
          publish.
        </p>
      </div>

      <!-- Step 1: Get AI Prompt -->
      <div appCard>
        <div appCardHeader class="pb-3">
          <h2 appCardTitle class="flex items-center gap-2 text-base">
            <span
              class="flex h-5 w-5 items-center justify-center rounded-full bg-primary text-xs font-bold text-primary-foreground"
              >1</span
            >
            Get the AI prompt
          </h2>
        </div>
        <div appCardContent class="space-y-3">
          <p class="text-sm text-muted-foreground">
            Click below to get the JSON schema and the exact prompt to paste into ChatGPT, Claude,
            or Gemini together with your SAT PDF.
          </p>
          <div class="flex gap-2">
            <button appButton variant="outline" (click)="getSchema()" [disabled]="loadingSchema()">
              <svg [appIcon]="Wand2" class="mr-2 h-4 w-4"></svg>
              {{ loadingSchema() ? 'Loading…' : 'Show AI Prompt & Schema' }}
            </button>
            @if (schema()) {
              <button appButton variant="outline" (click)="copyPrompt()">
                <svg [appIcon]="Copy" class="mr-2 h-4 w-4"></svg>
                Copy Full Prompt
              </button>
            }
          </div>

          @if (schema(); as s) {
            <div class="overflow-hidden rounded-md border">
              <button
                type="button"
                class="flex w-full items-center justify-between px-4 py-2 text-sm font-medium hover:bg-muted"
                (click)="schemaOpen.set(!schemaOpen())"
              >
                <span>AI Prompt &amp; Schema</span>
                <svg [appIcon]="schemaOpen() ? ChevronUp : ChevronDown" class="h-4 w-4"></svg>
              </button>
              @if (schemaOpen()) {
                <div class="border-t bg-muted/50 p-4">
                  <p class="mb-2 text-sm font-semibold">System prompt:</p>
                  <p class="mb-4 rounded border bg-background p-3 text-sm text-muted-foreground">
                    {{ s.prompt }}
                  </p>
                  <p class="mb-2 text-sm font-semibold">JSON schema to follow:</p>
                  <pre class="max-h-64 overflow-auto rounded border bg-background p-3 text-xs">{{
                    schemaJson()
                  }}</pre>
                </div>
              }
            </div>
          }
        </div>
      </div>

      <!-- Step 2: Paste JSON -->
      @if (!result()) {
        <div appCard>
          <div appCardHeader class="pb-3">
            <h2 appCardTitle class="flex items-center gap-2 text-base">
              <span
                class="flex h-5 w-5 items-center justify-center rounded-full bg-primary text-xs font-bold text-primary-foreground"
                >2</span
              >
              Paste the AI-generated JSON
            </h2>
          </div>
          <div appCardContent class="space-y-3">
            <textarea
              appTextarea
              class="min-h-[300px] font-mono text-xs"
              [placeholder]="jsonPlaceholder"
              [value]="json()"
              (input)="json.set($any($event.target).value)"
            ></textarea>
            <button
              appButton
              class="w-full"
              (click)="handleImport()"
              [disabled]="importing() || !json().trim()"
            >
              {{ importing() ? 'Importing…' : 'Import Test as Draft' }}
            </button>
          </div>
        </div>
      }

      <!-- Step 3: Success -->
      @if (result(); as r) {
        <div appCard class="border-green-200 bg-green-50 dark:bg-green-950/20">
          <div appCardContent class="space-y-4 pt-6">
            <div class="flex items-center gap-3">
              <svg [appIcon]="CheckCircle" class="h-8 w-8 shrink-0 text-green-600"></svg>
              <div>
                <p class="font-semibold text-green-800 dark:text-green-300">Import successful!</p>
                <p class="text-sm text-green-700 dark:text-green-400">{{ r.message }}</p>
              </div>
            </div>
            <div class="flex flex-wrap gap-2">
              <span appBadge variant="secondary">{{ r.modules_created }} modules</span>
              <span appBadge variant="secondary">{{ r.questions_created }} questions</span>
              <span appBadge variant="outline" class="border-yellow-400 text-yellow-700">
                Draft — not published
              </span>
            </div>
            <div class="flex gap-3">
              <button appButton (click)="openBuilder(r.test_id)">Open in Test Builder</button>
              <button appButton variant="outline" (click)="reset()">Import Another</button>
            </div>
          </div>
        </div>
      }

      <!-- Instructions -->
      <div appCard class="bg-muted/30">
        <div appCardContent class="pb-4 pt-4">
          <p class="mb-2 text-sm font-semibold">How it works</p>
          <ol class="list-inside list-decimal space-y-1 text-sm text-muted-foreground">
            <li>Click "Show AI Prompt &amp; Schema" → copy the full prompt</li>
            <li>Open ChatGPT, Claude, or Gemini — attach the SAT PDF and paste the prompt</li>
            <li>Wait for the AI to generate the JSON (may take a minute for a full test)</li>
            <li>Copy the JSON output and paste it above, then click "Import"</li>
            <li>
              The test is created as a <strong>Draft</strong> — open Test Builder to review and fix
              any issues
            </li>
            <li>When everything looks good, publish the test so students can take it</li>
          </ol>
          <p class="mt-3 text-xs text-muted-foreground">
            <strong>Figures:</strong> Graphs, charts, number lines and geometry diagrams come back
            as data in the question's <code>figures</code> list, placed where the text says
            <code>[[FIGURE 1]]</code>; an answer choice that is a graph carries its own
            <code>figure</code>. The import draws each one, so there is nothing to upload — open
            the question in Test Builder to change a figure. One the AI wrote wrong shows as
            <code>[FIGURE 1: …]</code> with the reason. Only a photograph or a painting still comes
            back as an <code>[IMAGE: …]</code> note to replace by hand.
          </p>
          <p class="mt-2 text-xs text-muted-foreground">
            <strong>Tables:</strong> The AI puts each table in the question's
            <code>tables</code> list and writes <code>[[TABLE 1]]</code> where it belongs. The
            import draws it there; a table with no marker is added after the passage.
          </p>
        </div>
      </div>
    </div>
  `,
})
export class AdminJsonImportPage {
  private readonly api = inject(ApiClient);
  private readonly toast = inject(ToastService);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly CheckCircle = CheckCircle;
  protected readonly ChevronDown = ChevronDown;
  protected readonly ChevronUp = ChevronUp;
  protected readonly Copy = Copy;
  protected readonly FileJson = FileJson;
  protected readonly Wand2 = Wand2;

  /** A field, not a template literal: the placeholder contains braces. */
  protected readonly jsonPlaceholder =
    '{ "title": "SAT November 2023", "test_type": "full_test", "modules": [...] }';

  protected readonly json = signal('');
  protected readonly importing = signal(false);
  protected readonly result = signal<ImportResult | null>(null);
  protected readonly schema = signal<SchemaResponse | null>(null);
  protected readonly schemaJson = signal('');
  protected readonly loadingSchema = signal(false);
  protected readonly schemaOpen = signal(false);

  protected handleImport(): void {
    if (!this.json().trim()) {
      this.toast.toast({ title: 'Paste the JSON first', variant: 'destructive' });
      return;
    }

    // The second attempt doubles lone backslashes — AI output often leaves raw LaTeX in.
    let parsed: object;
    try {
      parsed = JSON.parse(this.json()) as object;
    } catch {
      try {
        parsed = JSON.parse(this.json().replace(/\\(?![\\"])/g, '\\\\')) as object;
      } catch {
        this.toast.toast({
          title: 'Invalid JSON',
          description: 'Check your JSON for syntax errors.',
          variant: 'destructive',
        });
        return;
      }
    }

    this.importing.set(true);
    this.api
      .post<ImportResult>('/import/json', parsed)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (data) => {
          this.importing.set(false);
          this.result.set(data);
          this.toast.toast({ title: 'Test imported!', description: data.message });
        },
        error: (err: unknown) => {
          this.importing.set(false);
          this.toast.toast({
            title: 'Import failed',
            description: importErrorMessage(err),
            variant: 'destructive',
          });
        },
      });
  }

  protected getSchema(): void {
    this.loadingSchema.set(true);
    this.api
      .get<SchemaResponse>('/import/schema')
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (data) => {
          this.loadingSchema.set(false);
          this.schema.set(data);
          this.schemaJson.set(JSON.stringify(data.schema, null, 2));
          this.schemaOpen.set(true);
        },
        error: () => {
          this.loadingSchema.set(false);
          this.toast.toast({ title: 'Failed to load schema', variant: 'destructive' });
        },
      });
  }

  protected copyPrompt(): void {
    const s = this.schema();
    if (!s) return;
    const text =
      s.prompt +
      '\n\nJSON Schema:\n' +
      JSON.stringify(s.schema, null, 2) +
      '\n\nExample RW question:\n' +
      JSON.stringify(s.example_rw_question, null, 2) +
      '\n\nExample RW question with underlined word:\n' +
      JSON.stringify(s.example_rw_question_with_underline, null, 2) +
      '\n\nExample Math grid-in:\n' +
      JSON.stringify(s.example_math_grid_in, null, 2) +
      '\n\nExample Math multiple choice:\n' +
      JSON.stringify(s.example_math_multiple_choice, null, 2) +
      '\n\nExample RW question with a table:\n' +
      JSON.stringify(s.example_rw_question_with_table, null, 2) +
      '\n\nExample RW question with a graph:\n' +
      JSON.stringify(s.example_rw_question_with_graph, null, 2) +
      '\n\nExample Math question with a geometry figure:\n' +
      JSON.stringify(s.example_math_question_with_figure, null, 2) +
      '\n\nExample Math question whose answer choices are graphs:\n' +
      JSON.stringify(s.example_math_question_with_figure_choices, null, 2);
    void navigator.clipboard.writeText(text);
    this.toast.toast({
      title: 'Copied to clipboard!',
      description: 'Paste this into ChatGPT / Claude / Gemini with your PDF.',
    });
  }

  protected openBuilder(testId: number): void {
    void this.router.navigate(['/admin/tests', testId]);
  }

  protected reset(): void {
    this.result.set(null);
    this.json.set('');
  }
}

/**
 * This page formats 422 detail lists as `loc.path: msg` joined by " · " rather than the
 * `apiErrorMessage` helper's ", " — kept as-is so the same import failure reads the same.
 */
function importErrorMessage(err: unknown): string {
  const detail =
    err instanceof HttpErrorResponse
      ? (err.error as { detail?: unknown } | null | undefined)?.detail
      : undefined;
  if (typeof detail === 'string') return detail;
  if (Array.isArray(detail)) {
    return (detail as Array<{ msg?: string; loc?: string[] }>)
      .map((e) => `${e.loc?.join('.')}: ${e.msg}`)
      .join(' · ');
  }
  return 'Import failed';
}

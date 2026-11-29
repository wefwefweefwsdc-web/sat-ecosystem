import { Component, DestroyRef, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ChevronDown, ChevronUp, Plus, Trash2, Upload } from 'lucide';
import { Badge, Button, Icon, Input, Textarea, ToastService } from '@ui';
import {
  MathVocabService,
  type AdminMathVocabUnit,
  type WordImportItem,
} from '@core/math-vocab';

/**
 * Port of frontend/src/pages/admin/MathVocabAdminPage.tsx — `/admin/math-vocab`.
 *
 * React split this into a `UnitRow` child that owned its own open/json/error state. One
 * component here instead, with that per-row state held in maps keyed by unit id — the rows
 * share the page's data and template, so a second component would only add plumbing.
 */

/**
 * Verbatim port of the module-level helper. Accepts either a bare array or `{words: [...]}`,
 * coerces every field with String(), and drops rows missing a word or a definition.
 */
function parseWordsJson(text: string): { words: WordImportItem[] | null; error: string | null } {
  try {
    const parsed: unknown = JSON.parse(text);
    const arr = Array.isArray(parsed)
      ? parsed
      : (parsed as { words?: unknown } | null)?.words;
    if (!Array.isArray(arr)) return { words: null, error: 'Expected a JSON array of words.' };
    const words = arr
      .map((raw) => {
        const w = raw as Partial<WordImportItem>;
        return {
          word: String(w.word || ''),
          definition: String(w.definition || ''),
          example_sentence: w.example_sentence ? String(w.example_sentence) : undefined,
          part_of_speech: w.part_of_speech ? String(w.part_of_speech) : undefined,
        };
      })
      .filter((w) => w.word && w.definition);
    return { words, error: null };
  } catch {
    return { words: null, error: 'Invalid JSON.' };
  }
}

@Component({
  selector: 'app-admin-math-vocab-page',
  imports: [Badge, Button, Icon, Input, Textarea],
  host: { class: 'block' },
  template: `
    <div class="mx-auto max-w-3xl space-y-8 p-6">
      <div>
        <h1 class="flex items-center gap-2 text-2xl font-bold">Math Vocabulary</h1>
        <p class="mt-1 text-sm text-muted-foreground">
          Create units and import 50 words each. Students take a 20-question quiz to unlock the
          next unit.
        </p>
      </div>

      <div class="space-y-3 rounded-xl border bg-card p-5">
        <p class="text-sm font-medium">Create New Unit</p>
        <div class="flex gap-2">
          <input
            appInput
            placeholder="e.g. Algebra Basics"
            [value]="newTitle()"
            (input)="newTitle.set($any($event.target).value)"
            (keydown.enter)="create()"
          />
          <button appButton (click)="create()" [disabled]="!newTitle().trim() || creating()">
            <svg [appIcon]="Plus" class="mr-1 h-4 w-4"></svg>
            Add
          </button>
        </div>
      </div>

      <div class="space-y-3">
        <h2 class="text-lg font-semibold">Units ({{ units().length }})</h2>

        @if (loading()) {
          <p class="text-sm text-muted-foreground">Loading…</p>
        } @else if (units().length === 0) {
          <div
            class="rounded-xl border border-dashed p-8 text-center text-sm text-muted-foreground"
          >
            No units yet. Create one above.
          </div>
        } @else {
          @for (unit of units(); track unit.id) {
            <div class="rounded-xl border bg-card">
              <div class="flex items-center gap-3 p-4">
                <button class="flex flex-1 items-center gap-3 text-left" (click)="toggle(unit.id)">
                  <svg
                    [appIcon]="isOpen(unit.id) ? ChevronUp : ChevronDown"
                    class="h-4 w-4 text-muted-foreground"
                  ></svg>
                  <span class="font-medium">{{ unit.title }}</span>
                  <span appBadge variant="secondary" class="text-xs">
                    {{ unit.word_count }} words
                  </span>
                </button>
                <button
                  appButton
                  size="sm"
                  variant="ghost"
                  class="text-destructive hover:text-destructive"
                  (click)="remove(unit)"
                >
                  <svg [appIcon]="Trash2" class="h-4 w-4"></svg>
                </button>
              </div>

              @if (isOpen(unit.id)) {
                <div class="space-y-4 border-t p-4">
                  <div class="space-y-2">
                    <p class="text-sm font-medium">Import Words (JSON)</p>
                    <p class="text-xs text-muted-foreground">
                      Paste an array of words. Existing words will be replaced. Each unit should
                      have ~50 words.
                    </p>
                    <div
                      class="rounded-md border bg-muted/30 p-2 font-mono text-xs text-muted-foreground"
                    >
                      {{ sampleJson }}
                    </div>
                    <textarea
                      appTextarea
                      class="h-32 resize-none font-mono text-xs"
                      [placeholder]="placeholderJson"
                      [value]="jsonOf(unit.id)"
                      (input)="setJson(unit.id, $any($event.target).value)"
                    ></textarea>
                    @if (errorOf(unit.id); as err) {
                      <p class="text-sm text-destructive">{{ err }}</p>
                    }
                    <button
                      appButton
                      size="sm"
                      (click)="importWords(unit.id)"
                      [disabled]="!jsonOf(unit.id).trim() || importingId() === unit.id"
                    >
                      <svg [appIcon]="Upload" class="mr-1.5 h-3.5 w-3.5"></svg>
                      {{ importingId() === unit.id ? 'Importing…' : 'Import Words' }}
                    </button>
                  </div>

                  @if (unit.words.length > 0) {
                    <div>
                      <p class="mb-2 text-sm font-medium">Current Words ({{ unit.words.length }})</p>
                      <div class="grid max-h-60 grid-cols-1 gap-2 overflow-y-auto sm:grid-cols-2">
                        @for (w of unit.words; track w.id) {
                          <div class="rounded-lg border bg-background p-2.5 text-xs">
                            <p class="font-semibold">{{ w.word }}</p>
                            <p class="mt-0.5 line-clamp-2 text-muted-foreground">
                              {{ w.definition }}
                            </p>
                          </div>
                        }
                      </div>
                    </div>
                  }
                </div>
              }
            </div>
          }
        }
      </div>
    </div>
  `,
})
export class AdminMathVocabPage {
  private readonly service = inject(MathVocabService);
  private readonly toast = inject(ToastService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly ChevronDown = ChevronDown;
  protected readonly ChevronUp = ChevronUp;
  protected readonly Plus = Plus;
  protected readonly Trash2 = Trash2;
  protected readonly Upload = Upload;

  /** Both strings were JSX literals in braces; kept as fields so no `{` reaches the template. */
  protected readonly sampleJson =
    '[{"word": "Coefficient", "definition": "A numerical factor in a term", "part_of_speech": "noun"}, ...]';
  protected readonly placeholderJson =
    '[{"word": "...", "definition": "...", "example_sentence": "...", "part_of_speech": "noun"}]';

  protected readonly units = signal<AdminMathVocabUnit[]>([]);
  protected readonly loading = signal(true);
  protected readonly newTitle = signal('');
  protected readonly creating = signal(false);
  protected readonly importingId = signal<number | null>(null);

  private readonly openIds = signal<ReadonlySet<number>>(new Set());
  private readonly jsonText = signal<ReadonlyMap<number, string>>(new Map());
  private readonly jsonErrors = signal<ReadonlyMap<number, string>>(new Map());

  constructor() {
    this.load();
  }

  private load(): void {
    this.service
      .adminListUnits()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (units) => {
          this.units.set(units);
          this.loading.set(false);
        },
        error: () => this.loading.set(false),
      });
  }

  protected isOpen(id: number): boolean {
    return this.openIds().has(id);
  }

  protected toggle(id: number): void {
    this.openIds.update((set) => {
      const next = new Set(set);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  protected jsonOf(id: number): string {
    return this.jsonText().get(id) ?? '';
  }

  protected errorOf(id: number): string | null {
    return this.jsonErrors().get(id) ?? null;
  }

  protected setJson(id: number, value: string): void {
    this.jsonText.update((m) => new Map(m).set(id, value));
    this.clearError(id);
  }

  private clearError(id: number): void {
    this.jsonErrors.update((m) => {
      if (!m.has(id)) return m;
      const next = new Map(m);
      next.delete(id);
      return next;
    });
  }

  protected create(): void {
    const title = this.newTitle().trim();
    if (!title || this.creating()) return;
    this.creating.set(true);
    this.service
      .createUnit(title)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.creating.set(false);
          this.toast.toast({ title: 'Unit created' });
          this.newTitle.set('');
          this.load();
        },
        error: () => {
          this.creating.set(false);
          this.toast.toast({ title: 'Failed to create unit', variant: 'destructive' });
        },
      });
  }

  protected remove(unit: AdminMathVocabUnit): void {
    if (!confirm(`Delete "${unit.title}"?`)) return;
    this.service
      .deleteUnit(unit.id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.toast.toast({ title: 'Unit deleted' });
          this.load();
        },
      });
  }

  protected importWords(id: number): void {
    if (this.importingId() !== null) return;
    const { words, error } = parseWordsJson(this.jsonOf(id));
    if (error || !words) {
      this.jsonErrors.update((m) => new Map(m).set(id, error ?? 'Invalid JSON.'));
      return;
    }
    this.clearError(id);
    this.importingId.set(id);
    this.service
      .importWords(id, words)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (data) => {
          this.importingId.set(null);
          this.toast.toast({ title: `Imported ${data.count} words` });
          this.jsonText.update((m) => new Map(m).set(id, ''));
          this.clearError(id);
          this.load();
        },
        error: () => {
          this.importingId.set(null);
          this.toast.toast({ title: 'Import failed', variant: 'destructive' });
        },
      });
  }
}

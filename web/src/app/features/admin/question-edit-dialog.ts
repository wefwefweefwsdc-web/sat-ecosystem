import { Component, DestroyRef, computed, effect, inject, input, model, output, signal, untracked } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { forkJoin } from 'rxjs';
import { AlertTriangle, Check, CopyCheck } from 'lucide';
import { apiErrorMessage } from '@core/api/api-error';
import type { Question } from '@core/exam/exam.types';
import {
  QuestionService,
  type QuestionApplyEditBody,
  type QuestionApplyEditResult,
  type QuestionCopies,
  type QuestionPlace,
} from '@core/questions';
import { TestService } from '@core/tests';
import { Badge, Button, Checkbox, DIALOG, Icon, ToastService } from '@ui';
import { QuestionEditor, type ExtendedQuestion } from './test-builder/question-editor';

/**
 * The fields a bank edit may change. `question_number` and `passage_id` are deliberately absent:
 * the number is the row's place in its own module, and the passage travels as `passage` so the
 * server can rewrite it in place instead of forking a new row per save.
 */
const EDITABLE = [
  'question_text',
  'question_type',
  'question_image_url',
  'question_image_alt',
  'options',
  'correct_answer',
  'explanation',
  'explanation_image_url',
  'explanation_video_url',
  'explanation_video_start_seconds',
  'difficulty',
  'domain',
  'skill_tags',
  'answer_constraints',
] as const;

type Edit = Omit<QuestionApplyEditBody, 'copy_ids'>;
type PassageBody = NonNullable<QuestionApplyEditBody['passage']>;

const SECTION_LABELS: Record<string, string> = { reading_writing: 'Reading & Writing', math: 'Math' };
const MODULE_LABELS: Record<string, string> = { module_1: 'Module 1', module_2: 'Module 2' };

function isBlankHtml(value: string | null | undefined): boolean {
  if (!value) return true;
  const trimmed = value.trim();
  return trimmed === '' || trimmed === '<p><br></p>' || trimmed === '<p></p>';
}

/** Absent, null and '' all mean "no value", so an untouched empty field never reads as an edit. */
function comparable(key: string, value: unknown): unknown {
  if (value === undefined || value === '') return null;
  if (key === 'skill_tags' && Array.isArray(value) && value.length === 0) return null;
  if (key === 'options' && Array.isArray(value)) {
    return value.map((o: { id?: string; text?: string; image_url?: string | null; image_alt?: string | null }) => ({
      id: o.id,
      text: o.text ?? '',
      image_url: o.image_url || null,
      image_alt: o.image_alt || null,
    }));
  }
  return value;
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/**
 * Edits one question from the bank and carries the edit to its copies.
 *
 * A mock, a homework pool or a book unit that *references* a question reads the row live, so a
 * plain edit already reaches all of them. What it does not reach is a copy: the same question
 * stored again as its own row by an import. The server finds those by content
 * (`GET /questions/:id/copies`) and `POST /questions/:id/apply-edit` writes one edit to the
 * question and to every copy left ticked here, in one transaction.
 *
 * Only the fields the admin actually changed are sent. The editor emits the whole question, and
 * sending all of it would overwrite each copy's own difficulty, explanation or formatting with
 * this row's, even where the admin touched none of them.
 */
@Component({
  selector: 'app-question-edit-dialog',
  imports: [Badge, Button, Checkbox, Icon, QuestionEditor, ...DIALOG],
  template: `
    <app-dialog [(open)]="open" class="max-w-[95vw] w-full h-[95vh] flex flex-col p-0 gap-0">
      <div appDialogHeader class="px-6 py-4 border-b">
        <h2 appDialogTitle>Edit question #{{ questionId() }}</h2>
        <p appDialogDescription>
          Saving updates this question and every copy ticked below. Mocks, homework and books that
          use any of them show the new version.
        </p>
      </div>

      <div class="flex-1 overflow-y-auto p-6 space-y-5">
        @if (loadError(); as err) {
          <div role="alert" class="rounded-lg border border-destructive/40 bg-destructive/10 p-4 text-sm">
            <p class="font-medium text-destructive">{{ err }}</p>
            <button appButton variant="outline" size="sm" class="mt-3" (click)="retry()">Try again</button>
          </div>
        } @else if (loading()) {
          <div class="py-16 text-center text-sm text-muted-foreground">Loading the question…</div>
        } @else {
          @if (copies(); as c) {
            <section class="rounded-lg border bg-card" aria-labelledby="places-heading">
              <div class="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3">
                <h3 id="places-heading" class="text-sm font-semibold">Where this question appears</h3>
                <div class="flex items-center gap-3">
                  <span class="text-xs text-muted-foreground">{{ selectionSummary() }}</span>
                  @if (c.copies.length > 1) {
                    <button appButton variant="ghost" size="sm" (click)="toggleAll()">
                      {{ allSelected() ? 'Untick all' : 'Tick all' }}
                    </button>
                  }
                </div>
              </div>

              <ul class="divide-y">
                <li class="flex items-start gap-3 px-4 py-3">
                  <span class="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-sm bg-primary text-primary-foreground">
                    <svg [appIcon]="Check" class="h-3 w-3"></svg>
                  </span>
                  <div class="min-w-0 flex-1 space-y-1">
                    <div class="flex flex-wrap items-center gap-2">
                      <span class="text-sm font-medium">{{ c.primary.test_title ?? 'Test removed' }}</span>
                      <span appBadge variant="outline" class="text-[10px]">This question</span>
                      @if (c.primary.is_official) {
                        <span appBadge variant="secondary" class="text-[10px]">Official</span>
                      }
                    </div>
                    <p class="text-xs text-muted-foreground">{{ placeLine(c.primary) }}</p>
                    <p class="text-xs text-muted-foreground">{{ usageLine(c.primary) }}</p>
                  </div>
                </li>

                @for (p of c.copies; track p.id) {
                  <li class="flex items-start gap-3 px-4 py-3">
                    <app-checkbox
                      class="mt-0.5"
                      [id]="'copy-' + p.id"
                      [checked]="isSelected(p.id)"
                      (checkedChange)="setSelected(p.id, $event)"
                    />
                    <label [attr.for]="'copy-' + p.id" class="min-w-0 flex-1 space-y-1 cursor-pointer">
                      <span class="flex flex-wrap items-center gap-2">
                        <span class="text-sm font-medium">{{ p.test_title ?? 'Test removed' }}</span>
                        <span appBadge variant="outline" class="text-[10px]">Copy</span>
                        @if (p.is_official) {
                          <span appBadge variant="secondary" class="text-[10px]">Official</span>
                        }
                        @if (!p.same_answer) {
                          <span appBadge variant="destructive" class="text-[10px]">Different answer</span>
                        }
                      </span>
                      <span class="block text-xs text-muted-foreground">{{ placeLine(p) }}</span>
                      @if (!p.same_answer) {
                        <span class="block text-xs text-destructive">
                          This copy's key is {{ p.correct_answer_text || 'empty' }}; this question's is
                          {{ c.primary.correct_answer_text || 'empty' }}.
                        </span>
                      }
                      <span class="block text-xs text-muted-foreground">{{ usageLine(p) }}</span>
                    </label>
                  </li>
                }
              </ul>

              @if (!c.fingerprintable) {
                <div class="flex gap-2 border-t bg-amber-500/10 px-4 py-3 text-sm text-amber-800 dark:text-amber-200">
                  <svg [appIcon]="AlertTriangle" class="mt-0.5 h-4 w-4 shrink-0"></svg>
                  <p>{{ c.reason }}</p>
                </div>
              } @else if (c.copies.length === 0) {
                <p class="border-t px-4 py-3 text-xs text-muted-foreground">
                  No copies of this question were found. Everything that uses it reads this row, so
                  saving updates it everywhere.
                </p>
              }
            </section>
          }

          <p class="text-xs text-muted-foreground">
            Submitted results keep their score. New attempts, reviews and homework use the new version.
          </p>

          @if (skipped().length > 0) {
            <section role="status" class="rounded-lg border border-amber-500/40 bg-amber-500/10 p-4 text-sm">
              <p class="font-medium text-amber-900 dark:text-amber-100">{{ skippedHeading() }}</p>
              <ul class="mt-2 space-y-1.5">
                @for (s of skipped(); track s.id) {
                  <li class="text-amber-900/90 dark:text-amber-100/90">
                    <span class="font-mono text-xs">#{{ s.id }}</span>
                    {{ s.test_title ?? 'Test removed' }}: {{ s.reason }}
                  </li>
                }
              </ul>
            </section>
          }

          @if (pendingSave()) {
            <section role="alert" class="rounded-lg border border-amber-500/50 bg-amber-500/10 p-4 text-sm">
              <div class="flex gap-2">
                <svg [appIcon]="AlertTriangle" class="mt-0.5 h-4 w-4 shrink-0 text-amber-600"></svg>
                <div class="space-y-1">
                  <p class="font-medium text-amber-900 dark:text-amber-100">{{ inProgressHeading() }}</p>
                  <p class="text-amber-900/90 dark:text-amber-100/90">
                    Adding or removing an option changes the question under them. An answer already
                    given to a removed option will be marked wrong.
                  </p>
                </div>
              </div>
              <div class="mt-3 flex gap-2">
                <button appButton size="sm" [disabled]="saving()" (click)="confirmPending()">Save anyway</button>
                <button appButton variant="outline" size="sm" (click)="pendingSave.set(null)">Cancel</button>
              </div>
            </section>
          }

          @if (saving()) {
            <div class="flex items-center gap-2 text-sm text-muted-foreground" role="status">
              <svg [appIcon]="CopyCheck" class="h-4 w-4"></svg>
              {{ savingLine() }}
            </div>
          }

          <!--
            Inert while an edit waits for "Save anyway": that button sends the edit as it stood when
            it was held back, so anything typed after it would be silently left out of the save.
          -->
          @if (question(); as q) {
            <div [attr.inert]="pendingSave() ? '' : null" [class.opacity-60]="!!pendingSave()">
              <app-question-editor [initialQuestion]="q" (save)="save($event)" />
            </div>
          }
        }
      </div>
    </app-dialog>
  `,
})
export class QuestionEditDialog {
  private readonly tests = inject(TestService);
  private readonly questions = inject(QuestionService);
  private readonly toast = inject(ToastService);
  private readonly destroyRef = inject(DestroyRef);

  readonly open = model(false);
  readonly questionId = input<number | null>(null);
  /** Fired after every successful save, so the list behind the dialog can reload. */
  readonly saved = output<void>();

  protected readonly AlertTriangle = AlertTriangle;
  protected readonly Check = Check;
  protected readonly CopyCheck = CopyCheck;

  /** The question as last read from the server: the editor's seed and the baseline for the diff. */
  protected readonly question = signal<Question | null>(null);
  protected readonly copies = signal<QuestionCopies | null>(null);
  protected readonly selected = signal<ReadonlySet<number>>(new Set());
  protected readonly loading = signal(false);
  protected readonly loadError = signal<string | null>(null);
  protected readonly saving = signal(false);
  protected readonly skipped = signal<QuestionApplyEditResult['skipped']>([]);
  /** An edit held back until the admin confirms it, because attempts are in progress. */
  protected readonly pendingSave = signal<Edit | null>(null);

  /** Bumped on every load, refresh and close, so a late response for an old state is dropped. */
  private seq = 0;

  protected readonly allSelected = computed(() => {
    const c = this.copies();
    return !!c && c.copies.every((p) => this.selected().has(p.id));
  });

  protected readonly selectionSummary = computed(() => {
    const c = this.copies();
    if (!c || c.copies.length === 0) return 'Only this question';
    const ticked = c.copies.filter((p) => this.selected().has(p.id)).length;
    return `${plural(c.copies.length, 'copy', 'copies')} found · ${ticked} ticked`;
  });

  /** In-progress attempts on the tests the edit would reach: this question's and the ticked copies'. */
  private readonly inProgress = computed(() => {
    const c = this.copies();
    if (!c) return 0;
    const reached = c.copies.filter((p) => this.selected().has(p.id));
    return [c.primary, ...reached].reduce((sum, p) => sum + p.usage.in_progress, 0);
  });

  protected readonly inProgressHeading = computed(
    () => `${plural(this.inProgress(), 'attempt is', 'attempts are')} in progress on tests with this question.`,
  );

  protected readonly skippedHeading = computed(() => {
    const n = this.skipped().length;
    return `${plural(n, 'copy was', 'copies were')} left alone. Edit ${n === 1 ? 'it' : 'them'} separately if needed.`;
  });

  protected readonly savingLine = computed(() => {
    const ticked = this.copies()?.copies.filter((p) => this.selected().has(p.id)).length ?? 0;
    return ticked === 0 ? 'Saving…' : `Saving to this question and ${plural(ticked, 'copy', 'copies')}…`;
  });

  constructor() {
    effect(() => {
      const open = this.open();
      const id = this.questionId();
      untracked(() => {
        if (open && id !== null) this.load(id);
        else this.reset();
      });
    });
  }

  protected placeLine(p: QuestionPlace): string {
    const parts = [
      p.section ? SECTION_LABELS[p.section] ?? p.section : null,
      p.module ? MODULE_LABELS[p.module] ?? p.module : null,
      `Q${p.question_number}`,
      `#${p.id}`,
    ];
    return parts.filter((part) => part !== null).join(' · ');
  }

  protected usageLine(p: QuestionPlace): string {
    const u = p.usage;
    const parts: string[] = [];
    if (u.homework_pools > 0) parts.push(`in ${plural(u.homework_pools, 'homework pool', 'homework pools')}`);
    if (u.book_units > 0) parts.push(`in ${plural(u.book_units, 'book unit', 'book units')}`);
    parts.push(u.answered > 0 ? `answered ${plural(u.answered, 'time', 'times')}` : 'not answered yet');
    if (u.in_progress > 0) parts.push(`${plural(u.in_progress, 'attempt', 'attempts')} in progress`);
    return parts.join(' · ');
  }

  protected isSelected(id: number): boolean {
    return this.selected().has(id);
  }

  protected setSelected(id: number, checked: boolean): void {
    this.selected.update((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  protected toggleAll(): void {
    const c = this.copies();
    if (!c) return;
    this.selected.set(this.allSelected() ? new Set() : new Set(c.copies.map((p) => p.id)));
  }

  protected retry(): void {
    const id = this.questionId();
    if (id !== null) this.load(id);
  }

  protected save(data: ExtendedQuestion): void {
    const orig = this.question();
    if (!orig || this.saving()) return;

    const edit = this.diff(orig, data);
    if (!edit) {
      this.toast.toast({ title: 'Nothing changed', description: 'Edit a field before saving.' });
      return;
    }

    const optionCountChanged =
      'options' in edit.changes && (data.options?.length ?? 0) !== (orig.options?.length ?? 0);
    if (optionCountChanged && this.inProgress() > 0) {
      this.pendingSave.set(edit);
      return;
    }
    this.send(edit);
  }

  protected confirmPending(): void {
    const edit = this.pendingSave();
    if (edit) this.send(edit);
  }

  /** The changed fields only, plus the passage when it changed. Null when nothing did. */
  private diff(orig: Question, data: ExtendedQuestion): Edit | null {
    const before = orig as unknown as Record<string, unknown>;
    const after = data as unknown as Record<string, unknown>;
    const changes: Record<string, unknown> = {};
    for (const key of EDITABLE) {
      if (!(key in after)) continue;
      const was = JSON.stringify(comparable(key, before[key]));
      const now = JSON.stringify(comparable(key, after[key]));
      if (was !== now) changes[key] = after[key] === undefined ? null : after[key];
    }

    // Blanking a passage does not unlink it - the test builder never has either - so a blank
    // one is simply not sent.
    //
    // The content always travels (the server needs it to rewrite the passage at all); the title,
    // source and author only when the admin changed them. A copy's passage matched on its content
    // alone, so its own title or attribution may differ from this one's, and a field left out is a
    // field the server leaves as each passage has it.
    let passage: PassageBody | undefined;
    const next = data.passage;
    if (next && !isBlankHtml(next.content)) {
      const prev = orig.passage;
      const meta = (key: 'title' | 'source' | 'author') => {
        const value = next[key] || null;
        return !prev || (prev[key] || null) !== value ? value : undefined;
      };
      const candidate: PassageBody = {
        title: meta('title'),
        content: next.content,
        source: meta('source'),
        author: meta('author'),
      };
      const changed =
        !prev ||
        prev.content !== candidate.content ||
        candidate.title !== undefined ||
        candidate.source !== undefined ||
        candidate.author !== undefined;
      if (changed) passage = candidate;
    }

    if (Object.keys(changes).length === 0 && !passage) return null;
    return passage ? { changes, passage } : { changes };
  }

  private send(edit: Edit): void {
    const id = this.question()?.id ?? this.questionId();
    if (id == null) return;
    const known = new Set(this.copies()?.copies.map((p) => p.id) ?? []);
    const copyIds = [...this.selected()].filter((cid) => known.has(cid));

    this.pendingSave.set(null);
    this.saving.set(true);
    // The dialog can be closed, or reopened on another question, while the save is in flight. The
    // save still happened, so it is still announced and the list still reloads; but a later session
    // is not this one, and must not be closed, marked skipped or re-read on its behalf.
    const session = this.seq;
    this.questions
      .applyEdit(id, { ...edit, copy_ids: copyIds, expected_version: this.question()?.edit_version })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (result) => {
          const places = 1 + result.applied.length;
          this.toast.toast({
            title: places === 1 ? 'Question updated' : `Updated in ${places} places`,
            description:
              result.skipped.length > 0
                ? `${plural(result.skipped.length, 'copy was', 'copies were')} left alone. The dialog says why.`
                : undefined,
          });
          this.saved.emit();
          if (session !== this.seq) return;
          this.saving.set(false);
          if (result.skipped.length === 0 || !this.open()) {
            this.open.set(false);
            return;
          }
          this.skipped.set(result.skipped);
          this.refresh(id);
        },
        error: (err: unknown) => {
          if (session === this.seq) this.saving.set(false);
          this.toast.toast({
            title: 'Not saved',
            description: apiErrorMessage(err, 'Could not save the question.'),
            variant: 'destructive',
          });
        },
      });
  }

  private load(id: number): void {
    const seq = ++this.seq;
    this.question.set(null);
    this.copies.set(null);
    this.selected.set(new Set());
    this.skipped.set([]);
    this.pendingSave.set(null);
    this.saving.set(false);
    this.loadError.set(null);
    this.loading.set(true);

    forkJoin({ question: this.tests.getQuestion(id), copies: this.questions.copies(id) })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: ({ question, copies }) => {
          if (seq !== this.seq) return;
          this.question.set(question);
          this.copies.set(copies);
          this.selected.set(new Set(copies.copies.map((p) => p.id)));
          this.loading.set(false);
        },
        error: (err: unknown) => {
          if (seq !== this.seq) return;
          this.loading.set(false);
          this.loadError.set(apiErrorMessage(err, 'Could not load the question.'));
        },
      });
  }

  /**
   * Re-reads the question and its copies after a save that left some copies alone, without
   * tearing the editor down: `question()` stays truthy, so the open editor keeps what the admin
   * sees while the diff baseline becomes what the server now holds. Copies the admin had already
   * seen keep the tick they had; only one that is new to the list starts ticked.
   */
  private refresh(id: number): void {
    const seq = ++this.seq;
    forkJoin({ question: this.tests.getQuestion(id), copies: this.questions.copies(id) })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: ({ question, copies }) => {
          if (seq !== this.seq) return;
          const before = this.selected();
          const seen = new Set(this.copies()?.copies.map((p) => p.id) ?? []);
          this.question.set(question);
          this.copies.set(copies);
          this.selected.set(
            new Set(copies.copies.filter((p) => before.has(p.id) || !seen.has(p.id)).map((p) => p.id)),
          );
        },
        error: () => {
          // The save itself succeeded; a failed re-read only leaves the old baseline in place.
        },
      });
  }

  private reset(): void {
    this.seq++;
    this.question.set(null);
    this.copies.set(null);
    this.selected.set(new Set());
    this.skipped.set([]);
    this.pendingSave.set(null);
    this.saving.set(false);
    this.loadError.set(null);
    this.loading.set(false);
  }
}

import { Component, computed, input, signal } from '@angular/core';
import { CheckCircle2, ChevronDown, ChevronRight, Eye, FileDown } from 'lucide';
import { Button, Checkbox, DIALOG, Icon, Input, RichContent, SafeImage, TABLE } from '@ui';
import { cn } from '@lib/utils';
import type { HomeworkQuestionStat, HomeworkStatsResponse } from '@core/homework';
import {
  domainKey,
  domainLabel as domainName,
  exportHomeworkStatsPdf,
  filterQuestions,
  isGridIn,
  type ExportDifficulty,
  type ExportSort,
  type ExportType,
  type HomeworkExportFilter,
} from './homework-stats-pdf';

interface StatOption {
  id: string;
  text: string;
  image_url: string | null;
}

interface Tile {
  label: string;
  value: string;
  hint: string;
}

interface FacetOption<T extends string = string> {
  key: T;
  label: string;
  count: number;
}

const SORT_OPTIONS: { key: ExportSort; label: string; note: string }[] = [
  { key: 'most_missed', label: 'Most missed first', note: 'most missed first' },
  { key: 'pool', label: 'Pool order', note: 'pool order' },
  { key: 'most_answered', label: 'Most answered', note: 'most answered first' },
];

const DIFFICULTY_LABELS: Record<string, string> = { easy: 'Easy', medium: 'Medium', hard: 'Hard' };

/** A whole number from a text field, or null when it is empty or not one. */
function wholeNumber(raw: string): number | null {
  const n = Number.parseInt(raw.trim(), 10);
  return Number.isFinite(n) ? n : null;
}

/**
 * Tags out, entities decoded, whitespace collapsed — one line for the table cell. Parsed in a
 * DOMParser document, which is inert: an `<img onerror>` in question text (checkers can edit
 * it) never loads or runs, as it would in an element created on the live document.
 */
function plainText(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  return (doc.body.textContent ?? '').replace(/\s+/g, ' ').trim();
}

/**
 * One homework's question statistics: summary tiles, then a row per pool question —
 * most-missed first — with its correct/answered pill, an expandable answer distribution and
 * a preview of the question as the pupils saw it. Presentational: the caller fetches.
 *
 *   <app-homework-stats-table [stats]="stats" />
 */
@Component({
  selector: 'app-homework-stats-table',
  imports: [Button, Checkbox, Icon, Input, RichContent, SafeImage, ...DIALOG, ...TABLE],
  template: `
    <div class="space-y-4">
      <div class="flex justify-end">
        <button
          appButton
          variant="outline"
          size="sm"
          [disabled]="stats().questions.length === 0"
          (click)="exportOpen.set(true)"
        >
          <svg [appIcon]="FileDown"></svg>
          Export PDF
        </button>
      </div>

      <div class="grid grid-cols-2 gap-3 sm:grid-cols-5">
        @for (t of tiles(); track t.label) {
          <div class="rounded-xl border bg-card px-4 py-3">
            <p class="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{{ t.label }}</p>
            <p class="mt-1 text-xl font-semibold tabular-nums">{{ t.value }}</p>
            <p class="text-[11px] text-muted-foreground">{{ t.hint }}</p>
          </div>
        }
      </div>

      @if (stats().questions.length === 0) {
        <div class="rounded-xl border-2 border-dashed py-10 text-center text-sm text-muted-foreground">
          This homework has no questions in its pool yet.
        </div>
      } @else {
        <div appTableWrapper class="overflow-x-auto rounded-xl border">
          <table appTable>
            <thead appTableHeader>
              <tr appTableRow>
                <th appTableHead class="w-10"></th>
                <th appTableHead class="w-12">#</th>
                <th appTableHead>Question</th>
                <th appTableHead class="w-24">Type</th>
                <th appTableHead class="w-56">Answers</th>
                <th appTableHead class="w-12 text-right"><span class="sr-only">Preview</span></th>
              </tr>
            </thead>
            <tbody appTableBody>
              @for (q of stats().questions; track q.question_id) {
                <tr appTableRow class="cursor-pointer" (click)="toggle(q.question_id)">
                  <td appTableCell class="text-muted-foreground">
                    <svg [appIcon]="isExpanded(q.question_id) ? ChevronDown : ChevronRight" class="h-4 w-4"></svg>
                  </td>
                  <td appTableCell class="tabular-nums text-muted-foreground">{{ q.pool_position ?? '—' }}</td>
                  <td appTableCell class="max-w-[28rem]">
                    <p class="truncate text-sm" [title]="snippet(q)">{{ snippet(q) }}</p>
                    @if (domainLabel(q); as d) {
                      <p class="text-[11px] text-muted-foreground">{{ d }}</p>
                    }
                  </td>
                  <td appTableCell>
                    <span [class]="typeClass(q)">{{ isGridIn(q) ? 'Grid-in' : 'MC' }}</span>
                  </td>
                  <td appTableCell>
                    @if (q.answered === 0) {
                      <span class="text-xs text-muted-foreground">Not answered yet</span>
                    } @else {
                      <div class="flex items-center gap-2">
                        <span class="rounded-full bg-emerald-500/10 px-2 py-0.5 text-xs font-semibold tabular-nums text-emerald-700 dark:text-emerald-300">
                          {{ q.correct }}/{{ q.answered }}
                        </span>
                        @if (q.wrong + q.blank > 0) {
                          <span
                            class="rounded-full bg-red-500/10 px-2 py-0.5 text-xs font-semibold tabular-nums text-red-700 dark:text-red-300"
                            [title]="wrongTitle(q)"
                          >
                            {{ q.wrong + q.blank }} wrong
                          </span>
                        }
                        <div class="h-1.5 w-16 overflow-hidden rounded-full bg-muted" [attr.aria-label]="(q.correct_pct ?? 0) + '% correct'">
                          <div [class]="barClass(q.correct_pct)" [style.width.%]="q.correct_pct ?? 0"></div>
                        </div>
                        <span class="w-10 text-right text-xs tabular-nums text-muted-foreground">{{ q.correct_pct }}%</span>
                      </div>
                    }
                  </td>
                  <td appTableCell class="text-right">
                    <button
                      type="button"
                      class="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                      title="Preview question"
                      (click)="openPreview(q, $event)"
                    >
                      <svg [appIcon]="Eye" class="h-4 w-4"></svg>
                    </button>
                  </td>
                </tr>
                @if (isExpanded(q.question_id)) {
                  <tr appTableRow class="bg-muted/30 hover:bg-muted/30">
                    <td appTableCell></td>
                    <td appTableCell colspan="5" class="py-3">
                      @if (q.answered === 0) {
                        <p class="text-xs text-muted-foreground">Nobody has answered this question yet.</p>
                      } @else {
                        <div class="max-w-xl space-y-1.5">
                          @for (d of q.distribution; track d.answer) {
                            <div class="flex items-center gap-3 text-xs">
                              <span [class]="answerChipClass(d.is_correct)">{{ d.answer }}</span>
                              <div class="h-2 flex-1 overflow-hidden rounded-full bg-muted">
                                <div
                                  [class]="d.is_correct ? 'h-full rounded-full bg-emerald-500' : 'h-full rounded-full bg-red-400'"
                                  [style.width.%]="share(d.count, q.answered)"
                                ></div>
                              </div>
                              <span class="w-20 text-right tabular-nums text-muted-foreground">
                                {{ d.count }} · {{ share(d.count, q.answered) }}%
                              </span>
                              @if (d.is_correct) {
                                <svg [appIcon]="CheckCircle2" class="h-3.5 w-3.5 text-emerald-600"></svg>
                              } @else {
                                <span class="w-3.5"></span>
                              }
                            </div>
                            @if (!d.is_correct && namesFor(q, d.answer)) {
                              <p class="pl-9 text-[11px] leading-snug text-red-700 dark:text-red-300">
                                {{ namesFor(q, d.answer) }}
                              </p>
                            }
                          }
                          @if (q.other_count > 0) {
                            <p class="text-xs text-muted-foreground">
                              + {{ q.other_count }} other answers@if (otherNames(q)) {
                                : <span class="text-red-700 dark:text-red-300">{{ otherNames(q) }}</span>
                              }
                            </p>
                          }
                          @if (q.blank > 0) {
                            <p class="text-xs text-muted-foreground">
                              {{ q.blank }} left blank@if (namesFor(q, null)) {
                                : <span class="text-red-700 dark:text-red-300">{{ namesFor(q, null) }}</span>
                              }
                            </p>
                          }
                        </div>
                      }
                    </td>
                  </tr>
                }
              }
            </tbody>
          </table>
        </div>
      }
    </div>

    <app-dialog [(open)]="previewOpen" class="max-h-[85vh] max-w-3xl overflow-y-auto">
      @if (preview(); as q) {
        <div appDialogHeader>
          <h2 appDialogTitle>
            Question {{ q.pool_position ?? '' }}
            <span class="ml-2 text-sm font-normal text-muted-foreground">
              {{ isGridIn(q) ? 'Grid-in' : 'Multiple choice' }}
              @if (q.correct_pct !== null) {
                · {{ q.correct_pct }}% correct
              }
            </span>
          </h2>
        </div>
        <div class="space-y-4">
          @if (passageFor(q); as p) {
            <div class="rounded-lg border bg-muted/30 p-4">
              @if (p.title) {
                <p class="mb-2 text-sm font-semibold">{{ p.title }}</p>
              }
              <app-rich-content [content]="p.content" class="prose prose-sm max-w-none" />
            </div>
          }
          <app-rich-content [content]="q.question_text" class="prose prose-sm max-w-none" />
          @if (q.question_image_url) {
            <app-safe-image [src]="q.question_image_url" alt="Question figure" class="max-h-72 rounded border" />
          }
          @if (isGridIn(q)) {
            <div class="rounded-lg border border-emerald-500/40 bg-emerald-500/5 px-4 py-3 text-sm">
              <span class="font-medium">Accepted answers:</span>
              {{ q.correct_answer.join(', ') || '—' }}
            </div>
          } @else {
            <div class="space-y-2">
              @for (o of optionsOf(q); track o.id) {
                <div [class]="optionClass(q, o.id)">
                  <span [class]="answerChipClass(isCorrectOption(q, o))">{{ o.id }}</span>
                  <div class="min-w-0 flex-1 space-y-2">
                    @if (o.text) {
                      <app-rich-content [content]="o.text" class="text-sm" />
                    }
                    @if (o.image_url) {
                      <app-safe-image [src]="o.image_url" [alt]="'Option ' + o.id" class="max-h-40 rounded border" />
                    }
                    @if (!isCorrectOption(q, o) && namesFor(q, o.id)) {
                      <p class="text-[11px] text-red-700 dark:text-red-300">{{ namesFor(q, o.id) }}</p>
                    }
                  </div>
                  <span class="shrink-0 text-xs tabular-nums text-muted-foreground">{{ countFor(q, o.id) }}</span>
                </div>
              }
            </div>
          }
          @if (q.explanation) {
            <div class="rounded-lg border p-4">
              <p class="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Explanation</p>
              <app-rich-content [content]="q.explanation" class="prose prose-sm max-w-none" />
            </div>
          }
        </div>
      }
    </app-dialog>

    <app-dialog [(open)]="exportOpen" class="max-h-[85vh] max-w-2xl overflow-y-auto">
      <div appDialogHeader>
        <h2 appDialogTitle>Export questions as PDF</h2>
        <p appDialogDescription>Choose which questions go in the PDF and what each card shows.</p>
      </div>

      <div class="mt-4 space-y-5">
        <section class="space-y-2">
          <p class="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Topic</p>
          <div class="flex flex-wrap gap-1.5">
            <button type="button" [class]="chipClass(fDomains().size === 0)" [attr.aria-pressed]="fDomains().size === 0" (click)="setDomains([])">
              All topics
            </button>
            @for (d of domainOptions(); track d.key) {
              <button type="button" [class]="chipClass(fDomains().has(d.key))" [attr.aria-pressed]="fDomains().has(d.key)" (click)="toggleDomain(d.key)">
                {{ d.label }} <span class="tabular-nums opacity-60">{{ d.count }}</span>
              </button>
            }
          </div>
        </section>

        @if (skillOptions().length > 0) {
          <section class="space-y-2">
            <p class="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Skill</p>
            <div class="flex max-h-40 flex-wrap gap-1.5 overflow-y-auto">
              <button type="button" [class]="chipClass(fSkills().size === 0)" [attr.aria-pressed]="fSkills().size === 0" (click)="fSkills.set(emptySet)">
                All skills
              </button>
              @for (s of skillOptions(); track s.key) {
                <button type="button" [class]="chipClass(fSkills().has(s.key))" [attr.aria-pressed]="fSkills().has(s.key)" (click)="toggleSkill(s.key)">
                  {{ s.label }} <span class="tabular-nums opacity-60">{{ s.count }}</span>
                </button>
              }
            </div>
          </section>
        }

        <div class="grid gap-5 sm:grid-cols-2">
          @if (typeOptions().length > 1) {
            <section class="space-y-2">
              <p class="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Type</p>
              <div class="flex flex-wrap gap-1.5">
                <button type="button" [class]="chipClass(fType() === 'all')" (click)="fType.set('all')">All</button>
                @for (t of typeOptions(); track t.key) {
                  <button type="button" [class]="chipClass(fType() === t.key)" (click)="fType.set(t.key)">
                    {{ t.label }} <span class="tabular-nums opacity-60">{{ t.count }}</span>
                  </button>
                }
              </div>
            </section>
          }
          @if (difficultyOptions().length > 1) {
            <section class="space-y-2">
              <p class="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Difficulty</p>
              <div class="flex flex-wrap gap-1.5">
                <button type="button" [class]="chipClass(fDifficulty() === 'all')" (click)="fDifficulty.set('all')">All</button>
                @for (d of difficultyOptions(); track d.key) {
                  <button type="button" [class]="chipClass(fDifficulty() === d.key)" (click)="fDifficulty.set(d.key)">
                    {{ d.label }} <span class="tabular-nums opacity-60">{{ d.count }}</span>
                  </button>
                }
              </div>
            </section>
          }
        </div>

        <section class="space-y-2">
          <p class="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Order</p>
          <div class="flex flex-wrap gap-1.5">
            @for (o of sortOptions; track o.key) {
              <button type="button" [class]="chipClass(fSort() === o.key)" (click)="fSort.set(o.key)">{{ o.label }}</button>
            }
          </div>
        </section>

        <div class="grid gap-4 sm:grid-cols-2">
          <label class="block space-y-1.5">
            <span class="text-sm font-medium">At most this % correct</span>
            <input appInput type="number" min="0" max="100" inputmode="numeric" placeholder="Any" [value]="fMaxPct()" (input)="fMaxPct.set(valueOf($event))" />
            <span class="block text-xs text-muted-foreground">e.g. 50 keeps questions half the group or more got wrong</span>
          </label>
          <label class="block space-y-1.5">
            <span class="text-sm font-medium">Only the first</span>
            <input appInput type="number" min="1" inputmode="numeric" placeholder="All questions" [value]="fLimit()" (input)="fLimit.set(valueOf($event))" />
            <span class="block text-xs text-muted-foreground">after ordering — 10 with “Most missed” gives the top 10</span>
          </label>
        </div>

        <div class="flex items-center gap-2">
          <app-checkbox id="hw-export-answered" [(checked)]="fAnsweredOnly" />
          <label for="hw-export-answered" class="cursor-pointer text-sm">Leave out questions nobody has answered yet</label>
        </div>

        <section class="space-y-2 border-t pt-4">
          <p class="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Each card shows</p>
          <div class="grid gap-2 sm:grid-cols-2">
            <div class="flex items-center gap-2">
              <app-checkbox id="hw-export-answers" [(checked)]="incAnswers" />
              <label for="hw-export-answers" class="cursor-pointer text-sm">Correct answer</label>
            </div>
            <div class="flex items-center gap-2">
              <app-checkbox id="hw-export-distribution" [(checked)]="incDistribution" />
              <label for="hw-export-distribution" class="cursor-pointer text-sm">How many chose each answer</label>
            </div>
            <div class="flex items-center gap-2">
              <app-checkbox id="hw-export-passages" [(checked)]="incPassages" />
              <label for="hw-export-passages" class="cursor-pointer text-sm">Reading passage</label>
            </div>
            <div class="flex items-center gap-2">
              <app-checkbox id="hw-export-explanations" [(checked)]="incExplanations" />
              <label for="hw-export-explanations" class="cursor-pointer text-sm">Explanation</label>
            </div>
          </div>
        </section>

        <p class="rounded-lg bg-muted/50 px-3 py-2 text-sm">
          <span class="font-semibold tabular-nums">{{ matched().length }}</span>
          of {{ stats().questions.length }} questions match.
          @if (matched().length === 0) {
            <span class="text-muted-foreground">Loosen a filter to export.</span>
          }
        </p>
      </div>

      <div appDialogFooter class="mt-6 gap-2">
        <button appButton variant="ghost" type="button" (click)="resetExport()">Reset filters</button>
        <button appButton variant="outline" type="button" appDialogClose>Cancel</button>
        <button appButton type="button" [disabled]="matched().length === 0" (click)="exportPdf()">
          <svg [appIcon]="FileDown"></svg>
          Export {{ matched().length }} {{ matched().length === 1 ? 'question' : 'questions' }}
        </button>
      </div>
    </app-dialog>
  `,
})
export class HomeworkStatsTable {
  readonly stats = input.required<HomeworkStatsResponse>();

  protected readonly CheckCircle2 = CheckCircle2;
  protected readonly ChevronDown = ChevronDown;
  protected readonly ChevronRight = ChevronRight;
  protected readonly Eye = Eye;
  protected readonly FileDown = FileDown;

  private readonly expanded = signal<ReadonlySet<number>>(new Set());
  protected readonly preview = signal<HomeworkQuestionStat | null>(null);
  protected readonly previewOpen = signal(false);

  // ── PDF export ──────────────────────────────────────────────────────────────
  // The filters survive closing the dialog, so a teacher who exports "top 10 most missed
  // in Algebra" and then reopens it to add the explanations starts from where they were.
  protected readonly emptySet: ReadonlySet<string> = new Set();
  protected readonly sortOptions = SORT_OPTIONS;
  protected readonly exportOpen = signal(false);
  protected readonly fDomains = signal<ReadonlySet<string>>(this.emptySet);
  protected readonly fSkills = signal<ReadonlySet<string>>(this.emptySet);
  protected readonly fType = signal<ExportType>('all');
  protected readonly fDifficulty = signal<ExportDifficulty>('all');
  protected readonly fSort = signal<ExportSort>('most_missed');
  protected readonly fMaxPct = signal('');
  protected readonly fLimit = signal('');
  protected readonly fAnsweredOnly = signal(false);
  protected readonly incPassages = signal(true);
  protected readonly incAnswers = signal(true);
  protected readonly incDistribution = signal(true);
  protected readonly incExplanations = signal(true);

  private readonly filter = computed<HomeworkExportFilter>(() => {
    const pct = wholeNumber(this.fMaxPct());
    const limit = wholeNumber(this.fLimit());
    return {
      domains: this.fDomains(),
      skills: this.fSkills(),
      type: this.fType(),
      difficulty: this.fDifficulty(),
      maxCorrectPct: pct !== null && pct >= 0 && pct <= 100 ? pct : null,
      answeredOnly: this.fAnsweredOnly(),
      sort: this.fSort(),
      limit: limit !== null && limit >= 1 ? limit : null,
    };
  });

  protected readonly matched = computed(() => filterQuestions(this.stats().questions, this.filter()));

  protected readonly domainOptions = computed<FacetOption[]>(() => {
    const counts = new Map<string, number>();
    for (const q of this.stats().questions) counts.set(domainKey(q), (counts.get(domainKey(q)) ?? 0) + 1);
    return [...counts]
      .map(([key, count]) => ({ key, label: domainName(key), count }))
      .sort((a, b) => (a.key === '' ? 1 : b.key === '' ? -1 : a.label.localeCompare(b.label)));
  });

  /** Skills of the questions in the chosen topics — picking Algebra hides the RW skills. */
  protected readonly skillOptions = computed<FacetOption[]>(() => {
    const domains = this.fDomains();
    const counts = new Map<string, number>();
    for (const q of this.stats().questions) {
      if (domains.size > 0 && !domains.has(domainKey(q))) continue;
      for (const t of new Set(q.skill_tags)) counts.set(t, (counts.get(t) ?? 0) + 1);
    }
    return [...counts]
      .map(([key, count]) => ({ key, label: this.skillLabel(key), count }))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  });

  protected readonly typeOptions = computed<FacetOption<'mc' | 'spr'>[]>(() => {
    const qs = this.stats().questions;
    const spr = qs.filter((q) => isGridIn(q)).length;
    const out: FacetOption<'mc' | 'spr'>[] = [];
    if (qs.length - spr > 0) out.push({ key: 'mc', label: 'Multiple choice', count: qs.length - spr });
    if (spr > 0) out.push({ key: 'spr', label: 'Grid-in', count: spr });
    return out;
  });

  protected readonly difficultyOptions = computed<FacetOption<'easy' | 'medium' | 'hard'>[]>(() => {
    const qs = this.stats().questions;
    return (['easy', 'medium', 'hard'] as const)
      .map((key) => ({ key, label: DIFFICULTY_LABELS[key] ?? key, count: qs.filter((q) => q.difficulty === key).length }))
      .filter((o) => o.count > 0);
  });

  protected chipClass(on: boolean): string {
    return cn(
      'inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors',
      'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
      on ? 'border-primary bg-primary text-primary-foreground' : 'bg-background hover:bg-muted',
    );
  }

  protected valueOf(event: Event): string {
    return (event.target as HTMLInputElement).value;
  }

  protected setDomains(keys: string[]): void {
    this.fDomains.set(new Set(keys));
    this.pruneSkills();
  }

  protected toggleDomain(key: string): void {
    const next = new Set(this.fDomains());
    if (next.has(key)) next.delete(key);
    else next.add(key);
    this.setDomains([...next]);
  }

  protected toggleSkill(key: string): void {
    const next = new Set(this.fSkills());
    if (next.has(key)) next.delete(key);
    else next.add(key);
    this.fSkills.set(next);
  }

  /** A skill chip that the topic filter just hid must not keep filtering invisibly. */
  private pruneSkills(): void {
    const visible = new Set(this.skillOptions().map((s) => s.key));
    const kept = [...this.fSkills()].filter((s) => visible.has(s));
    if (kept.length !== this.fSkills().size) this.fSkills.set(new Set(kept));
  }

  protected resetExport(): void {
    this.fDomains.set(this.emptySet);
    this.fSkills.set(this.emptySet);
    this.fType.set('all');
    this.fDifficulty.set('all');
    this.fSort.set('most_missed');
    this.fMaxPct.set('');
    this.fLimit.set('');
    this.fAnsweredOnly.set(false);
    this.incPassages.set(true);
    this.incAnswers.set(true);
    this.incDistribution.set(true);
    this.incExplanations.set(true);
  }

  protected exportPdf(): void {
    const f = this.filter();
    const questions = this.matched();
    if (questions.length === 0) return;

    // What the filters were, printed under the date so a sheet on a desk says what it is.
    const notes: string[] = [];
    if (f.domains.size > 0) notes.push('Topics: ' + [...f.domains].map(domainName).join(', '));
    if (f.skills.size > 0) notes.push('Skills: ' + [...f.skills].map((s) => this.skillLabel(s)).join(', '));
    if (f.type !== 'all') notes.push(f.type === 'mc' ? 'Multiple choice only' : 'Grid-in only');
    if (f.difficulty !== 'all') notes.push('Difficulty: ' + (DIFFICULTY_LABELS[f.difficulty] ?? f.difficulty));
    if (f.maxCorrectPct !== null) notes.push('At most ' + f.maxCorrectPct + '% correct');
    else if (f.answeredOnly) notes.push('Answered questions only');
    const sort = SORT_OPTIONS.find((o) => o.key === f.sort)?.note ?? '';
    notes.push((f.limit !== null ? 'First ' + f.limit + ', ' : '') + sort);
    notes.push(questions.length + ' of ' + this.stats().questions.length + ' questions');

    const ok = exportHomeworkStatsPdf(
      this.stats(),
      questions,
      {
        passages: this.incPassages(),
        answers: this.incAnswers(),
        distribution: this.incDistribution(),
        explanations: this.incExplanations(),
      },
      notes,
    );
    if (ok) this.exportOpen.set(false);
  }

  protected skillLabel(tag: string): string {
    const words = tag.replace(/[-_]+/g, ' ').trim();
    return words ? words.charAt(0).toUpperCase() + words.slice(1) : tag;
  }

  private readonly snippets = computed(() => {
    const out = new Map<number, string>();
    for (const q of this.stats().questions) {
      const text = plainText(q.question_text);
      out.set(q.question_id, text || (q.question_image_url ? '[Image question]' : '—'));
    }
    return out;
  });

  private readonly passagesById = computed(() => new Map(this.stats().passages.map((p) => [p.id, p])));

  protected readonly tiles = computed<Tile[]>(() => {
    const s = this.stats();
    const pct = (v: number | null) => (v === null ? '—' : v + '%');
    return [
      { label: 'Students', value: String(s.students), hint: 'submitted at least once' },
      { label: 'Attempts', value: String(s.attempts), hint: 'submissions in total' },
      { label: 'Average', value: pct(s.avg_pct), hint: 'score per submission' },
      { label: 'Passed', value: pct(s.pass_rate), hint: 'of students, best ≥ 70%' },
      { label: 'Pool', value: String(s.pool_size), hint: 'questions in the pool' },
    ];
  });

  protected toggle(id: number): void {
    this.expanded.update((set) => {
      const next = new Set(set);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  protected isExpanded(id: number): boolean {
    return this.expanded().has(id);
  }

  protected openPreview(q: HomeworkQuestionStat, event: Event): void {
    event.stopPropagation();
    this.preview.set(q);
    this.previewOpen.set(true);
  }

  protected snippet(q: HomeworkQuestionStat): string {
    return this.snippets().get(q.question_id) ?? '';
  }

  protected domainLabel(q: HomeworkQuestionStat): string | null {
    return q.domain ? domainName(q.domain) : null;
  }

  protected isGridIn(q: HomeworkQuestionStat): boolean {
    return isGridIn(q);
  }

  protected typeClass(q: HomeworkQuestionStat): string {
    return cn(
      'inline-flex rounded-md px-2 py-0.5 text-[11px] font-semibold',
      this.isGridIn(q)
        ? 'bg-violet-500/10 text-violet-700 dark:text-violet-300'
        : 'bg-sky-500/10 text-sky-700 dark:text-sky-300',
    );
  }

  protected barClass(pct: number | null): string {
    const v = pct ?? 0;
    return cn('h-full rounded-full', v >= 70 ? 'bg-emerald-500' : v >= 40 ? 'bg-amber-500' : 'bg-red-500');
  }

  protected answerChipClass(correct: boolean): string {
    return cn(
      'inline-flex h-6 min-w-6 shrink-0 items-center justify-center rounded-md px-1.5 font-mono text-xs font-semibold',
      correct ? 'bg-emerald-500 text-white' : 'bg-muted text-foreground',
    );
  }

  protected share(count: number, total: number): number {
    return total > 0 ? Math.round((count / total) * 100) : 0;
  }

  protected passageFor(q: HomeworkQuestionStat) {
    return q.passage_id !== null ? (this.passagesById().get(q.passage_id) ?? null) : null;
  }

  protected optionsOf(q: HomeworkQuestionStat): StatOption[] {
    const out: StatOption[] = [];
    for (const raw of q.options ?? []) {
      if (!raw || typeof raw !== 'object') continue;
      const o = raw as Record<string, unknown>;
      if (typeof o['id'] !== 'string') continue;
      out.push({
        id: o['id'],
        text: typeof o['text'] === 'string' ? o['text'] : '',
        image_url: typeof o['image_url'] === 'string' ? o['image_url'] : null,
      });
    }
    return out;
  }

  protected isCorrectOption(q: HomeworkQuestionStat, o: StatOption): boolean {
    return q.correct_answer.includes(o.id) || (!!o.text && q.correct_answer.includes(o.text));
  }

  protected optionClass(q: HomeworkQuestionStat, id: string): string {
    const o = this.optionsOf(q).find((x) => x.id === id);
    const correct = !!o && this.isCorrectOption(q, o);
    return cn(
      'flex items-start gap-3 rounded-lg border p-3',
      correct && 'border-emerald-500/50 bg-emerald-500/5',
    );
  }

  /** "Ali, Bek ×2": who gave this wrong answer (or left it blank, for null). Group views only. */
  protected namesFor(q: HomeworkQuestionStat, answer: string | null): string {
    return (q.wrong_by ?? [])
      .filter((w) => w.answer === answer)
      .map((w) => (w.count > 1 ? `${w.name} ×${w.count}` : w.name))
      .join(', ');
  }

  /** Wrong answers too rare to have their own row in the distribution, with what each wrote. */
  protected otherNames(q: HomeworkQuestionStat): string {
    const shown = new Set(q.distribution.map((d) => d.answer));
    return (q.wrong_by ?? [])
      .filter((w) => w.answer !== null && !shown.has(w.answer))
      .map((w) => `${w.name} (${w.answer}${w.count > 1 ? ` ×${w.count}` : ''})`)
      .join(', ');
  }

  protected wrongTitle(q: HomeworkQuestionStat): string {
    const ws = q.wrong_by;
    if (!ws?.length) return '';
    const names = [...new Set(ws.map((w) => w.name))];
    return `Got it wrong: ${names.join(', ')}`;
  }

  protected countFor(q: HomeworkQuestionStat, id: string): string {
    const n = q.distribution.find((d) => d.answer === id)?.count ?? 0;
    return q.answered > 0 ? n + ' · ' + this.share(n, q.answered) + '%' : '';
  }
}

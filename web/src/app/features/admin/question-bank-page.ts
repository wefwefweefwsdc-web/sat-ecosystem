import { Component, DestroyRef, computed, inject, input, output, signal, viewChild } from '@angular/core';
import { Router } from '@angular/router';
import DOMPurify from 'dompurify';
import { AlertTriangle, BookOpen, Check, ChevronLeft, ChevronRight, ExternalLink, FileDown, Search, X } from 'lucide';
import { Badge, Button, CARD, DIALOG, Icon, Input, Label, ToastService } from '@ui';
import {
  QuestionService,
  type QuestionBankItem,
  type QuestionBankResponse,
  type QuestionExportItem,
  type QuestionStats,
} from '@core/questions';
import { cn, getFullImageUrl } from '@lib/utils';
import { optionImageWidth } from '@lib/option-image';
import { QuestionEditDialog } from './question-edit-dialog';
import { QuestionBankHeldBack } from './question-bank-held-back';

/**
 * Port of frontend/src/pages/admin/QuestionBankPage.tsx — `/admin/questions`.
 *
 * React Query re-ran the list query whenever any filter, the search box or the page changed,
 * because they were all part of the query key. Here each setter calls `load()` itself, in the
 * same way the ported users page does; a sequence counter drops a slow reply that a newer
 * keystroke has already superseded, which React Query got for free from per-key caching.
 *
 * The College-Board-style export builds its HTML in the browser and hands it to a popup, and
 * sanitises every field it interpolates with DOMPurify exactly as the React page did.
 */

const PAGE_SIZE = 20;

/** The export route caps `limit` at 500; a larger choice was a 422, not "all". */
const EXPORT_LIMITS = [100, 250, 500] as const;

/** A search fires once typing pauses, not once per keystroke. */
const SEARCH_DEBOUNCE_MS = 300;

const matchLabels: Record<string, string> = {
  option: 'Found in an option',
  explanation: 'Found in the explanation',
  passage: 'Found in the passage',
};

const domainLabels: Record<string, string> = {
  algebra: 'Algebra',
  advanced_math: 'Advanced Math',
  problem_solving_data_analysis: 'Problem Solving',
  geometry_trigonometry: 'Geometry & Trig',
  information_and_ideas: 'Info & Ideas',
  craft_and_structure: 'Craft & Structure',
  expression_of_ideas: 'Expression',
  standard_english_conventions: 'Standard English',
};

const domainColors: Record<string, string> = {
  algebra: 'bg-blue-100 text-blue-800 hover:bg-blue-200',
  advanced_math: 'bg-purple-100 text-purple-800 hover:bg-purple-200',
  problem_solving_data_analysis: 'bg-emerald-100 text-emerald-800 hover:bg-emerald-200',
  geometry_trigonometry: 'bg-orange-100 text-orange-800 hover:bg-orange-200',
  information_and_ideas: 'bg-cyan-100 text-cyan-800 hover:bg-cyan-200',
  craft_and_structure: 'bg-rose-100 text-rose-800 hover:bg-rose-200',
  expression_of_ideas: 'bg-indigo-100 text-indigo-800 hover:bg-indigo-200',
  standard_english_conventions: 'bg-amber-100 text-amber-800 hover:bg-amber-200',
};

/** `Object.entries(domainLabels)` — the chip row, in declaration order. */
const DOMAIN_ENTRIES = Object.keys(domainLabels).map((key) => ({
  key,
  label: domainLabels[key] ?? key,
}));

const MATH_DOMAINS = [
  'algebra',
  'advanced_math',
  'problem_solving_data_analysis',
  'geometry_trigonometry',
];
const RW_DOMAINS = [
  'information_and_ideas',
  'craft_and_structure',
  'expression_of_ideas',
  'standard_english_conventions',
];

function stripHtml(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  return doc.body.textContent || '';
}

interface ParsedTestTitle {
  display: string;
  isCourse: boolean;
  isOfficial: boolean;
}

function parseTestTitle(title: string): ParsedTestTitle {
  if (title === '__official_sat_questions__') {
    return { display: 'Official SAT', isCourse: false, isOfficial: true };
  }
  const m = title.match(/^__import_c(\d+)_t(\d+)_/);
  if (m) {
    return { display: `Course ${m[1]} / Topic ${m[2]}`, isCourse: true, isOfficial: false };
  }
  return { display: title, isCourse: false, isOfficial: false };
}

// ─── Filter Chip ─────────────────────────────────────────────────────────────

/**
 * An option's picture on the print sheet, at the width the editor picked (320px when unset).
 * Without it an image-only option printed as a bare "A." — the width goes through the same
 * validator the screen uses, and the URL is attribute-escaped, because this is raw HTML.
 */
function optionImageHtml(opt: { image_url?: string | null; image_width?: string | null }): string {
  if (!opt.image_url) return '';
  const src = getFullImageUrl(opt.image_url).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  const width = optionImageWidth(opt.image_width);
  const style = width ? `width:${width};max-width:100%;height:auto` : 'max-width:320px;height:auto';
  return `<div style="margin-top:6px"><img src="${src}" style="${style}" alt=""></div>`;
}

@Component({
  selector: 'app-filter-chip',
  template: `
    <button type="button" [class]="classes()" (click)="chipClick.emit()">{{ label() }}</button>
  `,
  host: { class: 'contents' },
})
export class FilterChip {
  readonly label = input.required<string>();
  readonly active = input.required<boolean>();
  readonly color = input<string | undefined>(undefined);
  readonly chipClick = output<void>();

  protected readonly classes = computed(() =>
    cn(
      'px-3 py-1.5 rounded-full text-sm font-medium transition-all border',
      this.active()
        ? (this.color() ?? 'bg-primary text-primary-foreground border-primary')
        : 'bg-background text-muted-foreground border-border hover:bg-muted',
    ),
  );
}

// ─── Page ────────────────────────────────────────────────────────────────────

@Component({
  selector: 'app-admin-question-bank-page',
  imports: [Badge, Button, FilterChip, Icon, Input, Label, QuestionBankHeldBack, QuestionEditDialog, ...CARD, ...DIALOG],
  host: { class: 'block' },
  template: `
    <div class="space-y-6">
      <!-- Header -->
      <div class="flex items-center justify-between">
        <div>
          <h1 class="text-2xl font-bold tracking-tight">Question Bank</h1>
          <p class="text-muted-foreground">Browse and manage all questions across tests</p>
        </div>
        <div class="flex gap-2">
          <button
            appButton
            variant="outline"
            class="gap-2"
            [disabled]="questionsData()?.total === 0"
            (click)="isExportOpen.set(true)"
          >
            <svg [appIcon]="FileDown" class="w-4 h-4"></svg>
            Export PDF
          </button>
        </div>
      </div>

      <!-- Stats Row -->
      <div class="grid gap-4 grid-cols-2 md:grid-cols-4">
        <div appCard class="card-premium">
          <div appCardContent class="pt-4 pb-4">
            <p class="text-sm text-muted-foreground">Total Questions</p>
            <p class="text-2xl font-bold">{{ stats()?.total || 0 }}</p>
          </div>
        </div>
        <div appCard class="card-premium">
          <div appCardContent class="pt-4 pb-4">
            <p class="text-sm text-muted-foreground">Math</p>
            <p class="text-2xl font-bold text-blue-600">{{ mathCount() }}</p>
          </div>
        </div>
        <div appCard class="card-premium">
          <div appCardContent class="pt-4 pb-4">
            <p class="text-sm text-muted-foreground">Reading/Writing</p>
            <p class="text-2xl font-bold text-purple-600">{{ rwCount() }}</p>
          </div>
        </div>
        <div
          appCard
          class="card-premium cursor-pointer hover:ring-2 hover:ring-amber-300 transition-all"
          [attr.title]="hardestTitle()"
          (click)="filterByHardestDomain()"
        >
          <div appCardContent class="pt-4 pb-4 flex items-center gap-3">
            <svg [appIcon]="AlertTriangle" class="w-5 h-5 text-amber-500"></svg>
            <div>
              <p class="text-sm text-muted-foreground">Hardest Question</p>
              <p class="text-xl font-bold text-amber-600">{{ hardestAccuracy() }}</p>
              @if (hardestDomainLabel()) {
                <p class="text-xs text-muted-foreground">{{ hardestDomainLabel() }}</p>
              }
            </div>
          </div>
        </div>
      </div>

      <!-- What the pupils' Question Bank leaves out, and why -->
      <app-question-bank-held-back (edit)="openEditorById($event)" />

      <!-- Search + Filters -->
      <div appCard>
        <div appCardContent class="pt-6 space-y-4">
          <!-- Search -->
          <div class="relative">
            <svg
              [appIcon]="Search"
              class="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground"
            ></svg>
            <input
              appInput
              class="pl-10"
              placeholder="Search text, options, explanations, passages or #ID..."
              [value]="search()"
              (input)="setSearch($any($event.target).value)"
            />
          </div>

          <!-- Section Filters -->
          <div class="space-y-2">
            <label appLabel class="text-xs text-muted-foreground uppercase">Section</label>
            <div class="flex flex-wrap gap-2">
              <app-filter-chip
                label="Reading & Writing"
                [active]="sectionFilter() === 'reading_writing'"
                [color]="
                  sectionFilter() === 'reading_writing'
                    ? 'bg-purple-500 text-white border-purple-500'
                    : undefined
                "
                (chipClick)="toggleSection('reading_writing')"
              />
              <app-filter-chip
                label="Math"
                [active]="sectionFilter() === 'math'"
                [color]="
                  sectionFilter() === 'math' ? 'bg-blue-500 text-white border-blue-500' : undefined
                "
                (chipClick)="toggleSection('math')"
              />
            </div>
          </div>

          <!-- Domain Filters -->
          <div class="space-y-2">
            <label appLabel class="text-xs text-muted-foreground uppercase">Domain</label>
            <div class="flex flex-wrap gap-2">
              @for (d of domainEntries; track d.key) {
                <app-filter-chip
                  [label]="d.label"
                  [active]="domainFilter() === d.key"
                  [color]="domainChipColor(d.key)"
                  (chipClick)="toggleDomain(d.key)"
                />
              }
            </div>
          </div>

          <!-- Difficulty Filters -->
          <div class="space-y-2">
            <label appLabel class="text-xs text-muted-foreground uppercase">Difficulty</label>
            <div class="flex flex-wrap gap-2">
              <app-filter-chip
                label="Easy"
                [active]="difficultyFilter() === 'easy'"
                [color]="
                  difficultyFilter() === 'easy'
                    ? 'bg-green-500 text-white border-green-500'
                    : undefined
                "
                (chipClick)="toggleDifficulty('easy')"
              />
              <app-filter-chip
                label="Medium"
                [active]="difficultyFilter() === 'medium'"
                [color]="
                  difficultyFilter() === 'medium'
                    ? 'bg-yellow-500 text-white border-yellow-500'
                    : undefined
                "
                (chipClick)="toggleDifficulty('medium')"
              />
              <app-filter-chip
                label="Hard"
                [active]="difficultyFilter() === 'hard'"
                [color]="
                  difficultyFilter() === 'hard' ? 'bg-red-500 text-white border-red-500' : undefined
                "
                (chipClick)="toggleDifficulty('hard')"
              />
            </div>
          </div>

          <!-- Source Filter -->
          <div class="space-y-2">
            <label appLabel class="text-xs text-muted-foreground uppercase">Source</label>
            <div class="flex flex-wrap gap-2">
              <app-filter-chip
                label="Platform Questions"
                [active]="sourceFilter() === 'platform'"
                [color]="
                  sourceFilter() === 'platform'
                    ? 'bg-slate-600 text-white border-slate-600'
                    : undefined
                "
                (chipClick)="toggleSource('platform')"
              />
              <app-filter-chip
                label="Official SAT"
                [active]="sourceFilter() === 'official'"
                [color]="
                  sourceFilter() === 'official'
                    ? 'bg-emerald-600 text-white border-emerald-600'
                    : undefined
                "
                (chipClick)="toggleSource('official')"
              />
              <app-filter-chip
                label="Course Questions"
                [active]="courseImportOnly()"
                [color]="
                  courseImportOnly() ? 'bg-violet-500 text-white border-violet-500' : undefined
                "
                (chipClick)="toggleCourseImportOnly()"
              />
            </div>
          </div>

          <!-- Clear Filters -->
          @if (hasActiveFilters()) {
            <button appButton variant="ghost" size="sm" class="gap-1" (click)="clearFilters()">
              <svg [appIcon]="X" class="w-3 h-3"></svg>
              Clear all filters
            </button>
          }
        </div>
      </div>

      <!-- Questions Table -->
      <div appCard>
        <div appCardHeader>
          <h3 appCardTitle class="flex items-center gap-2">
            <svg [appIcon]="BookOpen" class="w-5 h-5"></svg>
            Questions
            @if (questionsData(); as data) {
              <span appBadge variant="secondary">{{ data.total }}</span>
            }
          </h3>
          <p appCardDescription>
            {{ isLoading() ? 'Loading...' : 'Page ' + page() + ' of ' + totalPages() }}
          </p>
        </div>
        <div appCardContent class="p-0">
          <div class="overflow-x-auto">
            <table class="w-full">
              <thead class="bg-muted/50 border-y">
                <tr>
                  <th
                    class="px-3 py-3 text-left text-xs font-medium text-muted-foreground uppercase w-16"
                  >
                    ID
                  </th>
                  <th class="px-6 py-3 text-left text-xs font-medium text-muted-foreground uppercase">
                    Question
                  </th>
                  <th class="px-6 py-3 text-left text-xs font-medium text-muted-foreground uppercase">
                    Domain
                  </th>
                  <th class="px-6 py-3 text-left text-xs font-medium text-muted-foreground uppercase">
                    Difficulty
                  </th>
                  <th class="px-6 py-3 text-left text-xs font-medium text-muted-foreground uppercase">
                    Accuracy
                  </th>
                  <th class="px-6 py-3 text-left text-xs font-medium text-muted-foreground uppercase">
                    Source
                  </th>
                </tr>
              </thead>
              <tbody class="divide-y">
                @for (q of questions(); track q.id) {
                  <tr
                    class="hover:bg-muted/30 transition-colors cursor-pointer"
                    [attr.title]="rowTitle(q)"
                    (click)="openEditor(q)"
                  >
                    <td class="px-3 py-4">
                      <div class="flex items-center gap-1">
                        <span
                          class="text-xs font-mono font-bold text-muted-foreground bg-muted px-2 py-1 rounded select-all"
                        >
                          #{{ q.id }}
                        </span>
                        <button
                          appButton
                          variant="ghost"
                          size="icon"
                          class="h-6 w-6"
                          title="Open in the test builder"
                          aria-label="Open in the test builder"
                          (click)="$event.stopPropagation(); openTest(q)"
                        >
                          <svg [appIcon]="ExternalLink" class="h-3.5 w-3.5"></svg>
                        </button>
                      </div>
                    </td>
                    <td class="px-6 py-4 max-w-md">
                      <div class="flex items-start gap-3">
                        <div
                          class="w-8 h-8 rounded-full bg-primary/10 flex items-center justify-center text-primary font-medium text-sm shrink-0"
                        >
                          {{ q.question_number }}
                        </div>
                        <div>
                          <p class="text-sm line-clamp-2">{{ plainText(q.question_text) }}</p>
                          @if (q.options?.length) {
                            <ul class="mt-2 grid gap-0.5 text-xs text-muted-foreground">
                              @for (o of q.options; track $index) {
                                <li [class]="optionClass(q, o.id)">
                                  <span class="font-mono font-semibold shrink-0">{{ o.id }}</span>
                                  <span class="truncate">{{ o.text || '(image)' }}</span>
                                  @if (isCorrect(q, o.id)) {
                                    <svg [appIcon]="Check" class="w-3 h-3 shrink-0"></svg>
                                  }
                                </li>
                              }
                            </ul>
                          } @else if (q.correct_answer?.length) {
                            <p class="mt-2 text-xs text-emerald-700 dark:text-emerald-400">
                              Answer: {{ q.correct_answer.join(', ') }}
                            </p>
                          }
                          <div class="mt-1 flex flex-wrap items-center gap-1.5">
                            <span appBadge variant="outline" class="text-xs capitalize">
                              {{ typeLabel(q.question_type) }}
                            </span>
                            @if (matchLabel(q); as label) {
                              <span
                                appBadge
                                class="bg-amber-100 text-amber-900 hover:bg-amber-100 border-0 text-xs dark:bg-amber-500/15 dark:text-amber-300"
                              >
                                {{ label }}
                              </span>
                            }
                          </div>
                        </div>
                      </div>
                    </td>
                    <td class="px-6 py-4">
                      @if (q.domain) {
                        <span appBadge [class]="domainBadgeClass(q.domain)">
                          {{ domainLabel(q.domain) }}
                        </span>
                      }
                    </td>
                    <td class="px-6 py-4">
                      @if (q.difficulty) {
                        <span appBadge variant="outline" [class]="difficultyClass(q.difficulty)">
                          {{ q.difficulty }}
                        </span>
                      }
                    </td>
                    <td class="px-6 py-4">
                      @if (q.accuracy !== null) {
                        <div class="flex items-center gap-2">
                          <div [class]="accuracyDotClass(q.accuracy)"></div>
                          <span class="text-sm">{{ q.accuracy }}%</span>
                          <span class="text-xs text-muted-foreground">({{ q.times_answered }})</span>
                        </div>
                      } @else {
                        <span class="text-muted-foreground text-sm">No data</span>
                      }
                    </td>
                    <td class="px-6 py-4">
                      @if (source(q.test_title); as parsed) {
                        <div class="text-sm">
                          @if (parsed.isOfficial) {
                            <span
                              appBadge
                              class="bg-emerald-100 text-emerald-800 hover:bg-emerald-200 border-0 text-xs"
                            >
                              Official SAT
                            </span>
                          } @else if (parsed.isCourse) {
                            <span
                              appBadge
                              class="bg-violet-100 text-violet-800 hover:bg-violet-200 border-0 text-xs"
                            >
                              {{ parsed.display }}
                            </span>
                          } @else {
                            <p class="font-medium truncate max-w-[180px]">{{ parsed.display }}</p>
                          }
                          <p class="text-muted-foreground text-xs capitalize mt-0.5">
                            {{ sectionLabel(q.module_section) }}
                          </p>
                        </div>
                      }
                    </td>
                  </tr>
                }
                @if (questions().length === 0 && !isLoading()) {
                  <tr>
                    <td colspan="6" class="px-6 py-12 text-center text-muted-foreground">
                      No questions found
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </div>

          <!-- Pagination -->
          @if (totalPages() > 1) {
            <div class="flex items-center justify-between px-6 py-4 border-t">
              <p class="text-sm text-muted-foreground">
                Page {{ page() }} of {{ totalPages() }} ({{ questionsData()?.total || 0 }} questions)
              </p>
              <div class="flex gap-2">
                <button
                  appButton
                  variant="outline"
                  size="sm"
                  [disabled]="page() === 1"
                  (click)="goToPage(page() - 1)"
                >
                  <svg [appIcon]="ChevronLeft" class="w-4 h-4 mr-1"></svg>
                  Previous
                </button>
                <button
                  appButton
                  variant="outline"
                  size="sm"
                  [disabled]="page() === totalPages()"
                  (click)="goToPage(page() + 1)"
                >
                  Next
                  <svg [appIcon]="ChevronRight" class="w-4 h-4 ml-1"></svg>
                </button>
              </div>
            </div>
          }
        </div>
      </div>
    </div>

    <app-dialog [(open)]="isExportOpen">
      <div appDialogHeader>
        <h2 appDialogTitle>Export Questions as PDF</h2>
        <p appDialogDescription>College Board style PDF with current filters applied</p>
      </div>
      <div class="py-4 space-y-5">
        <!-- Limit picker -->
        <div>
          <p class="text-sm font-medium mb-2">How many questions?</p>
          <div class="flex gap-1">
            @for (n of exportLimits; track n) {
              <button type="button" [class]="limitClass(n)" (click)="exportLimit.set(n)">
                {{ n }}
              </button>
            }
          </div>
          <p class="text-xs text-muted-foreground mt-1.5">
            Exporting up to
            <strong>{{ exportLimit() }}</strong>
            questions matching current filters
          </p>
        </div>

        <!-- Answer keys toggle -->
        <div class="flex items-center gap-3 p-4 border rounded-lg bg-muted/30">
          <input
            type="checkbox"
            id="includeAnswers"
            class="w-5 h-5 rounded border-gray-300"
            [checked]="includeAnswers()"
            (change)="includeAnswers.set($any($event.target).checked)"
          />
          <label for="includeAnswers" class="flex-1 cursor-pointer">
            <p class="font-medium">Include Answer Keys</p>
            <p class="text-sm text-muted-foreground">
              Show correct answers, rationale, and difficulty for each question
            </p>
          </label>
        </div>

        <!-- Active filters summary -->
        <div class="text-sm text-muted-foreground">
          <p><strong>Active filters:</strong></p>
          <ul class="list-disc list-inside mt-1">
            @if (sectionFilter()) {
              <li>
                Section: {{ sectionFilter() === 'reading_writing' ? 'Reading & Writing' : 'Math' }}
              </li>
            }
            @if (domainFilter()) {
              <li>Domain: {{ domainLabel(domainFilter()) }}</li>
            }
            @if (difficultyFilter()) {
              <li>Difficulty: {{ difficultyFilter() }}</li>
            }
            @if (search()) {
              <li>Search: "{{ search() }}"</li>
            }
            @if (courseImportOnly()) {
              <li>Source: Course Questions only</li>
            }
            @if (!hasActiveFilters() && !search()) {
              <li>None — all questions eligible</li>
            }
          </ul>
        </div>
      </div>
      <div appDialogFooter>
        <button appButton variant="outline" (click)="isExportOpen.set(false)">Cancel</button>
        <button appButton class="gap-2" [disabled]="isExporting()" (click)="exportToPdf()">
          {{ isExporting() ? 'Generating…' : 'Generate PDF' }}
        </button>
      </div>
    </app-dialog>

    <app-question-edit-dialog [(open)]="isEditOpen" [questionId]="editingId()" (saved)="onSaved()" />
  `,
})
export class AdminQuestionBankPage {
  private readonly questions$ = inject(QuestionService);
  private readonly router = inject(Router);
  private readonly toast = inject(ToastService);

  protected readonly AlertTriangle = AlertTriangle;
  protected readonly BookOpen = BookOpen;
  protected readonly Check = Check;
  protected readonly ChevronLeft = ChevronLeft;
  protected readonly ChevronRight = ChevronRight;
  protected readonly ExternalLink = ExternalLink;
  protected readonly FileDown = FileDown;
  protected readonly Search = Search;
  protected readonly X = X;

  protected readonly domainEntries = DOMAIN_ENTRIES;
  protected readonly exportLimits = EXPORT_LIMITS;

  protected readonly search = signal('');
  protected readonly sectionFilter = signal<string | null>(null);
  protected readonly domainFilter = signal<string | null>(null);
  protected readonly difficultyFilter = signal<string | null>(null);
  protected readonly sourceFilter = signal<'official' | 'platform' | null>(null);
  protected readonly courseImportOnly = signal(false);
  protected readonly page = signal(1);

  // Export state
  protected readonly isExportOpen = signal(false);
  protected readonly includeAnswers = signal(false);
  protected readonly isExporting = signal(false);
  protected readonly exportLimit = signal<number>(250);

  // Edit dialog state
  protected readonly isEditOpen = signal(false);
  protected readonly editingId = signal<number | null>(null);
  private readonly heldBack = viewChild(QuestionBankHeldBack);

  protected readonly questionsData = signal<QuestionBankResponse | null>(null);
  protected readonly stats = signal<QuestionStats | null>(null);
  protected readonly isLoading = signal(true);

  /** Only the newest request may write into the page; a stale reply is dropped. */
  private requestSeq = 0;

  private searchTimer: ReturnType<typeof setTimeout> | undefined;

  protected readonly questions = computed(() => this.questionsData()?.items ?? []);
  protected readonly totalPages = computed(() => this.questionsData()?.total_pages ?? 1);

  protected readonly hasActiveFilters = computed(
    () =>
      !!this.sectionFilter() ||
      !!this.domainFilter() ||
      !!this.difficultyFilter() ||
      !!this.sourceFilter() ||
      this.courseImportOnly(),
  );

  private readonly byDomain = computed(() => this.stats()?.by_domain ?? {});
  private countDomains(keys: string[]): number {
    const by = this.byDomain();
    return keys.reduce((sum, key) => sum + (by[key] || 0), 0);
  }
  protected readonly mathCount = computed(() => this.countDomains(MATH_DOMAINS));
  protected readonly rwCount = computed(() => this.countDomains(RW_DOMAINS));

  private readonly hardest = computed(() => this.stats()?.hardest_questions?.[0]);
  protected readonly hardestAccuracy = computed(() => {
    const first = this.hardest();
    return first?.accuracy !== undefined ? `${first?.accuracy}%` : '-';
  });
  protected readonly hardestDomainLabel = computed(() => {
    const domain = this.hardest()?.domain;
    return domain ? (domainLabels[domain] ?? domain) : '';
  });
  protected readonly hardestTitle = computed(() => {
    const first = this.hardest();
    if (!first) return null;
    return `Click to filter by ${domainLabels[first.domain || ''] || 'domain'}`;
  });

  constructor() {
    this.load();
    this.questions$.getStats().subscribe({ next: (data) => this.stats.set(data) });
    inject(DestroyRef).onDestroy(() => clearTimeout(this.searchTimer));
  }

  // ----- template helpers -----

  protected plainText(html: string): string {
    return stripHtml(html);
  }

  protected typeLabel(type: string): string {
    return type.replace('_', ' ');
  }

  protected sectionLabel(section: string): string {
    return section.replace('_', ' ');
  }

  protected domainLabel(domain: string | null): string {
    if (!domain) return '';
    return domainLabels[domain] ?? domain;
  }

  protected domainBadgeClass(domain: string): string {
    return cn('capitalize', domainColors[domain] || 'bg-gray-100');
  }

  /**
   * React stripped the `hover:bg-` prefix off the chip colour, which leaves the trailing
   * shade as a class of its own (`bg-blue-100 text-blue-800 blue-200`). Tailwind ignores it,
   * so the chip looks the same — and this keeps the string identical to the old page.
   */
  protected domainChipColor(key: string): string | undefined {
    if (this.domainFilter() !== key) return undefined;
    return domainColors[key]?.replace('hover:bg-', '');
  }

  protected difficultyClass(difficulty: string): string {
    return cn(
      'capitalize',
      difficulty === 'easy' && 'border-green-300 text-green-700',
      difficulty === 'medium' && 'border-yellow-300 text-yellow-700',
      difficulty === 'hard' && 'border-red-300 text-red-700',
    );
  }

  protected accuracyDotClass(accuracy: number): string {
    return cn(
      'w-2 h-2 rounded-full',
      accuracy >= 70 && 'bg-green-500',
      accuracy >= 40 && accuracy < 70 && 'bg-yellow-500',
      accuracy < 40 && 'bg-red-500',
    );
  }

  protected source(title: string): ParsedTestTitle {
    return parseTestTitle(title);
  }

  protected isCorrect(q: QuestionBankItem, optionId: string): boolean {
    return !!q.correct_answer?.includes(optionId);
  }

  protected optionClass(q: QuestionBankItem, optionId: string): string {
    return cn(
      'flex items-center gap-1.5 min-w-0',
      this.isCorrect(q, optionId) && 'text-emerald-700 dark:text-emerald-400 font-medium',
    );
  }

  /** The stem is what the row already shows, so only a hit somewhere else earns a chip. */
  protected matchLabel(q: QuestionBankItem): string | null {
    return q.matched_in ? (matchLabels[q.matched_in] ?? null) : null;
  }

  protected rowTitle(q: QuestionBankItem): string {
    return `Edit question #${q.id} everywhere it appears`;
  }

  protected limitClass(n: number): string {
    return cn(
      'px-3 py-1.5 text-sm font-medium border rounded transition-colors',
      this.exportLimit() === n
        ? 'bg-primary text-primary-foreground border-primary'
        : 'bg-background text-muted-foreground border-border hover:bg-muted',
    );
  }

  // ----- filters -----

  /**
   * The box updates at once; the request waits for a pause in typing. The search now reaches
   * options, explanations and passages, which is a heavier query than the stem alone, so one
   * request per keystroke is no longer free. `requestSeq` still drops any reply a later
   * search has overtaken.
   */
  protected setSearch(value: string): void {
    this.search.set(value);
    clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => {
      this.page.set(1);
      this.load();
    }, SEARCH_DEBOUNCE_MS);
  }

  protected toggleSection(value: string): void {
    this.sectionFilter.set(this.sectionFilter() === value ? null : value);
    this.page.set(1);
    this.load();
  }

  protected toggleDomain(value: string): void {
    this.domainFilter.set(this.domainFilter() === value ? null : value);
    this.page.set(1);
    this.load();
  }

  protected toggleDifficulty(value: string): void {
    this.difficultyFilter.set(this.difficultyFilter() === value ? null : value);
    this.page.set(1);
    this.load();
  }

  protected toggleSource(value: 'official' | 'platform'): void {
    this.sourceFilter.set(this.sourceFilter() === value ? null : value);
    this.page.set(1);
    this.load();
  }

  protected toggleCourseImportOnly(): void {
    this.courseImportOnly.set(!this.courseImportOnly());
    this.page.set(1);
    this.load();
  }

  protected clearFilters(): void {
    this.sectionFilter.set(null);
    this.domainFilter.set(null);
    this.difficultyFilter.set(null);
    this.sourceFilter.set(null);
    this.courseImportOnly.set(false);
    this.page.set(1);
    this.load();
  }

  protected filterByHardestDomain(): void {
    const domain = this.hardest()?.domain;
    if (domain) {
      this.domainFilter.set(domain);
      this.page.set(1);
      this.load();
    }
  }

  protected goToPage(next: number): void {
    this.page.set(next);
    this.load();
  }

  protected openTest(q: QuestionBankItem): void {
    void this.router.navigate(['/admin/tests', q.test_id]);
  }

  protected openEditor(q: QuestionBankItem): void {
    this.openEditorById(q.id);
  }

  protected openEditorById(id: number): void {
    this.editingId.set(id);
    this.isEditOpen.set(true);
  }

  /** A saved edit may have fixed a held-back question, so the check runs again with the list. */
  protected onSaved(): void {
    this.load();
    this.heldBack()?.load();
  }

  protected load(): void {
    const seq = ++this.requestSeq;
    if (this.questionsData() === null) this.isLoading.set(true);
    this.questions$
      .list({
        page: this.page(),
        page_size: PAGE_SIZE,
        search: this.search() || undefined,
        section: this.sectionFilter() || undefined,
        domain: this.domainFilter() || undefined,
        difficulty: this.difficultyFilter() || undefined,
        source: this.sourceFilter() || undefined,
        course_import_only: this.courseImportOnly() || undefined,
      })
      .subscribe({
        next: (data) => {
          if (seq !== this.requestSeq) return;
          this.questionsData.set(data);
          this.isLoading.set(false);
        },
        error: () => {
          if (seq !== this.requestSeq) return;
          this.isLoading.set(false);
        },
      });
  }

  // ----- College Board style PDF export -----

  protected exportToPdf(): void {
    this.isExporting.set(true);
    this.questions$
      .exportQuestions({
        section: this.sectionFilter() || undefined,
        domain: this.domainFilter() || undefined,
        difficulty: this.difficultyFilter() || undefined,
        search: this.search() || undefined,
        limit: this.exportLimit(),
      })
      .subscribe({
        next: (exportData) => {
          this.isExporting.set(false);
          if (exportData.length === 0) {
            this.toast.toast({ variant: 'destructive', title: 'No questions to export' });
            return;
          }

          const printWindow = window.open('', '_blank');
          if (!printWindow) {
            this.toast.toast({
              variant: 'destructive',
              title: 'Popup blocked',
              description: 'Please allow popups to export PDF',
            });
            return;
          }

          printWindow.document.write(this.buildExportHtml(exportData));
          printWindow.document.close();
          printWindow.onload = () => {
            printWindow.print();
          };

          this.isExportOpen.set(false);
        },
        error: () => {
          this.isExporting.set(false);
          this.toast.toast({
            variant: 'destructive',
            title: 'Export failed',
            description: 'Could not fetch questions for export',
          });
        },
      });
  }

  private buildExportHtml(exportData: QuestionExportItem[]): string {
    const includeAnswers = this.includeAnswers();

    const difficultyBars = (level: string | null): string => {
      const filled = level === 'easy' ? 1 : level === 'medium' ? 2 : level === 'hard' ? 3 : 0;
      return `<span style="display:inline-flex;gap:2px;">${[1, 2, 3]
        .map(
          (i) =>
            `<span style="display:inline-block;width:12px;height:12px;background:${i <= filled ? '#1e3a5f' : '#d1d5db'};"></span>`,
        )
        .join('')}</span>`;
    };

    return `
<!DOCTYPE html>
<html>
<head>
    <title>SAT Question Export</title>
    <style>
        * { box-sizing: border-box; }
        body { font-family: 'Segoe UI', Arial, sans-serif; margin: 0; padding: 20px; background: #fff; color: #1a1a1a; }
        .question-card { margin-bottom: 40px; page-break-after: always; border: 1px solid #ddd; }
        .header-bar { background: #1e3a5f; color: white; padding: 12px 20px; font-size: 18px; font-weight: bold; }
        .meta-table { width: 100%; border-collapse: collapse; font-size: 13px; }
        .meta-table td { padding: 8px 12px; border: 1px solid #ddd; }
        .meta-table .label { background: #f5f5f5; font-weight: 600; width: 120px; }
        .content { padding: 20px; }
        .passage { background: #f8fafc; border-left: 4px solid #1e3a5f; padding: 15px 20px; margin-bottom: 20px; font-size: 14px; line-height: 1.8; }
        .id-badge { background: #1e3a5f; color: white; padding: 6px 16px; font-size: 13px; display: inline-block; margin-bottom: 15px; }
        .question-text { font-size: 15px; line-height: 1.7; margin-bottom: 20px; }
        .options { margin-left: 10px; }
        .option { margin-bottom: 10px; font-size: 14px; }
        .option-letter { font-weight: bold; margin-right: 8px; }
        .answer-section { background: #f9fafb; border-top: 1px solid #ddd; }
        .answer-header { background: #1e3a5f; color: white; padding: 8px 16px; font-size: 14px; font-weight: bold; }
        .answer-content { padding: 20px; }
        .correct-answer { font-weight: bold; margin-bottom: 15px; font-size: 14px; }
        .rationale-title { font-weight: bold; margin-bottom: 8px; font-size: 14px; }
        .rationale { font-size: 13px; line-height: 1.6; color: #444; }
        .difficulty-row { margin-top: 15px; font-size: 13px; font-weight: 600; }
        @media print {
            body { padding: 10px; }
            .question-card { border: 1px solid #999; }
        }
    </style>
</head>
<body>
    ${exportData
      .map(
        (q) => `
        <div class="question-card">
            <div class="header-bar">Question ID ${q.id}</div>
            <table class="meta-table">
                <tr>
                    <td class="label">Assessment</td>
                    <td class="label">Test</td>
                    <td class="label">Domain</td>
                    <td class="label">Skill</td>
                    <td class="label">Difficulty</td>
                </tr>
                <tr>
                    <td>SAT</td>
                    <td>${q.module_section === 'reading_writing' ? 'Reading and Writing' : 'Math'}</td>
                    <td>${q.domain ? (domainLabels[q.domain] || q.domain) : '-'}</td>
                    <td>${q.question_type === 'multiple_choice' ? 'Multiple Choice' : 'Student Response'}</td>
                    <td>${difficultyBars(q.difficulty)}</td>
                </tr>
            </table>
            <div class="content">
                ${q.passage_text ? `<div class="passage">${DOMPurify.sanitize(q.passage_text)}</div>` : ''}
                <div class="id-badge">ID: ${q.id}</div>
                <div class="question-text">${DOMPurify.sanitize(q.question_text)}</div>
                ${
                  q.options && q.question_type === 'multiple_choice'
                    ? `
                    <div class="options">
                        ${q.options
                          .map(
                            (opt) => `
                            <div class="option"><span class="option-letter">${String(opt.id).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}.</span> ${DOMPurify.sanitize(opt.text)}${optionImageHtml(opt)}</div>
                        `,
                          )
                          .join('')}
                    </div>
                `
                    : ''
                }
            </div>
            ${
              includeAnswers
                ? `
                <div class="answer-section">
                    <div class="answer-header">ID: ${q.id} Answer</div>
                    <div class="answer-content">
                        <div class="correct-answer">Correct Answer: ${(q.correct_answer ?? []).map((a: string) => a.replace(/&/g, '&amp;').replace(/</g, '&lt;')).join(', ') || '-'}</div>
                        ${
                          q.explanation
                            ? `
                            <div class="rationale-title">Rationale</div>
                            <div class="rationale">${DOMPurify.sanitize(q.explanation)}</div>
                        `
                            : ''
                        }
                        <div class="difficulty-row">Question Difficulty: ${q.difficulty ? q.difficulty.charAt(0).toUpperCase() + q.difficulty.slice(1) : '-'}</div>
                    </div>
                </div>
            `
                : ''
            }
        </div>
    `,
      )
      .join('')}
</body>
</html>`;
  }
}

import { DOCUMENT } from '@angular/common';
import { Component, DestroyRef, computed, effect, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  BookOpen,
  Calculator,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Play,
  Shuffle,
  X,
  type IconNode,
} from 'lucide';
import { Icon, ToastService } from '@ui';
import { DrillService, type Difficulty, type SkillTree } from '@core/drills';
import {
  DIFFICULTIES,
  OTHER_KEY,
  bankTotal,
  buildBank,
  type Bucket,
} from './question-bank-model';
import { apiErrorMessage } from '@core/api/api-error';
import { SAT_MATH_GROUPS, SAT_RW_GROUPS, type SATDomainGroup } from '@lib/sat-topics';
import { cn } from '@lib/utils';

/**
 * Port of frontend/src/pages/student/QuestionBankPage.tsx.
 *
 * React's PlayBtn and CheckBox helpers were two-line buttons with fixed class strings, so they
 * are inlined here; everything that varies per row is precomputed into the view model below.
 */

interface SectionConfig {
  key: string;
  label: string;
  icon: IconNode;
  groups: SATDomainGroup[];
  color: string;
  bg: string;
  iconBg: string;
  domainColor: string;
  dividerColor: string;
}

const SECTIONS: SectionConfig[] = [
  {
    key: 'reading_writing',
    label: 'Reading & Writing',
    icon: BookOpen,
    groups: SAT_RW_GROUPS,
    color: 'text-blue-600',
    bg: 'bg-blue-50 dark:bg-blue-950/30',
    iconBg: 'bg-blue-100 dark:bg-blue-900/40',
    domainColor: 'text-blue-700 dark:text-blue-400',
    dividerColor: 'bg-blue-200 dark:bg-blue-800',
  },
  {
    key: 'math',
    label: 'Math',
    icon: Calculator,
    groups: SAT_MATH_GROUPS,
    color: 'text-amber-600',
    bg: 'bg-amber-50 dark:bg-amber-950/30',
    iconBg: 'bg-amber-100 dark:bg-amber-900/40',
    domainColor: 'text-amber-700 dark:text-amber-400',
    dividerColor: 'bg-amber-200 dark:bg-amber-800',
  },
];

const CHECKED_BOX =
  'bg-gray-900 border-gray-900 text-white dark:bg-white dark:border-white dark:text-gray-900';
const INDETERMINATE_BOX = 'bg-gray-400 border-gray-400 text-white';
const EMPTY_BOX = 'border-gray-300 dark:border-[hsl(var(--border-strong))] text-transparent hover:border-gray-500';
const DISABLED_BOX = 'border-gray-200 dark:border-border text-transparent opacity-50 cursor-not-allowed';
const BOX_BASE =
  'w-5 h-5 rounded border-2 flex items-center justify-center transition-colors shrink-0';

type SourceFilter = 'all' | 'official' | 'platform';
const SOURCES: SourceFilter[] = ['all', 'platform', 'official'];
const COUNTS = [5, 10, 15, 20, 25, 30];

/** Each level's name, how many of its three bars are lit, and its colours (the drill page's). */
const LEVELS: Record<Difficulty, { label: string; bars: number; on: string; bar: string }> = {
  easy: {
    label: 'Easy',
    bars: 1,
    on: 'border-green-500 bg-green-50 text-green-700 dark:border-green-500/60 dark:bg-green-950/40 dark:text-green-300',
    bar: 'bg-green-500',
  },
  medium: {
    label: 'Medium',
    bars: 2,
    on: 'border-amber-500 bg-amber-50 text-amber-700 dark:border-amber-500/60 dark:bg-amber-950/40 dark:text-amber-300',
    bar: 'bg-amber-500',
  },
  hard: {
    label: 'Hard',
    bars: 3,
    on: 'border-red-500 bg-red-50 text-red-700 dark:border-red-500/60 dark:bg-red-950/40 dark:text-red-300',
    bar: 'bg-red-500',
  },
};
const BAR_HEIGHTS = ['h-1.5', 'h-2.5', 'h-3.5'];

interface LevelChip {
  level: Difficulty;
  label: string;
  count: number;
  selected: boolean;
  chipClass: string;
  bars: string[];
}

interface TopicRow {
  key: string;
  label: string;
  num: string;
  count: number;
  tags: string[];
  countLabel: string;
  checked: boolean;
  rowClass: string;
  labelClass: string;
  boxClass: string;
}

interface GroupRow {
  domain: string;
  label: string;
  /** the rows that have questions, which is what "select all" selects */
  keys: string[];
  tags: string[];
  empty: boolean;
  rows: TopicRow[];
  domainLabel: string;
  headerClass: string;
  boxClass: string;
}

interface SectionRow {
  config: SectionConfig;
  open: boolean;
  totalLabel: string;
  allTags: string[];
  empty: boolean;
  groups: GroupRow[];
}

@Component({
  selector: 'app-question-bank-page',
  imports: [Icon],
  template: `
    <div class="mx-auto max-w-3xl space-y-4 pb-24">
      <div class="flex items-center justify-between px-1">
        <h1 class="text-2xl font-bold">Question Bank</h1>
        <div class="flex items-center gap-1.5 rounded-full bg-muted/60 p-1">
          @for (s of sources; track s) {
            <button (click)="setSource(s)" [class]="sourceClass(s)">
              {{ s === 'all' ? 'All' : s === 'official' ? 'Official SAT' : 'Platform' }}
            </button>
          }
        </div>
      </div>

      <!-- Difficulty: none chosen is every level -->
      <div class="flex flex-wrap items-center gap-2 px-1" role="group" aria-label="Difficulty">
        <span class="mr-1 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Difficulty
        </span>
        @for (chip of levelChips(); track chip.level) {
          <button
            (click)="toggleLevel(chip.level)"
            [disabled]="isLoading() || (chip.count === 0 && !chip.selected)"
            [attr.aria-pressed]="chip.selected"
            [title]="chip.count === 0 ? 'No ' + chip.label.toLowerCase() + ' questions here yet' : ''"
            [class]="chip.chipClass"
          >
            <span class="flex items-end gap-0.5" aria-hidden="true">
              @for (bar of chip.bars; track $index) {
                <span [class]="bar"></span>
              }
            </span>
            {{ chip.label }}
            <span class="tabular-nums opacity-60">{{ chip.count.toLocaleString() }}</span>
          </button>
        }
        @if (levels().size > 0) {
          <button
            (click)="clearLevels()"
            class="text-xs font-medium text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
          >
            All levels
          </button>
        }
      </div>

      @if (isLoading()) {
        <div class="space-y-4">
          <div class="h-20 animate-pulse rounded-2xl bg-muted"></div>
          <div class="h-20 animate-pulse rounded-2xl bg-muted"></div>
        </div>
      } @else {
        @for (section of sections(); track section.config.key) {
          <div
            class="overflow-hidden rounded-2xl border border-gray-200 bg-white shadow-sm dark:border-[hsl(var(--border-strong))] dark:bg-card"
          >
            <!-- Section header -->
            <button
              (click)="toggleSection(section.config.key)"
              class="flex w-full items-center gap-4 px-5 py-4 text-left transition-colors hover:bg-gray-50 dark:hover:bg-muted/50"
            >
              <div
                [class]="
                  'w-11 h-11 rounded-xl flex items-center justify-center shrink-0 ' +
                  section.config.iconBg
                "
              >
                <svg
                  [appIcon]="section.config.icon"
                  [class]="'w-5 h-5 ' + section.config.color"
                ></svg>
              </div>
              <div class="min-w-0 flex-1">
                <p class="text-lg font-bold leading-tight">{{ section.config.label }}</p>
                <p class="text-sm text-muted-foreground">{{ section.totalLabel }}</p>
              </div>
              <div class="flex shrink-0 items-center gap-2">
                @if (section.open) {
                  <svg [appIcon]="ChevronUp" class="h-5 w-5 text-gray-400"></svg>
                } @else {
                  <svg [appIcon]="ChevronDown" class="h-5 w-5 text-gray-400"></svg>
                }
                <button
                  (click)="startDrill($event, section.allTags)"
                  [disabled]="starting() || section.empty"
                  aria-label="Practice this section"
                  class="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border-2 border-gray-200 text-gray-400 transition-colors hover:border-gray-400 hover:text-gray-700 disabled:pointer-events-none disabled:opacity-30 dark:border-[hsl(var(--border-strong))] dark:hover:border-[hsl(var(--muted-foreground))] dark:hover:text-gray-200"
                >
                  <svg [appIcon]="Play" class="h-3 w-3 fill-current"></svg>
                </button>
              </div>
            </button>

            <!-- Domain groups -->
            @if (section.open) {
              <div class="border-t border-gray-100 dark:border-border">
                @for (group of section.groups; track group.domain) {
                  <div>
                    <!-- Domain divider row -->
                    <div [class]="group.headerClass">
                      <span
                        [class]="
                          'text-xs font-bold uppercase tracking-wider ' + section.config.domainColor
                        "
                      >
                        {{ group.label }}
                      </span>
                      <div [class]="'flex-1 h-px ' + section.config.dividerColor"></div>
                      <span class="text-xs tabular-nums text-muted-foreground">
                        {{ group.domainLabel }}
                      </span>
                      <button
                        (click)="toggleGroupAll($event, group.keys)"
                        [disabled]="group.empty"
                        [title]="
                          group.empty
                            ? 'No questions here yet'
                            : allChecked(group.keys)
                              ? 'Deselect all'
                              : 'Select all'
                        "
                        [class]="group.boxClass"
                      >
                        <svg class="h-3 w-3" fill="none" viewBox="0 0 12 12">
                          <path
                            d="M2 6l3 3 5-5"
                            stroke="currentColor"
                            stroke-width="1.8"
                            stroke-linecap="round"
                            stroke-linejoin="round"
                          />
                        </svg>
                      </button>
                      <button
                        (click)="startDrill($event, group.tags)"
                        [disabled]="starting() || group.empty"
                        [attr.aria-label]="'Practice ' + group.label"
                        class="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border-2 border-gray-200 text-gray-400 transition-colors hover:border-gray-400 hover:text-gray-700 disabled:pointer-events-none disabled:opacity-30 dark:border-[hsl(var(--border-strong))] dark:hover:border-[hsl(var(--muted-foreground))] dark:hover:text-gray-200"
                      >
                        <svg [appIcon]="Play" class="h-3 w-3 fill-current"></svg>
                      </button>
                    </div>

                    <!-- Topic rows -->
                    @for (row of group.rows; track row.key) {
                      <div [class]="row.rowClass">
                        <span
                          class="w-5 shrink-0 text-right font-mono text-xs text-muted-foreground/60"
                        >
                          {{ row.num }}
                        </span>
                        <span [class]="row.labelClass">{{ row.label }}</span>
                        @if (row.count > 0) {
                          <span class="text-xs tabular-nums text-muted-foreground">
                            {{ row.countLabel }}
                          </span>
                        } @else {
                          <span class="text-xs tabular-nums text-muted-foreground/40">—</span>
                        }
                        <button
                          (click)="toggleItem($event, row.key)"
                          [disabled]="row.count === 0"
                          [title]="row.count === 0 ? 'No questions here yet' : ''"
                          [class]="row.boxClass"
                        >
                          <svg class="h-3 w-3" fill="none" viewBox="0 0 12 12">
                            <path
                              d="M2 6l3 3 5-5"
                              stroke="currentColor"
                              stroke-width="1.8"
                              stroke-linecap="round"
                              stroke-linejoin="round"
                            />
                          </svg>
                        </button>
                        <button
                          (click)="startDrill($event, row.tags)"
                          [disabled]="starting() || row.count === 0"
                          [attr.aria-label]="'Practice ' + row.label"
                          class="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border-2 border-gray-200 text-gray-400 transition-colors hover:border-gray-400 hover:text-gray-700 disabled:pointer-events-none disabled:opacity-30 dark:border-[hsl(var(--border-strong))] dark:hover:border-[hsl(var(--muted-foreground))] dark:hover:text-gray-200"
                        >
                          <svg [appIcon]="Play" class="h-3 w-3 fill-current"></svg>
                        </button>
                      </div>
                    }
                  </div>
                }
              </div>
            }
          </div>
        }
      }

      <!-- Floating action bar: a full-width strip above the tab bar on a phone, a pill on desktop -->
      <div [class]="barClass()" [attr.inert]="selectedCount() === 0 ? '' : null">
        <div
          class="flex items-center gap-2 rounded-2xl bg-gray-900 py-2 pl-4 pr-2 text-white shadow-2xl ring-1 ring-white/10 sm:gap-3 md:rounded-full md:pl-5"
        >
          <span class="whitespace-nowrap text-sm font-medium tabular-nums">
            {{ selectedCount() }} {{ selectedCount() === 1 ? 'topic' : 'topics'
            }}<span class="hidden sm:inline"> selected</span>
          </span>
          <button
            (click)="clearSelection()"
            title="Clear selection"
            aria-label="Clear selection"
            class="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-white/60 transition-colors hover:bg-white/10 hover:text-white"
          >
            <svg [appIcon]="X" class="h-3.5 w-3.5"></svg>
          </button>
          <div class="h-4 w-px shrink-0 bg-white/20"></div>
          <label class="sr-only" for="qbank-count">Questions</label>
          <select
            id="qbank-count"
            (change)="onCountChange($event)"
            class="shrink-0 cursor-pointer rounded-full border-0 bg-white/10 py-1 pl-2.5 pr-1 text-sm text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-white/50"
          >
            @for (n of counts; track n) {
              <option [value]="n" [selected]="n === questionCount()" class="text-gray-900">
                {{ n }} qs
              </option>
            }
          </select>
          <button
            (click)="randomize()"
            title="Pick random topics"
            class="flex h-8 shrink-0 items-center gap-1.5 rounded-full px-2 text-sm font-medium text-white/70 transition-colors hover:bg-white/10 hover:text-white"
          >
            <svg [appIcon]="Shuffle" class="h-3.5 w-3.5"></svg>
            <span class="hidden sm:inline">Randomize</span>
          </button>
          <button
            (click)="startFromSelected()"
            [disabled]="starting()"
            class="ml-auto flex shrink-0 items-center gap-1 rounded-full bg-white px-4 py-1.5 text-sm font-bold text-gray-900 transition-colors hover:bg-gray-100 disabled:opacity-60"
          >
            {{ starting() ? 'Starting…' : 'Start' }}
            <svg [appIcon]="ChevronRight" class="h-4 w-4"></svg>
          </button>
        </div>
      </div>
    </div>
  `,
  host: { class: 'contents' },
})
export class QuestionBankPage {
  private readonly drills = inject(DrillService);
  private readonly router = inject(Router);
  private readonly toast = inject(ToastService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly ChevronDown = ChevronDown;
  protected readonly ChevronUp = ChevronUp;
  protected readonly ChevronRight = ChevronRight;
  protected readonly Play = Play;
  protected readonly Shuffle = Shuffle;
  protected readonly X = X;

  protected readonly sources = SOURCES;
  protected readonly counts = COUNTS;

  protected readonly isLoading = signal(true);
  protected readonly starting = signal(false);
  private readonly skillTree = signal<SkillTree | null>(null);

  private readonly openSections = signal<Set<string>>(new Set(['reading_writing', 'math']));
  private readonly selectedItems = signal<Set<string>>(new Set());
  protected readonly questionCount = signal(10);
  protected readonly sourceFilter = signal<SourceFilter>('all');
  /** The chosen difficulty levels; empty is all of them. */
  protected readonly levels = signal<ReadonlySet<Difficulty>>(new Set());

  protected readonly selectedCount = computed(() => this.selectedItems().size);

  /** The bank's tags, sorted onto the topic rows (and each domain's leftovers), at the chosen levels. */
  private readonly bank = computed(() => buildBank(this.skillTree(), this.levels()));

  protected readonly levelChips = computed<LevelChip[]>(() => {
    const tree = this.skillTree();
    const chosen = this.levels();
    return DIFFICULTIES.map((level) => {
      const meta = LEVELS[level];
      const selected = chosen.has(level);
      return {
        level,
        label: meta.label,
        count: bankTotal(buildBank(tree, new Set([level]))),
        selected,
        chipClass: cn(
          'flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold transition-colors',
          'disabled:cursor-not-allowed disabled:opacity-40',
          selected
            ? meta.on
            : 'border-gray-200 text-gray-600 hover:border-gray-400 hover:text-gray-900 dark:border-[hsl(var(--border-strong))] dark:text-muted-foreground dark:hover:text-foreground',
        ),
        bars: BAR_HEIGHTS.map((h, i) =>
          cn('w-1 rounded-sm', h, i < meta.bars ? meta.bar : 'bg-gray-200 dark:bg-muted'),
        ),
      };
    });
  });

  protected readonly sections = computed<SectionRow[]>(() => {
    const bank = this.bank();
    const selected = this.selectedItems();
    const open = this.openSections();

    const topicRow = (key: string, label: string, num: string, bucket: Bucket | undefined): TopicRow => {
      const count = bucket?.count ?? 0;
      const checked = count > 0 && selected.has(key);
      return {
        key,
        label,
        num,
        count,
        tags: bucket?.tags ?? [],
        countLabel: `${count.toLocaleString()} qs`,
        checked,
        rowClass: cn(
          'flex items-center gap-3 px-5 py-2.5 border-t border-gray-100 dark:border-border transition-colors',
          checked
            ? 'bg-gray-50 dark:bg-muted/60'
            : count > 0
              ? 'hover:bg-gray-50/70 dark:hover:bg-muted/30'
              : '',
        ),
        labelClass: cn(
          'flex-1 text-sm',
          checked ? 'font-medium' : 'font-normal',
          count > 0 ? '' : 'text-muted-foreground',
        ),
        boxClass: cn(BOX_BASE, checked ? CHECKED_BOX : count > 0 ? EMPTY_BOX : DISABLED_BOX),
      };
    };

    return SECTIONS.map((config) => {
      // React numbered topics continuously across every domain in the section.
      let topicNum = 1;
      const groups = config.groups.map((group, gi): GroupRow => {
        const rows = group.topics.map((topic) =>
          topicRow(topic, topic, String(topicNum++), bank.topics.get(topic)),
        );
        const other = bank.other.get(group.domain);
        if (other) rows.push(topicRow(OTHER_KEY + group.domain, 'Not sorted by topic', '', other));

        const live = rows.filter((r) => r.count > 0);
        const keys = live.map((r) => r.key);
        const total = live.reduce((sum, r) => sum + r.count, 0);
        const groupChecked = keys.length > 0 && keys.every((k) => selected.has(k));
        const indeterminate = !groupChecked && keys.some((k) => selected.has(k));
        return {
          domain: group.domain,
          label: group.label,
          keys,
          tags: [...new Set(live.flatMap((r) => r.tags))],
          empty: keys.length === 0,
          rows,
          domainLabel: `${total.toLocaleString()} qs`,
          headerClass: cn(
            'flex items-center gap-3 px-5 py-2.5',
            gi > 0 ? 'border-t border-gray-100 dark:border-border' : '',
            config.bg,
          ),
          boxClass: cn(
            BOX_BASE,
            keys.length === 0
              ? DISABLED_BOX
              : groupChecked
                ? CHECKED_BOX
                : indeterminate
                  ? INDETERMINATE_BOX
                  : EMPTY_BOX,
          ),
        };
      });

      const total = groups.reduce(
        (sum, g) => sum + g.rows.reduce((s, r) => s + r.count, 0),
        0,
      );
      const allTags = [...new Set(groups.flatMap((g) => g.tags))];
      return {
        config,
        open: open.has(config.key),
        totalLabel: `${total.toLocaleString()} questions`,
        allTags,
        empty: allTags.length === 0,
        groups,
      };
    });
  });

  /** selection key -> the bank's own tags for it, which is what a drill has to be asked for */
  private readonly tagsByKey = computed(() => {
    const out = new Map<string, string[]>();
    for (const section of this.sections()) {
      for (const group of section.groups) {
        for (const row of group.rows) if (row.count > 0) out.set(row.key, row.tags);
      }
    }
    return out;
  });

  protected readonly barClass = computed(() =>
    cn(
      'fixed inset-x-3 bottom-[calc(4rem+env(safe-area-inset-bottom))] z-50 transition-all duration-300',
      'md:inset-x-auto md:bottom-6 md:left-1/2 md:-translate-x-1/2',
      this.selectedCount() > 0
        ? 'opacity-100 translate-y-0 pointer-events-auto'
        : 'opacity-0 translate-y-4 pointer-events-none',
    ),
  );

  constructor() {
    this.load();
    // While the bar is up, the Domla button (same corner on a phone) steps up out of its way.
    const root = inject(DOCUMENT).documentElement;
    effect(() => root.classList.toggle('has-action-bar', this.selectedCount() > 0));
    this.destroyRef.onDestroy(() => root.classList.remove('has-action-bar'));
  }

  private load(): void {
    const source = this.sourceFilter();
    this.isLoading.set(true);
    this.drills
      .getSkills(source !== 'all' ? source : undefined)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (tree) => {
          this.skillTree.set(tree);
          this.isLoading.set(false);
        },
        error: () => {
          this.skillTree.set(null);
          this.isLoading.set(false);
        },
      });
  }

  protected sourceClass(source: SourceFilter): string {
    return cn(
      'px-3.5 py-1 rounded-full text-xs font-semibold transition-all',
      this.sourceFilter() === source
        ? source === 'official'
          ? 'bg-emerald-600 text-white shadow-sm'
          : source === 'platform'
            ? 'bg-slate-700 text-white shadow-sm'
            : 'bg-white dark:bg-muted text-gray-900 dark:text-white shadow-sm'
        : 'text-muted-foreground hover:text-foreground',
    );
  }

  protected setSource(source: SourceFilter): void {
    this.sourceFilter.set(source);
    this.selectedItems.set(new Set());
    this.load();
  }

  protected toggleLevel(level: Difficulty): void {
    this.levels.update((prev) => {
      const next = new Set(prev);
      if (next.has(level)) next.delete(level);
      else next.add(level);
      return next;
    });
    this.pruneSelection();
  }

  protected clearLevels(): void {
    this.levels.set(new Set());
  }

  /** A topic picked before the levels changed stays picked only while it still has questions. */
  private pruneSelection(): void {
    const live = this.tagsByKey();
    this.selectedItems.update((prev) => new Set([...prev].filter((k) => live.has(k))));
  }

  protected allChecked(keys: string[]): boolean {
    const selected = this.selectedItems();
    return keys.length > 0 && keys.every((k) => selected.has(k));
  }

  protected toggleSection(key: string): void {
    this.openSections.update((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  protected toggleItem(event: Event, key: string): void {
    event.stopPropagation();
    if (!this.tagsByKey().has(key)) return;
    this.selectedItems.update((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  protected toggleGroupAll(event: Event, keys: string[]): void {
    event.stopPropagation();
    if (keys.length === 0) return;
    const allSelected = this.allChecked(keys);
    this.selectedItems.update((prev) => {
      const next = new Set(prev);
      if (allSelected) keys.forEach((k) => next.delete(k));
      else keys.forEach((k) => next.add(k));
      return next;
    });
  }

  protected clearSelection(): void {
    this.selectedItems.set(new Set());
  }

  protected onCountChange(event: Event): void {
    this.questionCount.set(Number((event.target as HTMLSelectElement).value));
  }

  /** A few random topics, only from the ones that have questions under the current source. */
  protected randomize(): void {
    const all = [...this.tagsByKey().keys()];
    if (all.length === 0) return;
    const shuffled = all.sort(() => Math.random() - 0.5);
    const pick = Math.max(1, Math.min(3, Math.ceil(shuffled.length / 10)));
    this.selectedItems.set(new Set(shuffled.slice(0, pick)));
  }

  protected startDrill(event: Event, tags: string[]): void {
    event.stopPropagation();
    this.createDrill(tags);
  }

  protected startFromSelected(): void {
    const byKey = this.tagsByKey();
    this.createDrill([...new Set([...this.selectedItems()].flatMap((k) => byKey.get(k) ?? []))]);
  }

  private createDrill(tags: string[]): void {
    if (this.starting() || tags.length === 0) return;
    const source = this.sourceFilter();
    const levels = [...this.levels()];
    this.starting.set(true);
    this.drills
      .createDrill({
        skill_tags: tags,
        difficulties: levels.length > 0 ? levels : null,
        question_count: this.questionCount(),
        source,
      })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (session) => {
          this.starting.set(false);
          sessionStorage.setItem('drill_session', JSON.stringify(session));
          void this.router.navigate(['/drill']);
        },
        error: (err: unknown) => {
          this.starting.set(false);
          this.toast.toast({
            variant: 'destructive',
            title: 'Could not start drill',
            description: apiErrorMessage(err, 'Not enough matching questions.'),
          });
        },
      });
  }
}

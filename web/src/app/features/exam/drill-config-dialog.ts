import { Component, computed, effect, inject, model, signal } from '@angular/core';
import { Router } from '@angular/router';
import {
  BookOpen,
  Calculator,
  ChevronRight,
  LoaderCircle,
  Play,
  Target,
  Zap,
  type IconNode,
} from 'lucide';
import { Button, DIALOG, Icon, Label, ToastService } from '@ui';
import {
  DrillService,
  type Difficulty,
  type DomainCounts,
  type DrillConfig,
  type DrillSession,
} from '@core/drills';
import { apiErrorMessage } from '@core/api/api-error';
import { SAT_MATH_SKILLS, SAT_RW_SKILLS } from '@lib/sat-topics';

/**
 * Port of frontend/src/components/features/exam/DrillConfigDialog.tsx — the "build me a
 * practice set" dialog on the dashboard.
 *
 * React held the two requests in React Query mutations; here they are two subscriptions
 * with their own pending flags. The domain counts are fetched every time the dialog opens,
 * which is what React Query did too (staleTime 0, so re-enabling the query refetched).
 * Both paths end the same way as React: stash the session in sessionStorage and navigate to
 * /drill, where the drill page picks it up.
 */

const DOMAIN_LABELS: Record<string, string> = {
  craft_and_structure: 'Craft & Structure',
  information_and_ideas: 'Information & Ideas',
  standard_english_conventions: 'Standard English',
  expression_of_ideas: 'Expression of Ideas',
  algebra: 'Algebra',
  advanced_math: 'Advanced Math',
  problem_solving_data_analysis: 'Problem Solving',
  geometry_trigonometry: 'Geometry & Trig',
};

const RW_DOMAINS = [
  'craft_and_structure',
  'information_and_ideas',
  'standard_english_conventions',
  'expression_of_ideas',
];
const MATH_DOMAINS = [
  'algebra',
  'advanced_math',
  'problem_solving_data_analysis',
  'geometry_trigonometry',
];

interface SectionOption {
  value: string | null;
  label: string;
  icon: IconNode | null;
}

const SECTION_OPTIONS: SectionOption[] = [
  { value: null, label: 'Both', icon: null },
  { value: 'reading_writing', label: 'Reading & Writing', icon: BookOpen },
  { value: 'math', label: 'Math', icon: Calculator },
];

interface DifficultyOption {
  value: Difficulty;
  label: string;
}

/** Levels toggle independently (Medium + Hard is a real ask); "All" is the empty choice. */
const DIFFICULTY_OPTIONS: DifficultyOption[] = [
  { value: 'easy', label: 'Easy' },
  { value: 'medium', label: 'Medium' },
  { value: 'hard', label: 'Hard' },
];

/** One domain pill: its own count is undefined until the counts arrive for that section. */
interface DomainChip {
  domain: string;
  label: string;
  count: number | undefined;
}

const SELECTED_PILL = 'border-primary bg-primary text-primary-foreground';
const UNSELECTED_PILL = 'border-border hover:border-muted-foreground/50';

@Component({
  selector: 'app-drill-config-dialog',
  imports: [Icon, Button, Label, ...DIALOG],
  template: `
    <app-dialog [(open)]="open" class="sm:max-w-2xl max-h-[90vh] overflow-y-auto">
      <div appDialogHeader>
        <h2 appDialogTitle class="flex items-center gap-2">
          <svg [appIcon]="Target" class="w-5 h-5 text-primary"></svg>
          Create Practice Drill
        </h2>
      </div>

      <div class="space-y-6 py-4">
        <!-- Quick Practice Weak Areas -->
        <button
          (click)="startWeakAreas()"
          [disabled]="isLoading()"
          class="w-full flex items-center gap-4 p-4 rounded-xl border-2 border-amber-200 bg-amber-50 hover:bg-amber-100 transition-colors text-left"
        >
          <div
            class="w-12 h-12 rounded-xl bg-amber-500 text-white flex items-center justify-center shrink-0"
          >
            <svg [appIcon]="Zap" class="w-6 h-6"></svg>
          </div>
          <div class="flex-1">
            <div class="font-semibold text-amber-900">Practice Weak Areas</div>
            <div class="text-sm text-amber-700">
              Focus on domains where you need the most improvement
            </div>
          </div>
          @if (weakAreasPending()) {
            <svg [appIcon]="LoaderCircle" class="w-5 h-5 animate-spin text-amber-600"></svg>
          } @else {
            <svg [appIcon]="ChevronRight" class="w-5 h-5 text-amber-600"></svg>
          }
        </button>

        <div class="relative">
          <div class="absolute inset-0 flex items-center">
            <div class="w-full border-t"></div>
          </div>
          <div class="relative flex justify-center text-xs uppercase">
            <span class="bg-background px-2 text-muted-foreground">Or customize</span>
          </div>
        </div>

        <!-- Section -->
        <div class="space-y-2">
          <label appLabel class="text-sm font-medium">Section</label>
          <div class="flex gap-2">
            @for (option of sectionOptions; track option.label) {
              <button
                (click)="selectSection(option.value)"
                [class]="
                  section() === option.value
                    ? 'flex-1 flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg border-2 font-medium transition-all border-primary bg-primary text-primary-foreground'
                    : 'flex-1 flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg border-2 font-medium transition-all border-border hover:border-muted-foreground/50'
                "
              >
                @if (option.icon; as icon) {
                  <svg [appIcon]="icon" class="w-4 h-4"></svg>
                }
                {{ option.label }}
              </button>
            }
          </div>
        </div>

        <!-- Domains -->
        <div class="space-y-2">
          <label appLabel class="text-sm font-medium">
            Domains
            @if (selectedDomains().length > 0) {
              ({{ selectedDomains().length }} selected)
            }
          </label>
          <div class="flex flex-wrap gap-2">
            @for (chip of domainChips(); track chip.domain) {
              <button
                (click)="toggleDomain(chip.domain)"
                [class]="
                  selectedDomains().includes(chip.domain)
                    ? 'px-3 py-1.5 rounded-full text-sm font-medium border-2 transition-all border-primary bg-primary text-primary-foreground'
                    : 'px-3 py-1.5 rounded-full text-sm font-medium border-2 transition-all border-border hover:border-muted-foreground/50'
                "
              >
                {{ chip.label }}
                @if (chip.count !== undefined) {
                  <span class="ml-1 opacity-60">({{ chip.count }})</span>
                }
              </button>
            }
          </div>
          @if (selectedDomains().length === 0) {
            <p class="text-xs text-muted-foreground">All domains will be included</p>
          }
        </div>

        <!-- Topic (skill tags) -->
        <div class="space-y-2">
          <label appLabel class="text-sm font-medium">
            Topic
            @if (selectedSkillTags().length > 0) {
              ({{ selectedSkillTags().length }} selected)
            }
          </label>
          <div class="flex flex-wrap gap-1.5 max-h-40 overflow-y-auto pr-1">
            @for (tag of visibleSkillTags(); track tag) {
              <button
                (click)="toggleSkillTag(tag)"
                [class]="
                  selectedSkillTags().includes(tag)
                    ? 'px-2.5 py-1 rounded-full text-xs font-medium border-2 transition-all border-primary bg-primary text-primary-foreground'
                    : 'px-2.5 py-1 rounded-full text-xs font-medium border-2 transition-all border-border hover:border-muted-foreground/50'
                "
              >
                {{ tag }}
              </button>
            }
          </div>
          @if (selectedSkillTags().length === 0) {
            <p class="text-xs text-muted-foreground">All topics will be included</p>
          }
        </div>

        <!-- Difficulty -->
        <div class="space-y-2">
          <label appLabel class="text-sm font-medium">
            Difficulty
            @if (difficulties().length > 0) {
              ({{ difficulties().length }} selected)
            }
          </label>
          <div class="flex gap-2" role="group" aria-label="Difficulty">
            <button
              type="button"
              (click)="difficulties.set([])"
              [attr.aria-pressed]="difficulties().length === 0"
              [class]="
                difficulties().length === 0
                  ? 'flex-1 px-4 py-2 rounded-lg border-2 font-medium transition-all border-primary bg-primary text-primary-foreground'
                  : 'flex-1 px-4 py-2 rounded-lg border-2 font-medium transition-all border-border hover:border-muted-foreground/50'
              "
            >
              All
            </button>
            @for (option of difficultyOptions; track option.value) {
              <button
                type="button"
                (click)="toggleDifficulty(option.value)"
                [attr.aria-pressed]="difficulties().includes(option.value)"
                [class]="
                  difficulties().includes(option.value)
                    ? 'flex-1 px-4 py-2 rounded-lg border-2 font-medium transition-all border-primary bg-primary text-primary-foreground'
                    : 'flex-1 px-4 py-2 rounded-lg border-2 font-medium transition-all border-border hover:border-muted-foreground/50'
                "
              >
                {{ option.label }}
              </button>
            }
          </div>
          <p class="text-xs text-muted-foreground">
            @if (difficulties().length === 0) {
              Every level will be included. Tap more than one to mix them, e.g. Medium + Hard.
            } @else {
              Only {{ difficultySummary() }} questions.
            }
          </p>
        </div>

        <!-- Question count -->
        <div class="space-y-2">
          <label appLabel class="text-sm font-medium">
            Questions: <span class="font-bold">{{ questionCount() }}</span>
          </label>
          <input
            type="range"
            [min]="5"
            [max]="30"
            [step]="5"
            [value]="questionCount()"
            (input)="setQuestionCount($event)"
            class="w-full accent-primary"
          />
          <div class="flex justify-between text-xs text-muted-foreground">
            <span>5</span>
            <span>15</span>
            <span>30</span>
          </div>
        </div>

        <button
          appButton
          class="w-full h-12 text-base btn-premium"
          (click)="startDrill()"
          [disabled]="isLoading()"
        >
          @if (createPending()) {
            <svg [appIcon]="LoaderCircle" class="w-5 h-5 mr-2 animate-spin"></svg>
            Creating Drill...
          } @else {
            <svg [appIcon]="Play" class="w-5 h-5 mr-2"></svg>
            Start Practice
          }
        </button>
      </div>
    </app-dialog>
  `,
  host: { class: 'contents' },
})
export class DrillConfigDialog {
  private readonly drills = inject(DrillService);
  private readonly toasts = inject(ToastService);
  private readonly router = inject(Router);

  readonly open = model(false);

  protected readonly section = signal<string | null>(null);
  protected readonly selectedDomains = signal<string[]>([]);
  protected readonly selectedSkillTags = signal<string[]>([]);
  /** Empty means every level. Kept in Easy → Hard order whatever order they were tapped in. */
  protected readonly difficulties = signal<Difficulty[]>([]);
  protected readonly questionCount = signal(10);

  protected readonly difficultySummary = computed(() =>
    this.difficulties()
      .map((d) => DIFFICULTY_OPTIONS.find((o) => o.value === d)?.label ?? d)
      .join(' + '),
  );

  protected readonly domainCounts = signal<DomainCounts | null>(null);
  protected readonly createPending = signal(false);
  protected readonly weakAreasPending = signal(false);
  protected readonly isLoading = computed(() => this.createPending() || this.weakAreasPending());

  protected readonly sectionOptions = SECTION_OPTIONS;
  protected readonly difficultyOptions = DIFFICULTY_OPTIONS;

  /** No section chosen means every domain of both sections, in RW-then-Math order. */
  private readonly visibleDomains = computed(() => {
    const section = this.section();
    if (section === 'reading_writing') return RW_DOMAINS;
    if (section === 'math') return MATH_DOMAINS;
    return [...RW_DOMAINS, ...MATH_DOMAINS];
  });

  protected readonly visibleSkillTags = computed(() => {
    const section = this.section();
    if (section === 'reading_writing') return SAT_RW_SKILLS;
    if (section === 'math') return SAT_MATH_SKILLS;
    return [...SAT_RW_SKILLS, ...SAT_MATH_SKILLS];
  });

  protected readonly domainChips = computed<DomainChip[]>(() => {
    const counts = this.domainCounts();
    const section = this.section();
    return this.visibleDomains().map((domain) => ({
      domain,
      label: DOMAIN_LABELS[domain] || domain,
      count:
        section === 'reading_writing'
          ? counts?.reading_writing?.[domain]
          : section === 'math'
            ? counts?.math?.[domain]
            : (counts?.reading_writing?.[domain] || 0) + (counts?.math?.[domain] || 0),
    }));
  });

  constructor() {
    effect(() => {
      if (!this.open()) return;
      this.drills.getDomains().subscribe({
        next: (counts) => this.domainCounts.set(counts),
        error: () => {
          /* React Query swallowed this too: the pills simply show no counts. */
        },
      });
    });
  }

  protected selectSection(value: string | null): void {
    this.section.set(value);
    this.selectedDomains.set([]);
    this.selectedSkillTags.set([]);
  }

  protected toggleDomain(domain: string): void {
    this.selectedDomains.update((list) =>
      list.includes(domain) ? list.filter((d) => d !== domain) : [...list, domain],
    );
  }

  protected toggleSkillTag(tag: string): void {
    this.selectedSkillTags.update((list) =>
      list.includes(tag) ? list.filter((t) => t !== tag) : [...list, tag],
    );
  }

  /** Picking the third level is the same set as "All", so it collapses back to All. */
  protected toggleDifficulty(level: Difficulty): void {
    const picked = new Set(this.difficulties());
    if (picked.has(level)) picked.delete(level);
    else picked.add(level);
    const ordered = DIFFICULTY_OPTIONS.map((o) => o.value).filter((v) => picked.has(v));
    this.difficulties.set(ordered.length === DIFFICULTY_OPTIONS.length ? [] : ordered);
  }

  protected setQuestionCount(event: Event): void {
    this.questionCount.set(Number((event.target as HTMLInputElement).value));
  }

  protected startDrill(): void {
    const config: DrillConfig = {
      section: this.section(),
      domains: this.selectedDomains().length > 0 ? this.selectedDomains() : null,
      skill_tags: this.selectedSkillTags().length > 0 ? this.selectedSkillTags() : null,
      difficulty: null,
      difficulties: this.difficulties().length > 0 ? this.difficulties() : null,
      question_count: this.questionCount(),
    };
    this.createPending.set(true);
    this.drills.createDrill(config).subscribe({
      next: (session) => {
        this.createPending.set(false);
        this.go(session);
      },
      error: (err) => {
        this.createPending.set(false);
        this.fail(err, 'Not enough questions match your criteria');
      },
    });
  }

  protected startWeakAreas(): void {
    this.weakAreasPending.set(true);
    this.drills.getWeakAreasDrill(this.questionCount()).subscribe({
      next: (session) => {
        this.weakAreasPending.set(false);
        this.go(session);
      },
      error: (err) => {
        this.weakAreasPending.set(false);
        this.fail(err, 'Unable to generate weak areas drill');
      },
    });
  }

  /** The drill page reads its questions back out of sessionStorage, not from a route param. */
  private go(session: DrillSession): void {
    this.open.set(false);
    sessionStorage.setItem('drill_session', JSON.stringify(session));
    void this.router.navigate(['/drill']);
  }

  private fail(err: unknown, fallback: string): void {
    this.toasts.toast({
      variant: 'destructive',
      title: 'Failed to create drill',
      description: apiErrorMessage(err, fallback),
    });
  }

  protected readonly Target = Target;
  protected readonly Zap = Zap;
  protected readonly ChevronRight = ChevronRight;
  protected readonly LoaderCircle = LoaderCircle;
  protected readonly Play = Play;
}

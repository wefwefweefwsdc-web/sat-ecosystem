import { Component, DestroyRef, OnInit, computed, inject, output, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { CheckCircle2, ChevronDown, EyeOff, Pencil, RefreshCw } from 'lucide';
import { Button, CARD, Icon } from '@ui';
import {
  QuestionService,
  type QuestionHeldBackItem,
  type QuestionHeldBackReport,
  type QuestionServingProblem,
} from '@core/questions';

const PROBLEMS: { key: QuestionServingProblem; label: string; hint: string }[] = [
  { key: 'explanation', label: 'No explanation', hint: 'Nothing to show after the pupil answers: no text, picture or video.' },
  { key: 'answer_key', label: 'Answer key', hint: 'No correct answer, or one that does not match any choice (A–D).' },
  { key: 'options', label: 'Choices', hint: 'A blank choice, fewer than two, or two with the same letter.' },
  { key: 'missing_picture', label: 'Missing picture', hint: 'The text still says [IMAGE: …] or [[TABLE 1]] where a picture should be.' },
  { key: 'stem', label: 'No question', hint: 'No question text and no picture.' },
];

const LABEL: Record<QuestionServingProblem, string> = Object.fromEntries(
  PROBLEMS.map((p) => [p.key, p.label]),
) as Record<QuestionServingProblem, string>;

/** Rows shown before "Show all". */
const FIRST = 20;

/**
 * The questions the pupils' Question Bank leaves out, on the admin Question Bank page. The API
 * checks every question before a drill hands it out (api/src/modules/questions/serving.ts);
 * this lists the ones that failed and why, and Edit opens the question so it can be fixed.
 * Tests, homework and unit tests still show these: the check is the Question Bank's only.
 */
@Component({
  selector: 'app-question-bank-held-back',
  imports: [Button, Icon, ...CARD],
  template: `
    @let r = report();
    <div appCard class="card-premium">
      <div appCardContent class="pt-5 pb-5 space-y-4">
        <div class="flex flex-wrap items-start justify-between gap-3">
          <div class="flex items-start gap-3 min-w-0">
            <span
              [class]="
                'flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ' +
                (r && r.held_back === 0 ? 'bg-emerald-500/10 text-emerald-600' : 'bg-amber-500/10 text-amber-600')
              "
            >
              <svg [appIcon]="r && r.held_back === 0 ? CheckCircle2 : EyeOff" class="h-5 w-5"></svg>
            </span>
            <div class="min-w-0">
              <p class="font-semibold leading-tight">Hidden from pupils' Question Bank</p>
              @if (loading() && !r) {
                <p class="text-sm text-muted-foreground mt-0.5">Checking every question…</p>
              } @else if (failed()) {
                <p class="text-sm text-destructive mt-0.5">The check did not load. Press Check again.</p>
              } @else if (r && r.held_back === 0) {
                <p class="text-sm text-muted-foreground mt-0.5">
                  All {{ r.checked }} questions are ready: each has choices, a correct answer and an explanation.
                </p>
              } @else if (r) {
                <p class="text-sm text-muted-foreground mt-0.5">
                  <span class="font-semibold text-foreground tabular-nums">{{ r.held_back }}</span>
                  of {{ r.checked }} questions are skipped in drills until they are fixed. Tests and
                  homework still show them.
                </p>
              }
            </div>
          </div>
          <button appButton variant="outline" size="sm" class="gap-1.5" [disabled]="loading()" (click)="load()">
            <svg [appIcon]="RefreshCw" [class]="'h-3.5 w-3.5' + (loading() ? ' animate-spin' : '')"></svg>
            Check again
          </button>
        </div>

        @if (r && r.held_back > 0) {
          <div class="flex flex-wrap gap-2">
            @for (p of problems; track p.key) {
              @if (r.by_problem[p.key] > 0) {
                <button
                  type="button"
                  [attr.title]="p.hint"
                  [attr.aria-pressed]="filter() === p.key"
                  (click)="toggleFilter(p.key)"
                  [class]="
                    'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ' +
                    (filter() === p.key
                      ? 'border-amber-500 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                      : 'border-border text-muted-foreground hover:text-foreground hover:border-foreground/30')
                  "
                >
                  {{ p.label }}
                  <span class="tabular-nums font-semibold">{{ r.by_problem[p.key] }}</span>
                </button>
              }
            }
          </div>

          @if (open()) {
            <ul class="divide-y divide-border rounded-lg border border-border">
              @for (item of visible(); track item.id) {
                <li class="flex flex-col gap-2 px-3 py-2.5 sm:flex-row sm:items-center">
                  <div class="min-w-0 flex-1">
                    <p class="text-sm truncate">
                      <span class="font-mono text-xs text-muted-foreground mr-1.5">#{{ item.id }}</span>
                      {{ item.text || '(no text)' }}
                    </p>
                    <p class="mt-0.5 text-xs text-muted-foreground truncate">
                      {{ item.test_title || 'No test' }}
                      @for (pr of item.problems; track pr) {
                        <span class="ml-1.5 rounded bg-amber-500/10 px-1.5 py-px font-medium text-amber-700 dark:text-amber-300">{{ label[pr] }}</span>
                      }
                    </p>
                  </div>
                  <button appButton variant="ghost" size="sm" class="gap-1.5 self-start sm:self-auto" (click)="edit.emit(item.id)">
                    <svg [appIcon]="Pencil" class="h-3.5 w-3.5"></svg>
                    Fix
                  </button>
                </li>
              }
            </ul>
            @if (filtered().length > visible().length) {
              <button appButton variant="ghost" size="sm" (click)="showAll.set(true)">
                Show all {{ filtered().length }}
              </button>
            } @else if (r.held_back > r.items.length) {
              <p class="text-xs text-muted-foreground">
                Showing the newest {{ r.items.length }}. Fix these and press Check again for the rest.
              </p>
            }
          }

          <button
            type="button"
            class="inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded"
            (click)="open.set(!open())"
          >
            {{ open() ? 'Hide the list' : 'Show the list' }}
            <svg [appIcon]="ChevronDown" [class]="'h-4 w-4 transition-transform' + (open() ? ' rotate-180' : '')"></svg>
          </button>
        }
      </div>
    </div>
  `,
  host: { class: 'block' },
})
export class QuestionBankHeldBack implements OnInit {
  /** Edit was pressed on a question: the page opens its editor. */
  readonly edit = output<number>();

  private readonly questions = inject(QuestionService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly CheckCircle2 = CheckCircle2;
  protected readonly ChevronDown = ChevronDown;
  protected readonly EyeOff = EyeOff;
  protected readonly Pencil = Pencil;
  protected readonly RefreshCw = RefreshCw;
  protected readonly problems = PROBLEMS;
  protected readonly label = LABEL;

  protected readonly report = signal<QuestionHeldBackReport | null>(null);
  protected readonly loading = signal(false);
  protected readonly failed = signal(false);
  protected readonly open = signal(false);
  protected readonly showAll = signal(false);
  protected readonly filter = signal<QuestionServingProblem | null>(null);

  protected readonly filtered = computed<QuestionHeldBackItem[]>(() => {
    const items = this.report()?.items ?? [];
    const f = this.filter();
    return f ? items.filter((i) => i.problems.includes(f)) : items;
  });

  protected readonly visible = computed(() => (this.showAll() ? this.filtered() : this.filtered().slice(0, FIRST)));

  ngOnInit(): void {
    this.load();
  }

  /** Runs the check again; the page calls this after a question is saved. */
  load(): void {
    this.loading.set(true);
    this.failed.set(false);
    this.questions
      .getHeldBack()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (r) => {
          this.report.set(r);
          this.loading.set(false);
        },
        error: () => {
          this.loading.set(false);
          this.failed.set(true);
        },
      });
  }

  protected toggleFilter(key: QuestionServingProblem): void {
    this.filter.set(this.filter() === key ? null : key);
    this.showAll.set(false);
    this.open.set(true);
  }
}

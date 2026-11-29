import { Component, DestroyRef, computed, inject, input, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  AlertTriangle,
  Brain,
  CheckCircle2,
  ImageOff,
  Play,
  RefreshCw,
  Sparkles,
  Tag,
  XCircle,
  Zap,
  type IconNode,
} from 'lucide';
import { Badge, Button, CARD, Icon, Input, Label, ToastService } from '@ui';
import { ApiClient } from '@core/api/api-client';
import { apiErrorMessage } from '@core/api/api-error';
import { countUp } from '../../lib/count-up';
import { cn } from '../../lib/utils';

/**
 * Port of frontend/src/pages/admin/AITaggerPage.tsx — `/admin/ai-tagger`.
 *
 * React's `useAnimatedNumber` is the shared `countUp` signal factory here; the four keyframe
 * animations the page injected through a raw <style> tag become component styles, which
 * Angular scopes to this component instead of leaking them into the document.
 *
 * The 2-second status poll is started and stopped by an effect on `running`, exactly like the
 * React effect keyed on `status?.running`.
 */

interface PreviewData {
  total_questions: number;
  already_tagged: number;
  needs_tagging: number;
  invalid: number;
  missing_images: number;
}

interface StatusData {
  running: boolean;
  done: number;
  total: number;
  errors: number;
  skipped: number;
  last_error: string | null;
}

/** React's <StatCard>, one of the five across the top. */
@Component({
  selector: 'app-tagger-stat-card',
  imports: [Icon, ...CARD],
  host: { class: 'contents' },
  template: `
    <div class="animate-fade-in-up" [style.animation-delay.ms]="delay()" style="animation-fill-mode: both">
      <div appCard class="overflow-hidden">
        <div appCardContent class="pb-4 pt-5">
          @if (loading()) {
            <div class="space-y-2">
              <div class="h-8 w-16 animate-pulse rounded bg-muted"></div>
              <div class="h-3 w-24 animate-pulse rounded bg-muted"></div>
            </div>
          } @else {
            <div class="flex items-start gap-3">
              <div [class]="iconWrapClass()">
                <svg [appIcon]="icon()" class="h-4 w-4"></svg>
              </div>
              <div class="min-w-0">
                <div class="text-2xl font-bold leading-none tabular-nums">
                  {{ animated().toLocaleString() }}
                </div>
                <div class="mt-1 text-xs font-medium text-muted-foreground">{{ label() }}</div>
                @if (sub()) {
                  <div class="mt-0.5 text-[11px] italic text-muted-foreground/60">{{ sub() }}</div>
                }
              </div>
            </div>
          }
        </div>
      </div>
    </div>
  `,
  styles: [
    `
      @keyframes fadeInUp {
        from {
          opacity: 0;
          transform: translateY(14px);
        }
        to {
          opacity: 1;
          transform: translateY(0);
        }
      }
      .animate-fade-in-up {
        animation: fadeInUp 0.4s ease both;
      }
    `,
  ],
})
export class TaggerStatCard {
  readonly label = input.required<string>();
  readonly value = input.required<number>();
  readonly icon = input.required<IconNode>();
  readonly colorClass = input.required<string>();
  readonly sub = input<string | undefined>(undefined);
  readonly delay = input(0);
  readonly loading = input(false);

  protected readonly animated = countUp(() => this.value(), 700);
  protected readonly iconWrapClass = computed(() =>
    cn('p-2 rounded-lg shrink-0', this.colorClass()),
  );
}

/** React's <MiniStat>, the three tiles inside the progress card. */
@Component({
  selector: 'app-tagger-mini-stat',
  host: { class: 'contents' },
  template: `
    <div [class]="wrapClass()">
      <div [class]="valueClass()">{{ animated().toLocaleString() }}</div>
      <div [class]="labelClass()">{{ label() }}</div>
    </div>
  `,
})
export class TaggerMiniStat {
  readonly label = input.required<string>();
  readonly value = input.required<number>();
  readonly bg = input.required<string>();
  readonly text = input.required<string>();
  readonly sub = input.required<string>();

  protected readonly animated = countUp(() => this.value(), 700);
  protected readonly wrapClass = computed(() => cn('p-3 rounded-lg text-center', this.bg()));
  protected readonly valueClass = computed(() =>
    cn('text-2xl font-bold tabular-nums', this.text()),
  );
  protected readonly labelClass = computed(() => cn('text-xs mt-0.5', this.sub()));
}

@Component({
  selector: 'app-admin-ai-tagger-page',
  imports: [Badge, Button, Icon, Input, Label, TaggerMiniStat, TaggerStatCard, ...CARD],
  host: { class: 'block' },
  template: `
    <div class="max-w-3xl space-y-6">
      <!-- Header -->
      <div
        class="animate-fade-in-up flex items-start justify-between gap-4"
        style="animation-delay: 0ms; animation-fill-mode: both"
      >
        <div class="flex items-start gap-3">
          <!-- Brain icon with pulsing ring when running -->
          <div class="relative shrink-0">
            @if (isRunning()) {
              <div
                class="ring-pulse pointer-events-none absolute inset-0 rounded-xl bg-brand-400"
              ></div>
            }
            <div [class]="brainWrapClass()">
              <svg [appIcon]="Brain" [class]="brainIconClass()"></svg>
            </div>
          </div>
          <div>
            <h1 class="flex items-center gap-2 text-xl font-bold">
              AI Topic Tagger
              @if (isRunning()) {
                <span appBadge class="gap-1 border-0 bg-brand-100 text-xs text-brand-800">
                  <svg [appIcon]="Sparkles" class="h-3 w-3"></svg>
                  Running
                </span>
              }
            </h1>
            <p class="mt-0.5 text-sm text-muted-foreground">
              Classify questions with official SAT skill topics using AI
            </p>
          </div>
        </div>
        <button
          appButton
          variant="outline"
          size="sm"
          (click)="fetchPreview()"
          [disabled]="loadingPreview()"
        >
          <svg [appIcon]="RefreshCw" [class]="refreshIconClass()"></svg>
          Refresh
        </button>
      </div>

      <!-- Stats -->
      <div class="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        <app-tagger-stat-card
          label="Total Questions"
          [value]="preview()?.total_questions ?? 0"
          [icon]="Tag"
          colorClass="bg-slate-100 text-slate-600"
          [delay]="0"
          [loading]="statsLoading()"
        />
        <app-tagger-stat-card
          label="Already Tagged"
          [value]="preview()?.already_tagged ?? 0"
          [icon]="CheckCircle2"
          colorClass="bg-green-100 text-green-600"
          [delay]="60"
          [loading]="statsLoading()"
        />
        <app-tagger-stat-card
          label="Needs Tagging"
          [value]="preview()?.needs_tagging ?? 0"
          [icon]="Zap"
          colorClass="bg-amber-100 text-amber-600"
          [delay]="120"
          [loading]="statsLoading()"
        />
        <app-tagger-stat-card
          label="Invalid / Skipped"
          [value]="preview()?.invalid ?? 0"
          [icon]="XCircle"
          colorClass="bg-red-100 text-red-500"
          sub="missing text or domain"
          [delay]="180"
          [loading]="statsLoading()"
        />
        <app-tagger-stat-card
          label="Missing Images"
          [value]="preview()?.missing_images ?? 0"
          [icon]="ImageOff"
          colorClass="bg-brand-100 text-brand-600"
          sub="[IMAGE] placeholder found"
          [delay]="240"
          [loading]="statsLoading()"
        />
      </div>

      <!-- Config card -->
      <div class="animate-fade-in-up" style="animation-delay: 320ms; animation-fill-mode: both">
        <div appCard>
          <div appCardHeader class="pb-3">
            <h2 appCardTitle class="text-base">Start Tagging</h2>
            <p appCardDescription>
              The AI model reads each question and assigns the best-matching official SAT topic.
              Questions already tagged or missing text / domain are skipped automatically.
            </p>
          </div>
          <div appCardContent class="space-y-4">
            <div class="flex items-end gap-3">
              <div class="w-48 space-y-1.5">
                <label appLabel for="limit">Questions to process</label>
                <input
                  appInput
                  id="limit"
                  type="number"
                  min="1"
                  [value]="limit()"
                  (input)="limit.set($any($event.target).value)"
                  [placeholder]="limitPlaceholder()"
                  [disabled]="isRunning()"
                />
              </div>
              <button
                appButton
                (click)="start()"
                [disabled]="starting() || isRunning() || nothingToTag()"
                [class]="startButtonClass()"
              >
                @if (isRunning()) {
                  <svg [appIcon]="RefreshCw" class="mr-2 h-4 w-4 animate-spin"></svg>
                  Running…
                } @else {
                  <svg [appIcon]="Play" class="mr-2 h-4 w-4"></svg>
                  Start AI Tagging
                }
              </button>
            </div>

            @if ((preview()?.invalid ?? 0) > 0) {
              <div
                class="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800"
              >
                <svg [appIcon]="AlertTriangle" class="mt-0.5 h-4 w-4 shrink-0"></svg>
                <span>
                  <strong>{{ preview()?.invalid }} questions</strong> will be skipped — missing
                  question text or domain. Fix them in the question editor first.
                </span>
              </div>
            }

            @if (nothingToTag()) {
              <div
                class="flex items-center gap-2 rounded-lg border border-green-200 bg-green-50 p-3 text-sm text-green-800"
              >
                <svg [appIcon]="CheckCircle2" class="h-4 w-4 shrink-0"></svg>
                All questions are already tagged with official SAT topics.
              </div>
            }

            @if ((preview()?.missing_images ?? 0) > 0) {
              <div
                class="flex items-start gap-2 rounded-lg border border-brand-100 bg-brand-100/40 p-3 text-sm text-brand-800"
              >
                <svg [appIcon]="ImageOff" class="mt-0.5 h-4 w-4 shrink-0"></svg>
                <span>
                  <strong>{{ preview()?.missing_images }} questions</strong> contain an
                  <code class="rounded bg-brand-100 px-1 py-0.5 text-xs">[IMAGE]</code>
                  placeholder but have no photo uploaded. Go to the question editor and add the
                  image so students see it correctly.
                </span>
              </div>
            }
          </div>
        </div>
      </div>

      <!-- Progress card -->
      @if (isRunning() || hasRun()) {
        <div class="animate-fade-in-up" style="animation-fill-mode: both">
          <div appCard [class]="progressCardClass()">
            <div appCardHeader class="pb-3">
              <div class="flex items-center justify-between">
                <h2 appCardTitle class="text-base">Progress</h2>
                @if (isRunning()) {
                  <span appBadge class="border-0 bg-brand-100 text-brand-800">
                    <span
                      class="mr-1.5 inline-block h-2 w-2 animate-ping rounded-full bg-brand-600"
                    ></span>
                    Processing
                  </span>
                } @else {
                  <span appBadge class="border-0 bg-green-100 text-green-700">
                    <svg [appIcon]="CheckCircle2" class="mr-1 h-3.5 w-3.5"></svg>
                    Complete
                  </span>
                }
              </div>
            </div>
            <div appCardContent class="space-y-5">
              <!-- Progress bar -->
              <div class="space-y-2">
                <div class="flex justify-between text-sm">
                  <span class="text-muted-foreground">
                    {{ doneLabel() }} / {{ totalLabel() }} tagged
                  </span>
                  <span class="font-semibold tabular-nums">{{ progress() }}%</span>
                </div>
                <div class="h-3 w-full overflow-hidden rounded-full bg-muted">
                  <div [class]="barClass()" [style.width.%]="progress()"></div>
                </div>
              </div>

              <!-- Mini stats -->
              <div class="grid grid-cols-3 gap-3 text-sm">
                <app-tagger-mini-stat
                  label="Tagged"
                  [value]="status()?.done ?? 0"
                  bg="bg-green-50"
                  text="text-green-700"
                  sub="text-green-600"
                />
                <app-tagger-mini-stat
                  label="API errors"
                  [value]="status()?.errors ?? 0"
                  bg="bg-red-50"
                  text="text-red-700"
                  sub="text-red-600"
                />
                <app-tagger-mini-stat
                  label="Skipped"
                  [value]="status()?.skipped ?? 0"
                  bg="bg-amber-50"
                  text="text-amber-700"
                  sub="text-amber-600"
                />
              </div>

              @if (status()?.last_error; as lastError) {
                <div
                  class="break-all rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-600"
                >
                  <span class="font-medium">Last error: </span>{{ lastError }}
                </div>
              }
            </div>
          </div>
        </div>
      }
    </div>
  `,
  styles: [
    `
      @keyframes fadeInUp {
        from {
          opacity: 0;
          transform: translateY(14px);
        }
        to {
          opacity: 1;
          transform: translateY(0);
        }
      }
      .animate-fade-in-up {
        animation: fadeInUp 0.4s ease both;
      }
      @keyframes shimmer {
        0% {
          background-position: -400px 0;
        }
        100% {
          background-position: 400px 0;
        }
      }
      .shimmer-bar {
        background: linear-gradient(
          90deg,
          var(--shimmer-from, #00356b) 0%,
          #4a90d9 50%,
          var(--shimmer-from, #00356b) 100%
        );
        background-size: 400px 100%;
        animation: shimmer 1.5s infinite linear;
      }
      @keyframes ringPulse {
        0% {
          transform: scale(1);
          opacity: 0.6;
        }
        100% {
          transform: scale(1.9);
          opacity: 0;
        }
      }
      .ring-pulse {
        animation: ringPulse 1.4s ease-out infinite;
      }
      @keyframes countBounce {
        0% {
          transform: scale(1);
        }
        40% {
          transform: scale(1.15);
        }
        100% {
          transform: scale(1);
        }
      }
      .count-bounce {
        animation: countBounce 0.35s ease;
      }
    `,
  ],
})
export class AdminAiTaggerPage {
  private readonly api = inject(ApiClient);
  private readonly toast = inject(ToastService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly AlertTriangle = AlertTriangle;
  protected readonly Brain = Brain;
  protected readonly CheckCircle2 = CheckCircle2;
  protected readonly ImageOff = ImageOff;
  protected readonly Play = Play;
  protected readonly RefreshCw = RefreshCw;
  protected readonly Sparkles = Sparkles;
  protected readonly Tag = Tag;
  protected readonly XCircle = XCircle;
  protected readonly Zap = Zap;

  protected readonly preview = signal<PreviewData | null>(null);
  protected readonly status = signal<StatusData | null>(null);
  protected readonly limit = signal('');
  protected readonly starting = signal(false);
  protected readonly loadingPreview = signal(false);

  private pollTimer: ReturnType<typeof setInterval> | undefined;

  protected readonly isRunning = computed(() => this.status()?.running ?? false);
  protected readonly hasRun = computed(() => {
    const s = this.status();
    return !!(s && !s.running && s.total > 0);
  });
  protected readonly nothingToTag = computed(
    () => !this.isRunning() && this.preview()?.needs_tagging === 0,
  );
  protected readonly progress = computed(() => {
    const s = this.status();
    return s && s.total > 0 ? Math.round((s.done / s.total) * 100) : 0;
  });
  protected readonly statsLoading = computed(() => this.loadingPreview() && !this.preview());
  protected readonly limitPlaceholder = computed(
    () => `All (${this.preview()?.needs_tagging ?? '?'})`,
  );
  protected readonly doneLabel = computed(() => (this.status()?.done ?? 0).toLocaleString());
  protected readonly totalLabel = computed(() => (this.status()?.total ?? 0).toLocaleString());

  protected readonly brainWrapClass = computed(() =>
    cn(
      'p-2.5 rounded-xl transition-colors duration-500',
      this.isRunning() ? 'bg-brand-800 text-white shadow-lg shadow-brand-400' : 'bg-brand-100 text-brand-600',
    ),
  );
  protected readonly brainIconClass = computed(() =>
    cn('w-6 h-6', this.isRunning() && 'animate-pulse'),
  );
  protected readonly refreshIconClass = computed(() =>
    cn('w-4 h-4 mr-2', this.loadingPreview() && 'animate-spin'),
  );
  protected readonly startButtonClass = computed(() =>
    cn(
      'btn-premium transition-transform active:scale-95',
      !this.isRunning() && !this.nothingToTag() && 'hover:scale-[1.03]',
    ),
  );
  protected readonly progressCardClass = computed(() =>
    cn(this.isRunning() && 'border-brand-100 shadow-md shadow-brand-100'),
  );
  protected readonly barClass = computed(() =>
    cn(
      'h-full rounded-full transition-all duration-700',
      this.isRunning() ? 'shimmer-bar' : 'bg-brand-600',
    ),
  );

  constructor() {
    this.fetchPreview();
    this.fetchStatus();
    this.destroyRef.onDestroy(() => this.stopPolling());
  }

  protected fetchPreview(): void {
    this.loadingPreview.set(true);
    this.api
      .post<PreviewData>('/admin/retag-questions/preview')
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (data) => {
          this.preview.set(data);
          this.loadingPreview.set(false);
        },
        error: () => {
          this.loadingPreview.set(false);
          this.toast.toast({ title: 'Failed to load stats', variant: 'destructive' });
        },
      });
  }

  /** React swallowed status errors entirely — a failed poll just leaves the old numbers up. */
  private fetchStatus(): void {
    this.api
      .get<StatusData>('/admin/retag-questions/status')
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (data) => {
          this.status.set(data);
          if (data.running) this.startPolling();
        },
        error: () => undefined,
      });
  }

  /** The 2-second poll, stopped the moment the server says the run is over. */
  private startPolling(): void {
    if (this.pollTimer !== undefined) return;
    this.pollTimer = setInterval(() => {
      this.api
        .get<StatusData>('/admin/retag-questions/status')
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe({
          next: (data) => {
            this.status.set(data);
            if (!data.running) {
              this.stopPolling();
              this.fetchPreview();
              this.toast.toast({
                title: 'AI tagging complete!',
                description: `Tagged ${data.done} questions successfully.`,
              });
            }
          },
          error: () => undefined,
        });
    }, 2000);
  }

  private stopPolling(): void {
    if (this.pollTimer !== undefined) clearInterval(this.pollTimer);
    this.pollTimer = undefined;
  }

  protected start(): void {
    this.starting.set(true);
    const limit = this.limit();
    this.api
      .post<{ message: string; status: StatusData }>('/admin/retag-questions', {
        limit: limit ? parseInt(limit, 10) : null,
      })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (response) => {
          this.starting.set(false);
          this.status.set(response.status);
          if (response.status.running) this.startPolling();
          this.toast.toast({
            title: 'AI tagger started',
            description: 'Processing questions in background…',
          });
        },
        error: (err: unknown) => {
          this.starting.set(false);
          this.toast.toast({
            title: 'Failed to start',
            description: apiErrorMessage(err, 'Unknown error'),
            variant: 'destructive',
          });
        },
      });
  }
}

import { Component, DestroyRef, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ArrowLeft, ChevronRight, ClipboardList } from 'lucide';
import { Icon } from '@ui';
import {
  HomeworkStatsService,
  type GroupHomeworkTopic,
  type HomeworkStatsResponse,
} from '@core/homework';
import { apiErrorMessage } from '@core/api/api-error';
import { cn } from '@lib/utils';
import { HomeworkStatsTable } from '../shared/homework-stats-table';

interface CourseGroup {
  course_id: number;
  course_title: string;
  topics: GroupHomeworkTopic[];
}

/**
 * The group's homework, one row per homework topic its courses carry, with how many members
 * have done it, passed it and their average. Opening a topic shows its per-question table,
 * counted over this group's members only.
 */
@Component({
  selector: 'app-group-homework-tab',
  imports: [Icon, HomeworkStatsTable],
  template: `
    @if (selected(); as topic) {
      <div class="space-y-4">
        <div class="flex flex-wrap items-center gap-3">
          <button
            type="button"
            class="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm hover:bg-muted"
            (click)="back()"
          >
            <svg [appIcon]="ArrowLeft" class="h-4 w-4"></svg>
            All homework
          </button>
          <div class="min-w-0">
            <p class="truncate text-sm font-semibold">{{ topic.topic_title }}</p>
            <p class="truncate text-xs text-muted-foreground">{{ topic.course_title }}</p>
          </div>
        </div>

        @if (statsLoading()) {
          <div class="space-y-2">
            <div class="h-20 animate-pulse rounded-xl bg-muted"></div>
            @for (i of [1, 2, 3, 4]; track i) {
              <div class="h-12 animate-pulse rounded-xl bg-muted"></div>
            }
          </div>
        } @else if (statsError(); as err) {
          <div class="rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-500/40 dark:bg-red-500/10 dark:text-red-300">
            {{ err }}
            <button type="button" class="ml-2 font-medium underline" (click)="openTopic(topic)">Try again</button>
          </div>
        } @else if (stats(); as s) {
          <app-homework-stats-table [stats]="s" />
        }
      </div>
    } @else if (isLoading()) {
      <div class="space-y-2">
        @for (i of [1, 2, 3]; track i) {
          <div class="h-16 animate-pulse rounded-xl bg-muted"></div>
        }
      </div>
    } @else if (loadError(); as err) {
      <div class="rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-500/40 dark:bg-red-500/10 dark:text-red-300">
        {{ err }}
        <button type="button" class="ml-2 font-medium underline" (click)="load()">Try again</button>
      </div>
    } @else if (courses().length === 0) {
      <div class="rounded-xl border-2 border-dashed py-10 text-center text-sm text-muted-foreground">
        <svg [appIcon]="ClipboardList" class="mx-auto mb-2 h-7 w-7 opacity-40"></svg>
        None of this group's courses has homework yet.
      </div>
    } @else {
      <div class="space-y-5">
        <p class="text-xs text-muted-foreground">
          {{ members() }} {{ members() === 1 ? 'member' : 'members' }} · passed means a best score of 70% or more
        </p>
        @for (course of courses(); track course.course_id) {
          <section class="space-y-2">
            <h3 class="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{{ course.course_title }}</h3>
            <div class="divide-y overflow-hidden rounded-xl border bg-card">
              @for (t of course.topics; track t.topic_id) {
                <button
                  type="button"
                  class="flex w-full items-center gap-4 px-4 py-3 text-left hover:bg-muted/50"
                  (click)="openTopic(t)"
                >
                  <div class="min-w-0 flex-1">
                    <p class="truncate text-sm font-medium">{{ t.topic_title }}</p>
                    <p class="text-xs text-muted-foreground">
                      {{ t.pool_size }} {{ t.pool_size === 1 ? 'question' : 'questions' }}
                      @if (t.last_completed_at) {
                        · last done {{ formatDate(t.last_completed_at) }}
                      }
                    </p>
                  </div>
                  <div class="hidden w-40 sm:block">
                    <div class="flex justify-between text-[11px] text-muted-foreground">
                      <span>Done</span>
                      <span class="tabular-nums">{{ t.students_done }}/{{ members() }}</span>
                    </div>
                    <div class="mt-1 h-1.5 overflow-hidden rounded-full bg-muted">
                      <div class="h-full rounded-full bg-brand-600" [style.width.%]="donePct(t)"></div>
                    </div>
                  </div>
                  <div class="w-16 text-right">
                    <p class="text-[11px] text-muted-foreground">Passed</p>
                    <p class="text-sm font-semibold tabular-nums">{{ t.students_passed }}</p>
                  </div>
                  <div class="w-16 text-right">
                    <p class="text-[11px] text-muted-foreground">Average</p>
                    <p [class]="avgClass(t.avg_pct)">{{ t.avg_pct === null ? '—' : t.avg_pct + '%' }}</p>
                  </div>
                  <svg [appIcon]="ChevronRight" class="h-4 w-4 shrink-0 text-muted-foreground"></svg>
                </button>
              }
            </div>
          </section>
        }
      </div>
    }
  `,
})
export class GroupHomeworkTab {
  private readonly homework = inject(HomeworkStatsService);
  private readonly destroyRef = inject(DestroyRef);

  readonly groupId = input.required<number>();

  protected readonly ArrowLeft = ArrowLeft;
  protected readonly ChevronRight = ChevronRight;
  protected readonly ClipboardList = ClipboardList;

  private readonly topics = signal<GroupHomeworkTopic[]>([]);
  protected readonly members = signal(0);
  protected readonly isLoading = signal(true);
  protected readonly loadError = signal<string | null>(null);

  protected readonly selected = signal<GroupHomeworkTopic | null>(null);
  protected readonly stats = signal<HomeworkStatsResponse | null>(null);
  protected readonly statsLoading = signal(false);
  protected readonly statsError = signal<string | null>(null);
  private statsSeq = 0;

  protected readonly courses = computed<CourseGroup[]>(() => {
    const out: CourseGroup[] = [];
    const byId = new Map<number, CourseGroup>();
    for (const t of this.topics()) {
      let g = byId.get(t.course_id);
      if (!g) {
        g = { course_id: t.course_id, course_title: t.course_title, topics: [] };
        byId.set(t.course_id, g);
        out.push(g);
      }
      g.topics.push(t);
    }
    return out;
  });

  constructor() {
    effect(() => {
      this.groupId();
      untracked(() => {
        this.selected.set(null);
        this.load();
      });
    });
  }

  protected load(): void {
    this.isLoading.set(true);
    this.loadError.set(null);
    this.homework
      .groupTopics(this.groupId())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (res) => {
          this.topics.set(res.topics);
          this.members.set(res.members);
          this.isLoading.set(false);
        },
        error: (err: unknown) => {
          this.topics.set([]);
          this.loadError.set(apiErrorMessage(err, 'Could not load the homework list.'));
          this.isLoading.set(false);
        },
      });
  }

  protected openTopic(t: GroupHomeworkTopic): void {
    const seq = ++this.statsSeq;
    this.selected.set(t);
    this.stats.set(null);
    this.statsError.set(null);
    this.statsLoading.set(true);
    this.homework
      .groupTopicStats(this.groupId(), t.topic_id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (res) => {
          if (seq !== this.statsSeq) return;
          this.stats.set(res);
          this.statsLoading.set(false);
        },
        error: (err: unknown) => {
          if (seq !== this.statsSeq) return;
          this.statsError.set(apiErrorMessage(err, 'Could not load this homework.'));
          this.statsLoading.set(false);
        },
      });
  }

  protected back(): void {
    this.statsSeq++;
    this.selected.set(null);
    this.stats.set(null);
  }

  protected donePct(t: GroupHomeworkTopic): number {
    const m = this.members();
    return m > 0 ? Math.min(100, Math.round((t.students_done / m) * 100)) : 0;
  }

  protected avgClass(pct: number | null): string {
    return cn(
      'text-sm font-semibold tabular-nums',
      pct === null ? 'text-muted-foreground' : pct >= 70 ? 'text-emerald-600' : pct >= 40 ? 'text-amber-600' : 'text-red-600',
    );
  }

  protected formatDate(iso: string): string {
    return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  }
}

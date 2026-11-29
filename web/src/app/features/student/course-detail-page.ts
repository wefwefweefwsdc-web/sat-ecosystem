import {
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronUp,
  Clock,
  Lock,
  PenLine,
  PlayCircle,
  Send,
  TriangleAlert,
} from 'lucide';
import { Button, Icon, ToastService } from '@ui';
import { AuthStore } from '@core/auth';
import { CourseService, type CourseDetail, type StudentUnitTest, type TopicDetail } from '@core/courses';
import { UpgradeModal } from './upgrade-modal';
import { UnitTestCard } from './unit-test-card';

/** Port of frontend/src/pages/student/CourseDetailPage.tsx. */

const TELEGRAM_HANDLE = '@satislomxonadmin';

/** The lesson list + homework button that React fetched inside each open topic. */
@Component({
  selector: 'app-topic-content',
  imports: [RouterLink, Button, Icon],
  template: `
    @if (isLoading()) {
      <div class="border-t px-5 py-4">
        <div class="animate-pulse space-y-2">
          <div class="h-4 w-2/3 rounded bg-muted"></div>
          <div class="h-4 w-1/2 rounded bg-muted"></div>
        </div>
      </div>
    } @else {
      <div class="space-y-3 border-t px-5 py-4">
        @if (lessons().length > 0) {
          <div class="space-y-1">
            @for (lesson of lessons(); track lesson.id) {
              @if (lesson.is_locked) {
                <div
                  class="relative flex items-center gap-3 overflow-hidden rounded-lg border border-dashed border-muted p-3"
                >
                  <div class="absolute inset-0 bg-background/50 backdrop-blur-[2px]"></div>
                  <svg
                    [appIcon]="Lock"
                    class="relative z-10 h-5 w-5 flex-shrink-0 text-muted-foreground"
                  ></svg>
                  <div class="relative z-10 min-w-0 flex-1">
                    <p class="select-none truncate text-sm font-medium blur-sm">
                      {{ lesson.title }}
                    </p>
                    <button
                      type="button"
                      (click)="upgrade.emit()"
                      class="mt-0.5 text-left text-xs text-primary hover:underline"
                    >
                      Rejani yangilash →
                    </button>
                  </div>
                </div>
              } @else if (!lesson.is_accessible) {
                <div
                  class="flex items-center gap-3 rounded-lg bg-muted/20 p-3 opacity-60"
                  title="Complete the previous lesson first"
                >
                  <svg [appIcon]="Lock" class="h-5 w-5 flex-shrink-0 text-muted-foreground"></svg>
                  <div class="min-w-0 flex-1">
                    <p class="truncate text-sm font-medium text-muted-foreground">
                      {{ lesson.title }}
                    </p>
                    <p class="mt-0.5 text-xs text-muted-foreground">
                      Complete the previous lesson first
                    </p>
                  </div>
                </div>
              } @else {
                <a
                  [routerLink]="['/courses', courseId(), 'topics', topicId(), 'lessons', lesson.id]"
                  class="group flex items-center gap-3 rounded-xl border border-transparent bg-muted/20 p-4 transition-colors hover:border-primary/20 hover:bg-primary/5"
                >
                  @if (lesson.is_completed) {
                    <svg
                      [appIcon]="CheckCircle2"
                      class="h-5 w-5 flex-shrink-0 text-green-500"
                    ></svg>
                  } @else {
                    <svg [appIcon]="PlayCircle" class="h-5 w-5 flex-shrink-0 text-primary"></svg>
                  }
                  <div class="min-w-0 flex-1">
                    <p
                      [class]="
                        'truncate text-sm font-medium transition-colors group-hover:text-primary' +
                        (lesson.is_completed ? ' text-muted-foreground' : '')
                      "
                    >
                      {{ lesson.title }}
                    </p>
                    @if (lesson.duration_minutes) {
                      <p class="flex items-center gap-1 text-xs text-muted-foreground">
                        <svg [appIcon]="Clock" class="h-3 w-3"></svg>
                        {{ lesson.duration_minutes }} min
                      </p>
                    }
                  </div>
                  @if (lesson.is_completed) {
                    <span class="flex-shrink-0 text-xs font-medium text-green-600">Done</span>
                  }
                </a>
              }
            }
          </div>
        } @else {
          <p class="text-sm italic text-muted-foreground">No lessons yet.</p>
        }

        @if (poolCount() > 0) {
          <div class="border-t pt-2">
            @if (isEnrolled() && !allLessonsLocked()) {
              <button
                appButton
                class="w-full gap-2"
                [disabled]="startingHW()"
                (click)="startHW.emit()"
              >
                <svg [appIcon]="PenLine" class="h-4 w-4"></svg>
                {{
                  startingHW()
                    ? 'Starting...'
                    : 'Start Homework (' + homeworkCount() + ' questions)'
                }}
              </button>
            } @else {
              <div
                class="flex items-center gap-3 rounded-lg bg-muted/40 p-3 text-sm text-muted-foreground"
              >
                <svg [appIcon]="Lock" class="h-4 w-4 flex-shrink-0"></svg>
                @if (allLessonsLocked()) {
                  <span>Homework locked — your teacher has not unlocked this lesson yet</span>
                } @else {
                  <span
                    >Homework requires full access — write to
                    <span class="font-semibold text-primary">{{ telegramHandle }}</span></span
                  >
                }
              </div>
            }
          </div>
        }
      </div>
    }
  `,
  host: { class: 'contents' },
})
export class TopicContent {
  readonly courseId = input.required<number>();
  readonly topicId = input.required<number>();
  readonly poolCount = input.required<number>();
  readonly isEnrolled = input.required<boolean>();
  readonly startingHW = input(false);
  readonly startHW = output<void>();
  readonly upgrade = output<void>();

  private readonly api = inject(CourseService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly Lock = Lock;
  protected readonly Clock = Clock;
  protected readonly PenLine = PenLine;
  protected readonly PlayCircle = PlayCircle;
  protected readonly CheckCircle2 = CheckCircle2;
  protected readonly telegramHandle = TELEGRAM_HANDLE;

  protected readonly isLoading = signal(true);
  private readonly topic = signal<TopicDetail | null>(null);
  protected readonly lessons = computed(() => this.topic()?.lessons ?? []);
  protected readonly allLessonsLocked = computed(() => {
    const lessons = this.lessons();
    return lessons.length > 0 && lessons.every((l) => l.is_locked);
  });
  protected readonly homeworkCount = computed(() => Math.min(20, this.poolCount()));

  constructor() {
    // Inputs are only bound after the constructor runs, so the fetch lives in an effect.
    // It re-runs if the ids change, which is what React's useQuery key did.
    effect(() => {
      const courseId = this.courseId();
      const topicId = this.topicId();
      this.isLoading.set(true);
      this.api
        .getTopic(courseId, topicId)
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe({
          next: (topic) => {
            this.topic.set(topic);
            this.isLoading.set(false);
          },
          error: () => this.isLoading.set(false),
        });
    });
  }
}

@Component({
  selector: 'app-course-detail-page',
  imports: [Button, Icon, TopicContent, UpgradeModal, UnitTestCard],
  template: `
    @if (isLoading()) {
      <div class="flex min-h-[300px] items-center justify-center">
        <div class="h-8 w-8 animate-spin rounded-full border-b-2 border-primary"></div>
      </div>
    } @else if (course(); as course) {
      <div class="mx-auto max-w-3xl space-y-4 sm:space-y-6">
        <div class="flex items-center gap-2">
          <button appButton variant="ghost" size="sm" (click)="back()">
            <svg [appIcon]="ChevronLeft" class="mr-1 h-4 w-4"></svg>
            Back
          </button>
        </div>

        <!-- Header -->
        <div class="relative overflow-hidden rounded-3xl p-6 text-white shadow-lg sm:p-10" [style.background]="course.cover_color">
          <div class="pointer-events-none absolute -right-16 -top-20 h-64 w-64 rounded-full border-[32px] border-white/10" aria-hidden="true"></div>
          <p class="mb-4 text-xs font-semibold uppercase tracking-[.2em] opacity-80">Your learning path</p>
          <h1 class="relative text-3xl font-bold sm:text-4xl">{{ course.title }}</h1>
          @if (course.description) {
            <p class="mt-2 opacity-80">{{ course.description }}</p>
          }
          <div class="relative mt-6 flex flex-wrap gap-3 text-sm"><span class="rounded-full bg-black/15 px-4 py-2">{{ course.topic_count }} topics</span><span class="rounded-full bg-black/15 px-4 py-2">Video lessons + guided practice</span></div>
        </div>

        <!-- Telegram CTA banner if not enrolled -->
        @if (!course.is_enrolled) {
          <a
            href="https://t.me/satislomxonadmin"
            target="_blank"
            rel="noopener noreferrer"
            class="group flex cursor-pointer items-center gap-4 rounded-xl border border-[#2AABEE]/30 bg-[#2AABEE]/8 p-4 transition-colors hover:bg-[#2AABEE]/15"
          >
            <div
              class="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-full bg-[#2AABEE] transition-transform group-hover:scale-105"
            >
              <svg [appIcon]="Send" class="h-5 w-5 text-white"></svg>
            </div>
            <div class="min-w-0 flex-1">
              <p class="text-sm font-semibold text-[#1a8fc1]">Get full access to all lessons</p>
              <p class="mt-0.5 text-xs text-muted-foreground">
                Tap to write to
                <span class="font-semibold text-[#1a8fc1]">{{ telegramHandle }}</span> on Telegram
              </p>
            </div>
            <span
              class="whitespace-nowrap text-xs font-semibold text-[#2AABEE] opacity-70 transition-opacity group-hover:opacity-100"
            >
              Open Telegram →
            </span>
          </a>
        }

        <div class="grid grid-cols-3 gap-2 sm:gap-4">
          <div class="rounded-2xl border bg-card p-4"><span class="text-xs font-semibold text-primary">01 / LEARN</span><p class="mt-2 text-sm font-medium">Watch &amp; understand</p></div>
          <div class="rounded-2xl border bg-card p-4"><span class="text-xs font-semibold text-primary">02 / PRACTICE</span><p class="mt-2 text-sm font-medium">Apply the method</p></div>
          <div class="rounded-2xl border bg-card p-4"><span class="text-xs font-semibold text-primary">03 / GROW</span><p class="mt-2 text-sm font-medium">Unlock your next topic</p></div>
        </div>
        <div><h2 class="text-xl font-bold">Your course roadmap</h2><p class="mt-1 text-sm text-muted-foreground">One topic at a time. Open a chapter to explore lessons and practice.</p></div>
        <!-- Topics -->
        <div class="space-y-3">
          @for (topic of course.topics; track topic.id; let idx = $index) {
            @let isOpen = openTopics().has(topic.id);
            @let locked = topic.is_accessible === false;
            @let paywallLocked = topic.is_paywall_locked === true;
            @let behind = !locked && !paywallLocked && behindAt(course.topics, idx);
            <div
              [class]="
                'overflow-hidden rounded-2xl border shadow-sm transition-shadow hover:shadow-md' +
                (behind
                  ? ' border-amber-300 bg-amber-50 dark:border-amber-700/60 dark:bg-amber-950/30'
                  : ' bg-card') +
                (locked && !paywallLocked ? ' opacity-60' : '')
              "
            >
              @if (paywallLocked) {
                <!-- Paywall — blurred row with Telegram CTA -->
                <div class="relative flex items-center justify-between overflow-hidden px-5 py-4">
                  <div class="absolute inset-0 bg-background/50 backdrop-blur-[2px]"></div>
                  <div class="relative z-10 flex items-center gap-3">
                    <span
                      class="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-full bg-muted text-sm font-bold text-muted-foreground"
                    >
                      <svg [appIcon]="Lock" class="h-3.5 w-3.5"></svg>
                    </span>
                    <div>
                      <p class="select-none font-semibold blur-sm">{{ topic.title }}</p>
                      <button
                        type="button"
                        (click)="upgradeOpen.set(true)"
                        class="text-left text-xs text-primary hover:underline"
                      >
                        Rejani yangilash →
                      </button>
                    </div>
                  </div>
                </div>
              } @else {
                <button
                  type="button"
                  [class]="
                    'flex w-full items-center justify-between px-5 py-4 text-left transition-colors' +
                    (locked ? ' cursor-not-allowed' : ' hover:bg-muted/50')
                  "
                  (click)="locked ? null : toggleTopic(topic.id)"
                  [attr.title]="locked ? lockReason(course.topics, idx) : null"
                >
                  <div class="flex items-center gap-3">
                    <span
                      [class]="
                        'flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-full text-sm font-bold ' +
                        (locked ? 'bg-muted text-muted-foreground' : 'bg-primary/10 text-primary')
                      "
                    >
                      @if (locked) {
                        <svg [appIcon]="Lock" class="h-3.5 w-3.5"></svg>
                      } @else {
                        {{ idx + 1 }}
                      }
                    </span>
                    <div>
                      <p class="font-semibold">{{ topic.title }}</p>
                      <p class="text-xs text-muted-foreground">
                        {{
                          locked
                            ? lockReason(course.topics, idx)
                            : topic.lesson_count +
                              ' lessons · ' +
                              topic.pool_count +
                              ' homework questions'
                        }}
                      </p>
                      @if (behind) {
                        <p
                          class="mt-1 flex items-start gap-1 text-xs font-medium text-amber-800 dark:text-amber-300"
                        >
                          <svg [appIcon]="TriangleAlert" class="mt-px h-3.5 w-3.5 shrink-0"></svg>
                          <span>{{ behindNote(topic) }}</span>
                        </p>
                      }
                      @if (!locked && topic.opened_below_pass) {
                        <p class="mt-1 text-[11px] text-muted-foreground">Opened by your teacher</p>
                      }
                    </div>
                  </div>
                  @if (!locked) {
                    @if (isOpen) {
                      <svg [appIcon]="ChevronUp" class="h-4 w-4 text-muted-foreground"></svg>
                    } @else {
                      <svg [appIcon]="ChevronDown" class="h-4 w-4 text-muted-foreground"></svg>
                    }
                  }
                </button>
              }

              @if (isOpen && !locked) {
                <div class="animate-fade-in">
                  <app-topic-content
                    [courseId]="courseIdNum()"
                    [topicId]="topic.id"
                    [poolCount]="topic.pool_count"
                    [isEnrolled]="course.is_enrolled || !topic.is_paywall_locked"
                    [startingHW]="startingHW()"
                    (startHW)="startHomework(topic.id)"
                    (upgrade)="upgradeOpen.set(true)"
                  />
                </div>
              }
            </div>
            @for (ut of unitTestsAfter().get(topic.id) ?? []; track ut.id) {
              <app-unit-test-card [test]="ut" [number]="unitTestNumber().get(ut.id) ?? null" />
            }
          }
        </div>

        <app-upgrade-modal [(open)]="upgradeOpen" />
      </div>
    } @else {
      <p class="mt-16 text-center text-muted-foreground">Course not found.</p>
    }
  `,
  host: { class: 'contents' },
})
export class CourseDetailPage {
  /** Bound from the route by withComponentInputBinding(). */
  readonly courseId = input.required<string>();

  private readonly api = inject(CourseService);
  private readonly router = inject(Router);
  private readonly toasts = inject(ToastService);
  private readonly auth = inject(AuthStore);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly ChevronLeft = ChevronLeft;
  protected readonly ChevronUp = ChevronUp;
  protected readonly ChevronDown = ChevronDown;
  protected readonly Lock = Lock;
  protected readonly Send = Send;
  protected readonly TriangleAlert = TriangleAlert;
  protected readonly telegramHandle = TELEGRAM_HANDLE;
  protected readonly lockedHint = "Score 70% or higher on the previous topic's homework to unlock";

  /**
   * Why a topic is shut: the 70% gate is on the topic right before it in this pupil's walk,
   * which in a custom order is not the one with the number before it, so name it and say how
   * close they are.
   */
  protected lockReason(topics: CourseDetail['topics'], idx: number): string {
    const prev = idx > 0 ? topics[idx - 1] : undefined;
    if (!prev) return this.lockedHint;
    const best = prev.homework_best_pct;
    const progress =
      best === undefined ? '' : best === null ? ' · not done yet' : ' · your best: ' + best + '%';
    return 'Get 70%+ on "' + prev.title + '" homework to unlock' + progress;
  }

  /**
   * The topic before one a teacher opened early: open, but this pupil is still under 70% on its
   * homework. Highlighted so they go back to it.
   */
  protected behindAt(topics: CourseDetail['topics'], idx: number): boolean {
    return topics[idx + 1]?.opened_below_pass === true;
  }

  protected behindNote(topic: CourseDetail['topics'][number]): string {
    const best = topic.homework_best_pct;
    const score = best === null || best === undefined ? 'not done yet' : 'your best: ' + best + '%';
    return 'Homework under 70% (' + score + '). Your teacher opened the next topic — finish this one too.';
  }

  protected readonly isLoading = signal(true);
  protected readonly course = signal<CourseDetail | null>(null);
  protected readonly openTopics = signal<Set<number>>(new Set());
  protected readonly upgradeOpen = signal(false);
  protected readonly startingHW = signal(false);

  protected readonly courseIdNum = computed(() => Number(this.courseId()));

  /** Each unit test goes after the topic that holds the lesson it follows, in lesson order. */
  protected readonly unitTestsAfter = computed(() => {
    const byTopic = new Map<number, StudentUnitTest[]>();
    for (const ut of this.course()?.unit_tests ?? []) {
      byTopic.set(ut.topic_id, [...(byTopic.get(ut.topic_id) ?? []), ut]);
    }
    return byTopic;
  });

  /** "Unit test 1, 2, …" down the page: the server sends them in lesson order. */
  protected readonly unitTestNumber = computed(
    () => new Map((this.course()?.unit_tests ?? []).map((ut, i) => [ut.id, i + 1])),
  );

  constructor() {
    // The route param arrives after construction, so the load waits for an effect.
    effect(() => {
      const courseId = this.courseIdNum();
      this.isLoading.set(true);
      this.api
        .getCourse(courseId)
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe({
          next: (course) => {
            // A blurred card cannot be clicked, but its URL can still be typed or bookmarked
            // from before the flag was set. Admins are let through so they can preview.
            if (course.coming_soon && this.auth.role() !== 'admin') {
              this.toasts.toast({ title: 'Tez kunda' });
              void this.router.navigate(['/courses']);
              return;
            }
            this.course.set(course);
            this.isLoading.set(false);
          },
          error: () => this.isLoading.set(false),
        });
    });
  }

  protected back(): void {
    void this.router.navigate(['/courses']);
  }

  protected toggleTopic(topicId: number): void {
    this.openTopics.update((prev) => {
      const next = new Set(prev);
      if (next.has(topicId)) next.delete(topicId);
      else next.add(topicId);
      return next;
    });
  }

  protected startHomework(topicId: number): void {
    this.startingHW.set(true);
    this.api
      .startHomework(this.courseIdNum(), topicId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (data) => {
          this.startingHW.set(false);
          void this.router.navigate(
            ['/courses', this.courseId(), 'topics', data.topic_id, 'homework'],
            { state: { attemptId: data.attempt_id, questionIds: data.question_ids } },
          );
        },
        error: () => {
          this.startingHW.set(false);
          this.toasts.toast({ title: 'Failed to start homework', variant: 'destructive' });
        },
      });
  }
}

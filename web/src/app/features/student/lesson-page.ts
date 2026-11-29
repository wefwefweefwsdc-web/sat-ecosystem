import { AuthStore } from '@core/auth';
import { Component, DestroyRef, computed, effect, inject, input, signal } from '@angular/core';
import { Router } from '@angular/router';
import { DomSanitizer, type SafeResourceUrl } from '@angular/platform-browser';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ChevronLeft, ChevronRight, Clock, Lock, Send } from 'lucide';
import { Button, Icon } from '@ui';
import { CourseService, type LessonResponse, type TopicDetail } from '@core/courses';

/**
 * Port of frontend/src/pages/student/LessonPage.tsx.
 *
 * The one Angular-specific step: an iframe `src` has to be marked safe explicitly, so the
 * embed URL goes through DomSanitizer.bypassSecurityTrustResourceUrl after it is built.
 */

const TELEGRAM_HANDLE = '@satislomxonadmin';

function getYouTubeEmbedUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    let videoId: string | null = null;
    if (parsed.hostname.includes('youtu.be')) {
      videoId = parsed.pathname.slice(1).split('/')[0] || null;
    } else if (parsed.hostname.includes('youtube.com')) {
      if (parsed.pathname.startsWith('/embed/')) {
        videoId = parsed.pathname.split('/embed/')[1]?.split('/')[0] || null;
      } else if (parsed.pathname.startsWith('/shorts/')) {
        videoId = parsed.pathname.split('/shorts/')[1]?.split('/')[0] || null;
      } else {
        videoId = parsed.searchParams.get('v');
      }
    }
    if (!videoId) return null;
    const t = parsed.searchParams.get('t') || parsed.searchParams.get('start');
    return `https://www.youtube.com/embed/${videoId}${t ? `?start=${t}` : ''}`;
  } catch {
    return null;
  }
}

@Component({
  selector: 'app-lesson-page',
  imports: [Button, Icon],
  template: `
    @if (isLoading()) {
      <div class="flex min-h-[300px] items-center justify-center">
        <div class="h-8 w-8 animate-spin rounded-full border-b-2 border-primary"></div>
      </div>
    } @else if (lesson(); as lesson) {
      @if (lesson.is_locked) {
        <!-- Telegram paywall -->
        <div class="mx-auto max-w-2xl space-y-6">
          <button appButton variant="ghost" size="sm" (click)="backToCourse()">
            <svg [appIcon]="ChevronLeft" class="mr-1 h-4 w-4"></svg>
            Back to course
          </button>
          <div class="flex flex-col items-center gap-4 rounded-2xl border bg-card p-10 text-center">
            <div class="flex h-16 w-16 items-center justify-center rounded-full bg-primary/10">
              <svg [appIcon]="Lock" class="h-8 w-8 text-primary"></svg>
            </div>
            <h2 class="text-xl font-bold">{{ lesson.title }}</h2>
            <p class="max-w-sm text-muted-foreground">
              This lesson requires full course access. Write to
              <span class="font-semibold text-primary">{{ telegramHandle }}</span> on Telegram to
              unlock all lessons.
            </p>
            <a
              href="https://t.me/satislomxonadmin"
              target="_blank"
              rel="noopener noreferrer"
              class="inline-flex items-center gap-2 rounded-xl bg-[#2AABEE] px-6 py-3 font-semibold text-white transition-colors hover:bg-[#229ED9]"
            >
              <svg [appIcon]="Send" class="h-4 w-4"></svg>
              Write on Telegram
            </a>
          </div>
        </div>
      } @else {
        <div class="mx-auto max-w-5xl space-y-6">
          <button appButton variant="ghost" size="sm" (click)="backToCourse()">
            <svg [appIcon]="ChevronLeft" class="mr-1 h-4 w-4"></svg>
            Back to course
          </button>

          <div class="rounded-3xl border bg-gradient-to-br from-primary/10 via-card to-card p-6 sm:p-8">
            <p class="mb-3 text-xs font-semibold uppercase tracking-[.2em] text-primary">Lesson {{ lessonIndex() + 1 }} of {{ lessons().length }}</p>
            <h1 class="text-2xl font-bold sm:text-3xl">{{ lesson.title }}</h1>
            @if (lesson.duration_minutes) {
              <p class="mt-1 flex items-center gap-1 text-sm text-muted-foreground">
                <svg [appIcon]="Clock" class="h-4 w-4"></svg>
                {{ lesson.duration_minutes }} minutes
              </p>
            }
          </div>

          @if (embedUrl(); as src) {
            <div class="aspect-video overflow-hidden rounded-2xl border bg-black shadow-xl">
              <iframe
                [src]="src"
                class="h-full w-full"
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                allowfullscreen
                [title]="lesson.title"
              ></iframe>
            </div>
          } @else if (lesson.video_url) {
            <div class="rounded-xl border bg-muted/30 p-6 text-center">
              <p class="mb-3 text-muted-foreground">Video link:</p>
              <a
                [href]="lesson.video_url"
                target="_blank"
                rel="noopener noreferrer"
                class="text-primary underline"
              >
                {{ lesson.video_url }}
              </a>
            </div>
          } @else {
            <div class="rounded-xl border bg-muted/30 p-8 text-center text-muted-foreground">
              No video for this lesson yet.
            </div>
          }

          @if (lesson.description) {
            <div class="prose prose-sm max-w-none rounded-xl border bg-card p-6">
              <h2 class="mb-2 text-base font-semibold">Description</h2>
              <p class="whitespace-pre-wrap text-muted-foreground">{{ lesson.description }}</p>
            </div>
          }

          <div class="grid gap-4 md:grid-cols-2">
            <section class="rounded-2xl border bg-card p-5"><p class="text-xs font-semibold uppercase tracking-widest text-primary">Make it stick</p><h2 class="mt-2 text-lg font-bold">Your lesson checklist</h2>
              <p class="mt-1 text-xs text-muted-foreground">A personal study guide. Course completion rules stay the same.</p>
              @for (task of studyTasks; track $index; let i = $index) {
                <label class="mt-4 flex items-start gap-3 text-sm"><input type="checkbox" [checked]="checks()[i]" (change)="checkTask(i, $any($event.target).checked)" class="mt-1 accent-primary" />{{ task }}</label>
              }
              <button appButton variant="outline" class="mt-5 w-full" (click)="backToCourse()">Return to roadmap &amp; practice</button>
            </section>
            <section class="rounded-2xl border bg-card p-5" data-private><p class="text-xs font-semibold uppercase tracking-widest text-primary">Your notebook</p><h2 class="mt-2 text-lg font-bold">Capture the key idea</h2>
              <textarea class="mt-4 min-h-36 w-full rounded-xl border bg-muted/20 p-3 text-sm" aria-label="Personal lesson notes" placeholder="The method I learned? A mistake to avoid? A question to ask?" [value]="notes()" maxlength="8000" (input)="saveNotes($any($event.target).value)"></textarea>
              <p class="mt-2 text-xs text-muted-foreground">Notes and checklist are saved on this browser for your account.</p>
              @if (storageError()) { <p class="text-xs text-destructive" role="alert">Browser storage unavailable. Keep a copy of your notes.</p> }
            </section>
          </div>
          <div class="flex items-center justify-between border-t pt-4">
            <button appButton variant="outline" (click)="goPrev()">
              <svg [appIcon]="ChevronLeft" class="mr-1 h-4 w-4"></svg>
              {{ prevLesson() ? 'Previous' : 'Back to course' }}
            </button>
            @if (nextLesson(); as next) {
              <button appButton (click)="goToLesson(next.id)">
                Next lesson
                <svg [appIcon]="ChevronRight" class="ml-1 h-4 w-4"></svg>
              </button>
            }
          </div>
        </div>
      }
    } @else {
      <p class="mt-16 text-center text-muted-foreground">Lesson not found.</p>
    }
  `,
  host: { class: 'contents' },
})
export class LessonPage {
  readonly courseId = input.required<string>();
  readonly topicId = input.required<string>();
  readonly lessonId = input.required<string>();

  private readonly api = inject(CourseService);
  private readonly router = inject(Router);
  private readonly sanitizer = inject(DomSanitizer);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly ChevronLeft = ChevronLeft;
  protected readonly ChevronRight = ChevronRight;
  protected readonly Clock = Clock;
  protected readonly Lock = Lock;
  protected readonly Send = Send;
  protected readonly telegramHandle = TELEGRAM_HANDLE;

  protected readonly isLoading = signal(true);
  private readonly topic = signal<TopicDetail | null>(null);

  protected readonly lessons = computed(() => this.topic()?.lessons ?? []);
  protected readonly lessonIndex = computed(() =>
    this.lessons().findIndex((l) => l.id === Number(this.lessonId())),
  );
  protected readonly lesson = computed<LessonResponse | null>(
    () => this.lessons().find((l) => l.id === Number(this.lessonId())) ?? null,
  );
  protected readonly prevLesson = computed<LessonResponse | null>(() => {
    const i = this.lessonIndex();
    return i > 0 ? this.lessons()[i - 1] : null;
  });
  protected readonly nextLesson = computed<LessonResponse | null>(() => {
    const i = this.lessonIndex();
    const lessons = this.lessons();
    return i >= 0 && i < lessons.length - 1 ? lessons[i + 1] : null;
  });

  protected readonly embedUrl = computed<SafeResourceUrl | null>(() => {
    const url = this.lesson()?.video_url;
    if (!url) return null;
    const embed = getYouTubeEmbedUrl(url);
    return embed ? this.sanitizer.bypassSecurityTrustResourceUrl(embed) : null;
  });

  private readonly auth = inject(AuthStore);
  readonly notes = signal(''); readonly checks = signal<boolean[]>([]); readonly storageError = signal(false);
  readonly studyTasks = ['Watch the lesson and pause to try the examples.', 'Explain the key method in your own words.', 'Return to the topic and complete the practice questions.'];
  private storageKey() { return 'lesson-study:' + this.auth.user()?.id + ':' + this.lessonId(); }
  saveNotes(value: string) { this.notes.set(value); this.persistStudy(); }
  checkTask(index: number, checked: boolean) { this.checks.update(v => { const next = [...v]; next[index] = checked; return next; }); this.persistStudy(); }
  private persistStudy() { try { localStorage.setItem(this.storageKey(), JSON.stringify({ notes: this.notes(), checks: this.checks() })); this.storageError.set(false); } catch { this.storageError.set(true); } }
  constructor() {
    effect(() => {
      const key = this.storageKey();
      try { const data = JSON.parse(localStorage.getItem(key) || '{}'); this.notes.set(typeof data.notes === 'string' ? data.notes : ''); this.checks.set(Array.isArray(data.checks) ? data.checks.map(Boolean) : []); }
      catch { this.notes.set(''); this.checks.set([]); }
    });
    // Route params are bound after construction, so both calls wait for an effect. It
    // re-runs when the ids change — exactly what React's useQuery key and its
    // [courseId, topicId, lessonId] useEffect did on a prev/next navigation.
    effect(() => {
      const courseId = Number(this.courseId());
      const topicId = Number(this.topicId());
      const lessonId = Number(this.lessonId());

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

      // Mark lesson complete on view — idempotent on the backend
      this.api
        .completeLesson(courseId, topicId, lessonId)
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe({ error: () => undefined });
    });
  }

  protected backToCourse(): void {
    void this.router.navigate(['/courses', this.courseId()]);
  }

  protected goToLesson(lessonId: number): void {
    void this.router.navigate([
      '/courses',
      this.courseId(),
      'topics',
      this.topicId(),
      'lessons',
      lessonId,
    ]);
  }

  protected goPrev(): void {
    const prev = this.prevLesson();
    if (prev) this.goToLesson(prev.id);
    else this.backToCourse();
  }
}

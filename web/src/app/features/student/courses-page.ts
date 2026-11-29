import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { BookMarked, BookOpen, ChevronRight, ClipboardList, Clock, Send } from 'lucide';
import { Icon } from '@ui';
import { CourseService, type CourseSummary } from '@core/courses';

/** Port of frontend/src/pages/student/CoursesPage.tsx. */

/**
 * The same navy ramp the dashboard hero and the UpgradeModal header use. The
 * app's navy bands have to read as one gradient, not three near-matches, so
 * this string is copied verbatim rather than approximated.
 */
const HERO_GRADIENT = 'linear-gradient(135deg,#0B4A8F 0%,#00356B 55%,#001F3F 100%)';

/** Diagonal hairline weave laid over every card cover, as on BookDetailPage. */
const COVER_PATTERN =
  'repeating-linear-gradient(45deg, white 0, white 1px, transparent 0, transparent 50%)';

/** Founder cut-out, trimmed to the subject so `w-*` sizes him and not his margin. */
const FOUNDER_CUTOUT = '/teachers/islomxon-cutout.webp';

/**
 * His suit is near-black and the gradient's right end is #001F3F, so the
 * shoulders would sink into the band. This brand-400 glow sits behind him and
 * lifts the silhouette just enough to read. Hidden with the image — on its own
 * it is an unexplained blue smudge.
 */
const FOUNDER_GLOW =
  'radial-gradient(60% 55% at 62% 48%, rgba(74,144,217,0.28) 0%, rgba(74,144,217,0) 70%)';

/**
 * cover_color is admin-entered, so only fade it when it really is a 6-digit
 * hex: `${color}bb` on anything else produces an invalid colour and the cover
 * silently renders transparent instead of erroring.
 */
function coverBackground(color: string): string {
  return /^#[0-9a-fA-F]{6}$/.test(color)
    ? `linear-gradient(135deg, ${color} 0%, ${color}bb 100%)`
    : color;
}

interface CourseCard {
  course: CourseSummary;
  isBook: boolean;
  background: string;
  href: string;
  /** Admin-set: the card stays on the shelf but goes behind a blur and stops being clickable. */
  comingSoon: boolean;
}

@Component({
  selector: 'app-courses-page',
  imports: [Icon],
  template: `
    @if (isLoading()) {
      <div class="flex min-h-[300px] items-center justify-center">
        <div class="h-8 w-8 animate-spin rounded-full border-b-2 border-primary"></div>
      </div>
    } @else {
      <div class="space-y-6">
        <!-- Founder hero — copy left, cut-out standing on the band's bottom edge -->
        <div
          class="relative overflow-hidden rounded-2xl text-white"
          [style.background]="heroGradient"
        >
          <!-- Decorative blobs, same idiom as the dashboard hero -->
          <div class="absolute -left-10 -top-16 h-56 w-56 rounded-full bg-white/5"></div>
          <div
            class="absolute bottom-0 right-1/3 h-48 w-48 translate-y-1/2 rounded-full bg-brand-400/10"
          ></div>
          <!-- The founder's backdrop: glow plus two concentric rings sharing a
               centre on his chest, so he reads as framed rather than pasted on.
               Tied to the image — on their own they are decoration aimed at
               nothing. -->
          @if (cutoutOk()) {
            <div class="hidden md:block" aria-hidden="true">
              <div
                class="pointer-events-none absolute inset-y-0 right-0 w-[420px]"
                [style.background]="founderGlow"
              ></div>
              <div
                class="absolute bottom-0 right-[18px] h-[300px] w-[300px] rounded-full border border-white/10"
              ></div>
              <div
                class="absolute bottom-10 right-[58px] h-[220px] w-[220px] rounded-full bg-white/[0.07]"
              ></div>
            </div>
          }

          <div
            class="relative z-10 flex items-end justify-between gap-6 px-7 pt-7 md:px-10 md:pt-10"
          >
            <div class="min-w-0 max-w-lg pb-7 md:pb-10">
              <p class="mb-1.5 text-[11px] font-bold uppercase tracking-[0.18em] text-brand-100/80">
                Sizning yo'lingiz
              </p>
              <h1 class="text-2xl font-bold leading-snug tracking-tight md:text-4xl">
                Biz bilan natija qiling
              </h1>
              <p class="mt-2 text-sm leading-relaxed text-brand-100/75">
                Video darslar, uyga vazifalar va to'liq mock testlar — hammasi bir joyda.
              </p>

              @if (courses().length > 0) {
                <div class="mt-5 flex flex-wrap items-center gap-2">
                  <span
                    class="inline-flex items-baseline gap-1.5 rounded-full border border-white/10 bg-white/10 px-3.5 py-1.5 backdrop-blur-sm"
                  >
                    <span class="font-mono text-base font-bold leading-none">{{
                      courses().length
                    }}</span>
                    <span class="text-xs text-brand-100/80">kurs</span>
                  </span>
                  <span
                    class="inline-flex items-baseline gap-1.5 rounded-full border border-white/10 bg-white/10 px-3.5 py-1.5 backdrop-blur-sm"
                  >
                    <span class="font-mono text-base font-bold leading-none">{{
                      totalTopics()
                    }}</span>
                    <span class="text-xs text-brand-100/80">mavzu</span>
                  </span>
                </div>
              }
            </div>

            <!--
              Optional asset: if the file is missing this unmounts and the band
              becomes text-only. The left column is already max-w-lg, so nothing
              reflows. self-end with no bottom padding on the row is what makes
              him stand on the band's edge; the parent's overflow-hidden clips him.
              Below md he is dropped entirely — a cut-out at 360px is unreadable.
            -->
            @if (cutoutOk()) {
              <img
                [src]="founderCutout"
                alt=""
                aria-hidden="true"
                class="pointer-events-none hidden h-auto shrink-0 select-none self-end md:block md:w-48 lg:w-64"
                (error)="cutoutOk.set(false)"
              />
            }
          </div>
        </div>

        <div class="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3">
          <!-- Mock Exams — always pinned first -->
          <button
            (click)="go('/mock-exams')"
            class="group flex flex-col overflow-hidden rounded-2xl border border-brand-100 bg-card text-left shadow-sm transition-all hover:-translate-y-1 hover:shadow-md dark:border-brand-800"
          >
            <div
              class="relative flex h-28 items-center justify-center overflow-hidden"
              [style.background]="heroGradient"
            >
              <div
                class="pointer-events-none absolute inset-0 opacity-10"
                [style.backgroundImage]="coverPattern"
                style="background-size: 20px 20px"
              ></div>
              <svg [appIcon]="ClipboardList" class="h-10 w-10 text-white opacity-80"></svg>
            </div>
            <div class="flex flex-1 flex-col p-5">
              <h3
                class="mb-1 text-lg font-bold leading-tight transition-colors group-hover:text-brand-600"
              >
                Mock Exams
              </h3>
              <p class="mb-3 line-clamp-2 text-sm text-muted-foreground">
                Full-length timed SAT tests assigned by your teacher
              </p>
              <div class="mt-auto flex items-center justify-between text-sm text-muted-foreground">
                <span class="text-xs font-medium text-brand-600 dark:text-brand-400"
                  >Enter code to start</span
                >
                <svg
                  [appIcon]="ChevronRight"
                  class="h-4 w-4 transition-transform group-hover:translate-x-1"
                ></svg>
              </div>
            </div>
          </button>

          @for (card of cards(); track card.course.id) {
            <button
              (click)="open(card)"
              [disabled]="card.comingSoon"
              [class]="cardClass(card)"
            >
              <div [class]="card.comingSoon ? 'flex flex-1 flex-col select-none blur-[2px]' : 'flex flex-1 flex-col'">
              <div
                class="relative flex h-28 items-center justify-center overflow-hidden"
                [style.background]="card.background"
              >
                <div
                  class="pointer-events-none absolute inset-0 opacity-10"
                  [style.backgroundImage]="coverPattern"
                  style="background-size: 20px 20px"
                ></div>
                @if (card.isBook) {
                  <svg [appIcon]="BookMarked" class="h-10 w-10 text-white opacity-80"></svg>
                  <span
                    class="absolute right-2 top-2 rounded-full bg-amber-500/90 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white"
                  >
                    Book
                  </span>
                } @else {
                  <svg [appIcon]="BookOpen" class="h-10 w-10 text-white opacity-80"></svg>
                }
              </div>

              <div class="flex flex-1 flex-col p-5">
                <h3
                  class="mb-1 text-lg font-bold leading-tight transition-colors group-hover:text-primary"
                >
                  {{ card.course.title }}
                </h3>
                @if (card.course.description) {
                  <p class="mb-3 line-clamp-2 text-sm text-muted-foreground">
                    {{ card.course.description }}
                  </p>
                }
                <div class="mt-auto flex items-center justify-between text-sm">
                  <span class="rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">
                    @if (card.course.is_mock_course) {
                      Mock exams
                    } @else {
                      {{ card.course.topic_count }} {{ card.isBook ? 'chapters' : 'topics' }}
                    }
                  </span>
                  <svg
                    [appIcon]="ChevronRight"
                    class="h-4 w-4 text-muted-foreground transition-transform group-hover:translate-x-1"
                  ></svg>
                </div>
              </div>
              </div>

              @if (card.comingSoon) {
                <div
                  class="absolute inset-0 flex items-center justify-center bg-background/40 backdrop-blur-[2px]"
                >
                  <span
                    class="flex items-center gap-1.5 rounded-full bg-brand-800 px-3 py-1.5 text-xs font-bold uppercase tracking-wide text-white shadow-lg"
                  >
                    <svg [appIcon]="Clock" class="h-3.5 w-3.5"></svg>
                    Tez kunda
                  </span>
                </div>
              }
            </button>
          }

          <!-- Without this a student with no courses sees the Mock Exams card
               alone, with nothing explaining why the page looks empty. -->
          @if (courses().length === 0) {
            <div
              class="flex flex-col items-start justify-center gap-3 rounded-2xl border border-dashed bg-card p-5"
            >
              <div
                class="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary/10"
              >
                <svg [appIcon]="Send" class="h-5 w-5 text-primary"></svg>
              </div>
              <div>
                <h3 class="text-sm font-semibold">No courses yet</h3>
                <p class="mt-1 text-xs text-muted-foreground">
                  Your teacher enrols you in courses. Message us on Telegram if you think something
                  is missing.
                </p>
              </div>
            </div>
          }
        </div>
      </div>
    }
  `,
  host: { class: 'contents' },
})
export class CoursesPage {
  private readonly api = inject(CourseService);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly ClipboardList = ClipboardList;
  protected readonly ChevronRight = ChevronRight;
  protected readonly BookOpen = BookOpen;
  protected readonly BookMarked = BookMarked;
  protected readonly Clock = Clock;
  protected readonly Send = Send;

  protected readonly heroGradient = HERO_GRADIENT;
  protected readonly coverPattern = COVER_PATTERN;
  protected readonly founderCutout = FOUNDER_CUTOUT;
  protected readonly founderGlow = FOUNDER_GLOW;

  /** The cut-out is optional: if the file is missing the glow behind it has to go too. */
  protected readonly cutoutOk = signal(true);
  protected readonly isLoading = signal(true);
  protected readonly courses = signal<CourseSummary[]>([]);

  protected readonly totalTopics = computed(() =>
    this.courses().reduce((n, c) => n + c.topic_count, 0),
  );

  protected readonly cards = computed<CourseCard[]>(() =>
    this.courses().map((course) => ({
      course,
      isBook: course.is_book_course,
      background: coverBackground(course.cover_color),
      // A mock course is a folder of mock tests, not topics: it opens the Mock Exams page
      // narrowed to that folder.
      href: course.is_book_course
        ? `/books/${course.id}`
        : course.is_mock_course
          ? `/mock-exams?folder=${course.id}`
          : `/courses/${course.id}`,
      comingSoon: course.coming_soon,
    })),
  );

  /**
   * `flex flex-col`: the grid stretches every card to the row's tallest, and a <button> centres
   * its content in the spare height, so a card without a description slid its cover down a strip.
   *
   * Written out in full rather than toggled with [class.x] bindings: Tailwind only ships a
   * class it has seen spelled out in the source, and the hover lift has to *disappear* on a
   * coming-soon card, not merely be painted over.
   */
  protected cardClass(card: CourseCard): string {
    const base =
      'group relative flex flex-col overflow-hidden rounded-2xl border bg-card text-left shadow-sm transition-all ';
    const border = card.isBook ? 'border-amber-200 dark:border-amber-800 ' : 'border-border ';
    return (
      base +
      border +
      (card.comingSoon ? 'cursor-not-allowed' : 'hover:-translate-y-1 hover:shadow-md')
    );
  }

  constructor() {
    this.api
      .listMyCourses()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (items) => {
          this.courses.set(items);
          this.isLoading.set(false);
        },
        error: () => this.isLoading.set(false),
      });
  }

  protected go(href: string): void {
    void this.router.navigateByUrl(href);
  }

  /** `disabled` already swallows the click; this is the second lock, for keyboard and tests. */
  protected open(card: CourseCard): void {
    if (card.comingSoon) return;
    this.go(card.href);
  }
}

import { Component, computed, input } from '@angular/core';

export interface StreakDay {
  key: string;
  letter: string;
  active: boolean;
  today: boolean;
}

export interface PracticeStreak {
  /** Consecutive days with practice, ending today, or yesterday while today is still open. */
  days: number;
  practicedToday: boolean;
  /** The last seven days, oldest first, ending today. */
  week: StreakDay[];
}

const LETTERS = 'SMTWTFS';

/**
 * A practice streak, counted in the browser from the timestamps the dashboard already has.
 *
 * Not `student_analytics.current_streak_days`: that is read from `study_sessions`, which
 * nothing writes, so it is always zero. Days are the student's local calendar days. Today
 * without practice yet does not break the streak — it is still open.
 */
export function practiceStreak(
  stamps: readonly (string | null | undefined)[],
  now: Date = new Date(),
): PracticeStreak {
  const active = new Set<string>();
  for (const stamp of stamps) {
    const date = parseStamp(stamp);
    if (date) active.add(dayKey(date));
  }

  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const practicedToday = active.has(dayKey(today));
  let cursor = practicedToday ? today : addDays(today, -1);
  let days = 0;
  while (active.has(dayKey(cursor))) {
    days++;
    cursor = addDays(cursor, -1);
  }

  const week = Array.from({ length: 7 }, (_, i) => {
    const day = addDays(today, i - 6);
    const key = dayKey(day);
    return { key, letter: LETTERS[day.getDay()]!, active: active.has(key), today: i === 6 };
  });
  return { days, practicedToday, week };
}

/** The API sends microseconds (`…08:41:35.123456Z`); trimmed to milliseconds for every engine. */
function parseStamp(stamp: string | null | undefined): Date | null {
  if (!stamp) return null;
  const date = new Date(stamp.replace(/(\.\d{3})\d+/, '$1'));
  return Number.isNaN(date.getTime()) ? null : date;
}

function dayKey(date: Date): string {
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
}

/** Calendar arithmetic, so a daylight-saving day is still one day. */
function addDays(date: Date, n: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + n);
}

/** The flame and the week, on the navy hero. */
@Component({
  selector: 'app-streak-strip',
  template: `
    <div class="mt-5 inline-flex flex-wrap items-center gap-x-5 gap-y-3 rounded-2xl border border-white/10 bg-white/[0.07] px-4 py-3">
      <div class="flex items-center gap-3">
        <svg
          viewBox="0 0 24 24"
          [attr.width]="flameSize()"
          [attr.height]="flameSize()"
          [class]="flameClass()"
          aria-hidden="true"
        >
          <defs>
            <linearGradient id="streak-flame-fill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stop-color="#FDE68A" />
              <stop offset="0.45" stop-color="#FBBF24" />
              <stop offset="1" stop-color="#F97316" />
            </linearGradient>
          </defs>
          <path [attr.fill]="lit() ? 'url(#streak-flame-fill)' : 'rgba(255,255,255,0.18)'" [attr.d]="FLAME" />
          @if (lit()) {
            <path
              fill="#FEF3C7"
              opacity="0.85"
              transform="translate(12 22) scale(0.48) translate(-12 -22)"
              [attr.d]="FLAME"
            />
          }
        </svg>
        <div class="leading-tight">
          <p class="text-sm font-bold">
            @if (streak().days > 0) {
              {{ streak().days }}-day streak
            } @else {
              No streak yet
            }
          </p>
          <p class="text-xs text-brand-100/75">{{ caption() }}</p>
        </div>
      </div>
      <div class="flex items-end gap-1.5" role="list" aria-label="The last seven days">
        @for (day of streak().week; track day.key) {
          <div class="flex flex-col items-center gap-1" role="listitem" [attr.aria-label]="day.key + (day.active ? ': practised' : ': no practice')">
            <span [class]="dotClass(day)"></span>
            <span [class]="day.today ? 'text-[10px] font-bold text-white' : 'text-[10px] font-medium text-brand-100/60'">
              {{ day.letter }}
            </span>
          </div>
        }
      </div>
    </div>
  `,
  host: { class: 'block' },
})
export class StreakStrip {
  /** Every timestamp that counts as practice: test starts and finishes, drill finishes. */
  readonly stamps = input.required<readonly (string | null | undefined)[]>();

  /** Lucide's flame outline, filled. */
  protected readonly FLAME =
    'M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z';

  protected readonly streak = computed(() => practiceStreak(this.stamps()));
  protected readonly lit = computed(() => this.streak().days > 0);

  /** The flame grows with the streak: a spark, a fire, a blaze at a week. */
  protected readonly flameSize = computed(() => {
    const days = this.streak().days;
    if (days >= 7) return 38;
    if (days >= 3) return 33;
    return 28;
  });
  protected readonly flameClass = computed(() => {
    const days = this.streak().days;
    if (days === 0) return 'shrink-0';
    const glow = days >= 7 ? ' drop-shadow-[0_0_10px_rgba(251,191,36,0.75)]' : ' drop-shadow-[0_0_6px_rgba(251,191,36,0.45)]';
    return 'shrink-0 streak-flame-live' + glow;
  });

  protected readonly caption = computed(() => {
    const { days, practicedToday } = this.streak();
    if (practicedToday) return "Today's practice is in. See you tomorrow.";
    if (days > 0) return 'Practice today to keep it going.';
    return 'Any test or drill today starts one.';
  });

  protected dotClass(day: StreakDay): string {
    const base = 'block h-3.5 w-3.5 rounded-full transition-colors ';
    const ring = day.today ? ' ring-2 ring-white/70 ring-offset-2 ring-offset-[#00356B]' : '';
    return base + (day.active ? 'bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.6)]' : 'bg-white/15') + ring;
  }
}

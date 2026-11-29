import { Component, DestroyRef, computed, inject, input, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  Activity,
  Bot,
  CalendarCheck,
  Globe,
  Smartphone,
  TrendingUp,
  UserCheck,
  Users,
  type IconNode,
} from 'lucide';
import { AreaChart, CARD, Icon, LineChart, TABLE, type ChartSeries } from '@ui';
import { AdminService, type TrafficData, type TrafficDay } from '@core/admin';
import { cn } from '../../lib/utils';

/**
 * `/admin/traffic` — who came to the site in a day, signed in or not, and how many of the
 * registered students actually use it.
 *
 * There is no React original: nothing in the old app ever counted an anonymous visitor. The
 * page has no counterpart in `frontend/` because the data it draws did not exist until
 * `api/src/middleware/traffic.ts` shipped.
 *
 * The one rule the whole layout is built around: **counted and derived numbers never share a
 * line.** `visitors` comes from `site_visits`, which only knows the days since the counter was
 * deployed; `logged_in_users` and `active_students` are reconstructed from tables we have
 * always written and therefore reach back as far as the data does. Drawing them together would
 * put a cliff in the chart on the deploy date and invite exactly the wrong conclusion, so they
 * are two charts with two legends, and days before the counter started read `—`, never `0`.
 */

/** `2026-09-13` → `Sep 13`. Parsed as local midnight, not UTC, so the label cannot slip a day. */
function dayLabel(iso: string): string {
  return new Date(iso + 'T00:00:00').toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
  });
}

/** `2026-09-13` → `13-sen, shanba`. */
function longDayLabel(iso: string): string {
  const date = new Date(iso + 'T00:00:00');
  return (
    date.getDate() +
    '-' +
    date.toLocaleDateString('en-US', { month: 'short' }).toLowerCase() +
    ', ' +
    ['yak', 'dush', 'sesh', 'chor', 'pay', 'jum', 'shan'][date.getDay()]
  );
}

/** A `null` here means "we were not counting", which is a different thing from zero. */
function num(value: number | null | undefined): string {
  return value === null || value === undefined ? '—' : value.toLocaleString('ru-RU');
}

type StatColor = 'blue' | 'green' | 'amber' | 'purple' | 'slate';

const COLOR_MAP: Record<StatColor, { icon: string; bar: string }> = {
  blue: { icon: 'bg-blue-500/10 text-blue-600', bar: 'bg-blue-500' },
  green: { icon: 'bg-emerald-500/10 text-emerald-600', bar: 'bg-emerald-500' },
  amber: { icon: 'bg-amber-500/10 text-amber-600', bar: 'bg-amber-500' },
  purple: { icon: 'bg-purple-500/10 text-purple-600', bar: 'bg-purple-500' },
  slate: { icon: 'bg-slate-500/10 text-slate-600', bar: 'bg-slate-400' },
};

/**
 * The same card the admin dashboard draws, re-declared here rather than imported from
 * `dashboard-page.ts`. Every feature page in this app is self-contained so that its lazy chunk
 * stays its own; importing across pages would pull the dashboard's charts, toasts and five
 * services into this route for the sake of forty lines of markup.
 */
@Component({
  selector: 'app-traffic-stat-card',
  imports: [Icon, ...CARD],
  host: { class: 'block' },
  template: `
    <div appCard class="overflow-hidden">
      <div [class]="barClass()"></div>
      <div appCardContent class="p-5">
        <div class="flex items-start justify-between gap-3">
          <div class="min-w-0">
            <p class="text-xs font-medium uppercase tracking-wider text-muted-foreground">
              {{ title() }}
            </p>
            <p class="mt-1 text-2xl font-bold tracking-tight">{{ value() }}</p>
            @if (subtitle(); as s) {
              <p class="mt-1 text-xs leading-snug text-muted-foreground">{{ s }}</p>
            }
          </div>
          <div [class]="iconTileClass()">
            <svg [appIcon]="icon()" class="h-5 w-5"></svg>
          </div>
        </div>
      </div>
    </div>
  `,
})
export class TrafficStatCard {
  readonly title = input.required<string>();
  readonly value = input.required<string | number>();
  readonly subtitle = input<string | undefined>(undefined);
  readonly icon = input.required<IconNode>();
  readonly color = input<StatColor>('blue');

  private readonly palette = computed(() => COLOR_MAP[this.color()]);
  protected readonly barClass = computed(() => cn('h-1', this.palette().bar));
  protected readonly iconTileClass = computed(() =>
    cn('flex h-11 w-11 shrink-0 items-center justify-center rounded-xl', this.palette().icon),
  );
}

/** The colour each manual legend swatch stands for, kept next to the chart that uses it. */
const VISITOR_COLORS = ['#3b82f6'];
const ACTIVITY_COLORS = ['#8b5cf6', '#10b981'];

@Component({
  selector: 'app-admin-traffic-page',
  imports: [AreaChart, Icon, LineChart, TrafficStatCard, ...CARD, ...TABLE],
  host: { class: 'block' },
  template: `
    <div class="space-y-6 pb-8">
      <!-- Header + range -->
      <div class="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h1 class="text-2xl font-bold tracking-tight">Saytga kirishlar</h1>
          <p class="mt-1 text-sm text-muted-foreground">
            Bir kunda saytga kirgan odamlar — ro'yxatdan o'tgan va o'tmagan — hamda studentlarning
            nechtasi haqiqatda foydalanayotgani.
          </p>
        </div>
        <div class="flex shrink-0 gap-1 rounded-lg border border-border bg-muted/40 p-1">
          @for (r of RANGES; track r) {
            <button type="button" [class]="rangeClass(r)" (click)="setDays(r)">
              {{ r }} kun
            </button>
          }
        </div>
      </div>

      @if (loading()) {
        <div class="flex h-64 items-center justify-center text-muted-foreground">
          Yuklanmoqda...
        </div>
      } @else if (failed()) {
        <div class="flex h-64 items-center justify-center text-destructive">
          Ma'lumotlarni yuklashda xatolik yuz berdi.
        </div>
      } @else if (data(); as d) {
        <!-- Counted: who came to the site -->
        <section class="space-y-3">
          <div class="flex items-baseline justify-between gap-3">
            <h2 class="text-sm font-semibold uppercase tracking-wider text-muted-foreground">
              Mehmonlar — sanab borilgan
            </h2>
            <span class="text-xs text-muted-foreground">
              {{ d.timezone }} kuni bo'yicha
            </span>
          </div>

          <div class="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
            <app-traffic-stat-card
              title="Bugun"
              [value]="num(d.visitors.today)"
              [subtitle]="todaySubtitle()"
              [icon]="Users"
              color="blue"
            />
            <app-traffic-stat-card
              title="Kecha"
              [value]="num(d.visitors.yesterday)"
              subtitle="Bir kun oldingi noyob mehmonlar"
              [icon]="CalendarCheck"
              color="slate"
            />
            <app-traffic-stat-card
              title="O'rtacha kunlik"
              [value]="num(d.visitors.avg_daily)"
              [subtitle]="avgSubtitle()"
              [icon]="TrendingUp"
              color="green"
            />
            <app-traffic-stat-card
              title="Eng gavjum kun"
              [value]="num(d.visitors.peak)"
              [subtitle]="peakSubtitle()"
              [icon]="Activity"
              color="amber"
            />
          </div>

          <div appCard>
            <div appCardHeader class="flex flex-row items-center justify-between gap-3 pb-2">
              <h3 appCardTitle class="text-base">Kunlik noyob mehmonlar</h3>
              <div class="flex items-center gap-2 text-xs text-muted-foreground">
                <span class="h-2 w-2 rounded-full" style="background:#3b82f6"></span>
                Mehmonlar
              </div>
            </div>
            <div appCardContent>
              @if (visitorCategories().length === 0) {
                <div
                  class="flex h-56 items-center justify-center rounded-lg bg-muted/20 px-6 text-center text-sm text-muted-foreground"
                >
                  Hisoblash hali boshlanmagan — sanoq yangi o'rnatildi, birinchi kun to'lgach shu
                  yerda chiziq paydo bo'ladi.
                </div>
              } @else {
                <app-area-chart
                  [series]="visitorSeries()"
                  [categories]="visitorCategories()"
                  [colors]="VISITOR_COLORS"
                  [height]="280"
                />
              }
            </div>
          </div>

          <div class="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <div appCard class="p-4">
              <div class="flex items-center gap-2 text-xs font-medium text-muted-foreground">
                <svg [appIcon]="UserCheck" class="h-4 w-4"></svg>
                Ro'yxatdan o'tganlar ulushi
              </div>
              <p class="mt-1 text-xl font-bold">{{ sharePercent() }}</p>
              <p class="mt-1 text-xs text-muted-foreground">
                Qolgani — hisobsiz kirgan mehmonlar
              </p>
            </div>
            <div appCard class="p-4">
              <div class="flex items-center gap-2 text-xs font-medium text-muted-foreground">
                <svg [appIcon]="Globe" class="h-4 w-4"></svg>
                Brauzerdan
              </div>
              <p class="mt-1 text-xl font-bold">{{ num(d.clients.web) }}</p>
              <p class="mt-1 text-xs text-muted-foreground">So'rovlar soni</p>
            </div>
            <div appCard class="p-4">
              <div class="flex items-center gap-2 text-xs font-medium text-muted-foreground">
                <svg [appIcon]="Smartphone" class="h-4 w-4"></svg>
                Mobil ilovadan
              </div>
              <p class="mt-1 text-xl font-bold">{{ num(d.clients.mobile) }}</p>
              <p class="mt-1 text-xs text-muted-foreground">So'rovlar soni</p>
            </div>
            <div appCard class="p-4">
              <div class="flex items-center gap-2 text-xs font-medium text-muted-foreground">
                <svg [appIcon]="Bot" class="h-4 w-4"></svg>
                Botlar chiqarildi
              </div>
              <p class="mt-1 text-xl font-bold">{{ num(d.visitors.bots_excluded) }}</p>
              <p class="mt-1 text-xs text-muted-foreground">
                Qidiruv robotlari yuqoridagi raqamlarda yo'q
              </p>
            </div>
          </div>
        </section>

        <!-- Derived: which students actually use it -->
        <section class="space-y-3">
          <div class="flex items-baseline justify-between gap-3">
            <h2 class="text-sm font-semibold uppercase tracking-wider text-muted-foreground">
              Studentlar — mavjud yozuvlardan hisoblangan
            </h2>
            <span class="text-xs text-muted-foreground">Sanoqdan oldingi kunlar ham bor</span>
          </div>

          <div class="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
            <app-traffic-stat-card
              title="Jami studentlar"
              [value]="num(d.students.total)"
              subtitle="Hisobi o'chirilmagan, faol studentlar"
              [icon]="Users"
              color="slate"
            />
            <app-traffic-stat-card
              title="Bugun faol"
              [value]="num(d.students.active_today)"
              subtitle="Bugun test, drill, uy vazifasi yoki dars yakunlagan"
              [icon]="Activity"
              color="green"
            />
            <app-traffic-stat-card
              title="7 kunda faol"
              [value]="num(d.students.active_7d)"
              [subtitle]="sharePct(d.students.active_7d, d.students.total)"
              [icon]="UserCheck"
              color="blue"
            />
            <app-traffic-stat-card
              title="30 kunda faol"
              [value]="num(d.students.active_30d)"
              [subtitle]="dormantSubtitle()"
              [icon]="TrendingUp"
              color="purple"
            />
          </div>

          <div appCard>
            <div appCardHeader class="flex flex-col gap-2 pb-2 sm:flex-row sm:items-center sm:justify-between">
              <h3 appCardTitle class="text-base">Kirgan akkauntlar va faol studentlar</h3>
              <div class="flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
                <span class="flex items-center gap-2">
                  <span class="h-2 w-2 rounded-full" style="background:#8b5cf6"></span>
                  Tizimga kirgan akkauntlar
                </span>
                <span class="flex items-center gap-2">
                  <span class="h-2 w-2 rounded-full" style="background:#10b981"></span>
                  Faol studentlar
                </span>
              </div>
            </div>
            <div appCardContent>
              <app-line-chart
                [series]="activitySeries()"
                [categories]="allCategories()"
                [colors]="ACTIVITY_COLORS"
                [height]="280"
              />
            </div>
          </div>
        </section>

        <!-- The days themselves -->
        <div appCard>
          <div appCardHeader>
            <h3 appCardTitle class="text-base">Kun bo'yicha</h3>
            <p class="text-sm text-muted-foreground">Eng yangisi yuqorida</p>
          </div>
          <div appCardContent>
            <div appTableWrapper>
              <table appTable>
                <thead appTableHeader>
                  <tr appTableRow>
                    <th appTableHead>Sana</th>
                    <th appTableHead class="text-right">Mehmonlar</th>
                    <th appTableHead class="text-right">Ro'yxatdan o'tgan</th>
                    <th appTableHead class="text-right">Anonim</th>
                    <th appTableHead class="text-right">Ochilgan sahifalar</th>
                    <th appTableHead class="text-right">Kirgan akkauntlar</th>
                    <th appTableHead class="text-right">Faol studentlar</th>
                  </tr>
                </thead>
                <tbody appTableBody>
                  @for (row of newestFirst(); track row.date) {
                    <tr appTableRow>
                      <td appTableCell class="whitespace-nowrap font-medium">
                        {{ longDayLabel(row.date) }}
                      </td>
                      <td appTableCell class="text-right tabular-nums">{{ num(row.visitors) }}</td>
                      <td appTableCell class="text-right tabular-nums">{{ num(row.signed_in) }}</td>
                      <td appTableCell class="text-right tabular-nums">{{ num(row.anonymous) }}</td>
                      <td appTableCell class="text-right tabular-nums">
                        {{ num(row.page_views) }}
                      </td>
                      <td appTableCell class="text-right tabular-nums">
                        {{ num(row.logged_in_users) }}
                      </td>
                      <td appTableCell class="text-right tabular-nums">
                        {{ num(row.active_students) }}
                      </td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
          </div>
        </div>

        <!-- What the numbers do and do not mean -->
        <div appCard class="border-dashed">
          <div appCardHeader class="pb-2">
            <h3 appCardTitle class="text-base">Bu raqamlar nimani anglatadi</h3>
          </div>
          <div appCardContent class="space-y-3 text-sm leading-relaxed text-muted-foreground">
            <p>
              <span class="font-medium text-foreground">«—» nol emas.</span>
              Mehmonlarni sanash
              <span class="font-medium text-foreground">{{ countingSinceLabel() }}</span>
              dan boshlandi. Undan oldingi kunlarda hech kim kirmagani emas — biz hali
              sanamaganmiz.
            </p>
            <p>
              <span class="font-medium text-foreground">Bir mehmonni kunlar bo'ylab kuzatib
              bo'lmaydi.</span>
              Cookie ham, uchinchi tomon skripti ham yo'q, IP manzil saqlanmaydi: har kun uchun
              alohida tasodifiy kalit bilan xesh olinadi. Shuning uchun «oyiga nechta noyob
              odam» degan raqam yo'q — faqat kunlik noyob va ularning o'rtachasi.
            </p>
            <p>
              <span class="font-medium text-foreground">«Faol student» boshqa narsa.</span>
              Bu yerda faol student — shu kuni test, drill, uy vazifasi yoki darsni yakunlagan
              student. Admin panelidagi «Active Users» esa buni emas, hisobi o'chirilmagan
              foydalanuvchilar sonini ko'rsatadi. Ikkalasi bir-biriga zid emas, shunchaki turli
              narsani sanaydi.
            </p>
            <p>
              <span class="font-medium text-foreground">Kun chegarasi {{ timezoneLabel() }}.</span>
              Admin panelidagi «Growth» grafigi UTC kuni bo'yicha guruhlanadi, shuning uchun ikki
              sahifadagi kunlik raqamlar bir-biriga aniq to'g'ri kelmasligi mumkin.
            </p>
            <p>
              <span class="font-medium text-foreground">O'chirilgan akkauntlar.</span>
              «Kirgan akkauntlar» va «Faol studentlar» mavjud yozuvlardan qayta hisoblanadi, ya'ni
              student o'chirilsa o'tgan kunlarning raqami ham kamayadi. «Mehmonlar» esa
              kamaymaydi — u kirish paytida yozib qo'yilgan.
            </p>
          </div>
        </div>
      }
    </div>
  `,
})
export class AdminTrafficPage {
  private readonly admin = inject(AdminService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly RANGES = [7, 30, 90, 365];
  protected readonly VISITOR_COLORS = VISITOR_COLORS;
  protected readonly ACTIVITY_COLORS = ACTIVITY_COLORS;

  protected readonly Activity = Activity;
  protected readonly Bot = Bot;
  protected readonly CalendarCheck = CalendarCheck;
  protected readonly Globe = Globe;
  protected readonly Smartphone = Smartphone;
  protected readonly TrendingUp = TrendingUp;
  protected readonly UserCheck = UserCheck;
  protected readonly Users = Users;

  protected readonly num = num;
  protected readonly longDayLabel = longDayLabel;

  protected readonly days = signal(30);
  protected readonly loading = signal(true);
  protected readonly failed = signal(false);
  protected readonly data = signal<TrafficData | null>(null);

  /** Only the days the counter was actually running; the chart must not draw a null as zero. */
  private readonly counted = computed<TrafficDay[]>(() =>
    (this.data()?.daily ?? []).filter((d) => d.visitors !== null),
  );

  protected readonly visitorCategories = computed(() => this.counted().map((d) => dayLabel(d.date)));
  protected readonly visitorSeries = computed<ChartSeries[]>(() => [
    { name: 'Mehmonlar', data: this.counted().map((d) => d.visitors ?? 0) },
  ]);

  protected readonly allCategories = computed(() =>
    (this.data()?.daily ?? []).map((d) => dayLabel(d.date)),
  );
  protected readonly activitySeries = computed<ChartSeries[]>(() => {
    const daily = this.data()?.daily ?? [];
    return [
      { name: 'Tizimga kirgan akkauntlar', data: daily.map((d) => d.logged_in_users) },
      { name: 'Faol studentlar', data: daily.map((d) => d.active_students) },
    ];
  });

  protected readonly newestFirst = computed(() => [...(this.data()?.daily ?? [])].reverse());

  protected readonly todaySubtitle = computed(() => {
    const v = this.data()?.visitors;
    if (!v || v.today === null || v.yesterday === null) return 'Bugungi noyob mehmonlar';
    const delta = v.today - v.yesterday;
    if (delta === 0) return 'Kechagi bilan bir xil';
    return (delta > 0 ? '+' : '') + delta.toLocaleString('ru-RU') + ' — kechagiga nisbatan';
  });

  protected readonly avgSubtitle = computed(() => {
    const counted = this.counted().length;
    return counted === 0
      ? 'Hali sanalgan kun yo‘q'
      : `${counted} ta sanalgan kun bo'yicha`;
  });

  protected readonly peakSubtitle = computed(() => {
    const date = this.data()?.visitors.peak_date;
    return date ? longDayLabel(date) : 'Hali sanalgan kun yo‘q';
  });

  protected readonly dormantSubtitle = computed(() => {
    const s = this.data()?.students;
    if (!s) return undefined;
    return `${s.dormant_30d.toLocaleString('ru-RU')} ta student 30 kundan beri hech narsa yakunlamagan`;
  });

  protected readonly sharePercent = computed(() => {
    const share = this.data()?.visitors.signed_in_share;
    return share === null || share === undefined ? '—' : share.toFixed(1) + '%';
  });

  protected readonly countingSinceLabel = computed(() => {
    const since = this.data()?.counting_since;
    return since ? longDayLabel(since) : 'hali boshlanmagan';
  });

  protected readonly timezoneLabel = computed(() => this.data()?.timezone ?? 'Asia/Tashkent');

  constructor() {
    this.load();
  }

  protected sharePct(part: number, total: number): string {
    if (total <= 0) return 'Student yo‘q';
    return `Barcha studentlarning ${Math.round((part / total) * 100)}%`;
  }

  protected rangeClass(range: number): string {
    return cn(
      'rounded-md px-3 py-1.5 text-sm font-medium transition-colors',
      this.days() === range
        ? 'bg-background text-foreground shadow-sm'
        : 'text-muted-foreground hover:text-foreground',
    );
  }

  protected setDays(range: number): void {
    if (range === this.days()) return;
    this.days.set(range);
    this.load();
  }

  private load(): void {
    this.loading.set(true);
    this.failed.set(false);
    this.admin
      .getTraffic(this.days())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (traffic) => {
          this.data.set(traffic);
          this.loading.set(false);
        },
        error: () => {
          this.failed.set(true);
          this.loading.set(false);
        },
      });
  }
}

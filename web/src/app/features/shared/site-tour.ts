import {
  Component,
  DestroyRef,
  Injector,
  TemplateRef,
  ViewContainerRef,
  ViewEncapsulation,
  computed,
  effect,
  inject,
  input,
  model,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { Router } from '@angular/router';
import { OverlayRef, createGlobalPositionStrategy, createOverlayRef } from '@angular/cdk/overlay';
import { TemplatePortal } from '@angular/cdk/portal';
import { CdkTrapFocus } from '@angular/cdk/a11y';
import {
  BookOpen,
  Bot,
  Check,
  ChevronRight,
  ClipboardCheck,
  Flame,
  GraduationCap,
  Library,
  Lock,
  Play,
  ShieldCheck,
  Sparkles,
  Trophy,
  X,
  Zap,
  type IconNode,
} from 'lucide';
import { Icon } from '@ui';
import { AuthStore, planStanding } from '@core/auth';
import { PaymentService, TIER_PRICES } from '@core/payments';
import {
  TOUR_POPUP,
  claimPopup,
  markTourSeen,
  popupOnScreen,
  releasePopup,
  replyWaiting,
  tourDue,
  tourPending,
} from '@core/support';

/**
 * The site tour: nine short animated scenes that show a new pupil the main parts of the site
 * (mock exams, courses and homework, the question bank and vocab, the AI plan and the weekly
 * top, Domla) and end on how to choose a plan, apply a promo code and pay with Payme.
 *
 * Each scene is a 320x200 drawing of the real screen, scaled to fit, with a pointer that walks
 * through the clicks. The drawing is decoration (aria-hidden); the words under it carry the
 * meaning, so a screen reader or a reduced-motion user loses nothing.
 *
 * It opens by itself once, on the dashboard, for an account made in the last two weeks (see
 * `tourDue`), and from the avatar menu or the landing page's hero any time after that.
 */

type SceneId = 'welcome' | 'mock' | 'course' | 'practice' | 'plan' | 'domla' | 'plans' | 'promo' | 'pay';
type Pt = readonly [number, number] | null;

interface Scene {
  readonly id: SceneId;
  readonly eyebrow: string;
  readonly title: string;
  /** `[[word]]` becomes a chip, so the reader can match it to the button on screen. */
  readonly body: string;
  /** How long each beat holds, in ms. The last one is the pause before the scene plays again. */
  readonly beats: readonly number[];
  readonly loop: boolean;
  /** Where the pointer's tip is on each beat; null hides it. */
  readonly cursor?: readonly Pt[];
  /** Beats on which the pointer clicks. */
  readonly taps?: readonly number[];
  /** Which top-bar tab is lit, from which beat on. */
  readonly nav?: readonly (readonly [number, string])[];
}

const SCENES: readonly Scene[] = [
  {
    id: 'welcome',
    eyebrow: '1 daqiqalik tanishuv',
    title: "SAT Ecosystem'ga xush kelibsiz!",
    body: "Saytning asosiy bo'limlarini qisqacha ko'rsatamiz. Oxirida promo kodni qo'llash va tarif sotib olishni tushuntiramiz.",
    beats: [250, 180, 180, 180, 180, 180, 180, 400, 2000],
    loop: false,
  },
  {
    id: 'mock',
    eyebrow: 'Courses → Mock Exams',
    title: 'Haqiqiy SAT kabi mock imtihon',
    body: "[[Courses]] sahifasidagi [[Mock Exams]] kartasini oching. 2-modul qiyinligi 1-moduldagi natijangizga qarab tanlanadi — xuddi haqiqiy SATdagidek. Oxirida 400–1600 ball va har bir savol tahlili.",
    beats: [700, 700, 450, 800, 450, 700, 1000, 3000],
    loop: true,
    cursor: [[240, 150], [84, 82], [84, 82], [40, 140], [40, 140], [279, 183], [279, 183], null],
    taps: [2, 4, 6],
    nav: [[0, 'Courses']],
  },
  {
    id: 'course',
    eyebrow: 'Courses',
    title: 'Video darslar va uy vazifalari',
    body: "Har bir darsda video va uy vazifasi bor. Uy vazifasidan kamida 70% olsangiz, keyingi dars ochiladi — shunda mavzular ketma-ket mustahkamlanadi.",
    beats: [500, 1400, 700, 500, 700, 450, 2600],
    loop: true,
    cursor: [null, null, null, [250, 170], [96, 121], [96, 121], [96, 121]],
    taps: [5],
    nav: [[0, 'Courses']],
  },
  {
    id: 'practice',
    eyebrow: 'Questions · Vocab',
    title: "Mavzu bo'yicha mashq va so'z yodlash",
    body: "[[Questions]] bo'limida mavzu va qiyinlikni tanlab, faqat kerakli savollarni ishlang. [[Vocab]] bo'limida kartochkalar bilan SAT so'zlarini yodlang.",
    beats: [500, 600, 400, 600, 500, 700, 900, 900, 2400],
    loop: true,
    cursor: [[200, 150], [38, 60], [38, 60], [118, 90], [118, 90], [160, 89], [160, 89], [193, 156], [193, 156]],
    taps: [2, 4, 6, 8],
    nav: [[0, 'Questions'], [5, 'Vocab']],
  },
  {
    id: 'plan',
    eyebrow: 'AI Plan · Top',
    title: 'Shaxsiy reja va reyting',
    body: "[[AI Plan]] maqsad ballingiz va imtihon sanangizga qarab kunlik vazifalar tuzadi. [[Top]] — haftalik reyting: har kuni mashq qilib, yuqoriga chiqing.",
    beats: [500, 550, 550, 700, 800, 3000],
    loop: true,
    nav: [[0, 'AI Plan'], [4, 'Top']],
  },
  {
    id: 'domla',
    eyebrow: 'Har sahifada',
    title: 'Domla — sizning yordamchingiz',
    body: "Pastki o'ng burchakdagi tugma orqali Domla'dan savol so'rang: mavzuni tushuntiradi, xatoingizni ko'rsatadi. Imtihon va uy vazifasi paytida esa faqat xatolik haqida xabar berish mumkin.",
    beats: [500, 700, 450, 700, 1100, 600, 2800],
    loop: true,
    cursor: [[200, 110], [294, 174], [294, 174], null, null, null, null],
    taps: [2],
  },
  {
    id: 'plans',
    eyebrow: 'Yopiq bo‘lim → Rejani yangilash',
    title: 'Standard yoki Pro',
    body: "Yopiq dars yoki testdagi [[Rejani yangilash]] tugmasi yoki profil menyusidagi [[Buy a plan]] tariflarni ochadi. Standard — barcha darslar, mock testlar va materiallar. Pro — Standard'dagi hammasi + jonli online darslar.",
    beats: [500, 700, 450, 700, 450, 2800],
    loop: true,
    cursor: [[120, 170], [236, 121], [236, 121], [88, 124], [88, 124], [88, 124]],
    taps: [2, 4],
    nav: [[0, 'Courses']],
  },
  {
    id: 'promo',
    eyebrow: 'Tarif oynasida',
    title: 'Promo kodni qo‘llash',
    body: "[[Promo kod bormi?]] ni bosing, kodni yozing va [[Tekshir]] ni bosing — chegirma narxdan darhol ayiriladi. Bepul kunlar beradigan kodda Payme o'rniga [[Faollashtirish]] tugmasi chiqadi: to'lovsiz ochiladi.",
    beats: [500, 700, 450, 1300, 700, 500, 700, 2800],
    loop: true,
    cursor: [[200, 170], [58, 76], [58, 76], [58, 76], [261, 95], [261, 95], [261, 95], [261, 95]],
    taps: [2, 5],
    nav: [[0, 'Courses']],
  },
  {
    id: 'pay',
    eyebrow: "To'lov",
    title: 'Karta bilan to‘lash',
    body: "[[Uzcard / Humo karta]] tugmasini bosing, karta raqami va SMS kodni kiriting — Payme ilovasi shart emas, faqat kartaga SMS-xabarnoma ulangan bo'lsin. To'lov o'tishi bilan tarif darhol ochiladi.",
    beats: [500, 700, 450, 700, 1000, 700, 450, 900, 1000, 2800],
    loop: true,
    cursor: [[250, 60], [200, 168], [200, 168], null, null, [160, 157], [160, 157], null, [305, 11], [305, 11]],
    taps: [2, 6, 9],
  },
];

const NAV = ['Courses', 'AI Plan', 'Top', 'Vocab', 'Questions'] as const;

interface Tile {
  readonly icon: IconNode;
  readonly label: string;
  readonly sub: string;
  readonly x: number;
  readonly y: number;
}

const TILES: readonly Tile[] = [
  { icon: ClipboardCheck, label: 'Mock Exams', sub: 'Haqiqiy SAT formati', x: 18, y: 32 },
  { icon: GraduationCap, label: 'Courses', sub: 'Video darslar', x: 116, y: 32 },
  { icon: Library, label: 'Questions', sub: "Mavzu bo'yicha mashq", x: 214, y: 32 },
  { icon: BookOpen, label: 'Vocab', sub: "So'z yodlash", x: 18, y: 90 },
  { icon: Sparkles, label: 'AI Plan', sub: 'Shaxsiy reja', x: 116, y: 90 },
  { icon: Trophy, label: 'Top', sub: 'Haftalik reyting', x: 214, y: 90 },
];

const LESSONS = [
  { n: 1, title: 'Chiziqli tenglamalar' },
  { n: 2, title: 'Tengsizliklar' },
  { n: 3, title: 'Funksiyalar' },
  { n: 4, title: 'Kvadrat tenglamalar' },
] as const;

const OPTIONS = ['A', 'B', 'C', 'D'] as const;
const OPTION_W = [118, 150, 96, 134] as const;

const QROWS = [
  { n: 14, w: 150, mix: 'Geometry · Easy', alg: 'Algebra · Easy' },
  { n: 27, w: 118, mix: 'Algebra · Medium', alg: 'Algebra · Medium' },
  { n: 31, w: 170, mix: 'Data · Hard', alg: 'Algebra · Hard' },
] as const;

const TASKS = [
  { text: '20 ta Algebra savoli', min: '20 daq' },
  { text: "Vocab: 15 ta yangi so'z", min: '10 daq' },
  { text: 'Mock test tahlili', min: '15 daq' },
] as const;

const BOARD = [
  { name: 'Aziza', color: '#0ea5e9', pts: [2140, 2140], rank: [1, 1], me: false },
  { name: 'Jasur', color: '#8b5cf6', pts: [1980, 1980], rank: [2, 3], me: false },
  { name: 'Siz', color: '#00356b', pts: [1950, 2010], rank: [3, 2], me: true },
  { name: 'Madina', color: '#f59e0b', pts: [1720, 1720], rank: [4, 4], me: false },
] as const;

/**
 * The promo the tour types in. Until the end of 28 November 2026 (Tashkent) it is the live shared
 * code SAT9900, which makes Standard 9 900 so'm; after that the scene falls back to a made-up 20%
 * code labelled as an example, so a new pupil is never shown a code that no longer works.
 */
const LIVE_PROMO = { code: 'SAT9900', price: 9_900, until: Date.parse('2026-11-29T00:00:00+05:00'), note: '28-noyabrgacha amal qiladi' };
const EXAMPLE_PROMO = { code: 'PROMO20', discount: 0.2, note: "Kod namuna sifatida ko'rsatilgan" };

function som(n: number): string {
  return n.toLocaleString('uz-UZ');
}

@Component({
  selector: 'app-site-tour',
  imports: [Icon, CdkTrapFocus],
  encapsulation: ViewEncapsulation.None,
  host: {
    class: 'contents',
    '(document:keydown)': 'onKey($event)',
    '(window:resize)': 'onResize()',
  },
  template: `
    <ng-template #tpl>
      <div class="st-root">
        <div class="st-scrim" (click)="close()"></div>
        <div
          class="st-card"
          role="dialog"
          aria-modal="true"
          aria-labelledby="st-title"
          cdkTrapFocus
          [cdkTrapFocusAutoCapture]="true"
        >
          <div class="st-head">
            <div class="st-steps">
              @for (s of scenes; track s.id; let i = $index) {
                <button
                  type="button"
                  class="st-step"
                  [class.st-done]="i < index()"
                  [class.st-now]="i === index()"
                  [attr.aria-label]="i + 1 + '-qadam: ' + s.title"
                  [attr.aria-current]="i === index() ? 'step' : null"
                  (click)="go(i)"
                ></button>
              }
            </div>
            <button type="button" class="st-x" aria-label="Yopish" (click)="close()">
              <svg [appIcon]="X"></svg>
            </button>
          </div>

          <div class="st-stagewrap">
            <div class="st-stage" aria-hidden="true" [style.width.px]="320 * scale()" [style.height.px]="200 * scale()">
              <div class="st-canvas" [style.transform]="'scale(' + scale() + ')'">
                @for (r of [run()]; track r) {
                  @let b = beat();
                  <div class="st-scene">
                    <div class="st-bar">
                      <span class="st-logo">SAT</span>
                      <span class="st-nav">
                        @for (n of nav; track n) {
                          <span class="st-navi" [class.on]="navOn() === n">{{ n }}</span>
                        }
                      </span>
                      <span class="st-ava" [class.st-ring]="scene().id === 'pay' && b >= 9">S</span>
                    </div>

                    @switch (scene().id) {
                      @case ('welcome') {
                        @for (t of tiles; track t.label; let i = $index) {
                          <div
                            class="st-a st-box st-tile st-pop"
                            [class.st-off]="b < i + 1"
                            [style.left.px]="t.x"
                            [style.top.px]="t.y"
                          >
                            <span class="st-ic"><svg [appIcon]="t.icon"></svg></span>
                            <span class="st-tb">{{ t.label }}</span>
                            <span class="st-tm">{{ t.sub }}</span>
                          </div>
                        }
                        <div class="st-a st-bubble st-pop" [class.st-off]="b < 7" style="right:66px;top:153px">
                          Savol bo'lsa — Domla'ga yozing
                        </div>
                        <div class="st-a st-domla st-pop" [class.st-off]="b < 7" style="left:258px;top:164px">
                          <span class="st-robot"><svg [appIcon]="Bot"></svg></span>Domla
                        </div>
                      }

                      @case ('mock') {
                        <p class="st-a st-h" style="left:14px;top:28px">Courses</p>
                        <div class="st-a st-box st-card2" [class.st-ring]="b === 2" style="left:14px;top:46px;width:140px;height:70px">
                          <span class="st-ic"><svg [appIcon]="ClipboardCheck"></svg></span>
                          <span class="st-tb">Mock Exams</span>
                          <span class="st-tm">Haqiqiy SAT formati · 4 ta test</span>
                        </div>
                        <div class="st-a st-box st-card2" style="left:164px;top:46px;width:140px;height:70px">
                          <span class="st-ic"><svg [appIcon]="GraduationCap"></svg></span>
                          <span class="st-tb">SAT Math</span>
                          <span class="st-tm">24 ta video dars</span>
                        </div>
                        <div class="st-a st-box st-skel" style="left:14px;top:124px;width:290px;height:62px">
                          <span class="st-sk" style="width:90px"></span>
                          <span class="st-sk" style="width:220px"></span>
                          <span class="st-sk" style="width:170px"></span>
                        </div>

                        <div class="st-a st-exam st-fade" [class.st-off]="b < 3">
                          <div class="st-exam-head">
                            <span class="st-tb">Reading &amp; Writing</span>
                            <span class="st-timer">31:58</span>
                            <span class="st-pill" [class.hard]="b >= 6">{{ b >= 6 ? 'Module 2 · Harder' : 'Module 1' }}</span>
                          </div>
                          <span class="st-a st-sk" style="left:14px;top:32px;width:292px"></span>
                          <span class="st-a st-sk" style="left:14px;top:41px;width:280px"></span>
                          <span class="st-a st-sk" style="left:14px;top:50px;width:292px"></span>
                          <span class="st-a st-sk" style="left:14px;top:59px;width:210px"></span>
                          <span class="st-a st-sk st-sk-dark" style="left:14px;top:74px;width:180px"></span>
                          @for (o of options; track o; let i = $index) {
                            <div
                              class="st-a st-opt"
                              [class.on]="i === 2 && b >= 4 && b < 6"
                              [style.top.px]="92 + i * 20"
                              style="left:14px;width:196px;height:16px"
                            >
                              <span class="st-opt-l">{{ o }}</span>
                              <span class="st-sk" [style.width.px]="optionW[i]"></span>
                            </div>
                          }
                          <span class="st-a st-tm" style="left:224px;top:96px">Savol 3 / 27</span>
                          <div class="st-a st-exam-btn" [class.st-ring]="b === 6" style="left:252px;top:174px;width:54px;height:18px">
                            Keyingi
                          </div>
                        </div>

                        <div class="st-a st-dim st-fade" [class.st-off]="b < 7"></div>
                        <div
                          class="st-a st-box st-score st-pop"
                          [class.st-off]="b < 7"
                          style="left:70px;top:34px;width:180px;height:140px"
                        >
                          <span class="st-tm">Umumiy ball</span>
                          <span class="st-big">1480</span>
                          <span class="st-tm">400–1600</span>
                          <span class="st-line"><span>Reading &amp; Writing</span><b>720</b></span>
                          <span class="st-line"><span>Math</span><b>760</b></span>
                          <span class="st-btn" style="width:100%;height:17px;margin-top:4px">Tahlilni ko'rish</span>
                        </div>
                      }

                      @case ('course') {
                        <p class="st-a st-h" style="left:14px;top:28px">SAT Math · Algebra</p>
                        @for (l of lessons; track l.n; let i = $index) {
                          @let unlocked = i < 2 || (i === 2 && b >= 2);
                          <div
                            class="st-a st-box st-lesson"
                            [class.st-locked]="!unlocked"
                            [class.st-cur]="(i === 1 && b < 5) || (i === 2 && b >= 5)"
                            [style.top.px]="44 + i * 32"
                            style="left:14px;width:140px;height:26px"
                          >
                            <span class="st-lic" [class.st-done]="i === 0" [class.st-play]="unlocked && i > 0">
                              @if (i === 0) {
                                <svg [appIcon]="Check"></svg>
                              } @else if (!unlocked) {
                                <svg [appIcon]="Lock"></svg>
                              } @else {
                                <svg [appIcon]="Play"></svg>
                              }
                            </span>
                            <span class="st-lt">
                              <span class="st-tm">{{ l.n }}-dars</span>
                              <span class="st-tb">{{ l.title }}</span>
                            </span>
                            @if (i === 2 && b >= 2) {
                              <span class="st-new st-in">Ochildi</span>
                            }
                          </div>
                        }
                        <div class="st-a st-box st-hw" style="left:162px;top:44px;width:144px;height:90px">
                          <span class="st-tb">2-dars · Uy vazifasi</span>
                          <span class="st-tm">10 ta savol</span>
                          <span class="st-a st-tm st-amber" style="left:89px;top:29px">70%</span>
                          <div class="st-a st-track" style="left:10px;top:42px;width:124px;height:6px">
                            <div class="st-fill" [class.st-good]="b >= 2" [style.width.%]="b >= 1 ? 72 : 0"></div>
                          </div>
                          <span class="st-a st-mark" style="left:96.8px;top:37px;height:16px"></span>
                          @if (b >= 2) {
                            <span class="st-a st-ok st-in" style="left:10px;top:60px">72% — o'tdingiz ✓</span>
                          }
                        </div>
                        <p class="st-a st-tm" style="left:162px;top:142px;width:144px">
                          70% va undan yuqori → keyingi dars ochiladi
                        </p>
                      }

                      @case ('practice') {
                        <div class="st-a st-view st-fade" [class.st-off]="b >= 5">
                          <p class="st-a st-h" style="left:14px;top:28px">Savollar banki</p>
                          <p class="st-a st-tally" style="right:14px;top:29px">
                            {{ b >= 4 ? '24' : b >= 2 ? '312' : '1 240' }} ta savol
                          </p>
                          <p class="st-a st-cap" style="left:14px;top:43px">Mavzu</p>
                          <span class="st-a st-chip" [class.on]="b >= 2" style="left:14px;top:52px;width:48px">Algebra</span>
                          <span class="st-a st-chip" style="left:66px;top:52px;width:54px">Geometry</span>
                          <span class="st-a st-chip" style="left:124px;top:52px;width:70px">Advanced Math</span>
                          <span class="st-a st-chip" style="left:198px;top:52px;width:40px">Data</span>
                          <p class="st-a st-cap" style="left:14px;top:73px">Qiyinlik</p>
                          <span class="st-a st-chip" style="left:14px;top:82px;width:34px">Easy</span>
                          <span class="st-a st-chip" style="left:52px;top:82px;width:44px">Medium</span>
                          <span class="st-a st-chip" [class.on]="b >= 4" style="left:100px;top:82px;width:36px">Hard</span>
                          @for (q of qrows; track q.n; let i = $index) {
                            <div class="st-a st-box st-qrow" [style.top.px]="106 + i * 27" style="left:14px;width:292px;height:22px">
                              <span class="st-tm">#{{ q.n }}</span>
                              <span class="st-sk" [style.width.px]="q.w"></span>
                              <span class="st-tag" [class.on]="b >= 2">{{ b >= 4 ? 'Algebra · Hard' : b >= 2 ? q.alg : q.mix }}</span>
                            </div>
                          }
                        </div>

                        <div class="st-a st-view st-fade" [class.st-off]="b < 5">
                          <p class="st-a st-h" style="left:14px;top:28px">Vocab · 3-to'plam</p>
                          <p class="st-a st-tally" style="right:14px;top:29px">{{ b >= 8 ? 8 : 7 }} / 20</p>
                          <div class="st-a st-track" style="left:14px;top:38px;width:292px;height:3px">
                            <div class="st-fill" [style.width.%]="b >= 8 ? 40 : 35"></div>
                          </div>
                          <div class="st-a st-flip" style="left:90px;top:46px;width:140px;height:88px">
                            <div class="st-flip-in" [class.on]="b >= 6">
                              <div class="st-box st-face">
                                <span class="st-word">ubiquitous</span>
                                <span class="st-tm">Bosib ko'ring</span>
                              </div>
                              <div class="st-box st-face st-back">
                                <span class="st-tb" style="font-size:9px">found everywhere</span>
                                <span class="st-tm">hamma joyda uchraydigan</span>
                              </div>
                            </div>
                          </div>
                          <span class="st-a st-chip" style="left:96px;top:146px;width:62px;height:18px">Takrorlash</span>
                          <span class="st-a st-chip st-know" [class.on]="b >= 8" style="left:162px;top:146px;width:62px;height:18px">
                            Bilaman ✓
                          </span>
                        </div>
                      }

                      @case ('plan') {
                        <div class="st-a st-view st-fade" [class.st-off]="b >= 4">
                          <p class="st-a st-h" style="left:14px;top:28px">Bugungi reja</p>
                          <p class="st-a st-tm" style="left:14px;top:40px">Maqsad: 1450 ball</p>
                          <span class="st-a st-flame" style="right:14px;top:28px">
                            <svg [appIcon]="Flame"></svg>{{ b >= 3 ? 5 : 4 }} kun
                          </span>
                          @for (t of tasks; track t.text; let i = $index) {
                            <div class="st-a st-box st-task" [class.done]="b > i" [style.top.px]="56 + i * 30" style="left:14px;width:292px;height:24px">
                              <span class="st-chk" [class.on]="b > i"><svg [appIcon]="Check"></svg></span>
                              <span class="st-tt">{{ t.text }}</span>
                              <span class="st-tm" style="margin-left:auto">{{ t.min }}</span>
                            </div>
                          }
                          <p class="st-a st-tm" style="left:14px;top:148px">
                            Bajarildi: {{ b > 3 ? 3 : b }}/3{{ b >= 3 ? ' ✓' : '' }}
                          </p>
                          <div class="st-a st-track" style="left:14px;top:160px;width:292px;height:5px">
                            <div class="st-fill" [class.st-good]="b >= 3" [style.width.%]="((b > 3 ? 3 : b) / 3) * 100"></div>
                          </div>
                        </div>

                        <div class="st-a st-view st-fade" [class.st-off]="b < 4">
                          <p class="st-a st-h" style="left:14px;top:28px">Top</p>
                          <span class="st-a st-seg" style="right:14px;top:26px">
                            <span>All time</span><span class="on">This week</span>
                          </span>
                          @for (p of board; track p.name) {
                            @let rank = b >= 5 ? p.rank[1] : p.rank[0];
                            <div
                              class="st-a st-box st-rank"
                              [class.me]="p.me"
                              [style.top.px]="44 + (rank - 1) * 31"
                              style="left:14px;width:292px;height:26px"
                            >
                              <span class="st-rn">#{{ rank }}</span>
                              <span class="st-av" [style.background]="p.color">{{ p.name[0] }}</span>
                              <span class="st-tb">{{ p.name }}</span>
                              @if (p.me && b >= 5) {
                                <span class="st-plus st-in">+60</span>
                              }
                              <span class="st-pts">{{ fmt(b >= 5 ? p.pts[1] : p.pts[0]) }}</span>
                            </div>
                          }
                        </div>
                      }

                      @case ('domla') {
                        <div class="st-a st-greet" style="left:14px;top:28px;width:292px;height:40px">
                          <span class="st-tb" style="font-size:9px">Salom, Siz!</span>
                          <span class="st-tm" style="color:rgb(255 255 255 / .7)">Bugun 20 daqiqa mashq qiling</span>
                        </div>
                        <div class="st-a st-box st-skel" style="left:14px;top:76px;width:140px;height:52px">
                          <span class="st-sk" style="width:60px"></span><span class="st-sk" style="width:100px"></span>
                        </div>
                        <div class="st-a st-box st-skel" style="left:166px;top:76px;width:140px;height:52px">
                          <span class="st-sk" style="width:70px"></span><span class="st-sk" style="width:90px"></span>
                        </div>
                        <div class="st-a st-box st-skel" style="left:14px;top:136px;width:230px;height:40px">
                          <span class="st-sk" style="width:120px"></span>
                        </div>

                        <div class="st-a st-dp st-pop" [class.st-off]="b < 2" style="left:146px;top:26px;width:162px;height:130px">
                          <div class="st-dp-head">
                            <span class="st-robot"><svg [appIcon]="Bot"></svg></span>
                            <span>Domla</span>
                            <svg [appIcon]="X" class="st-dp-x"></svg>
                          </div>
                          @if (b >= 3) {
                            <span class="st-msg me st-in" style="top:28px">Bu savolda nega javob B?</span>
                          }
                          @if (b === 4) {
                            <span class="st-msg ai st-in" style="top:50px">
                              <span class="st-dots"><i></i><i></i><i></i></span>
                            </span>
                          }
                          @if (b >= 5) {
                            <span class="st-msg ai st-in" style="top:50px">
                              Matnning 2-jumlasida muallif o'z fikrini aytadi — B aynan shuni bildiradi.
                            </span>
                          }
                          <span class="st-dp-input">Savol yozing…</span>
                        </div>
                        <div class="st-a st-domla" [class.st-ring]="b === 2" style="left:258px;top:164px">
                          <span class="st-robot"><svg [appIcon]="Bot"></svg></span>Domla
                        </div>
                      }

                      @case ('plans') {
                        <p class="st-a st-h" style="left:14px;top:28px">Mock Exams</p>
                        <div class="st-a st-box st-mockc" style="left:14px;top:40px;width:140px;height:118px">
                          <span class="st-ic"><svg [appIcon]="ClipboardCheck"></svg></span>
                          <span class="st-tb">Mock test 1</span>
                          <span class="st-tm">98 savol · 2 soat 14 daq</span>
                          <span class="st-btn" style="margin-top:auto;height:18px">Boshlash</span>
                        </div>
                        <div class="st-a st-box st-mockc st-blur" style="left:166px;top:40px;width:140px;height:118px">
                          <span class="st-ic"><svg [appIcon]="ClipboardCheck"></svg></span>
                          <span class="st-tb">Mock test 2</span>
                          <span class="st-tm">98 savol · 2 soat 14 daq</span>
                        </div>
                        <span class="st-a st-lockc" style="left:225px;top:78px"><svg [appIcon]="Lock"></svg></span>
                        <span class="st-a st-upg" [class.st-ring]="b === 2" style="left:196px;top:112px;width:80px;height:18px">
                          <svg [appIcon]="Zap"></svg>Rejani yangilash
                        </span>

                        <div class="st-a st-dim st-fade" [class.st-off]="b < 2"></div>
                        <div class="st-a st-sheet st-pop" [class.st-off]="b < 2" style="left:10px;top:28px;width:300px;height:172px">
                          <p class="st-sheet-t">Rejangizni tanlang</p>
                          <div class="st-a st-box st-plan" [class.st-ring]="b >= 4" style="left:10px;top:28px;width:136px;height:136px">
                            <span class="st-popular">Ommabop</span>
                            <span class="st-tb" style="font-size:9px">Standard</span>
                            <span class="st-price">{{ fmt(basic()) }}</span>
                            <span class="st-tm">so'm / oy</span>
                            <span class="st-tm st-tagline">Barcha darslar, mock testlar va materiallar</span>
                            <span class="st-btn" style="margin-top:auto;height:17px">Tanlash</span>
                          </div>
                          <div class="st-a st-box st-plan" style="left:154px;top:28px;width:136px;height:136px">
                            <span class="st-tb" style="font-size:9px">Pro</span>
                            <span class="st-price">{{ fmt(premium()) }}</span>
                            <span class="st-tm">so'm / oy</span>
                            <span class="st-tm st-tagline">Standard'dagi hammasi + jonli online darslar</span>
                            <span class="st-btn st-btn-soft" style="margin-top:auto;height:17px">Tanlash</span>
                          </div>
                        </div>
                      }

                      @case ('promo') {
                        <div class="st-a st-dim"></div>
                        <div class="st-a st-sheet" style="left:10px;top:28px;width:300px;height:172px">
                          <div class="st-a st-box st-planrow" style="left:12px;top:8px;width:276px;height:26px">
                            <span class="st-tb">Standard</span>
                            <span class="st-tm">1 oy</span>
                            <span class="st-pricebox">
                              @if (b >= 6) {
                                <span class="st-old st-in">{{ fmt(basic()) }}</span>
                                <b class="st-new-price st-in">{{ fmt(promoPrice()) }} so'm</b>
                              } @else {
                                <b>{{ fmt(basic()) }} so'm</b>
                              }
                            </span>
                          </div>
                          <span class="st-a st-link" style="left:12px;top:42px">Promo kod bormi?</span>
                          @if (b >= 2) {
                            <span class="st-a st-input st-in" [class.focus]="b < 5" style="left:12px;top:56px;width:196px;height:18px">
                              @if (b >= 3) {
                                <span class="st-mono st-type" style="width:7ch;animation-timing-function:steps(7)">{{ promo().code }}</span>
                              } @else {
                                <span class="st-ph">Promo kod</span>
                              }
                              @if (b < 5) {
                                <span class="st-caret"></span>
                              }
                            </span>
                            <span class="st-a st-btn st-in" [class.st-ring]="b === 5" style="left:214px;top:56px;width:74px;height:18px">
                              {{ b === 5 ? '…' : 'Tekshir' }}
                            </span>
                          }
                          @if (b >= 6) {
                            <span class="st-a st-ok st-in" style="left:12px;top:82px">✓ {{ promo().percent }}% chegirma qo'llaniladi</span>
                          }
                          <div class="st-a st-payme" style="left:12px;top:116px;width:276px;height:34px">
                            <span class="st-pm-sq">P</span>
                            <span class="st-pm-t"><b>Uzcard / Humo karta</b><span class="st-tm">Payme orqali · ilova shart emas</span></span>
                            <b class="st-pm-price">{{ fmt(b >= 6 ? promoPrice() : basic()) }} so'm</b>
                          </div>
                          <span class="st-a st-tm st-note" style="left:12px;top:158px">{{ promo().note }}</span>
                        </div>
                      }

                      @case ('pay') {
                        <div class="st-a st-greet" style="left:14px;top:28px;width:292px;height:40px">
                          <span class="st-tb" style="font-size:9px">Salom, Siz!</span>
                          <span class="st-tm" style="color:rgb(255 255 255 / .7)">Bugun 20 daqiqa mashq qiling</span>
                        </div>
                        <div class="st-a st-box st-skel" style="left:14px;top:76px;width:140px;height:52px">
                          <span class="st-sk" style="width:60px"></span><span class="st-sk" style="width:100px"></span>
                        </div>
                        <div class="st-a st-box st-skel" style="left:166px;top:76px;width:140px;height:52px">
                          <span class="st-sk" style="width:70px"></span><span class="st-sk" style="width:90px"></span>
                        </div>

                        <div class="st-a st-dim st-fade" [class.st-off]="b >= 3"></div>
                        <div class="st-a st-sheet st-fade" [class.st-off]="b >= 3" style="left:10px;top:28px;width:300px;height:172px">
                          <div class="st-a st-box st-planrow" style="left:12px;top:8px;width:276px;height:26px">
                            <span class="st-tb">Standard</span>
                            <span class="st-tm">1 oy</span>
                            <span class="st-pricebox">
                              <span class="st-old">{{ fmt(basic()) }}</span>
                              <b class="st-new-price">{{ fmt(promoPrice()) }} so'm</b>
                            </span>
                          </div>
                          <span class="st-a st-ok" style="left:12px;top:42px">✓ {{ promo().code }} · {{ promo().percent }}% chegirma</span>
                          <div class="st-a st-payme" [class.st-ring]="b === 2" style="left:12px;top:116px;width:276px;height:34px">
                            <span class="st-pm-sq">P</span>
                            <span class="st-pm-t"><b>Uzcard / Humo karta</b><span class="st-tm">Payme orqali · ilova shart emas</span></span>
                            <b class="st-pm-price">{{ fmt(promoPrice()) }} so'm</b>
                          </div>
                        </div>

                        <div class="st-a st-co st-fade" [class.st-off]="b < 3 || b >= 8">
                          <div class="st-co-card">
                            <span class="st-a st-co-brand" style="left:12px;top:9px">Payme</span>
                            <span class="st-a st-co-safe" style="right:12px;top:12px">
                              <svg [appIcon]="ShieldCheck"></svg>Xavfsiz to'lov
                            </span>
                            <span class="st-a st-co-lbl" style="left:12px;top:27px">SAT Ecosystem · Standard</span>
                            <b class="st-a st-co-sum" style="left:12px;top:35px">{{ fmt(promoPrice()) }} so'm</b>
                            <span class="st-a st-co-lbl" style="left:12px;top:55px">Karta raqami</span>
                            <span class="st-a st-co-field" style="left:12px;top:62px;width:156px">
                              @if (b >= 3) {
                                <span class="st-mono st-type" style="width:19ch;animation-timing-function:steps(19)">8600 •••• •••• 4417</span>
                              }
                            </span>
                            <span class="st-a st-co-lbl" style="left:12px;top:82px">Muddati</span>
                            <span class="st-a st-co-field" style="left:12px;top:89px;width:52px">
                              @if (b >= 3) {
                                <span class="st-mono st-in" style="animation-delay:.7s">12/28</span>
                              }
                            </span>
                            @if (b >= 4) {
                              <span class="st-a st-co-lbl st-in" style="left:72px;top:82px">SMS kod</span>
                              <span class="st-a st-co-field st-in" style="left:72px;top:89px;width:96px">
                                <span class="st-mono st-type" style="width:6ch;animation-timing-function:steps(6)">482913</span>
                              </span>
                            }
                            <span class="st-a st-co-btn" [class.st-ring]="b === 6" style="left:12px;top:122px;width:156px;height:20px">
                              To'lash
                            </span>
                            @if (b >= 7) {
                              <div class="st-co-done st-in">
                                <span class="st-co-check"><svg [appIcon]="Check"></svg></span>
                                <b>To'lov qabul qilindi</b>
                                <span class="st-co-lbl" style="position:static">{{ fmt(promoPrice()) }} so'm</span>
                              </div>
                            }
                          </div>
                        </div>

                        @if (b >= 8) {
                          <div class="st-a st-toast st-in" style="left:80px;top:172px;width:160px;height:20px">
                            <svg [appIcon]="Check"></svg>Standard tarifi ochildi
                          </div>
                        }
                        <div class="st-a st-box st-menu st-pop" [class.st-off]="b < 9" style="left:184px;top:24px;width:128px">
                          <span class="st-badge-ok">Standard · 30 days left</span>
                          <span class="st-mi">Dashboard</span>
                          <span class="st-mi">Profile</span>
                          <span class="st-mi">Settings</span>
                        </div>
                      }
                    }
                  </div>
                }

                <div
                  class="st-ptr"
                  [class.st-ptr-on]="pointer().on"
                  [style.transform]="'translate(' + pointer().x + 'px,' + pointer().y + 'px)'"
                >
                  @if (tapping()) {
                    <span class="st-ripple"></span>
                  }
                  <svg class="st-arrow" [class.st-press]="tapping()" viewBox="0 0 12 16">
                    <path d="M1 1v12.6l3.3-3.1 2.3 5.3 2.2-1-2.3-5.1h4.6z" />
                  </svg>
                </div>
              </div>
            </div>
          </div>

          <div class="st-copy" aria-live="polite">
            <p class="st-eyebrow">{{ scene().eyebrow }}</p>
            <h2 id="st-title" class="st-title">{{ scene().title }}</h2>
            <p class="st-body">
              @for (part of parts(); track $index) {
                @if ($odd) {
                  <span class="st-kw">{{ part }}</span>
                } @else {
                  {{ part }}
                }
              }
            </p>
          </div>

          <div class="st-foot">
            <span class="st-count">{{ index() + 1 }} / {{ scenes.length }}</span>
            @if (index() === 0) {
              <button type="button" class="st-ghost" (click)="close()">O'tkazib yuborish</button>
            } @else {
              <button type="button" class="st-ghost" (click)="back()">Orqaga</button>
            }
            <button type="button" class="st-primary" cdkFocusInitial (click)="next()">
              {{ nextLabel() }}
              @if (!last()) {
                <svg [appIcon]="ChevronRight"></svg>
              }
            </button>
          </div>
        </div>
      </div>
    </ng-template>
  `,
  styles: `
    .st-root {
      position: fixed;
      inset: 0;
      display: grid;
      place-items: center;
      padding: 12px;
    }
    .st-scrim {
      position: absolute;
      inset: 0;
      background: rgb(3 14 30 / 0.58);
      backdrop-filter: blur(3px);
      animation: st-fade-in 0.25s ease-out both;
    }
    .st-card {
      position: relative;
      width: min(540px, 100vw - 24px);
      max-height: calc(100dvh - 24px);
      overflow-y: auto;
      overscroll-behavior: contain;
      background: hsl(var(--card));
      color: hsl(var(--foreground));
      border: 1px solid hsl(var(--border));
      border-radius: 18px;
      box-shadow: 0 24px 60px rgb(0 20 50 / 0.35);
      animation: st-card-in 0.35s cubic-bezier(0.2, 0.8, 0.2, 1) both;
    }
    .st-head {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 10px 10px 8px 18px;
    }
    .st-steps {
      flex: 1;
      display: flex;
      gap: 4px;
    }
    .st-step {
      flex: 1;
      height: 20px;
      padding: 0;
      border: 0;
      background: none;
      cursor: pointer;
      display: flex;
      align-items: center;
      border-radius: 4px;
    }
    .st-step::before {
      content: '';
      display: block;
      width: 100%;
      height: 4px;
      border-radius: 2px;
      background: hsl(var(--border));
      transition: background-color 0.3s;
    }
    .st-step.st-done::before {
      background: hsl(var(--primary) / 0.45);
    }
    .st-step.st-now::before {
      background: hsl(var(--primary));
    }
    .st-step:hover::before {
      background: hsl(var(--primary) / 0.7);
    }
    .st-x {
      flex: none;
      width: 34px;
      height: 34px;
      display: grid;
      place-items: center;
      border: 0;
      border-radius: 999px;
      background: transparent;
      color: hsl(var(--muted-foreground));
      cursor: pointer;
    }
    .st-x:hover {
      background: hsl(var(--muted));
      color: hsl(var(--foreground));
    }
    .st-x svg {
      width: 18px;
      height: 18px;
    }
    .st-step:focus-visible,
    .st-x:focus-visible,
    .st-ghost:focus-visible,
    .st-primary:focus-visible {
      outline: 2px solid hsl(var(--primary));
      outline-offset: 2px;
    }

    .st-stagewrap {
      display: flex;
      justify-content: center;
      padding: 0 11px;
    }
    .st-stage {
      position: relative;
      overflow: hidden;
      border-radius: 12px;
      background: hsl(var(--background));
      box-shadow: 0 0 0 1px hsl(var(--border));
    }

    .st-copy {
      padding: 16px 20px 2px;
      min-height: 176px;
    }
    .st-eyebrow {
      margin: 0 0 4px;
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.07em;
      text-transform: uppercase;
      color: hsl(var(--primary));
    }
    .st-title {
      margin: 0 0 6px;
      font-size: 19px;
      line-height: 1.25;
      font-weight: 750;
      letter-spacing: -0.01em;
      text-wrap: balance;
      color: hsl(var(--foreground));
    }
    .st-body {
      margin: 0;
      font-size: 14px;
      line-height: 1.6;
      color: hsl(var(--muted-foreground));
      max-width: 62ch;
    }
    .st-kw {
      padding: 1px 6px;
      border-radius: 6px;
      background: hsl(var(--primary) / 0.1);
      color: hsl(var(--primary));
      font-weight: 650;
      white-space: nowrap;
    }
    .st-foot {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 12px 16px 16px 20px;
    }
    .st-count {
      margin-right: auto;
      font-size: 12px;
      font-variant-numeric: tabular-nums;
      color: hsl(var(--muted-foreground));
    }
    .st-ghost,
    .st-primary {
      height: 40px;
      border: 0;
      border-radius: 10px;
      font-size: 14px;
      font-weight: 650;
      cursor: pointer;
      white-space: nowrap;
    }
    .st-ghost {
      padding: 0 12px;
      background: transparent;
      color: hsl(var(--muted-foreground));
    }
    .st-ghost:hover {
      background: hsl(var(--muted));
      color: hsl(var(--foreground));
    }
    .st-primary {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 0 14px 0 18px;
      background: hsl(var(--primary));
      color: hsl(var(--primary-foreground));
    }
    .st-primary:hover {
      filter: brightness(1.08);
    }
    .st-primary svg {
      width: 16px;
      height: 16px;
    }
    @media (max-width: 480px) {
      .st-copy {
        padding: 14px 16px 2px;
        min-height: 236px;
      }
      .st-title {
        font-size: 18px;
      }
      .st-foot {
        padding: 10px 12px 14px 16px;
      }
    }

    /* ---- the drawing: a 320x200 canvas, scaled ---- */
    .st-canvas {
      position: absolute;
      left: 0;
      top: 0;
      width: 320px;
      height: 200px;
      transform-origin: 0 0;
      font-size: 7px;
      line-height: 1.25;
      color: hsl(var(--foreground));
      user-select: none;
    }
    .st-canvas p {
      margin: 0;
    }
    .st-canvas svg {
      display: block;
    }
    .st-scene {
      position: absolute;
      inset: 0;
    }
    .st-a {
      position: absolute;
      box-sizing: border-box;
      transition:
        opacity 0.35s ease,
        transform 0.4s cubic-bezier(0.2, 0.8, 0.2, 1),
        box-shadow 0.25s,
        background-color 0.25s,
        border-color 0.25s,
        color 0.25s,
        top 0.6s cubic-bezier(0.4, 0, 0.2, 1);
    }
    .st-view {
      inset: 0;
    }
    /* Two views of one scene take turns: the old one is gone before the new one comes in. */
    .st-view.st-off {
      transition-duration: 0.18s;
    }
    .st-view:not(.st-off) {
      transition-delay: 0.16s;
    }
    .st-box {
      background: hsl(var(--card));
      border: 1px solid hsl(var(--border));
      border-radius: 6px;
      box-shadow: 0 1px 2px rgb(0 0 0 / 0.04);
    }
    .st-pop.st-off {
      opacity: 0;
      transform: translateY(5px) scale(0.9);
    }
    .st-fade.st-off {
      opacity: 0;
    }
    .st-sheet.st-off {
      transform: translateY(40%);
    }
    .st-in {
      animation: st-in 0.35s cubic-bezier(0.2, 0.8, 0.2, 1) both;
    }
    .st-ring {
      box-shadow: 0 0 0 2px hsl(var(--primary)) !important;
    }
    .st-h {
      font-size: 9px;
      font-weight: 750;
      letter-spacing: -0.01em;
    }
    .st-tb {
      font-size: 7.5px;
      font-weight: 650;
    }
    .st-tm {
      font-size: 6px;
      color: hsl(var(--muted-foreground));
    }
    .st-cap {
      font-size: 5.5px;
      font-weight: 650;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: hsl(var(--muted-foreground));
    }
    .st-tally {
      font-size: 6.5px;
      font-weight: 650;
      font-variant-numeric: tabular-nums;
      color: hsl(var(--muted-foreground));
    }
    .st-sk {
      display: block;
      height: 4px;
      border-radius: 2px;
      background: hsl(var(--border));
    }
    .st-skel {
      display: flex;
      flex-direction: column;
      gap: 6px;
      padding: 9px 10px;
    }
    .st-btn {
      display: grid;
      place-items: center;
      border-radius: 5px;
      background: hsl(var(--primary));
      color: hsl(var(--primary-foreground));
      font-size: 6.5px;
      font-weight: 700;
    }
    .st-btn-soft {
      background: hsl(var(--primary) / 0.12);
      color: hsl(var(--primary));
    }
    .st-dim {
      inset: 0;
      background: rgb(2 12 27 / 0.45);
    }
    .st-ok {
      font-size: 6.5px;
      font-weight: 700;
      color: #16a34a;
    }
    .st-amber {
      color: #d97706;
      font-weight: 700;
    }

    .st-bar {
      position: absolute;
      left: 0;
      top: 0;
      width: 320px;
      height: 22px;
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 0 8px;
      box-sizing: border-box;
      background: hsl(var(--card));
      border-bottom: 1px solid hsl(var(--border));
    }
    .st-logo {
      font-size: 8px;
      font-weight: 800;
      letter-spacing: 0.02em;
      color: hsl(var(--primary));
    }
    .st-nav {
      flex: 1;
      display: flex;
      gap: 2px;
    }
    .st-navi {
      padding: 2px 5px;
      border-radius: 6px;
      font-size: 6px;
      color: hsl(var(--muted-foreground));
      transition: background-color 0.25s, color 0.25s;
    }
    .st-navi.on {
      background: hsl(var(--primary) / 0.12);
      color: hsl(var(--primary));
      font-weight: 650;
    }
    .st-ava {
      width: 13px;
      height: 13px;
      border-radius: 50%;
      display: grid;
      place-items: center;
      background: hsl(var(--primary));
      color: hsl(var(--primary-foreground));
      font-size: 6.5px;
      font-weight: 700;
      transition: box-shadow 0.25s;
    }

    .st-tile {
      width: 88px;
      height: 54px;
      padding: 7px 8px;
      display: flex;
      flex-direction: column;
      gap: 1.5px;
    }
    .st-ic {
      width: 15px;
      height: 15px;
      margin-bottom: 3px;
      border-radius: 5px;
      display: grid;
      place-items: center;
      background: hsl(var(--primary) / 0.1);
      color: hsl(var(--primary));
      flex: none;
    }
    .st-ic svg {
      width: 9px;
      height: 9px;
    }
    .st-card2,
    .st-mockc {
      display: flex;
      flex-direction: column;
      gap: 2px;
      padding: 9px 10px;
    }
    .st-blur > * {
      filter: blur(1.2px);
      opacity: 0.45;
    }
    .st-lockc {
      width: 22px;
      height: 22px;
      border-radius: 50%;
      display: grid;
      place-items: center;
      background: hsl(var(--foreground) / 0.85);
      color: hsl(var(--background));
    }
    .st-lockc svg {
      width: 11px;
      height: 11px;
    }
    .st-upg {
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 3px;
      border-radius: 999px;
      background: hsl(var(--primary));
      color: hsl(var(--primary-foreground));
      font-size: 6px;
      font-weight: 700;
    }
    .st-upg svg {
      width: 7px;
      height: 7px;
    }

    .st-domla {
      width: 56px;
      height: 20px;
      display: flex;
      align-items: center;
      gap: 4px;
      padding: 0 8px 0 3px;
      border-radius: 999px;
      color: #fff;
      font-size: 7px;
      font-weight: 700;
      background: linear-gradient(135deg, #0b4a8f, #00294f 60%, #001f3f);
      box-shadow: 0 4px 10px rgb(0 31 63 / 0.35);
    }
    .st-robot {
      width: 14px;
      height: 14px;
      border-radius: 50%;
      display: grid;
      place-items: center;
      flex: none;
      color: #0b3a75;
      background: radial-gradient(circle at 35% 30%, #effcff, #a6e0ff 45%, #5b97f0);
    }
    .st-robot svg {
      width: 9px;
      height: 9px;
    }
    .st-bubble {
      padding: 4px 7px;
      border-radius: 8px 8px 2px 8px;
      background: hsl(var(--card));
      border: 1px solid hsl(var(--border));
      font-size: 6.5px;
      font-weight: 600;
      white-space: nowrap;
      box-shadow: 0 3px 8px rgb(0 0 0 / 0.08);
    }

    /* the exam stays light, as the real one does */
    .st-exam {
      inset: 0;
      z-index: 2;
      background: #fff;
      color: #1f2937;
    }
    .st-exam .st-sk {
      background: #e2e8f0;
    }
    .st-exam .st-sk-dark {
      background: #94a3b8;
    }
    .st-exam .st-tm {
      color: #64748b;
    }
    .st-exam-head {
      position: absolute;
      left: 0;
      top: 0;
      right: 0;
      height: 22px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 0 10px;
      background: #f8fafc;
      border-bottom: 1px dashed #cbd5e1;
    }
    .st-timer {
      font-size: 8px;
      font-weight: 700;
      font-variant-numeric: tabular-nums;
    }
    .st-pill {
      padding: 2px 5px;
      border-radius: 999px;
      font-size: 5.5px;
      font-weight: 700;
      background: #e2e8f0;
      color: #334155;
      transition: background-color 0.3s, color 0.3s;
    }
    .st-pill.hard {
      background: #fef3c7;
      color: #b45309;
    }
    .st-opt {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 0 6px;
      border: 1px solid #cbd5e1;
      border-radius: 5px;
      background: #fff;
    }
    .st-opt.on {
      border-color: #1d4ed8;
      background: #eff6ff;
      box-shadow: 0 0 0 1px #1d4ed8;
    }
    .st-opt-l {
      width: 9px;
      height: 9px;
      flex: none;
      border-radius: 50%;
      border: 1px solid #64748b;
      display: grid;
      place-items: center;
      font-size: 5.5px;
      font-weight: 700;
      transition: background-color 0.25s, color 0.25s;
    }
    .st-opt.on .st-opt-l {
      background: #1d4ed8;
      border-color: #1d4ed8;
      color: #fff;
    }
    .st-exam-btn {
      display: grid;
      place-items: center;
      border-radius: 999px;
      background: #1d4ed8;
      color: #fff;
      font-size: 6.5px;
      font-weight: 700;
    }
    .st-score {
      z-index: 3;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 2px;
      padding: 10px 12px;
      text-align: center;
      box-shadow: 0 10px 30px rgb(0 0 0 / 0.2);
    }
    .st-score.st-pop,
    .st-score + * {
      z-index: 3;
    }
    .st-canvas .st-dim {
      z-index: 2;
    }
    .st-big {
      margin: 2px 0;
      font-size: 24px;
      font-weight: 800;
      line-height: 1;
      letter-spacing: -0.02em;
      color: hsl(var(--primary));
      font-variant-numeric: tabular-nums;
    }
    .st-line {
      width: 100%;
      display: flex;
      justify-content: space-between;
      padding: 3px 0;
      font-size: 6.5px;
      border-top: 1px solid hsl(var(--border));
    }

    .st-lesson {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 0 7px;
    }
    .st-lesson.st-locked {
      opacity: 0.55;
    }
    .st-lesson.st-cur {
      box-shadow: 0 0 0 1.5px hsl(var(--primary));
    }
    .st-lic {
      width: 13px;
      height: 13px;
      flex: none;
      border-radius: 50%;
      display: grid;
      place-items: center;
      background: hsl(var(--muted));
      color: hsl(var(--muted-foreground));
    }
    .st-lic svg {
      width: 7px;
      height: 7px;
    }
    .st-lic.st-done {
      background: #16a34a;
      color: #fff;
    }
    .st-lic.st-play {
      background: hsl(var(--primary) / 0.12);
      color: hsl(var(--primary));
    }
    .st-lt {
      display: flex;
      flex-direction: column;
      min-width: 0;
    }
    .st-new {
      margin-left: auto;
      padding: 1.5px 4px;
      border-radius: 999px;
      background: #16a34a;
      color: #fff;
      font-size: 5.5px;
      font-weight: 700;
    }
    .st-hw {
      display: flex;
      flex-direction: column;
      gap: 1px;
      padding: 8px 10px;
    }
    .st-track {
      overflow: hidden;
      border-radius: 3px;
      background: hsl(var(--muted));
    }
    .st-fill {
      height: 100%;
      width: 0;
      border-radius: 3px;
      background: hsl(var(--primary));
      transition:
        width 1.2s cubic-bezier(0.3, 0.7, 0.3, 1),
        background-color 0.3s;
    }
    .st-fill.st-good {
      background: #16a34a;
    }
    .st-mark {
      width: 0;
      border-left: 1px dashed #d97706;
    }

    .st-chip {
      height: 16px;
      padding: 0 5px;
      display: flex;
      align-items: center;
      justify-content: center;
      border-radius: 8px;
      border: 1px solid hsl(var(--border));
      background: hsl(var(--card));
      font-size: 6px;
      font-weight: 600;
      white-space: nowrap;
    }
    .st-chip.on {
      background: hsl(var(--primary));
      border-color: hsl(var(--primary));
      color: hsl(var(--primary-foreground));
    }
    .st-know.on {
      background: #16a34a;
      border-color: #16a34a;
      color: #fff;
    }
    .st-qrow {
      display: flex;
      align-items: center;
      gap: 7px;
      padding: 0 8px;
    }
    .st-tag {
      margin-left: auto;
      padding: 1.5px 5px;
      border-radius: 999px;
      font-size: 5.5px;
      font-weight: 600;
      white-space: nowrap;
      background: hsl(var(--muted));
      color: hsl(var(--muted-foreground));
      transition: background-color 0.25s, color 0.25s;
    }
    .st-tag.on {
      background: hsl(var(--primary) / 0.12);
      color: hsl(var(--primary));
    }
    .st-flip {
      perspective: 420px;
    }
    .st-flip-in {
      position: relative;
      width: 100%;
      height: 100%;
      transform-style: preserve-3d;
      transition: transform 0.6s cubic-bezier(0.4, 0.2, 0.2, 1);
    }
    .st-flip-in.on {
      transform: rotateY(180deg);
    }
    .st-face {
      position: absolute;
      inset: 0;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 3px;
      padding: 8px;
      text-align: center;
      -webkit-backface-visibility: hidden;
      backface-visibility: hidden;
      box-shadow: 0 4px 12px rgb(0 0 0 / 0.06);
    }
    .st-back {
      transform: rotateY(180deg);
    }
    .st-word {
      font-size: 12px;
      font-weight: 800;
      letter-spacing: -0.01em;
    }

    .st-flame {
      display: flex;
      align-items: center;
      gap: 2px;
      padding: 2px 6px;
      border-radius: 999px;
      font-size: 6.5px;
      font-weight: 700;
      color: #d97706;
      background: rgb(217 119 6 / 0.12);
    }
    .st-flame svg {
      width: 8px;
      height: 8px;
    }
    .st-task {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 0 8px;
    }
    .st-chk {
      width: 11px;
      height: 11px;
      flex: none;
      border-radius: 50%;
      border: 1.2px solid hsl(var(--border));
      display: grid;
      place-items: center;
      color: #fff;
      transition: background-color 0.25s, border-color 0.25s;
    }
    .st-chk svg {
      width: 7px;
      height: 7px;
      opacity: 0;
      transform: scale(0.4);
      transition: opacity 0.25s, transform 0.25s;
    }
    .st-chk.on {
      background: #16a34a;
      border-color: #16a34a;
    }
    .st-chk.on svg {
      opacity: 1;
      transform: none;
    }
    .st-tt {
      transition: color 0.25s;
    }
    .st-task.done .st-tt {
      color: hsl(var(--muted-foreground));
      text-decoration: line-through;
    }
    .st-seg {
      display: flex;
      padding: 1.5px;
      border-radius: 999px;
      background: hsl(var(--muted));
      font-size: 5.5px;
      font-weight: 600;
    }
    .st-seg span {
      padding: 2px 6px;
      border-radius: 999px;
      color: hsl(var(--muted-foreground));
    }
    .st-seg span.on {
      background: hsl(var(--card));
      color: hsl(var(--foreground));
      box-shadow: 0 1px 2px rgb(0 0 0 / 0.1);
    }
    .st-rank {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 0 8px;
    }
    .st-box.st-rank.me {
      background: hsl(var(--primary) / 0.07);
      box-shadow: 0 0 0 1.5px hsl(var(--primary));
      z-index: 1;
    }
    .st-rn {
      width: 14px;
      font-size: 7px;
      font-weight: 800;
      color: hsl(var(--muted-foreground));
    }
    .st-av {
      width: 13px;
      height: 13px;
      border-radius: 50%;
      display: grid;
      place-items: center;
      color: #fff;
      font-size: 6px;
      font-weight: 700;
    }
    .st-pts {
      margin-left: auto;
      font-weight: 700;
      font-variant-numeric: tabular-nums;
    }
    .st-plus {
      font-size: 5.5px;
      font-weight: 700;
      color: #16a34a;
    }

    .st-greet {
      display: flex;
      flex-direction: column;
      justify-content: center;
      gap: 2px;
      padding: 0 10px;
      border-radius: 8px;
      color: #fff;
      background: linear-gradient(135deg, #0b4a8f, #00356b 55%, #001f3f);
    }
    .st-dp {
      z-index: 2;
      overflow: hidden;
      border-radius: 10px;
      color: #fff;
      background: #15335a;
      box-shadow: 0 12px 30px rgb(0 20 50 / 0.4);
      transform-origin: 100% 100%;
    }
    .st-dp-head {
      position: absolute;
      left: 0;
      right: 0;
      top: 0;
      height: 20px;
      display: flex;
      align-items: center;
      gap: 4px;
      padding: 0 6px;
      font-size: 7px;
      font-weight: 700;
      background: linear-gradient(135deg, #0b4a8f, #00294f);
    }
    .st-dp-x {
      width: 8px;
      height: 8px;
      margin-left: auto;
      opacity: 0.7;
    }
    .st-msg {
      position: absolute;
      max-width: 128px;
      padding: 4px 6px;
      border-radius: 7px;
      font-size: 6px;
      line-height: 1.35;
    }
    .st-msg.me {
      right: 6px;
      background: #2382e7;
      border-bottom-right-radius: 2px;
    }
    .st-msg.ai {
      left: 6px;
      background: rgb(255 255 255 / 0.1);
      border-bottom-left-radius: 2px;
    }
    .st-dots {
      display: flex;
      gap: 2px;
      padding: 2px 0;
    }
    .st-dots i {
      width: 3px;
      height: 3px;
      border-radius: 50%;
      background: #fff;
      animation: st-dot 1s infinite;
    }
    .st-dots i:nth-child(2) {
      animation-delay: 0.15s;
    }
    .st-dots i:nth-child(3) {
      animation-delay: 0.3s;
    }
    .st-dp-input {
      position: absolute;
      left: 6px;
      right: 6px;
      bottom: 6px;
      height: 14px;
      display: flex;
      align-items: center;
      padding: 0 6px;
      border-radius: 7px;
      font-size: 5.5px;
      color: rgb(255 255 255 / 0.5);
      background: rgb(255 255 255 / 0.08);
    }

    .st-sheet {
      z-index: 3;
      border-radius: 12px 12px 0 0;
      background: hsl(var(--card));
      box-shadow: 0 -8px 30px rgb(0 0 0 / 0.2);
    }
    .st-sheet-t {
      padding-top: 9px;
      text-align: center;
      font-size: 8.5px;
      font-weight: 750;
    }
    .st-plan {
      display: flex;
      flex-direction: column;
      gap: 1px;
      padding: 9px;
    }
    .st-price {
      margin-top: 4px;
      font-size: 12px;
      font-weight: 800;
      letter-spacing: -0.02em;
      font-variant-numeric: tabular-nums;
    }
    .st-tagline {
      margin-top: 4px;
      line-height: 1.35;
    }
    .st-popular {
      position: absolute;
      right: 7px;
      top: 8px;
      padding: 1.5px 5px;
      border-radius: 999px;
      font-size: 5px;
      font-weight: 700;
      background: hsl(var(--primary));
      color: hsl(var(--primary-foreground));
    }
    .st-planrow {
      display: flex;
      align-items: center;
      gap: 5px;
      padding: 0 9px;
    }
    .st-pricebox {
      margin-left: auto;
      display: flex;
      align-items: baseline;
      gap: 3px;
      font-variant-numeric: tabular-nums;
    }
    .st-old {
      font-size: 6px;
      text-decoration: line-through;
      color: hsl(var(--muted-foreground));
    }
    .st-new-price {
      color: #16a34a;
    }
    .st-link {
      font-size: 6.5px;
      font-weight: 650;
      color: hsl(var(--primary));
      text-decoration: underline;
      text-underline-offset: 1.5px;
    }
    .st-input {
      display: flex;
      align-items: center;
      padding: 0 6px;
      border: 1px solid hsl(var(--border));
      border-radius: 5px;
      background: hsl(var(--background));
      font-size: 7px;
    }
    .st-input.focus {
      border-color: hsl(var(--primary));
      box-shadow: 0 0 0 1.5px hsl(var(--primary) / 0.25);
    }
    .st-ph {
      color: hsl(var(--muted-foreground));
    }
    .st-mono {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    }
    .st-type {
      display: inline-block;
      overflow: hidden;
      white-space: nowrap;
      vertical-align: bottom;
      animation: st-type 0.9s both;
    }
    .st-caret {
      display: inline-block;
      width: 0.7px;
      height: 8px;
      margin-left: 1px;
      background: hsl(var(--foreground));
      animation: st-blink 1s steps(1) infinite;
    }
    .st-payme {
      display: flex;
      align-items: center;
      gap: 7px;
      padding: 0 9px;
      border: 1px solid hsl(var(--border));
      border-radius: 7px;
      background: hsl(var(--card));
    }
    .st-pm-sq {
      width: 18px;
      height: 18px;
      flex: none;
      border-radius: 5px;
      display: grid;
      place-items: center;
      background: #00aaff;
      color: #fff;
      font-size: 10px;
      font-weight: 800;
    }
    .st-pm-t {
      display: flex;
      flex-direction: column;
    }
    .st-pm-price {
      margin-left: auto;
      font-variant-numeric: tabular-nums;
    }
    .st-note {
      font-style: italic;
    }

    /* the payment page belongs to Payme, not to the site, so it keeps its own light colours */
    .st-co {
      inset: 0;
      z-index: 4;
      background: #eef2f6;
      color: #0f172a;
    }
    .st-co-card {
      position: absolute;
      left: 70px;
      top: 24px;
      width: 180px;
      height: 152px;
      border-radius: 10px;
      background: #fff;
      box-shadow: 0 8px 24px rgb(15 23 42 / 0.12);
    }
    .st-co-brand {
      font-size: 10px;
      font-weight: 800;
      color: #00aaff;
    }
    .st-co-safe {
      display: flex;
      align-items: center;
      gap: 2px;
      font-size: 5.5px;
      color: #64748b;
    }
    .st-co-safe svg {
      width: 7px;
      height: 7px;
      color: #16a34a;
    }
    .st-co-lbl {
      font-size: 5.5px;
      color: #64748b;
    }
    .st-co-sum {
      font-size: 11px;
      font-variant-numeric: tabular-nums;
    }
    .st-co-field {
      height: 16px;
      display: flex;
      align-items: center;
      padding: 0 5px;
      border: 1px solid #cbd5e1;
      border-radius: 5px;
      background: #f8fafc;
      font-size: 6.5px;
    }
    .st-co-btn {
      display: grid;
      place-items: center;
      border-radius: 6px;
      background: #00aaff;
      color: #fff;
      font-size: 7px;
      font-weight: 700;
    }
    .st-co-done {
      position: absolute;
      inset: 0;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 4px;
      border-radius: 10px;
      background: #fff;
      font-size: 8px;
    }
    .st-co-check {
      width: 26px;
      height: 26px;
      border-radius: 50%;
      display: grid;
      place-items: center;
      background: #16a34a;
      color: #fff;
    }
    .st-co-check svg {
      width: 14px;
      height: 14px;
    }
    .st-toast {
      z-index: 5;
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 5px;
      border-radius: 7px;
      background: hsl(var(--foreground));
      color: hsl(var(--background));
      font-size: 6.5px;
      font-weight: 600;
      box-shadow: 0 6px 16px rgb(0 0 0 / 0.2);
    }
    .st-toast svg {
      width: 9px;
      height: 9px;
      color: #22c55e;
    }
    .st-menu {
      z-index: 5;
      display: flex;
      flex-direction: column;
      gap: 2px;
      padding: 6px;
      box-shadow: 0 8px 20px rgb(0 0 0 / 0.14);
      transform-origin: 100% 0;
    }
    .st-badge-ok {
      align-self: flex-start;
      margin-bottom: 2px;
      padding: 2px 5px;
      border-radius: 999px;
      font-size: 5.5px;
      font-weight: 700;
      color: #16a34a;
      background: rgb(22 163 74 / 0.14);
    }
    .st-mi {
      padding: 2px 3px;
      font-size: 6.5px;
    }

    .st-ptr {
      position: absolute;
      left: 0;
      top: 0;
      z-index: 20;
      opacity: 0;
      pointer-events: none;
      transition:
        transform 0.6s cubic-bezier(0.45, 0.05, 0.25, 1),
        opacity 0.25s;
    }
    .st-ptr.st-ptr-on {
      opacity: 1;
    }
    .st-arrow {
      width: 10px;
      height: 13px;
      fill: #0f172a;
      stroke: #fff;
      stroke-width: 1.1;
      stroke-linejoin: round;
      filter: drop-shadow(0 1px 1.5px rgb(0 0 0 / 0.35));
      transform-origin: 0 0;
    }
    .st-arrow.st-press {
      animation: st-press 0.3s ease-out;
    }
    .st-ripple {
      position: absolute;
      left: -9px;
      top: -9px;
      width: 18px;
      height: 18px;
      border-radius: 50%;
      border: 1.5px solid hsl(var(--primary));
      background: hsl(var(--primary) / 0.3);
      animation: st-tap 0.55s ease-out both;
    }

    @keyframes st-fade-in {
      from {
        opacity: 0;
      }
    }
    @keyframes st-card-in {
      from {
        opacity: 0;
        transform: translateY(12px) scale(0.97);
      }
    }
    @keyframes st-in {
      from {
        opacity: 0;
        transform: translateY(4px) scale(0.94);
      }
    }
    @keyframes st-type {
      from {
        width: 0;
      }
    }
    @keyframes st-blink {
      50% {
        opacity: 0;
      }
    }
    @keyframes st-dot {
      0%,
      100% {
        opacity: 0.3;
        transform: none;
      }
      50% {
        opacity: 1;
        transform: translateY(-1.5px);
      }
    }
    @keyframes st-tap {
      from {
        opacity: 0.9;
        transform: scale(0.3);
      }
      to {
        opacity: 0;
        transform: scale(1.5);
      }
    }
    @keyframes st-press {
      50% {
        transform: scale(0.8);
      }
    }
    @media (prefers-reduced-motion: reduce) {
      .st-root *,
      .st-root *::before,
      .st-root *::after {
        transition: none !important;
        animation: none !important;
      }
    }
  `,
})
export class SiteTour {
  /** Two-way: the shell's menu sets it, the tour clears it when it closes. */
  readonly open = model(false);
  /** True on the page where the tour may open by itself (the dashboard). */
  readonly auto = input(false);
  /** A visitor who has no account yet: the last step offers sign-up instead of a plan. */
  readonly guest = input(false);
  /** The last step's "choose a plan": the host opens its upgrade modal. */
  readonly buy = output<void>();

  private readonly auth = inject(AuthStore);
  private readonly router = inject(Router);
  private readonly payments = inject(PaymentService);
  private readonly injector = inject(Injector);
  private readonly vcr = inject(ViewContainerRef);

  protected readonly scenes = SCENES;
  protected readonly nav = NAV;
  protected readonly tiles = TILES;
  protected readonly lessons = LESSONS;
  protected readonly options = OPTIONS;
  protected readonly optionW = OPTION_W;
  protected readonly qrows = QROWS;
  protected readonly tasks = TASKS;
  protected readonly board = BOARD;
  protected readonly fmt = som;

  protected readonly X = X;
  protected readonly Bot = Bot;
  protected readonly Check = Check;
  protected readonly ChevronRight = ChevronRight;
  protected readonly ClipboardCheck = ClipboardCheck;
  protected readonly Flame = Flame;
  protected readonly GraduationCap = GraduationCap;
  protected readonly Lock = Lock;
  protected readonly Play = Play;
  protected readonly ShieldCheck = ShieldCheck;
  protected readonly Zap = Zap;

  protected readonly index = signal(0);
  protected readonly beat = signal(0);
  /** Bumped on every (re)start of a scene, so the drawing remounts and plays from its first frame. */
  protected readonly run = signal(0);

  protected readonly scene = computed(() => SCENES[this.index()]);
  protected readonly last = computed(() => this.index() === SCENES.length - 1);
  protected readonly parts = computed(() => this.scene().body.split(/\[\[(.+?)\]\]/));

  protected readonly basic = computed(() => TIER_PRICES.basic);
  protected readonly premium = computed(() => TIER_PRICES.premium);
  protected readonly promo = computed(() => {
    const basic = this.basic();
    const live = Date.now() < LIVE_PROMO.until && basic > LIVE_PROMO.price;
    const price = live ? LIVE_PROMO.price : Math.round(basic * (1 - EXAMPLE_PROMO.discount));
    return {
      code: live ? LIVE_PROMO.code : EXAMPLE_PROMO.code,
      price,
      percent: basic > 0 ? Math.round((1 - price / basic) * 100) : 0,
      note: live ? LIVE_PROMO.note : EXAMPLE_PROMO.note,
    };
  });
  protected readonly promoPrice = computed(() => this.promo().price);

  protected readonly navOn = computed(() => {
    const b = this.beat();
    let on: string | null = null;
    for (const [from, label] of this.scene().nav ?? []) if (b >= from) on = label;
    return on;
  });

  /** Where the pointer is. A hidden pointer keeps its place, so it never jumps when it reappears. */
  protected readonly pointer = computed(() => {
    const path = this.scene().cursor;
    if (!path) return { x: 160, y: 120, on: false };
    const b = this.beat();
    const here = path[b] ?? null;
    let at = here;
    for (let i = b - 1; !at && i >= 0; i--) at = path[i] ?? null;
    for (let i = b + 1; !at && i < path.length; i++) at = path[i] ?? null;
    return { x: at ? at[0] : 160, y: at ? at[1] : 120, on: here !== null };
  });
  protected readonly tapping = computed(() => this.scene().taps?.includes(this.beat()) ?? false);

  private readonly ending = computed<'register' | 'buy' | 'done'>(() => {
    const user = this.auth.user();
    if (this.guest() || !user) return 'register';
    const plan = planStanding(user.subscription);
    return !plan || plan.expired ? 'buy' : 'done';
  });
  protected readonly nextLabel = computed(() => {
    if (this.index() === 0) return 'Boshlash';
    if (!this.last()) return 'Keyingisi';
    const end = this.ending();
    if (end === 'register') return "Ro'yxatdan o'tish";
    return end === 'buy' ? 'Tarif tanlash' : 'Boshladik!';
  });

  private readonly vw = signal(window.innerWidth);
  private readonly vh = signal(window.innerHeight);
  /** 320 drawing pixels to the card's width, without pushing the words off a short screen. */
  protected readonly scale = computed(() => {
    const card = Math.min(540, this.vw() - 24);
    const fit = Math.min((card - 24) / 320, (this.vh() - 330) / 200);
    return Math.max(0.8, Math.min(1.7, fit));
  });

  private readonly reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  private readonly tpl = viewChild<TemplateRef<unknown>>('tpl');
  private ref: OverlayRef | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** True between an open and its close, so a close that never followed an open does nothing. */
  private shown = false;

  constructor() {
    // Once, on the dashboard, for a new account: after the 1.2 s the other popups wait, and
    // only when nothing else is on screen. A staff answer to the pupil's report still goes first.
    effect((onCleanup) => {
      if (!this.auto() || this.open()) return;
      const user = this.auth.user();
      if (!user || !tourDue(user)) return;
      tourPending.set(true);
      if (replyWaiting() || popupOnScreen() !== null) return;
      const timer = setTimeout(() => {
        if (this.open() || replyWaiting() || popupOnScreen() !== null) return;
        this.open.set(true);
      }, 1200);
      onCleanup(() => clearTimeout(timer));
    });

    effect(() => {
      const isOpen = this.open();
      untracked(() => (isOpen ? this.start() : this.finish()));
    });

    effect(() => {
      const tpl = this.tpl();
      if (this.open() && tpl) this.attach(tpl);
      else this.detach();
    });

    // Nothing behind the tour scrolls while it is up.
    effect((onCleanup) => {
      if (!this.open()) return;
      document.documentElement.style.overflow = 'hidden';
      document.body.style.overflow = 'hidden';
      onCleanup(() => {
        document.documentElement.style.overflow = '';
        document.body.style.overflow = '';
      });
    });

    inject(DestroyRef).onDestroy(() => {
      this.stop();
      this.detach();
      if (this.shown) releasePopup(TOUR_POPUP);
      tourPending.set(false);
    });
  }

  protected go(i: number): void {
    this.index.set(Math.max(0, Math.min(SCENES.length - 1, i)));
    this.play();
  }

  protected next(): void {
    if (this.last()) this.finishWith(this.ending());
    else this.go(this.index() + 1);
  }

  protected back(): void {
    if (this.index() > 0) this.go(this.index() - 1);
  }

  protected close(): void {
    this.open.set(false);
  }

  protected onKey(e: KeyboardEvent): void {
    if (!this.open()) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      this.close();
    } else if (e.key === 'ArrowRight' && !this.last()) {
      this.go(this.index() + 1);
    } else if (e.key === 'ArrowLeft') {
      this.back();
    }
  }

  protected onResize(): void {
    this.vw.set(window.innerWidth);
    this.vh.set(window.innerHeight);
  }

  private finishWith(end: 'register' | 'buy' | 'done'): void {
    this.close();
    if (end === 'register') void this.router.navigate(['/register']);
    else if (end === 'buy') this.buy.emit();
  }

  private start(): void {
    this.shown = true;
    claimPopup(TOUR_POPUP);
    tourPending.set(true);
    this.payments.loadPrices();
    this.vw.set(window.innerWidth);
    this.vh.set(window.innerHeight);
    this.go(0);
  }

  private finish(): void {
    if (!this.shown) return;
    this.shown = false;
    this.stop();
    releasePopup(TOUR_POPUP);
    tourPending.set(false);
    const user = this.auth.user();
    if (user) markTourSeen(user.id);
  }

  /** Plays the current scene from its first beat. */
  private play(): void {
    this.stop();
    const scene = this.scene();
    this.run.update((n) => n + 1);
    if (this.reduced) {
      this.beat.set(scene.beats.length - 1);
      return;
    }
    this.beat.set(0);
    this.schedule();
  }

  private schedule(): void {
    const scene = this.scene();
    const b = this.beat();
    this.timer = setTimeout(() => {
      if (b + 1 < scene.beats.length) {
        this.beat.set(b + 1);
        this.schedule();
      } else if (scene.loop) {
        this.run.update((n) => n + 1);
        this.beat.set(0);
        this.schedule();
      }
    }, scene.beats[b]);
  }

  private stop(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  private attach(tpl: TemplateRef<unknown>): void {
    if (this.ref) return;
    this.ref = createOverlayRef(this.injector, {
      positionStrategy: createGlobalPositionStrategy(this.injector),
      hasBackdrop: false,
    });
    this.ref.attach(new TemplatePortal(tpl, this.vcr));
  }

  private detach(): void {
    if (!this.ref) return;
    this.ref.dispose();
    this.ref = null;
  }
}

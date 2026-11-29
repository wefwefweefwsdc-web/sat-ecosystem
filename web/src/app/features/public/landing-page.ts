import { EntryTrialOffer } from '@core/payments/entry-trial-offer';
import { entryTrialEligible } from '../auth/entry-trial-eligibility';
import { homeFor } from '@core/auth';
import {
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { ViewportScroller } from '@angular/common';
import { Router, RouterLink } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FileText,
  Globe,
  MapPin,
  Menu,
  Play,
  Send,
  ShoppingCart,
  X,
  type IconNode,
} from 'lucide';
import gsap from 'gsap';
import { Icon } from '@ui';
import { TrialService, type TrialMockInfo } from '@core/trial';
import { BookCart, BookCartPanel } from './book-cart';
import { AuthStore } from '@core/auth';
import {
  PaymentService,
  TIER_PRICES,
  readGuestClaim,
  type StoredGuestClaim,
  type SubscriptionTier,
} from '@core/payments';
import { ScoreCalculator } from '../exam/score-calculator';
import { UpgradeModal } from '../student/upgrade-modal';
import { SiteTour } from '../shared/site-tour';
import { BOOKS, isBookId, type Book, type BookId } from '../../data/books';
import { STUDENT_RESULTS } from '../../data/student-results';
import { TESTIMONIALS } from '../../data/testimonials';

/**
 * Port of frontend/src/pages/LandingPage.tsx — `/`.
 *
 * React split this page into seven components (CustomSelect, SocialIcons, BookCard3D,
 * HeroTestimonials, TrialSection, PricingSection and the page itself) because a CSS module
 * costs nothing to import twice. Angular's emulated encapsulation charges per component:
 * every one of those that needed `landing-page.css` would bake another copy of the same
 * 68 KB into the bundle. So the whole page is one component, and what React expressed as a
 * sub-component is expressed here as an `@for` loop or a helper method.
 *
 * The stylesheet is `LandingPage.module.css` copied verbatim, with every class renamed from
 * `x` to `lp-x`. CSS modules hash their class names, so the React page could safely call a
 * class `container`, `section` or `button`; here the same names are plain global-looking
 * strings that Tailwind also defines, and Tailwind's copy is *not* scoped out of a
 * component's DOM. The `lp-` prefix is what replaces the hash.
 *
 * Three things in this page are imperative because they were imperative in React too:
 * the GSAP hero timeline, the two IntersectionObservers (platform reveal, pricing stagger),
 * and the results carousel's interval. They run from `afterNextRender` and unwind through
 * `destroyRef`.
 */

const SOCIAL_LINKS = {
  telegram: 'https://t.me/satislomxon',
  instagram: 'https://www.instagram.com/sat_club.uz',
  youtube: 'https://www.youtube.com/@satislomxon',
};

const CONTACT_LINKS = {
  adminTelegram: 'https://t.me/satislomxonadmin',
  phone1: '+998 95 828 02 33',
  phone2: '+998 95 848 02 33',
};

const TICKER_STATS = [
  { value: '3500+', label: 'Aktiv Foydalanuvchilar' },
  { value: '300+', label: 'Video Darslar' },
  { value: '100+', label: 'Amaliy Testlar' },
  { value: '353', label: 'SAT 1400+ / 1600' },
  { value: '400+', label: 'SAT Math 800 / 800' },
  { value: '2000+', label: 'SAT Math 750 / 800' },
];

const TEACHERS = [
  {
    name: 'Islomxon Saidov',
    role: 'SAT Math va English Muallifi | Bosh Ustoz',
    photo: '/teachers/islomxon.jpg',
    score: 'SAT Math 800 / 800',
    university: '',
    stats: [
      { value: '10,000+', label: "O'quvchilar" },
      { value: '400+', label: 'Math 800/800' },
      { value: '353+', label: 'SAT 1400+' },
    ],
    certs: ['TOEFL', 'Cambridge A-level ×3', 'IB'],
  },
  {
    name: 'Begzod Zaynullaev',
    role: 'SAT Math Ustozi | Kitob Muallifi',
    photo: '/teachers/begzod.jpg',
    score: 'SAT Math 790 / 800',
    university: '',
    stats: [
      { value: '10,000+', label: "O'quvchilar" },
      { value: '300+', label: 'Math 800/800' },
    ],
    certs: ['IELTS', 'IB'],
  },
];

const CARDS_PER_PAGE = 3;
const TOTAL_PAGES = Math.ceil(STUDENT_RESULTS.length / CARDS_PER_PAGE);

const ANNOUNCEMENT = {
  active: true,
  label: 'Kitoblar',
  text: 'Foundation Digital SAT kitoblari — Math va English seriyalari mavjud!',
  cta: "Kitoblarni ko'rish",
};

const TRIAL_STATS = [
  { v: '98+', l: 'Savol' },
  { v: '4', l: 'Modul' },
  { v: 'Bepul', l: "To'lov yo'q" },
];

const PLATFORM_FEATURES = [
  { bold: '100+ Digital SAT mock', rest: " to'liq imtihonlar, avtomatik baholash" },
  { bold: '150+ video dars', rest: " istalgan vaqtda, istalgan mavzuni ko'rish" },
  { bold: 'Kunlik / haftalik / oylik testlar', rest: ' va Vocabulary quizlar' },
  { bold: 'Study Plan', rest: ' va Score Calculator vositalari' },
  { bold: 'Moslashuvchan rejim:', rest: ' Full test, Math only, R&W only, Single module' },
];

/**
 * One navy family across all seven spines — light at the top, deepest at the bottom — so the
 * shelf reads as one series instead of blue books next to purple ones. Values come from the
 * brand ramp in styles.css.
 */
const BOOK_PALETTES = [
  { spine: '#001F3F', cover: 'linear-gradient(160deg, #4A90D9 0%, #1565C0 100%)' },
  { spine: '#001A33', cover: 'linear-gradient(160deg, #2E7BC9 0%, #0B4A8F 100%)' },
  { spine: '#00294F', cover: 'linear-gradient(160deg, #1565C0 0%, #00356B 100%)' },
  { spine: '#00203D', cover: 'linear-gradient(160deg, #0B4A8F 0%, #00294F 100%)' },
  { spine: '#001729', cover: 'linear-gradient(160deg, #00356B 0%, #001F3F 100%)' },
  { spine: '#001222', cover: 'linear-gradient(160deg, #00294F 0%, #001A33 100%)' },
  { spine: '#000E1B', cover: 'linear-gradient(160deg, #001F3F 0%, #001222 100%)' },
];

/**
 * Standard and Pro unlock the same *platform* content. Pro's difference is a real
 * off-platform service — we contact the buyer and put them in the live online classes — so
 * there is still no extra backend gating between the two. Keep PRO_EXTRAS in step with
 * PRO_PERKS in upgrade-modal.ts. Prices come from the shared payment service so the modal
 * and this page can never drift apart.
 */
const STANDARD_FEATURES = [
  'Barcha 34 ta Mock testlar',
  'Barcha video kurslar',
  "AI o'qish rejasi",
  'Score Calculator',
  "Lug'at bo'limi",
  'Natijalar tahlili va grafik',
  'Imtihon sanasi yaqinlashganda eslatma',
];

const PRO_EXTRAS = [
  'Ustozlar bilan jonli online darslar',
  "Sotib olgandan so'ng siz bilan bog'lanamiz",
  "Jonli darslarda to'g'ridan-to'g'ri savol-javob",
];

const som = (n: number): string => n.toLocaleString('uz-UZ');

interface PricingPlan {
  tier: string;
  amount: string;
  currency: string;
  duration: string;
  featured: boolean;
  features: string[];
  cta: string;
  /** A link for the free plan; a paid plan opens a checkout instead. */
  href?: string;
  buy?: SubscriptionTier;
  btnClass: string;
}

/** Built on each read so a price the CRM changed reaches the cards (TIER_PRICES is a signal). */
function pricingPlans(): PricingPlan[] {
  return [
    {
      tier: 'Free',
      amount: '0',
      currency: "so'm",
      duration: 'Doimiy bepul',
      featured: false,
      features: [
        "Bepul ro'yxatdan o'tish",
        'Namuna mock testlari',
        'Score Calculator',
        "Lug'at bo'limi",
      ],
      cta: "Ro'yxatdan o'tish",
      href: '/register',
      btnClass: 'lp-pricingBtnOutline',
    },
    {
      tier: 'Standard',
      amount: som(TIER_PRICES.basic),
      currency: "so'm/oy",
      duration: "To'liq kirish, oylik",
      featured: true,
      features: STANDARD_FEATURES,
      cta: 'Sotib olish',
      buy: 'basic',
      btnClass: 'lp-pricingBtnPrimary',
    },
    {
      tier: 'Pro',
      amount: som(TIER_PRICES.premium),
      currency: "so'm/oy",
      duration: 'Standard + jonli online darslar',
      featured: false,
      features: [...STANDARD_FEATURES, ...PRO_EXTRAS],
      cta: 'Sotib olish',
      buy: 'premium',
      btnClass: 'lp-pricingBtnOutline',
    },
  ];
}

const FAQ = [
  {
    q: 'SAT Ecosystem platformasi nima?',
    a: "Bu platform Islomxon Saidov jamoasi tomonidan SAT imtihoniga tayyorlanish uchun yaratilgan. Online va offline kurslar, 100+ amaliy testlar, mock testlar, lug'at bo'limlari va batafsil statistika mavjud.",
  },
  {
    q: 'Mock test va oddiy test qanday farq qiladi?',
    a: "Oddiy testlar har doim ochiq — istalgan vaqt boshlashingiz mumkin. Mock testlar o'qituvchi bergan maxsus kod orqali kiriladi va haqiqiy imtihon sharoitini simulyatsiya qiladi. Tugatgandan so'ng batafsil hisobot elektron pochtangizga yuboriladi.",
  },
  {
    q: 'Ball kalkulyatori qanday ishlaydi?',
    a: "Dashboard ichidagi Score Calculator bo'limida har bir modul uchun to'g'ri javoblar sonini kiriting. Adaptive yoki oddiy scoring rejimini tanlang — tizim 200-1600 oralig'idagi taxminiy ballingizni va percentileni ko'rsatadi.",
  },
  {
    q: "Online kurs qanday formatda o'tkaziladi?",
    a: 'Online kurs Telegram platformasi orqali jonli darslar ko’rinishida bo’ladi. +300 ta video dars, +100 ta amaliy test va malakali ustozlar bilan ishlash imkoniyati mavjud. Barcha resurslar platformada saqlanadi.',
  },
  {
    q: "Offline kurs qaerda o'tkaziladi?",
    a: "Offline kurslar o'quv markazimizda o'tkaziladi: haftada 3 kun SAT English va 3 kun SAT Math. Har hafta mock test o'tkaziladi va natijalar tahlil qilinadi.",
  },
  {
    q: 'Vocabulary bo’limi nima uchun?',
    a: "SAT uchun muhim bo'lgan so'zlarni o'rganish uchun Quizlet uslubida tuzilgan bo'lim. Flashcard, Learn va Match o'yin rejimlari orqali 25 ta so'zlik to'plamlarni samarali o'zlashtirish mumkin.",
  },
];

/**
 * lucide dropped its brand icons, so Instagram and YouTube are inlined from the same
 * lucide-react release the React page rendered — identical path data, identical <svg>.
 */
const Instagram: IconNode = [
  ['rect', { width: '20', height: '20', x: '2', y: '2', rx: '5', ry: '5' }],
  ['path', { d: 'M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z' }],
  ['line', { x1: '17.5', x2: '17.51', y1: '6.5', y2: '6.5' }],
];

const Youtube: IconNode = [
  [
    'path',
    {
      d: 'M2.5 17a24.12 24.12 0 0 1 0-10 2 2 0 0 1 1.4-1.4 49.56 49.56 0 0 1 16.2 0A2 2 0 0 1 21.5 7a24.12 24.12 0 0 1 0 10 2 2 0 0 1-1.4 1.4 49.55 49.55 0 0 1-16.2 0A2 2 0 0 1 2.5 17',
    },
  ],
  ['path', { d: 'm10 15 5-3-5-3z' }],
];

@Component({
  selector: 'app-landing-page',
  imports: [RouterLink, Icon, ScoreCalculator, UpgradeModal, BookCartPanel, SiteTour],
  styleUrl: './landing-page.css',
  host: { 'class': 'contents' },
  template: `
    <div class="lp-container">
      <!--
        Banner, navbar and the mobile dropdown share one fixed stack, so the navbar always
        sits directly under the banner's real height. They used to be two independently fixed
        layers with a hardcoded 40px offset, which the banner overran as soon as its text
        wrapped on a phone.
      -->
      <div class="lp-topBar" #topBar>
        @if (showBanner()) {
          <div class="lp-announcementBanner" [class.lp-entryBanner]="entryOffer()">
            <div class="lp-announcementInner">
              @if (entryOffer()) {
                <span class="lp-entryDuration"><span class="lp-entryDot" aria-hidden="true"></span>{{ trialHours() }} SOAT BEPUL</span>
                <span class="lp-announcementText">Standard rejasini sinab ko'ring. <strong>Birinchi qadamingiz bizdan.</strong></span>
                <a [routerLink]="entryRoute()" [queryParams]="entryParams()" class="lp-entryBannerCta">Bepul boshlash <span aria-hidden="true">&#8599;</span></a>
              } @else {
                <span class="lp-announcementLabel">{{ announcement.label }}</span>
                <span class="lp-announcementText">{{ announcement.text }}</span>
                <button type="button" class="lp-announcementCta" (click)="scrollToBooks()">{{ announcement.cta }}</button>
              }
            </div>
            <button
              type="button"
              class="lp-announcementClose"
              (click)="dismissBanner()"
              aria-label="Close"
            >
              <svg [appIcon]="X" style="width: 16px; height: 16px"></svg>
            </button>
          </div>
        }

        <nav class="lp-nav" #navBar>
          <a routerLink="/" class="lp-logo" (click)="closeMenu()">SAT<span> Ecosystem</span></a>

          <!-- Center links (desktop only) -->
          <div class="lp-navCenter">
            <a href="#trial" (click)="jumpTo($event, 'trial')">Sinov Testi</a>
            <a href="#courses" (click)="jumpTo($event, 'courses')">Kurslar</a>
            <a href="#books" (click)="jumpTo($event, 'books')">Kitoblar</a>
            <a href="#results" (click)="jumpTo($event, 'results')">Natijalar</a>
            <a href="#faq" (click)="jumpTo($event, 'faq')">FAQ</a>
            <a href="#about" (click)="jumpTo($event, 'about')">Biz haqimizda</a>
            <a href="#contact" (click)="jumpTo($event, 'contact')">Bog'lanish</a>
          </div>

          <!--
            Right actions — on mobile only "Kirish" survives here; registration moves into
            the dropdown as a full-width CTA.
          -->
          <div class="lp-navRight">
            <a routerLink="/login" class="lp-button lp-buttonOutline">Kirish</a>
            <a routerLink="/register" class="lp-button lp-navRegister">
              Ro'yxatdan O'tish
              <svg [appIcon]="ChevronRight" style="width: 16px; height: 16px"></svg>
            </a>
          </div>

          <button
            type="button"
            class="lp-hamburger"
            (click)="menuOpen.set(!menuOpen())"
            aria-label="Menu"
            [attr.aria-expanded]="menuOpen()"
          >
            @if (menuOpen()) {
              <svg [appIcon]="X" style="width: 22px; height: 22px"></svg>
            } @else {
              <svg [appIcon]="Menu" style="width: 22px; height: 22px"></svg>
            }
          </button>
        </nav>

        @if (menuOpen()) {
          <div class="lp-mobileMenu">
            <a href="#trial" (click)="jumpTo($event, 'trial')" class="lp-mobileMenuHighlight">Sinov Testi</a>
            <a href="#courses" (click)="jumpTo($event, 'courses')">Kurslar</a>
            <a href="#resources" (click)="jumpTo($event, 'resources')">Resurslar</a>
            <a href="#books" (click)="jumpTo($event, 'books')">Kitoblar</a>
            <a href="#results" (click)="jumpTo($event, 'results')">Natijalar</a>
            <a href="#calculator" (click)="jumpTo($event, 'calculator')">Score Calculator</a>
            <a href="#faq" (click)="jumpTo($event, 'faq')">FAQ</a>
            <a href="#about" (click)="jumpTo($event, 'about')">Biz haqimizda</a>
            <a href="#contact" (click)="jumpTo($event, 'contact')">Bog'lanish</a>
            <a routerLink="/register" (click)="closeMenu()" class="lp-mobileMenuCta">
              Ro'yxatdan O'tish
              <svg [appIcon]="ChevronRight" style="width: 16px; height: 16px"></svg>
            </a>
            <div
              class="lp-mobileMenuSocial"
              style="display: flex; gap: 1rem; align-items: center"
            >
              <a
                [href]="social.telegram"
                target="_blank"
                rel="noopener noreferrer"
                aria-label="Telegram"
                style="color: inherit; transition: color 0.2s"
              >
                <svg [appIcon]="Send" style="width: 20px; height: 20px"></svg>
              </a>
              <a
                [href]="social.instagram"
                target="_blank"
                rel="noopener noreferrer"
                aria-label="Instagram"
                style="color: inherit; transition: color 0.2s"
              >
                <svg [appIcon]="Instagram" style="width: 20px; height: 20px"></svg>
              </a>
              <a
                [href]="social.youtube"
                target="_blank"
                rel="noopener noreferrer"
                aria-label="YouTube"
                style="color: inherit; transition: color 0.2s"
              >
                <svg [appIcon]="Youtube" style="width: 20px; height: 20px"></svg>
              </a>
            </div>
          </div>
        }
      </div>

      <!-- Hero — split layout -->
      <section class="lp-heroSection" [class.lp-entryHero]="entryOffer()" #hero>
        <div class="lp-heroGrid">
          <div>
            @if (entryOffer()) {
              <a [routerLink]="entryRoute()" [queryParams]="entryParams()" class="lp-heroTrialTag"><span class="lp-entryDot" aria-hidden="true"></span> {{ trialHours() }} soat Standard. Mutlaqo bepul. <span aria-hidden="true">&#8594;</span></a>
            }
            <h1 class="lp-heroTitle" data-hero-title>
              4 yillik davlat grantiga ega bo'ling.
            </h1>
            <p class="lp-heroSubtitle" data-hero-sub>
              Islomxon Saidov jamoasi bilan SAT ga tayyorlaning. Har yili yuzlab o'quvchimiz
              davlat granti bilan chet el universitetlariga kiradi.
            </p>
            <div data-hero-btns style="display: flex; gap: 1rem; flex-wrap: wrap">
              <a [routerLink]="entryOffer() ? entryRoute() : '/register'" [queryParams]="entryOffer() ? entryParams() : null" class="lp-button">
                {{ entryOffer() ? 'Standardni bepul boshlash' : "Ro'yxatdan O'tish" }}
                <svg [appIcon]="ChevronRight" style="width: 20px; height: 20px"></svg>
              </a>
              <a routerLink="/login" class="lp-button lp-buttonOutline">Kirish</a>
            </div>
            <button type="button" class="lp-tourLink" (click)="tourOpen.set(true)">
              <span class="lp-tourPlay"><svg [appIcon]="Play"></svg></span>
              Sayt qanday ishlaydi?
              <span class="lp-tourLen">1 daqiqa</span>
            </button>
            @if (entryOffer()) {
              <p class="lp-heroTrialNote">Karta talab qilinmaydi. Har bir o'quvchi uchun bir marta.<br />Sinov platformaga kirganingizda boshlanadi.</p>
            }
          </div>
          <div class="lp-heroImageCol" data-hero-testimonials>
            <div class="lp-testimonialWrap">
              <div class="lp-testimonialTrack">
                @for (t of doubledTestimonials; track $index) {
                  <div class="lp-testimonialCard">
                    <div class="lp-testimonialAvatar" [style.background]="t.color">
                      {{ t.initials }}
                    </div>
                    <div style="flex: 1; min-width: 0">
                      <div class="lp-testimonialName">{{ t.name }}</div>
                      <div class="lp-testimonialMsg">{{ t.msg }}</div>
                    </div>
                  </div>
                }
              </div>
            </div>
          </div>
        </div>
      </section>

      <!-- Trial test section -->
      <section id="trial" class="lp-trialSection">
        <div class="lp-trialInner">
          <div class="lp-trialLeft">
            <div class="lp-trialOverline">Bepul Sinov Testi</div>
            <h2 class="lp-trialHeading">Haqiqiy SAT mock testni bepul sinab ko'ring</h2>
            <p class="lp-trialDesc">
              Ro'yxatdan o'tish shart emas. Mock 1, 2 yoki 3 ni tanlang va hoziroq boshlang.
              Ballingizni ko'rish uchun bepul akkaunt oching.
            </p>
            <div class="lp-trialStats">
              @for (s of trialStats; track s.l) {
                <div>
                  <div class="lp-trialStatVal">{{ s.v }}</div>
                  <div class="lp-trialStatLabel">{{ s.l }}</div>
                </div>
              }
            </div>
          </div>

          <div class="lp-trialCard">
            <h3 class="lp-trialCardTitle">Mock testni tanlang</h3>
            <p class="lp-trialCardSub">Ro'yxatdan o'tish shart emas — hoziroq boshlang</p>

            <input
              class="lp-trialNameInput"
              [value]="guestName()"
              (input)="guestName.set($any($event.target).value)"
              (keydown)="onGuestNameKeydown($event)"
              placeholder="Ismingiz (ixtiyoriy)"
            />

            <div class="lp-mockList">
              @if (mocks().length === 0) {
                @for (n of [1, 2, 3]; track n) {
                  <div class="lp-mockRow" style="opacity: 0.4">
                    <div class="lp-mockRowInfo">
                      <span class="lp-mockRowTitle">MOCK {{ n }}</span>
                      <span class="lp-mockRowMeta">98 savol · 134 min</span>
                    </div>
                    <button type="button" class="lp-mockRowBtn" disabled>Boshlash</button>
                  </div>
                }
              } @else {
                @for (mock of mocks(); track mock.id) {
                  <div class="lp-mockRow">
                    <div class="lp-mockRowInfo">
                      <span class="lp-mockRowTitle">{{ mock.title }}</span>
                      <span class="lp-mockRowMeta">
                        {{ mock.question_count }} savol · {{ mock.time_limit_minutes }} min
                      </span>
                    </div>
                    <button
                      type="button"
                      class="lp-mockRowBtn"
                      (click)="startMock(mock.id)"
                      [disabled]="startingId() !== null"
                    >
                      {{ startingId() === mock.id ? '...' : 'Boshlash' }}
                    </button>
                  </div>
                }
              }
            </div>

            <p class="lp-trialNote">Ballingizni ko'rish uchun bepul akkaunt kerak bo'ladi</p>
          </div>
        </div>
      </section>

      <!-- Stats ticker -->
      <div class="lp-tickerWrap">
        <div class="lp-ticker">
          @for (stat of doubledTickerStats; track $index) {
            <div class="lp-tickerItem">
              <span class="lp-tickerValue">{{ stat.value }}</span>
              <span class="lp-tickerLabel">{{ stat.label }}</span>
            </div>
          }
        </div>
      </div>

      <!-- Books grid — before courses -->
      <section class="lp-bookShowSection" id="books">
        <div style="text-align: center; margin-bottom: 3rem">
          <span class="lp-bookShowEyebrow">Foundation Digital SAT Series</span>
          <h2 class="lp-sectionTitle" style="margin: 0.75rem 0 0.5rem">Bizning Kitoblar</h2>
          <p class="lp-sectionDesc" style="margin: 0 auto; max-width: 520px">
            7 ta kitob. Math va English seriyalari. Islomxon Saidov &amp; Begzod Zaynullaev.
            <strong style="color: #16a34a">Har biri 50 000 so'm.</strong>
            Bir nechtasini savatga qo'shib, bitta buyurtma bering.
          </p>
        </div>

        <!--
          The 2025 covers each have their own colour, so the badge, series line and Buy
          button take the book's accent (data/books.ts) instead of one blue per series.
        -->
        <div
          class="lp-bookShowGrid"
          style="grid-template-columns: repeat(4, 1fr); max-width: 1280px"
        >
          @for (book of mathBooks; track book.id; let i = $index) {
            <div
              [id]="'book-' + book.id"
              [class]="'lp-bookShowCard lp-bookDelay' + i"
              [class.lp-bookShowCardHighlight]="highlightBook() === book.id"
            >
              <div class="lp-bookShowCover">
                <img [src]="book.cover" [alt]="book.label" (error)="hideImage($event)" />
                <span class="lp-bookShowBadge" [style.background]="book.accent">{{ book.label }}</span>
              </div>
              <div class="lp-bookShowBody">
                <span class="lp-bookShowSeries" [style.color]="book.accent">📐 Math Series</span>
                <h3 class="lp-bookShowTitle">{{ shortTitle(book) }}</h3>
                <p class="lp-bookShowDesc">{{ book.desc }}</p>
                <div class="lp-bookShowFooter">
                  <span class="lp-bookShowPrice">{{ book.price }}</span>
                  <div class="lp-bookShowActions">
                    @if (book.pdf) {
                      <a
                        [href]="book.pdf"
                        target="_blank"
                        rel="noopener noreferrer"
                        class="lp-bookShowPdfBtn"
                      >
                        <svg [appIcon]="FileText" style="width: 12px; height: 12px"></svg>
                        Ko'rish
                      </a>
                    }
                    <button
                      type="button"
                      class="lp-bookShowBuyBtn"
                      [style.background]="cart.qtyOf(book.id) ? '#16a34a' : 'linear-gradient(135deg, ' + book.accent + ', #14141c)'"
                      [attr.aria-label]="cartLabel(book)"
                      (click)="addToCart(book)"
                    >
                      @if (cart.qtyOf(book.id); as n) {
                        <svg [appIcon]="Check" style="width: 12px; height: 12px"></svg>
                        Savatda · {{ n }}
                      } @else {
                        <svg [appIcon]="ShoppingCart" style="width: 12px; height: 12px"></svg>
                        Savatga
                      }
                    </button>
                  </div>
                </div>
              </div>
            </div>
          }
        </div>

        <div
          class="lp-bookShowGrid"
          style="grid-template-columns: repeat(3, 1fr); max-width: 960px; margin-top: 1.25rem"
        >
          @for (book of englishBooks; track book.id; let i = $index) {
            <div
              [id]="'book-' + book.id"
              [class]="'lp-bookShowCard lp-bookDelay' + (i + 4)"
              [class.lp-bookShowCardHighlight]="highlightBook() === book.id"
            >
              <div class="lp-bookShowCover">
                <img [src]="book.cover" [alt]="book.label" (error)="hideImage($event)" />
                <span class="lp-bookShowBadge" [style.background]="book.accent">{{ book.label }}</span>
              </div>
              <div class="lp-bookShowBody">
                <span class="lp-bookShowSeries" [style.color]="book.accent">📖 English Series</span>
                <h3 class="lp-bookShowTitle">{{ shortTitle(book) }}</h3>
                <p class="lp-bookShowDesc">{{ book.desc }}</p>
                <div class="lp-bookShowFooter">
                  <span class="lp-bookShowPrice">{{ book.price }}</span>
                  <div class="lp-bookShowActions">
                    @if (book.pdf) {
                      <a
                        [href]="book.pdf"
                        target="_blank"
                        rel="noopener noreferrer"
                        class="lp-bookShowPdfBtn"
                      >
                        <svg [appIcon]="FileText" style="width: 12px; height: 12px"></svg>
                        Ko'rish
                      </a>
                    }
                    <button
                      type="button"
                      class="lp-bookShowBuyBtn"
                      [style.background]="cart.qtyOf(book.id) ? '#16a34a' : 'linear-gradient(135deg, ' + book.accent + ', #14141c)'"
                      [attr.aria-label]="cartLabel(book)"
                      (click)="addToCart(book)"
                    >
                      @if (cart.qtyOf(book.id); as n) {
                        <svg [appIcon]="Check" style="width: 12px; height: 12px"></svg>
                        Savatda · {{ n }}
                      } @else {
                        <svg [appIcon]="ShoppingCart" style="width: 12px; height: 12px"></svg>
                        Savatga
                      }
                    </button>
                  </div>
                </div>
              </div>
            </div>
          }
        </div>

        <!-- The cart: a floating pill once something is in it, and the checkout drawer. -->
        <app-book-cart />
      </section>

      <!-- Platform showcase -->
      <section
        #platform
        class="lp-platformSection"
        [class.lp-platformSectionVisible]="platformVisible()"
      >
        <div class="lp-platformInner">
          <div class="lp-platformGrid">
            <div class="lp-platformImgWrap lp-platformSlideLeft">
              <div class="lp-platformMockup">
                <div class="lp-platformMockupBar">
                  <span class="lp-platformMockupDot" style="background: #ff5f57"></span>
                  <span class="lp-platformMockupDot" style="background: #febc2e"></span>
                  <span class="lp-platformMockupDot" style="background: #28c840"></span>
                  <div class="lp-platformMockupUrl">satecosystem.uz</div>
                </div>
                <img src="/mockphoto/mock.png" alt="SAT platformasi" class="lp-platformImg" />
              </div>
            </div>

            <div class="lp-platformText lp-platformSlideRight">
              <span class="lp-platformHat">Onlayn O'quv Platformasi</span>
              <h2 class="lp-platformFeaturesTitle" data-gsap="title">
                Bir platformada hamma narsa
              </h2>
              <ul class="lp-platformFeatureList" data-gsap="features">
                @for (f of platformFeatures; track f.bold; let i = $index) {
                  <li class="lp-platformFeatureItem" [style.animation-delay]="featureDelay(i)">
                    <span class="lp-platformCheck">
                      <svg
                        [appIcon]="CheckCircle2"
                        style="width: 14px; height: 14px; color: white"
                      ></svg>
                    </span>
                    <span><strong>{{ f.bold }}</strong>{{ f.rest }}</span>
                  </li>
                }
              </ul>
              <a routerLink="/register" class="lp-platformCta">
                Platformaga kirish
                <svg [appIcon]="ChevronRight" style="width: 18px; height: 18px"></svg>
              </a>
            </div>
          </div>
        </div>
      </section>

      <!-- Courses -->
      <section class="lp-section" id="courses">
        <h2 class="lp-sectionTitle" data-gsap="title">O'quv Dasturlari</h2>
        <p class="lp-sectionDesc" data-gsap="desc">
          Online va Offline formatlarda SAT imtihoniga tayyorgarlik kurslari.
        </p>
        <div class="lp-courseGrid" data-gsap="cards">
          <div class="lp-courseCard">
            <div>
              <svg
                [appIcon]="Globe"
                style="
                  width: 40px;
                  height: 40px;
                  color: var(--accent-color);
                  margin-bottom: 1.5rem;
                "
              ></svg>
              <h3 class="lp-courseCardTitle">Online Kurs</h3>
              <p class="lp-courseCardSubtitle">
                Telegram Platformasida Jonli Darslar va Online Resurslar
              </p>
              <ul class="lp-courseCardList">
                <li>
                  <svg [appIcon]="CheckCircle2" [style]="checkStyle"></svg>
                  Jonli Darslar Malakali Ustozlar Bilan
                </li>
                <li>
                  <svg [appIcon]="CheckCircle2" [style]="checkStyle"></svg>
                  +300 Video Darslar
                </li>
                <li>
                  <svg [appIcon]="CheckCircle2" [style]="checkStyle"></svg>
                  +100 Amaliy Testlar
                </li>
                <li>
                  <svg [appIcon]="CheckCircle2" [style]="checkStyle"></svg>
                  Yuqori Natijaga Erishish Uchun Strategiyalar
                </li>
              </ul>
            </div>
            <a routerLink="/register" class="lp-cardButton">Ro'yxatdan O'tish</a>
          </div>

          <div class="lp-courseCard">
            <div>
              <svg
                [appIcon]="MapPin"
                style="
                  width: 40px;
                  height: 40px;
                  color: var(--accent-color);
                  margin-bottom: 1.5rem;
                "
              ></svg>
              <h3 class="lp-courseCardTitle">Offline Kurs</h3>
              <p class="lp-courseCardSubtitle">
                O'quv markazimizda tashkil etilgan SAT kurslari
              </p>
              <img src="/hero-classroom.jpg" alt="Offline kurs sinfi" class="lp-courseImage" />
              <div class="lp-offlineItem">
                <span class="lp-pillBadge">SAT English</span>
                <span class="lp-offlineItemText">3 kun SAT English</span>
              </div>
              <div class="lp-offlineItem">
                <span class="lp-pillBadge">SAT Math</span>
                <span class="lp-offlineItemText">3 kun SAT Math</span>
              </div>
              <div class="lp-offlineItem">
                <span class="lp-pillBadge">Haftalik Mock Test</span>
                <span class="lp-offlineItemText">Haftalik Natijalar Tahlili</span>
              </div>
            </div>
            <a
              [href]="contact.adminTelegram"
              target="_blank"
              rel="noopener noreferrer"
              class="lp-cardButton"
            >
              Kursga Yozilish
            </a>
          </div>
        </div>
      </section>

      <!-- Books shelf -->
      <section
        class="lp-section"
        id="resources"
        style="background: var(--bg-secondary); text-align: center"
      >
        <div
          style="
            font-size: 0.72rem;
            font-weight: 700;
            letter-spacing: 0.12em;
            text-transform: uppercase;
            color: var(--accent-color);
            margin-bottom: 0.75rem;
          "
        >
          O'quv Materiallar
        </div>
        <h2 class="lp-sectionTitle" data-gsap="title" style="margin: 0 0 1rem">
          Har bir darsda o'z kitoblarimizdan foydalanamiz
        </h2>
        <p
          class="lp-sectionDesc"
          data-gsap="desc"
          style="margin: 0 auto 3.5rem; max-width: 560px"
        >
          Bu kitoblarni biz o'zimiz yozdik va har kuni darslarimizda qo'llaymiz. Online kurs,
          offline darslar va platformadagi barcha materiallar shu kitoblar asosida tuzilgan.
        </p>
        <div class="lp-booksGrid" data-gsap="cards">
          @for (book of books; track book.label; let i = $index) {
            <div
              style="display: flex; flex-direction: column; align-items: center; width: 150px"
            >
              <div
                class="lp-bookCard3D"
                style="display: flex; width: 150px"
                [style.animation-delay]="shelfDelay(i)"
              >
                <!-- Spine -->
                <div
                  [style.background]="palette(i).spine"
                  style="width: 16px; border-radius: 3px 0 0 3px; flex-shrink: 0"
                ></div>
                <!-- Cover -->
                <div
                  [style.background]="palette(i).cover"
                  style="
                    flex: 1;
                    border-radius: 0 5px 5px 0;
                    overflow: hidden;
                    min-height: 210px;
                    position: relative;
                  "
                >
                  @if (!coverFailed().has(book.id)) {
                    <img
                      [src]="book.cover"
                      [alt]="book.title"
                      (error)="markCoverFailed(book.id)"
                      style="width: 100%; height: 100%; object-fit: cover; display: block"
                    />
                  } @else {
                    <!-- CSS fallback when the image is missing -->
                    <div
                      style="
                        width: 100%;
                        height: 100%;
                        padding: 1rem 0.85rem;
                        display: flex;
                        flex-direction: column;
                        justify-content: space-between;
                        position: relative;
                      "
                    >
                      <div
                        style="
                          position: absolute;
                          inset: 0;
                          background: linear-gradient(
                            135deg,
                            rgba(255, 255, 255, 0.1) 0%,
                            transparent 55%
                          );
                          pointer-events: none;
                        "
                      ></div>
                      <span
                        style="
                          font-size: 0.58rem;
                          font-weight: 800;
                          letter-spacing: 0.1em;
                          text-transform: uppercase;
                          color: rgba(255, 255, 255, 0.65);
                          background: rgba(0, 0, 0, 0.2);
                          border-radius: 100px;
                          padding: 0.18rem 0.5rem;
                          align-self: flex-start;
                          position: relative;
                        "
                      >
                        {{ book.label }}
                      </span>
                      <div style="position: relative">
                        <div
                          style="
                            font-size: 0.6rem;
                            color: rgba(255, 255, 255, 0.5);
                            font-weight: 600;
                            margin-bottom: 0.25rem;
                            text-transform: uppercase;
                            letter-spacing: 0.08em;
                          "
                        >
                          Foundation Digital SAT
                        </div>
                        <div
                          style="
                            font-size: 0.88rem;
                            font-weight: 800;
                            color: white;
                            line-height: 1.25;
                          "
                        >
                          {{ subject(book) }}
                        </div>
                      </div>
                    </div>
                  }
                </div>
              </div>
              <div
                style="
                  margin-top: 0.7rem;
                  font-size: 0.73rem;
                  color: var(--text-secondary);
                  font-weight: 600;
                  text-align: center;
                "
              >
                {{ book.label }}
              </div>
            </div>
          }
        </div>
      </section>

      <!-- Teachers -->
      <section class="lp-section" id="about">
        <h2 class="lp-sectionTitle" data-gsap="title">Ustozlarimiz</h2>
        <p class="lp-sectionDesc" data-gsap="desc">
          Islomxon Saidov va Begzod Zaynullaev — SAT yo'nalishi bo'yicha O'zbekistondagi eng
          tajribali ustozlar.
        </p>
        <div class="lp-teachersGrid" data-gsap="cards">
          @for (teacher of teachers; track teacher.name) {
            <div class="lp-teacherCard">
              <div class="lp-teacherPhotoWrap">
                @if (teacher.photo) {
                  <img [src]="teacher.photo" [alt]="teacher.name" />
                } @else {
                  <div class="lp-teacherPhotoPlaceholder">{{ initials(teacher.name) }}</div>
                }
              </div>
              <div class="lp-teacherInfo">
                <h3 class="lp-teacherName">{{ teacher.name }}</h3>
                <p class="lp-teacherRole">{{ teacher.role }}</p>
                @if (teacher.university) {
                  <p class="lp-teacherUniversity">{{ teacher.university }}</p>
                }
                <div class="lp-teacherScore">{{ teacher.score }}</div>
                <div class="lp-teacherStatsRow">
                  @for (s of teacher.stats; track s.label) {
                    <div class="lp-teacherStat">
                      <span class="lp-teacherStatValue">{{ s.value }}</span>
                      <span class="lp-teacherStatLabel">{{ s.label }}</span>
                    </div>
                  }
                </div>
                <div class="lp-teacherCerts">
                  @for (c of teacher.certs; track c) {
                    <span class="lp-teacherCert">{{ c }}</span>
                  }
                </div>
              </div>
            </div>
          }
        </div>
      </section>

      <!-- Score calculator -->
      <div id="calculator" style="background: var(--bg-secondary); padding: 6rem 2rem">
        <div style="max-width: 1100px; margin: 0 auto">
          <h2 class="lp-sectionTitle" data-gsap="title" style="text-align: center">
            SAT Score Calculator
          </h2>
          <p
            class="lp-sectionDesc"
            data-gsap="desc"
            style="text-align: center; margin: 0 auto 3rem"
          >
            Enter your correct answers per module and instantly see your estimated score — no
            login required.
          </p>
          <app-score-calculator />
        </div>
      </div>

      <!-- Pricing -->
      <div class="lp-pricingSection" id="pricing">
        <div class="lp-pricingInner">
          <div style="text-align: center">
            <span class="lp-pricingLabel">Tariflar</span>
            <h2 class="lp-pricingTitle">Maqsadingizga mos rejani tanlang</h2>
            <p class="lp-pricingSubtitle">
              Bepul boshlang — istagan vaqtda Standard yoki Pro rejaga o'ting.
            </p>
          </div>

          <div class="lp-pricingGrid" #pricingGrid>
            @for (plan of plans(); track plan.tier; let i = $index) {
              <div
                class="lp-pricingCard"
                [class.lp-pricingCardFeatured]="plan.featured"
                [style.opacity]="pricingRevealed() ? 1 : 0"
                [style.transform]="planTransform(plan)"
                [style.transition]="planTransition()"
                [style.transition-delay]="planDelay(i)"
              >
                @if (plan.featured) {
                  <div class="lp-featuredBadge">Eng mashhur</div>
                }
                <p class="lp-pricingTier">{{ plan.tier }}</p>
                <div class="lp-pricingPrice">
                  <span class="lp-pricingAmount">{{ plan.amount }}</span>
                  <span class="lp-pricingCurrency">{{ plan.currency }}</span>
                </div>
                <p class="lp-pricingDuration">{{ plan.duration }}</p>
                <hr class="lp-pricingDivider" />
                <ul class="lp-pricingFeatures">
                  @if (!plan.buy && trialHours(); as hours) {
                    <li>Ro'yxatdan o'tganda {{ hours }} soat Standard bepul</li>
                  }
                  @for (f of plan.features; track f) {
                    <li>{{ f }}</li>
                  }
                </ul>
                @if (plan.buy; as tier) {
                  <button
                    type="button"
                    [class]="'lp-pricingBtn ' + plan.btnClass"
                    (click)="buy(tier)"
                  >
                    {{ plan.cta }}
                  </button>
                } @else {
                  <a [routerLink]="plan.href" [class]="'lp-pricingBtn ' + plan.btnClass">
                    {{ plan.cta }}
                  </a>
                }
              </div>
            }
          </div>

          @if (guestClaim(); as kept) {
            <a class="lp-pricingResume" [routerLink]="['/claim', kept.code]">
              To'lov kodingiz: <span>{{ kept.code }}</span> &#8212; davom etish
            </a>
          }

          <p class="lp-pricingNote">
            Payme orqali to'lang. Savollar uchun:
            <a
              href="https://t.me/satislomxonadmin"
              style="color: #8fbee8"
              target="_blank"
              rel="noopener noreferrer"
              >&#64;satislomxonadmin</a
            >
            ga murojaat qiling.
          </p>
        </div>
      </div>

      <!-- Student results carousel -->
      <section class="lp-resultsSection" id="results">
        <h2 class="lp-sectionTitle" data-gsap="title" style="text-align: center">
          O'quvchilarimiz Natijalari
        </h2>
        <p
          class="lp-sectionDesc"
          data-gsap="desc"
          style="text-align: center; margin: 0 auto 3rem"
        >
          Islomxon Saidov jamoasi o'quvchilarining haqiqiy SAT natijalari.
        </p>
        <div class="lp-carouselWrap" data-gsap="fade">
          <!-- Sliding track — N cards wide, shows 3 at a time -->
          <div class="lp-carouselOuter">
            <div
              class="lp-carouselTrack"
              [style.width.%]="trackWidthPercent"
              [style.transform]="trackTransform()"
            >
              @for (r of results; track $index) {
                <div class="lp-resultCard" [style.flex-basis.%]="cardBasisPercent">
                  <div class="lp-resultCardInner">
                    <a
                      [href]="r.photo"
                      target="_blank"
                      rel="noopener noreferrer"
                      class="lp-resultProofLarge"
                    >
                      <img [src]="r.photo" [alt]="r.name + ' SAT score'" />
                    </a>
                    <div class="lp-resultBottom">
                      <div class="lp-resultScore" [style.color]="r.color">{{ r.score }}</div>
                      <div class="lp-resultScoreLabel">/ 1600</div>
                      <div class="lp-resultBreakdown">
                        <span class="lp-resultChip">Math <strong>{{ r.math }}</strong></span>
                        <span class="lp-resultChip">R&amp;W <strong>{{ r.ebrw }}</strong></span>
                      </div>
                      <p class="lp-resultName">{{ r.name }}</p>
                      <p class="lp-resultNote">{{ r.note }}</p>
                    </div>
                  </div>
                </div>
              }
            </div>
          </div>
          <div class="lp-carouselDots">
            @for (i of pageIndexes; track i) {
              <button
                type="button"
                class="lp-dot"
                [class.lp-dotActive]="i === resultPage()"
                (click)="resultPage.set(i)"
                [attr.aria-label]="'Page ' + (i + 1)"
              ></button>
            }
          </div>
        </div>
      </section>

      <!-- FAQ -->
      <div id="faq" style="background: var(--bg-secondary)">
        <div class="lp-faqSection">
          <h2 class="lp-faqTitle" data-gsap="title">Ko'p So'raladigan Savollar</h2>
          <p class="lp-faqSubtitle">
            Platformamiz, kurslar va testlar haqida tez-tez beriladigan savollarga javoblar.
          </p>
          <div class="lp-faqList" data-gsap="cards">
            @for (item of faq; track item.q) {
              <details class="lp-faqItem">
                <summary>
                  {{ item.q }}
                  <svg [appIcon]="ChevronDown" class="lp-faqChevron"></svg>
                </summary>
                <p class="lp-faqAnswer">{{ item.a }}</p>
              </details>
            }
          </div>
        </div>
      </div>

      <!-- Contact strip -->
      <section class="lp-contactStrip" id="contact">
        <div class="lp-contactInner">
          <h2 class="lp-contactTitle" data-gsap="title">Biz Bilan Bog'laning</h2>
          <div class="lp-contactColumns" data-gsap="cards">
            <div>
              <h4>Telegram</h4>
              <p>
                <a [href]="social.telegram" target="_blank" rel="noopener noreferrer"
                  >&#64;satislomxon</a
                >
              </p>
              <p>
                <a [href]="contact.adminTelegram" target="_blank" rel="noopener noreferrer"
                  >&#64;satislomxonadmin</a
                >
              </p>
            </div>
            <div>
              <h4>Telefon</h4>
              <p><a href="tel:+998958280233">{{ contact.phone1 }}</a></p>
              <p><a href="tel:+998958480233">{{ contact.phone2 }}</a></p>
            </div>
          </div>
          <div style="display: flex; justify-content: center">
            <div style="display: flex; gap: 1rem; align-items: center">
              <a
                [href]="social.telegram"
                target="_blank"
                rel="noopener noreferrer"
                aria-label="Telegram"
                style="color: inherit; transition: color 0.2s"
              >
                <svg [appIcon]="Send" style="width: 20px; height: 20px"></svg>
              </a>
              <a
                [href]="social.instagram"
                target="_blank"
                rel="noopener noreferrer"
                aria-label="Instagram"
                style="color: inherit; transition: color 0.2s"
              >
                <svg [appIcon]="Instagram" style="width: 20px; height: 20px"></svg>
              </a>
              <a
                [href]="social.youtube"
                target="_blank"
                rel="noopener noreferrer"
                aria-label="YouTube"
                style="color: inherit; transition: color 0.2s"
              >
                <svg [appIcon]="Youtube" style="width: 20px; height: 20px"></svg>
              </a>
            </div>
          </div>
          <div style="margin-top: 2rem">
            <a routerLink="/register" class="lp-button lp-buttonWhite">
              Ro'yxatdan O'tish
              <svg [appIcon]="ChevronRight" style="width: 20px; height: 20px"></svg>
            </a>
          </div>
        </div>
      </section>

      <!-- Footer -->
      <footer class="lp-footer">
        <div class="lp-logo" style="display: inline-block; margin-bottom: 0.5rem">
          SAT<span> Ecosystem</span>
        </div>
        <nav class="lp-footerLinks" aria-label="Hujjatlar">
          <a routerLink="/privacy">Maxfiylik siyosati</a>
          <a routerLink="/return-policy">Qaytarish siyosati</a>
        </nav>
        <p>© {{ year }} SAT Ecosystem.</p>
      </footer>
    </div>

    <!-- The pricing buttons' checkout: the dashboard's pop-up, once there is an account -->
    <app-upgrade-modal [(open)]="upgradeOpen" [tier]="buyTier()" />

    <!-- The animated walk-through. Only on a click here: an ad visitor is never interrupted. -->
    @defer (when tourOpen()) {
      <app-site-tour [(open)]="tourOpen" (buy)="buy('basic')" />
    }
  `,
})
export class LandingPage {
  private readonly auth = inject(AuthStore);
  private readonly entryTrial = inject(EntryTrialOffer);
  private readonly payments = inject(PaymentService);
  private readonly trial = inject(TrialService);
  protected readonly cart = inject(BookCart);
  private readonly router = inject(Router);
  private readonly scroller = inject(ViewportScroller);
  private readonly destroyRef = inject(DestroyRef);

  /**
   * `?book=` — bound by `withComponentInputBinding()`. The study plan links here with the
   * book that covers a student's weak topic, so land them on that exact cover rather than
   * the top of the shelf.
   */
  readonly book = input('');
  /**
   * `?buy=basic|premium` — where the sign-up and sign-in pages send a visitor back to, so the
   * checkout of the plan they picked opens as soon as they have an account.
   */
  readonly buyParam = input('', { alias: 'buy' });

  protected readonly Check = Check;
  protected readonly CheckCircle2 = CheckCircle2;
  protected readonly ChevronDown = ChevronDown;
  protected readonly ChevronRight = ChevronRight;
  protected readonly Play = Play;
  protected readonly FileText = FileText;
  protected readonly Globe = Globe;
  protected readonly Instagram = Instagram;
  protected readonly MapPin = MapPin;
  protected readonly Menu = Menu;
  protected readonly Send = Send;
  protected readonly ShoppingCart = ShoppingCart;
  protected readonly X = X;
  protected readonly Youtube = Youtube;

  protected readonly announcement = ANNOUNCEMENT;
  protected readonly social = SOCIAL_LINKS;
  protected readonly contact = CONTACT_LINKS;
  protected readonly teachers = TEACHERS;
  protected readonly plans = computed(pricingPlans);
  protected readonly faq = FAQ;
  protected readonly books = BOOKS;
  protected readonly results = STUDENT_RESULTS;
  protected readonly platformFeatures = PLATFORM_FEATURES;
  protected readonly trialStats = TRIAL_STATS;
  protected readonly year = new Date().getFullYear();

  /** Both marquees render their list twice so the CSS translate can loop seamlessly. */
  protected readonly doubledTestimonials = [...TESTIMONIALS, ...TESTIMONIALS];
  protected readonly doubledTickerStats = [...TICKER_STATS, ...TICKER_STATS];

  protected readonly mathBooks = BOOKS.filter((b) => b.series === 'math');
  protected readonly englishBooks = BOOKS.filter((b) => b.series === 'english');

  protected readonly pageIndexes = Array.from({ length: TOTAL_PAGES }, (_, i) => i);
  protected readonly trackWidthPercent = (STUDENT_RESULTS.length / CARDS_PER_PAGE) * 100;
  protected readonly cardBasisPercent = 100 / STUDENT_RESULTS.length;

  /** lucide's `color` prop is just `color` on the <svg>, since every stroke is currentColor. */
  protected readonly checkStyle = 'width: 20px; height: 20px; color: var(--accent-color)';

  private readonly topBarRef = viewChild<ElementRef<HTMLElement>>('topBar');
  private readonly navBarRef = viewChild<ElementRef<HTMLElement>>('navBar');
  private readonly heroRef = viewChild<ElementRef<HTMLElement>>('hero');
  private readonly platformRef = viewChild<ElementRef<HTMLElement>>('platform');
  private readonly pricingGridRef = viewChild<ElementRef<HTMLElement>>('pricingGrid');

  protected readonly buyTier = signal<SubscriptionTier>('basic');
  protected readonly upgradeOpen = signal(false);
  protected readonly tourOpen = signal(false);
  /** The free hours a new account gets, while that rule is On — the Free card says so then. */
  protected readonly trialHours = this.entryTrial.hours;
  protected readonly entryOffer = computed(() => entryTrialEligible(this.trialHours(), this.auth.user()));
  protected readonly entryRoute = computed(() => this.auth.isAuthenticated() ? homeFor(this.auth.role()) : '/register');
  protected readonly entryParams = computed(() => this.auth.isAuthenticated() ? null : { next: '/dashboard' });
  /**
   * A pay-first order from an earlier visit (the landing page took those until 30 Oct 2026), so
   * it can still be put on an account.
   */
  protected readonly guestClaim = signal<StoredGuestClaim | null>(
    this.auth.isAuthenticated() ? null : readGuestClaim(),
  );

  protected readonly menuOpen = signal(false);
  protected readonly resultPage = signal(0);
  protected readonly platformVisible = signal(false);
  protected readonly pricingRevealed = signal(false);
  protected readonly highlightBook = signal<BookId | null>(null);
  protected readonly showBanner = signal(ANNOUNCEMENT.active && !sessionFlag('landing_banner_v2_dismissed'));

  // Trial section
  protected readonly mocks = signal<TrialMockInfo[]>([]);
  protected readonly guestName = signal('');
  protected readonly startingId = signal<number | null>(null);

  protected readonly trackTransform = computed(
    () => 'translateX(-' + (this.resultPage() * 100) / TOTAL_PAGES + '%)',
  );

  constructor() {
    this.payments.loadPrices();
    this.entryTrial.load();

    // Back from signing in with a plan picked: open its checkout once, then drop the parameter.
    effect(() => {
      const tier = this.buyParam();
      if (tier !== 'basic' && tier !== 'premium') return;
      untracked(() => {
        if (!this.auth.isAuthenticated()) return;
        this.buy(tier);
        void this.router.navigate([], { queryParams: { buy: null }, queryParamsHandling: 'merge', replaceUrl: true });
      });
    });

    this.trial
      .getMocks()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (mocks) => this.mocks.set(mocks),
        error: () => {
          /* the skeleton rows stay — the rest of the page does not depend on this */
        },
      });

    // The carousel is a plain timer, exactly as React had it.
    const carousel = setInterval(
      () => this.resultPage.update((p) => (p + 1) % TOTAL_PAGES),
      4000,
    );
    this.destroyRef.onDestroy(() => clearInterval(carousel));

    effect((onCleanup) => {
      const wanted = this.book();
      untracked(() => {
        if (!wanted || !isBookId(wanted)) return;
        // One frame of slack so the grid has laid out before we scroll to it; then a
        // second pass, because the covers above the shelf finish loading after that and
        // push the card back down. `block: 'center'` clears the fixed top bar by itself.
        let clear: ReturnType<typeof setTimeout> | undefined;
        const centre = () =>
          document
            .getElementById('book-' + wanted)
            ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        const scroll = setTimeout(() => {
          centre();
          this.highlightBook.set(wanted);
          clear = setTimeout(() => this.highlightBook.set(null), 2500);
        }, 250);
        const settle = setTimeout(centre, 1200);
        onCleanup(() => {
          clearTimeout(scroll);
          clearTimeout(settle);
          if (clear !== undefined) clearTimeout(clear);
        });
      });
    });

    afterNextRender(() => {
      this.trackTopBarHeight();
      this.runHeroTimeline();
      this.revealOnScroll(this.platformRef()?.nativeElement, 0.12, this.platformVisible);
      this.revealOnScroll(this.pricingGridRef()?.nativeElement, 0.15, this.pricingRevealed);
    });
  }

  /**
   * The banner + navbar stack is `position: fixed` with no fixed height (the banner wraps
   * on a phone, and dismissing it makes the stack shorter), so anything that scrolls to a
   * section has to measure it rather than guess. Two consumers:
   *
   *  - `ViewportScroller.setOffset`, which is what the router calls through when a link
   *    arrives with a `fragment` (see `anchorScrolling` in app.config.ts);
   *  - `--lp-topbar-h`, which `landing-page.css` feeds to `scroll-margin-top` for the
   *    native paths (`scrollIntoView`, a re-click of the hash already in the URL).
   *
   * The scroller is an application singleton, so the offset is put back on destroy.
   */
  private trackTopBarHeight(): void {
    const nav = this.navBarRef()?.nativeElement;
    // The variable has to sit on an *ancestor* of the sections for it to inherit down to
    // them, and the fixed stack is their sibling — so it goes on the page container.
    const host = this.topBarRef()?.nativeElement.closest('.lp-container');
    if (!nav || !(host instanceof HTMLElement)) return;

    const apply = () => {
      host.style.setProperty('--lp-topbar-h', this.topBarOffset() + 'px');
    };
    apply();
    this.scroller.setOffset(() => [0, this.topBarOffset()]);

    const observer = new ResizeObserver(apply);
    observer.observe(nav);
    this.destroyRef.onDestroy(() => {
      observer.disconnect();
      this.scroller.setOffset([0, 0]);
    });
  }

  /**
   * How far down the page a section has to stop so its heading clears the fixed stack.
   * Measured from the navbar's bottom edge rather than the whole stack's height, because
   * the open mobile dropdown is part of that stack and must not count.
   */
  private topBarOffset(): number {
    const nav = this.navBarRef()?.nativeElement;
    return (nav ? nav.getBoundingClientRect().bottom : 72) + 12;
  }

  /**
   * The in-page nav. The browser's own `#id` handling puts the section's top edge at the
   * top of the viewport, i.e. underneath the fixed bar, and the router never sees a plain
   * `href="#..."` at all — so the jump is done here, with the measured offset.
   */
  protected jumpTo(event: Event, id: string): void {
    const menuWasOpen = this.menuOpen();
    this.closeMenu();
    if (!document.getElementById(id)) return;
    event.preventDefault();
    // A frame of slack so a dropdown that was just closed is out of the DOM first.
    if (menuWasOpen) requestAnimationFrame(() => this.scrollToId(id));
    else this.scrollToId(id);
  }

  private scrollToId(id: string): void {
    const el = document.getElementById(id);
    if (!el) return;
    const top = el.getBoundingClientRect().top + window.scrollY - this.topBarOffset();
    window.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
    // Keep the address bar in step without letting the browser re-scroll.
    history.replaceState(history.state, '', '#' + id);
  }

  /** The one GSAP use left on the site: a four-step entrance for the hero column. */
  private runHeroTimeline(): void {
    const host = this.heroRef()?.nativeElement;
    if (!host) return;
    const ctx = gsap.context(() => {
      const tl = gsap.timeline({ defaults: { ease: 'power3.out' } });
      tl.from('[data-hero-title]', { y: 60, opacity: 0, duration: 0.9 })
        .from('[data-hero-sub]', { y: 30, opacity: 0, duration: 0.7 }, '-=0.55')
        .from('[data-hero-btns]', { y: 20, opacity: 0, duration: 0.6 }, '-=0.45')
        .from('[data-hero-testimonials]', { x: 50, opacity: 0, duration: 0.85 }, '-=0.65');
    }, host);
    this.destroyRef.onDestroy(() => ctx.revert());
  }

  /** Flip `flag` the first time `el` scrolls into view, then stop watching. */
  private revealOnScroll(
    el: HTMLElement | undefined,
    threshold: number,
    flag: { set(value: boolean): void },
  ): void {
    if (!el) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        flag.set(true);
        observer.disconnect();
      },
      { threshold },
    );
    observer.observe(el);
    this.destroyRef.onDestroy(() => observer.disconnect());
  }

  protected closeMenu(): void {
    this.menuOpen.set(false);
  }

  protected scrollToBooks(): void {
    this.scrollToId('books');
  }

  protected dismissBanner(): void {
    setSessionFlag('landing_banner_v2_dismissed');
    this.showBanner.set(false);
  }

  protected shortTitle(book: Book): string {
    return book.series === 'math'
      ? book.title.replace('Foundation Digital SAT Math — ', 'Math ')
      : book.title.replace('Foundation Digital SAT English — ', 'English ');
  }

  protected subject(book: Book): string {
    return book.label.includes('Math') ? 'Math' : 'English';
  }

  protected palette(index: number): { spine: string; cover: string } {
    return BOOK_PALETTES[index % BOOK_PALETTES.length]!;
  }

  /** The shelf staggers 0.45s per cover; the feature list 0.1s per row after 0.25s. */
  protected shelfDelay(index: number): string {
    return index * 0.45 + 's';
  }

  protected featureDelay(index: number): string {
    return 0.25 + index * 0.1 + 's';
  }

  protected initials(name: string): string {
    return name
      .split(' ')
      .map((w) => w[0])
      .join('');
  }

  protected isExternal(href: string): boolean {
    return href.startsWith('http');
  }

  /**
   * A pricing card's "Sotib olish". Every payment has to name the account it is for, so a visitor
   * who is not signed in opens one (or signs in) first; `?buy=` brings them back to this checkout.
   */
  protected buy(tier: SubscriptionTier): void {
    if (!this.auth.isAuthenticated()) {
      void this.router.navigate(['/register'], { queryParams: { next: '/?buy=' + tier } });
      return;
    }
    this.buyTier.set(tier);
    this.upgradeOpen.set(true);
  }

  /**
   * React reset the three pricing cards to `opacity: 0; translateY(40px)` and then, on
   * intersection, transitioned them in 120 ms apart with `setTimeout`. A transition-delay
   * says the same thing declaratively.
   */
  protected planTransform(plan: PricingPlan): string {
    if (!this.pricingRevealed()) return 'translateY(40px)';
    return plan.featured ? 'translateY(0) scale(1.03)' : 'translateY(0)';
  }

  protected planTransition(): string {
    return this.pricingRevealed() ? 'opacity 0.55s ease, transform 0.55s ease' : '';
  }

  protected planDelay(index: number): string {
    return this.pricingRevealed() ? index * 120 + 'ms' : '0ms';
  }

  /** The 3-D shelf falls back to a drawn cover; the shop grid just hides a broken image. */
  private readonly failedCovers = signal<ReadonlySet<BookId>>(new Set());

  protected coverFailed(): ReadonlySet<BookId> {
    return this.failedCovers();
  }

  protected markCoverFailed(id: BookId): void {
    this.failedCovers.update((set) => new Set(set).add(id));
  }

  protected hideImage(event: Event): void {
    const img = event.target;
    if (img instanceof HTMLImageElement) img.style.visibility = 'hidden';
  }

  protected onGuestNameKeydown(event: KeyboardEvent): void {
    const first = this.mocks()[0];
    if (event.key === 'Enter' && first) this.startMock(first.id);
  }

  protected startMock(testId: number): void {
    if (this.startingId() !== null) return;
    this.startingId.set(testId);
    this.trial
      .start(this.guestName().trim() || 'Mehmon', '', testId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (res) => {
          try {
            sessionStorage.setItem(`trial_module_${res.token}`, JSON.stringify(res.first_module));
          } catch {
            /* a private window without session storage still gets the exam */
          }
          void this.router.navigate(['/trial/exam'], { queryParams: { token: res.token } });
        },
        error: () => this.startingId.set(null),
      });
  }

  protected cartLabel(book: Book): string {
    const n = this.cart.qtyOf(book.id);
    return n ? book.label + ': savatda ' + n + ' ta. Savatni ochish' : book.label + " savatga qo'shish";
  }

  /** First tap puts the book in the cart; once it is there, the button opens the cart. */
  protected addToCart(book: Book): void {
    if (this.cart.qtyOf(book.id)) this.cart.open.set(true);
    else this.cart.add(book.id);
  }
}

/** sessionStorage throws in a private window; a missing flag simply means "not yet". */
function sessionFlag(key: string): boolean {
  try {
    return sessionStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}

function setSessionFlag(key: string): void {
  try {
    sessionStorage.setItem(key, '1');
  } catch {
    /* nothing to remember, so the banner or modal may return next visit */
  }
}

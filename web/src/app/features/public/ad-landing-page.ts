import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  computed,
  inject,
  signal,
  viewChild,
  afterNextRender,
} from '@angular/core';
import { Title } from '@angular/platform-browser';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { OrdersService, type AdLead } from '@core/orders';
import { metaEvent } from '@core/telemetry/meta-pixel';
import { STUDENT_RESULTS } from '../../data/student-results';

/**
 * /kurs — the page an Instagram / Facebook ad sends people to. One job: a name and a phone
 * number for the sales team. Everything on it either earns trust (results, teachers, what the
 * course is) or points back at the one form; there is no header menu to wander off through.
 *
 * A lead goes through the same public `POST /orders/book` as the landing page's forms, so it
 * lands in the Kassa's orders inbox and as a card in the staff Telegram group. `source` marks
 * it as an ad lead there, and the ad link's utm_* parameters ride along so the managers can
 * tell which campaign it came from. On success the Meta Pixel gets its `Lead` event.
 *
 * All the words are in COPY below, so the marketing team's text drops in without touching the
 * template.
 */

const COPY = {
  eyebrow: 'Offlayn va onlayn SAT kurslari',
  title: "SAT'dan 1400+ ball olishga tayyorlanamiz",
  lead: "Ro'yxatdan o'ting — menejerimiz qo'ng'iroq qilib, darajangizga mos guruhni tanlab beradi.",
  formTitle: "SAT kursiga yozilish uchun ro'yxatdan o'ting",
  formSub: "Bepul. Menejerimiz o'zi qo'ng'iroq qiladi.",
  button: "Menga qo'ng'iroq qiling!",
  note: "Offlayn darslar o'quv markazimizda, onlayn darslar — O'zbekistonning istalgan shahridan.",
  stickyButton: "Kursga yozilish",
};

const AGES = [
  '13 yosh va kichik',
  '14 yosh',
  '15 yosh',
  '16 yosh',
  '17 yosh',
  '18 yosh',
  '19 yosh va katta',
  "Ota-onaman (farzandim uchun)",
];

const CITIES = [
  'Toshkent shahri',
  'Toshkent viloyati',
  'Andijon',
  'Buxoro',
  "Farg'ona",
  'Jizzax',
  'Namangan',
  'Navoiy',
  'Qashqadaryo',
  "Qoraqalpog'iston",
  'Samarqand',
  'Sirdaryo',
  'Surxondaryo',
  'Xorazm',
  'Chet elda',
];

const PROOF = [
  { value: '353', label: "o'quvchi SAT'dan 1400+" },
  { value: '400+', label: "Math 800 / 800" },
  { value: '10 000+', label: "o'quvchi biz bilan o'qigan" },
];

const INCLUDED = [
  { title: 'Haftada 3 kun SAT English', text: "Reading & Writing — har bir savol turi strategiyasi bilan." },
  { title: 'Haftada 3 kun SAT Math', text: "Algebra'dan Geometry'gacha, Desmos bilan ishlash usullari." },
  { title: 'Har hafta mock test', text: "Haqiqiy Bluebook formatida, natija va xatolar tahlili bilan." },
  { title: "O'zimizning kitoblarimiz", text: 'Foundation Digital SAT seriyasi — darslar shu kitoblar asosida.' },
  { title: 'Platformaga kirish', text: "100+ amaliy test, 300+ video dars va lug'at — uyda ham mashq." },
];

const TEACHERS = [
  {
    name: 'Islomxon Saidov',
    role: 'Bosh ustoz · SAT Math va English muallifi',
    score: 'SAT Math 800 / 800',
    photo: '/teachers/islomxon-cutout.webp',
  },
  {
    name: 'Begzod Zaynullaev',
    role: 'SAT Math ustozi · kitob muallifi',
    score: 'SAT Math 790 / 800',
    photo: '/teachers/begzod-portrait.webp',
  },
];

const CONTACT = {
  phone: '+998 95 828 02 33',
  phoneHref: 'tel:+998958280233',
  telegram: 'https://t.me/satislomxonadmin',
};

const UTM_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term'] as const;

/** "901234567" → "90 123 45 67", as far as the digits go. */
function formatPhone(digits: string): string {
  const parts = [digits.slice(0, 2), digits.slice(2, 5), digits.slice(5, 7), digits.slice(7, 9)];
  return parts.filter(Boolean).join(' ');
}

@Component({
  selector: 'app-ad-landing-page',
  imports: [RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'al-host' },
  template: `
    <header class="al-top">
      <a routerLink="/" class="al-brand" aria-label="SAT Ecosystem bosh sahifa">
        <span class="al-brandMark" aria-hidden="true">S</span>
        <span>SAT Ecosystem</span>
      </a>
      <a class="al-topPhone" [href]="contact.phoneHref">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.6 10.8a15.1 15.1 0 0 0 6.6 6.6l2.2-2.2c.3-.3.7-.4 1-.2 1.1.4 2.3.6 3.6.6.6 0 1 .4 1 1V20c0 .6-.4 1-1 1A17 17 0 0 1 3 4c0-.6.4-1 1-1h3.5c.6 0 1 .4 1 1 0 1.3.2 2.5.6 3.6.1.3 0 .7-.2 1z"/></svg>
        <span>{{ contact.phone }}</span>
      </a>
    </header>

    <section class="al-hero">
      <img class="al-heroImg" src="/hero-classroom.jpg" alt="" fetchpriority="high" />
      <div class="al-heroInner">
        <div class="al-heroCopy">
          <p class="al-eyebrow">{{ copy.eyebrow }}</p>
          <h1 class="al-title">{{ copy.title }}</h1>
          <p class="al-lead">{{ copy.lead }}</p>
        </div>

        <div class="al-formCard" #formCard id="royxat">
          @if (done()) {
            <div class="al-done" role="status">
              <div class="al-doneIcon" aria-hidden="true">
                <svg viewBox="0 0 24 24"><path d="M5 12.5l4.2 4.2L19 7" /></svg>
              </div>
              <h2>Rahmat, {{ doneName() }}!</h2>
              <p>
                Arizangiz qabul qilindi. Menejerimiz tez orada
                <strong>+998 {{ phoneText() }}</strong> raqamiga qo'ng'iroq qiladi.
              </p>
              <a class="al-btn al-btnGhost" [href]="contact.telegram" target="_blank" rel="noopener noreferrer">
                Telegram orqali yozish
              </a>
              <a class="al-doneLink" routerLink="/trial/catalog">Kutayotganda bepul mock testni sinab&nbsp;ko'ring&nbsp;→</a>
            </div>
          } @else {
            <form class="al-form" (submit)="submit($event)" novalidate>
              <h2 class="al-formTitle">{{ copy.formTitle }}</h2>
              <p class="al-formSub">{{ copy.formSub }}</p>

              <label class="al-field" [class.al-bad]="showErrors() && nameError()">
                <span class="al-label">Ismingiz</span>
                <input
                  #nameInput
                  type="text"
                  name="name"
                  autocomplete="name"
                  maxlength="80"
                  placeholder="Ism va familiya"
                  [value]="name()"
                  (input)="name.set($any($event.target).value)"
                />
                @if (showErrors() && nameError()) {
                  <span class="al-err">{{ nameError() }}</span>
                }
              </label>

              <label class="al-field" [class.al-bad]="showErrors() && phoneError()">
                <span class="al-label">Telefon raqam</span>
                <span class="al-phone">
                  <span class="al-phonePrefix">+998</span>
                  <input
                    type="tel"
                    name="phone"
                    inputmode="numeric"
                    autocomplete="tel-national"
                    placeholder="90 123 45 67"
                    [value]="phoneText()"
                    (input)="onPhone($event)"
                  />
                </span>
                @if (showErrors() && phoneError()) {
                  <span class="al-err">{{ phoneError() }}</span>
                }
              </label>

              <div class="al-row">
                <label class="al-field" [class.al-bad]="showErrors() && !age()">
                  <span class="al-label">Yoshingiz</span>
                  <select name="age" [value]="age()" (change)="age.set($any($event.target).value)">
                    <option value="" disabled>Tanlang</option>
                    @for (a of ages; track a) {
                      <option [value]="a">{{ a }}</option>
                    }
                  </select>
                  @if (showErrors() && !age()) {
                    <span class="al-err">Yoshingizni tanlang</span>
                  }
                </label>

                <label class="al-field" [class.al-bad]="showErrors() && !city()">
                  <span class="al-label">Shahar</span>
                  <select name="city" [value]="city()" (change)="city.set($any($event.target).value)">
                    <option value="" disabled>Tanlang</option>
                    @for (c of cities; track c) {
                      <option [value]="c">{{ c }}</option>
                    }
                  </select>
                  @if (showErrors() && !city()) {
                    <span class="al-err">Shaharni tanlang</span>
                  }
                </label>
              </div>

              <!-- Left empty by people; bots that fill every field give themselves away. -->
              <input
                class="al-trap"
                type="text"
                name="website"
                tabindex="-1"
                autocomplete="off"
                aria-hidden="true"
                [value]="trap()"
                (input)="trap.set($any($event.target).value)"
              />

              @if (failed()) {
                <p class="al-fail" role="alert">
                  Yuborib bo'lmadi. Internetni tekshirib, qayta urinib ko'ring yoki
                  <a [href]="contact.phoneHref">{{ contact.phone }}</a> raqamiga qo'ng'iroq qiling.
                </p>
              }

              <button class="al-btn al-btnCta" type="submit" [disabled]="sending()">
                @if (sending()) {
                  <span class="al-spin" aria-hidden="true"></span> Yuborilmoqda...
                } @else {
                  {{ copy.button }}
                }
              </button>
              <p class="al-note">{{ copy.note }}</p>
            </form>
          }
        </div>

        <ul class="al-proof">
          @for (p of proof; track p.label) {
            <li>
              <strong>{{ p.value }}</strong>
              <span>{{ p.label }}</span>
            </li>
          }
        </ul>
      </div>
    </section>

    <section class="al-section">
      <div class="al-wrap">
        <p class="al-kicker">Natijalar</p>
        <h2 class="al-h2">O'quvchilarimizning haqiqiy SAT natijalari</h2>
        <div class="al-results">
          @for (r of results; track r.photo) {
            <article class="al-result">
              <div class="al-score">{{ r.score }}</div>
              <div class="al-resultName">{{ r.name }}</div>
              <div class="al-resultSplit">
                <span>Math <b>{{ r.math }}</b></span>
                <span>R&amp;W <b>{{ r.ebrw }}</b></span>
              </div>
              <div class="al-resultNote">{{ r.note }}</div>
            </article>
          }
        </div>
      </div>
    </section>

    <section class="al-section al-sectionTint">
      <div class="al-wrap">
        <p class="al-kicker">Kurs</p>
        <h2 class="al-h2">Kursda nimalar bor</h2>
        <ul class="al-included">
          @for (item of included; track item.title) {
            <li>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.2 4.2L19 7" /></svg>
              <div>
                <h3>{{ item.title }}</h3>
                <p>{{ item.text }}</p>
              </div>
            </li>
          }
        </ul>
      </div>
    </section>

    <section class="al-section">
      <div class="al-wrap">
        <p class="al-kicker">Ustozlar</p>
        <h2 class="al-h2">Darslarni kim o'tadi</h2>
        <div class="al-teachers">
          @for (t of teachers; track t.name) {
            <article class="al-teacher">
              <img [src]="t.photo" [alt]="t.name" loading="lazy" width="96" height="96" />
              <div>
                <h3>{{ t.name }}</h3>
                <p>{{ t.role }}</p>
                <span class="al-chip">{{ t.score }}</span>
              </div>
            </article>
          }
        </div>
      </div>
    </section>

    <section class="al-final" #finalCta>
      <div class="al-wrap al-finalInner">
        <h2>Joylar soni cheklangan — guruhlar kichik</h2>
        <p>Ro'yxatdan o'ting, menejerimiz sizga mos vaqt va guruhni aytadi.</p>
        <button class="al-btn al-btnCta" type="button" (click)="toForm()">{{ copy.button }}</button>
      </div>
    </section>

    <footer class="al-foot">
      <div class="al-wrap al-footInner">
        <div>
          <a [href]="contact.phoneHref">{{ contact.phone }}</a>
          <a [href]="contact.telegram" target="_blank" rel="noopener noreferrer">Telegram</a>
        </div>
        <div>
          <a routerLink="/privacy">Maxfiylik siyosati</a>
          <span>© SAT Ecosystem</span>
        </div>
      </div>
    </footer>

    @if (showSticky()) {
      <div class="al-sticky">
        <button class="al-btn al-btnCta" type="button" (click)="toForm()">{{ copy.stickyButton }}</button>
      </div>
    }
  `,
  styles: [
    `
      :host {
        --al-navy: #00356b;
        --al-navy-deep: #001f3f;
        --al-ink: #0e1b2c;
        --al-muted: #55657a;
        --al-line: #dbe3ee;
        --al-paper: #ffffff;
        --al-tint: #f3f6fb;
        --al-cta: #ffb81c;
        --al-cta-ink: #1a1300;
        --al-bad: #c62828;
        --al-ok: #15803d;
        display: block;
        min-height: 100dvh;
        background: var(--al-paper);
        color: var(--al-ink);
        font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
        -webkit-font-smoothing: antialiased;
      }
      * {
        box-sizing: border-box;
      }

      /* Top bar */
      .al-top {
        position: absolute;
        inset: 0 0 auto 0;
        z-index: 3;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding: 14px 16px;
        max-width: 1120px;
        margin: 0 auto;
      }
      .al-brand {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        color: #fff;
        font-weight: 800;
        font-size: 0.98rem;
        text-decoration: none;
        letter-spacing: -0.01em;
      }
      .al-brandMark {
        display: grid;
        place-items: center;
        width: 30px;
        height: 30px;
        border-radius: 8px;
        background: #fff;
        color: var(--al-navy);
        font-family: 'Source Serif 4', Georgia, serif;
        font-weight: 700;
        font-size: 1.1rem;
      }
      .al-topPhone {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        color: #fff;
        text-decoration: none;
        font-weight: 600;
        font-size: 0.85rem;
        padding: 8px 12px;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.12);
        border: 1px solid rgba(255, 255, 255, 0.22);
      }
      .al-topPhone svg {
        width: 15px;
        height: 15px;
        fill: currentColor;
      }

      /* Hero */
      .al-hero {
        position: relative;
        overflow: hidden;
        background: var(--al-navy-deep);
        color: #fff;
        padding: 70px 16px 28px;
      }
      .al-heroImg {
        position: absolute;
        inset: 0;
        width: 100%;
        height: 100%;
        object-fit: cover;
        opacity: 0.22;
        filter: saturate(0.6);
      }
      .al-hero::after {
        content: '';
        position: absolute;
        inset: 0;
        background: linear-gradient(180deg, rgba(0, 31, 63, 0.55) 0%, rgba(0, 31, 63, 0.92) 55%, var(--al-navy-deep) 100%);
      }
      .al-heroInner {
        position: relative;
        z-index: 2;
        max-width: 1120px;
        margin: 0 auto;
        display: grid;
        gap: 24px;
      }
      .al-heroCopy {
        animation: al-rise 0.6s ease-out both;
      }
      .al-eyebrow {
        margin: 0 0 10px;
        font-size: 0.72rem;
        font-weight: 700;
        letter-spacing: 0.12em;
        text-transform: uppercase;
        color: #9cc3ec;
      }
      .al-title {
        margin: 0;
        font-family: 'Source Serif 4', Georgia, serif;
        font-weight: 700;
        font-size: clamp(2rem, 7.4vw, 3.4rem);
        line-height: 1.06;
        letter-spacing: -0.02em;
        text-wrap: balance;
      }
      .al-lead {
        margin: 12px 0 0;
        font-size: 0.98rem;
        line-height: 1.55;
        color: #d6e4f3;
        max-width: 34em;
      }
      .al-proof {
        list-style: none;
        margin: 0;
        padding: 0;
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: 8px;
      }
      .al-proof li {
        padding: 10px;
        border-radius: 12px;
        background: rgba(255, 255, 255, 0.07);
        border: 1px solid rgba(255, 255, 255, 0.12);
      }
      .al-proof strong {
        display: block;
        font-family: 'Source Serif 4', Georgia, serif;
        font-size: 1.45rem;
        line-height: 1.1;
        font-variant-numeric: tabular-nums;
      }
      .al-proof span {
        display: block;
        margin-top: 2px;
        font-size: 0.72rem;
        line-height: 1.3;
        color: #b9cfe6;
      }

      /* Form */
      .al-formCard {
        scroll-margin-top: 16px;
        background: var(--al-paper);
        color: var(--al-ink);
        border-radius: 20px;
        padding: 22px 18px 18px;
        box-shadow: 0 24px 60px -20px rgba(0, 0, 0, 0.55);
        animation: al-rise 0.6s 0.12s ease-out both;
      }
      .al-form {
        display: grid;
        gap: 14px;
      }
      .al-formTitle {
        margin: 0;
        font-size: 1.22rem;
        font-weight: 800;
        line-height: 1.25;
        letter-spacing: -0.01em;
        text-wrap: balance;
      }
      .al-formSub {
        margin: -8px 0 2px;
        font-size: 0.86rem;
        color: var(--al-muted);
      }
      .al-row {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 10px;
      }
      .al-field {
        display: grid;
        gap: 6px;
        min-width: 0;
      }
      .al-label {
        font-size: 0.78rem;
        font-weight: 600;
        color: var(--al-muted);
      }
      .al-field input,
      .al-field select,
      .al-phone {
        width: 100%;
        height: 52px;
        border-radius: 12px;
        border: 1.5px solid var(--al-line);
        background: #fff;
        color: var(--al-ink);
        font: inherit;
        font-size: 16px; /* 16px stops iOS zooming into the field */
        transition: border-color 0.15s, box-shadow 0.15s;
      }
      .al-field input,
      .al-field select {
        padding: 0 14px;
        outline: none;
      }
      .al-field select {
        appearance: none;
        -webkit-appearance: none;
        padding-right: 36px;
        background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%2355657a' stroke-width='2.2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M6 9l6 6 6-6'/%3E%3C/svg%3E");
        background-repeat: no-repeat;
        background-position: right 12px center;
        background-size: 18px;
        text-overflow: ellipsis;
      }
      .al-phone {
        display: flex;
        align-items: center;
        overflow: hidden;
      }
      .al-phonePrefix {
        padding: 0 4px 0 14px;
        font-weight: 600;
        color: var(--al-ink);
      }
      .al-phone input {
        border: 0;
        height: 100%;
        padding-left: 4px;
        border-radius: 0;
        box-shadow: none;
        font-variant-numeric: tabular-nums;
      }
      .al-field input:focus,
      .al-field select:focus,
      .al-phone:focus-within {
        border-color: var(--al-navy);
        box-shadow: 0 0 0 4px rgba(0, 53, 107, 0.12);
      }
      .al-phone input:focus {
        box-shadow: none;
      }
      .al-bad input,
      .al-bad select,
      .al-bad .al-phone {
        border-color: var(--al-bad);
      }
      .al-err {
        font-size: 0.76rem;
        color: var(--al-bad);
        font-weight: 600;
      }
      .al-trap {
        position: absolute;
        left: -9999px;
        width: 1px;
        height: 1px;
        opacity: 0;
      }
      .al-fail {
        margin: 0;
        padding: 10px 12px;
        border-radius: 10px;
        background: #fdecec;
        color: #8e1c1c;
        font-size: 0.85rem;
        line-height: 1.45;
      }
      .al-fail a {
        color: inherit;
        font-weight: 700;
      }
      .al-note {
        margin: 0;
        font-size: 0.78rem;
        line-height: 1.45;
        color: var(--al-muted);
        text-align: center;
      }

      /* Buttons */
      .al-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 8px;
        width: 100%;
        min-height: 54px;
        padding: 0 20px;
        border: 0;
        border-radius: 14px;
        font: inherit;
        font-size: 1.04rem;
        font-weight: 800;
        text-decoration: none;
        cursor: pointer;
        transition: transform 0.12s, box-shadow 0.15s, background 0.15s;
      }
      .al-btn:focus-visible {
        outline: 3px solid #7fb3ea;
        outline-offset: 2px;
      }
      .al-btnCta {
        background: var(--al-cta);
        color: var(--al-cta-ink);
        box-shadow: 0 10px 24px -10px rgba(255, 184, 28, 0.9);
      }
      .al-btnCta:hover {
        background: #ffc640;
      }
      .al-btnCta:active {
        transform: translateY(1px) scale(0.99);
      }
      .al-btnCta:disabled {
        opacity: 0.75;
        cursor: progress;
      }
      .al-btnGhost {
        background: var(--al-tint);
        color: var(--al-navy);
        border: 1.5px solid var(--al-line);
      }
      .al-spin {
        width: 18px;
        height: 18px;
        border-radius: 50%;
        border: 2.5px solid rgba(26, 19, 0, 0.25);
        border-top-color: var(--al-cta-ink);
        animation: al-turn 0.7s linear infinite;
      }

      /* Done */
      .al-done {
        display: grid;
        gap: 12px;
        text-align: center;
        justify-items: center;
        padding: 8px 0 4px;
      }
      .al-doneIcon {
        display: grid;
        place-items: center;
        width: 60px;
        height: 60px;
        border-radius: 50%;
        background: #e7f6ec;
        animation: al-pop 0.4s ease-out both;
      }
      .al-doneIcon svg,
      .al-included svg {
        width: 28px;
        height: 28px;
        fill: none;
        stroke: var(--al-ok);
        stroke-width: 2.6;
        stroke-linecap: round;
        stroke-linejoin: round;
      }
      .al-done h2 {
        margin: 0;
        font-size: 1.3rem;
        font-weight: 800;
      }
      .al-done p {
        margin: 0;
        color: var(--al-muted);
        line-height: 1.5;
      }
      .al-done strong {
        color: var(--al-ink);
        white-space: nowrap;
      }
      .al-doneLink {
        color: var(--al-navy);
        font-weight: 600;
        font-size: 0.9rem;
      }

      /* Sections */
      .al-section {
        padding: 48px 16px;
      }
      .al-sectionTint {
        background: var(--al-tint);
      }
      .al-wrap {
        max-width: 1120px;
        margin: 0 auto;
      }
      .al-kicker {
        margin: 0 0 6px;
        font-size: 0.72rem;
        font-weight: 700;
        letter-spacing: 0.12em;
        text-transform: uppercase;
        color: var(--al-navy);
      }
      .al-h2 {
        margin: 0 0 22px;
        font-family: 'Source Serif 4', Georgia, serif;
        font-size: clamp(1.55rem, 5vw, 2.2rem);
        line-height: 1.15;
        letter-spacing: -0.015em;
        text-wrap: balance;
      }
      .al-results {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 10px;
      }
      .al-result:first-child {
        grid-column: 1 / -1;
        display: grid;
        grid-template-columns: auto 1fr;
        column-gap: 16px;
        align-items: center;
        background: var(--al-navy);
        border-color: var(--al-navy);
        color: #fff;
      }
      .al-result:first-child .al-score {
        grid-row: span 3;
        color: #fff;
        font-size: 3rem;
      }
      .al-result:first-child .al-resultName {
        margin-top: 0;
      }
      .al-result:first-child .al-resultSplit,
      .al-result:first-child .al-resultNote,
      .al-result:first-child .al-resultSplit b {
        color: #c9daee;
      }
      .al-result {
        padding: 16px 14px;
        border-radius: 16px;
        border: 1px solid var(--al-line);
        background: #fff;
      }
      .al-score {
        font-family: 'Source Serif 4', Georgia, serif;
        font-size: 2.3rem;
        font-weight: 700;
        line-height: 1;
        color: var(--al-navy);
        font-variant-numeric: tabular-nums;
      }
      .al-resultName {
        margin-top: 8px;
        font-weight: 700;
        font-size: 0.9rem;
      }
      .al-resultSplit {
        display: flex;
        flex-wrap: wrap;
        gap: 4px 10px;
        margin-top: 4px;
        font-size: 0.8rem;
        color: var(--al-muted);
        font-variant-numeric: tabular-nums;
      }
      .al-resultSplit b {
        color: var(--al-ink);
      }
      .al-resultNote {
        margin-top: 6px;
        font-size: 0.74rem;
        color: var(--al-muted);
      }
      .al-included {
        list-style: none;
        margin: 0;
        padding: 0;
        display: grid;
        gap: 10px;
      }
      .al-included li {
        display: flex;
        gap: 12px;
        align-items: flex-start;
        padding: 16px;
        border-radius: 16px;
        background: #fff;
        border: 1px solid var(--al-line);
      }
      .al-included svg {
        flex: none;
        width: 22px;
        height: 22px;
        margin-top: 1px;
      }
      .al-included h3 {
        margin: 0;
        font-size: 1rem;
        font-weight: 700;
      }
      .al-included p {
        margin: 4px 0 0;
        font-size: 0.88rem;
        line-height: 1.5;
        color: var(--al-muted);
      }
      .al-teachers {
        display: grid;
        gap: 12px;
      }
      .al-teacher {
        display: flex;
        gap: 14px;
        align-items: center;
        padding: 14px;
        border-radius: 16px;
        border: 1px solid var(--al-line);
      }
      .al-teacher img {
        flex: none;
        width: 84px;
        height: 84px;
        border-radius: 14px;
        object-fit: cover;
        object-position: top;
        background: var(--al-tint);
      }
      .al-teacher h3 {
        margin: 0;
        font-size: 1.02rem;
      }
      .al-teacher p {
        margin: 3px 0 8px;
        font-size: 0.84rem;
        color: var(--al-muted);
        line-height: 1.4;
      }
      .al-chip {
        display: inline-block;
        padding: 4px 10px;
        border-radius: 999px;
        background: #e6eef8;
        color: var(--al-navy);
        font-size: 0.76rem;
        font-weight: 700;
      }

      /* Final CTA + footer */
      .al-final {
        padding: 44px 16px;
        background: var(--al-navy);
        color: #fff;
        text-align: center;
      }
      .al-finalInner {
        display: grid;
        gap: 12px;
        justify-items: center;
        max-width: 560px;
      }
      .al-final h2 {
        margin: 0;
        font-family: 'Source Serif 4', Georgia, serif;
        font-size: clamp(1.45rem, 5vw, 2rem);
        line-height: 1.2;
        text-wrap: balance;
      }
      .al-final p {
        margin: 0 0 6px;
        color: #c9daee;
        line-height: 1.5;
      }
      .al-foot {
        padding: 24px 16px 104px;
        background: var(--al-navy-deep);
        color: #9fb6cf;
        font-size: 0.84rem;
      }
      .al-footInner {
        display: grid;
        gap: 10px;
      }
      .al-footInner div {
        display: flex;
        flex-wrap: wrap;
        gap: 6px 18px;
      }
      .al-foot a {
        color: #dce8f5;
        text-decoration: none;
        font-weight: 600;
      }
      .al-sticky {
        position: fixed;
        inset: auto 0 0 0;
        z-index: 20;
        padding: 10px 16px calc(10px + env(safe-area-inset-bottom));
        background: linear-gradient(180deg, rgba(255, 255, 255, 0) 0%, rgba(255, 255, 255, 0.96) 35%);
        animation: al-up 0.25s ease-out both;
      }

      /* Wider screens: copy beside the form */
      @media (min-width: 900px) {
        .al-top {
          padding: 20px 24px;
        }
        .al-hero {
          padding: 110px 24px 72px;
        }
        .al-heroInner {
          grid-template-columns: 1.1fr 0.9fr;
          grid-template-areas: 'copy form' 'proof form';
          align-items: end;
          column-gap: 56px;
          row-gap: 24px;
        }
        .al-heroCopy {
          grid-area: copy;
        }
        .al-formCard {
          grid-area: form;
          align-self: center;
        }
        .al-proof {
          grid-area: proof;
          align-self: start;
        }
        .al-lead {
          font-size: 1.06rem;
        }
        .al-formCard {
          padding: 30px 28px 24px;
        }
        .al-section {
          padding: 72px 24px;
        }
        .al-results {
          grid-template-columns: repeat(4, minmax(0, 1fr));
        }
        .al-included {
          grid-template-columns: repeat(2, minmax(0, 1fr));
        }
        .al-teachers {
          grid-template-columns: repeat(2, minmax(0, 1fr));
        }
        .al-sticky {
          display: none;
        }
        .al-foot {
          padding-bottom: 28px;
        }
        .al-footInner {
          grid-template-columns: 1fr auto;
        }
      }

      @keyframes al-rise {
        from {
          opacity: 0;
          transform: translateY(14px);
        }
      }
      @keyframes al-up {
        from {
          transform: translateY(100%);
        }
      }
      @keyframes al-pop {
        from {
          transform: scale(0.6);
          opacity: 0;
        }
      }
      @keyframes al-turn {
        to {
          transform: rotate(360deg);
        }
      }
      @media (prefers-reduced-motion: reduce) {
        .al-heroCopy,
        .al-formCard,
        .al-sticky,
        .al-doneIcon {
          animation: none;
        }
        .al-btn {
          transition: none;
        }
      }
    `,
  ],
})
export class AdLandingPage {
  private readonly orders = inject(OrdersService);
  private readonly route = inject(ActivatedRoute);

  protected readonly copy = COPY;
  protected readonly ages = AGES;
  protected readonly cities = CITIES;
  protected readonly proof = PROOF;
  protected readonly included = INCLUDED;
  protected readonly teachers = TEACHERS;
  protected readonly contact = CONTACT;
  protected readonly results = STUDENT_RESULTS.slice(0, 6);

  protected readonly name = signal('');
  private readonly phoneDigits = signal('');
  protected readonly phoneText = computed(() => formatPhone(this.phoneDigits()));
  protected readonly age = signal('');
  protected readonly city = signal('');
  protected readonly trap = signal('');

  protected readonly showErrors = signal(false);
  protected readonly sending = signal(false);
  protected readonly failed = signal(false);
  protected readonly done = signal(false);
  protected readonly doneName = computed(() => this.name().trim().split(/\s+/)[0] ?? '');
  /** The form card is off screen: the bottom button takes its place on phones. */
  private readonly formOffscreen = signal(false);
  /** The closing call to action is on screen: it already is the button. */
  private readonly finalVisible = signal(false);
  protected readonly showSticky = computed(
    () => this.formOffscreen() && !this.finalVisible() && !this.done(),
  );

  protected readonly nameError = computed(() => {
    const n = this.name().trim();
    if (!n) return 'Ismingizni yozing';
    if (n.length < 2) return "Ism juda qisqa";
    return '';
  });
  protected readonly phoneError = computed(() => {
    const d = this.phoneDigits();
    if (!d) return 'Telefon raqamingizni yozing';
    if (d.length < 9) return "Raqam to'liq emas: 9 ta raqam kerak";
    return '';
  });

  private readonly formCard = viewChild<ElementRef<HTMLElement>>('formCard');
  private readonly nameInput = viewChild<ElementRef<HTMLInputElement>>('nameInput');
  private readonly finalCta = viewChild<ElementRef<HTMLElement>>('finalCta');

  constructor() {
    inject(Title).setTitle("SAT kursiga yozilish — SAT Ecosystem");
    const destroyRef = inject(DestroyRef);
    afterNextRender(() => {
      const card = this.formCard()?.nativeElement;
      if (!card || typeof IntersectionObserver === 'undefined') return;
      const io = new IntersectionObserver(([entry]) => {
        if (!entry) return;
        // Only once the visitor has scrolled past it, not while it is still below the hero copy.
        this.formOffscreen.set(!entry.isIntersecting && entry.boundingClientRect.top < 0);
      });
      io.observe(card);
      const final = this.finalCta()?.nativeElement;
      const finalIo = new IntersectionObserver(([entry]) => this.finalVisible.set(!!entry?.isIntersecting));
      if (final) finalIo.observe(final);
      destroyRef.onDestroy(() => {
        io.disconnect();
        finalIo.disconnect();
      });
    });
  }

  protected onPhone(event: Event): void {
    const input = event.target as HTMLInputElement;
    let digits = input.value.replace(/\D/g, '');
    // A pasted "+998 90 ..." or "998..." number: the prefix is already shown.
    if (digits.length > 9 && digits.startsWith('998')) digits = digits.slice(3);
    digits = digits.slice(0, 9);
    this.phoneDigits.set(digits);
    // Keep the field showing the formatted value even when the signal did not change.
    input.value = formatPhone(digits);
  }

  protected toForm(): void {
    this.formCard()?.nativeElement.scrollIntoView({ behavior: 'smooth', block: 'start' });
    setTimeout(() => this.nameInput()?.nativeElement.focus({ preventScroll: true }), 450);
  }

  protected submit(event: Event): void {
    event.preventDefault();
    if (this.sending()) return;
    this.showErrors.set(true);
    this.failed.set(false);
    if (this.nameError() || this.phoneError() || !this.age() || !this.city()) return;

    // A bot filled the hidden field: thank it and send nothing.
    if (this.trap()) {
      this.done.set(true);
      return;
    }

    const lead: AdLead = {
      full_name: this.name().trim().slice(0, 80),
      phone: '+998 ' + this.phoneText(),
      age: this.age(),
      city: this.city(),
      need: 'SAT kursi',
      source: 'ads-landing',
    };
    const query = this.route.snapshot.queryParamMap;
    for (const key of UTM_KEYS) {
      const value = query.get(key)?.trim();
      if (value) lead[key] = value.slice(0, 200);
    }

    this.sending.set(true);
    this.orders.submitLead(lead).subscribe({
      next: () => {
        this.sending.set(false);
        this.done.set(true);
        metaEvent('Lead');
      },
      error: () => {
        this.sending.set(false);
        this.failed.set(true);
      },
    });
  }
}

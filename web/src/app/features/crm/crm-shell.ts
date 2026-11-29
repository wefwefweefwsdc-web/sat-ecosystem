/**
 * The CRM at /kassa, dressed as an iOS app: a light sidebar on a desktop, a bottom tab bar and a
 * "More" sheet on a phone, a large title that collapses into the bar as the page scrolls, and a
 * toast. Managers, the head manager, cashiers and the admin land here.
 *
 * The stylesheet is unencapsulated and every rule sits under `.crm` (this component's host), so
 * the pages in ./pages and the parts in ./crm-ui.ts use these classes without carrying CSS of
 * their own, and nothing leaks into the rest of the app.
 */
import {
  Component,
  DestroyRef,
  ElementRef,
  ViewEncapsulation,
  afterNextRender,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { AuthStore } from '@core/auth';
import { Icon } from '@ui';
import {
  Banknote,
  BadgeX,
  CalendarClock,
  CalendarDays,
  Ellipsis,
  type IconNode,
  LayoutDashboard,
  ReceiptText,
  Tag,
  UserCheck,
  UserCog,
  Users,
} from 'lucide';
import { filter } from 'rxjs';
import { type CrmKey, type CrmLang, CrmRoles, CrmText, CrmToast } from './crm-common';

interface NavItem {
  path: string;
  key: CrmKey;
  icon: IconNode;
  /** The icon tile's colour, as in the iOS Settings list. */
  tone: string;
  /** The tab bar's shorter name; items without one never reach the tab bar. */
  short?: CrmKey;
  exact?: boolean;
  show: () => boolean;
}

@Component({
  selector: 'app-crm-shell',
  imports: [RouterOutlet, RouterLink, RouterLinkActive, Icon],
  encapsulation: ViewEncapsulation.None,
  host: { class: 'crm', '(document:keydown.escape)': 'navOpen.set(false)' },
  template: `
    <aside class="side" [class.open]="navOpen()" [attr.aria-label]="x.t('menu')">
      <span class="grabber" aria-hidden="true"></span>
      <div class="logo">
        <span class="mark" aria-hidden="true">S</span>
        <span>SAT Ecosystem <small>{{ x.t('brand_sub') }}</small></span>
      </div>
      <nav>
        @for (n of nav(); track n.path) {
          <a
            [routerLink]="n.path"
            routerLinkActive="on"
            [routerLinkActiveOptions]="{ exact: n.exact ?? false }"
            (click)="navOpen.set(false)"
          >
            <span class="ic" [style.--t]="n.tone" aria-hidden="true"><svg [appIcon]="n.icon"></svg></span>
            <span class="lb">{{ x.t(n.key) }}</span>
          </a>
        }
      </nav>
      <div class="user">
        <div>
          <div class="who">{{ name() }}</div>
          <div>{{ roleLabel() }}</div>
        </div>
        <div class="lang" role="group" [attr.aria-label]="x.t('lang')" [style.--i]="x.langs.indexOf(x.lang())">
          @for (l of x.langs; track l) {
            <button type="button" [class.on]="x.lang() === l" [attr.aria-pressed]="x.lang() === l" (click)="setLang(l)">
              {{ l.toUpperCase() }}
            </button>
          }
        </div>
        <button type="button" class="btn signout" (click)="logout()">{{ x.t('logout') }}</button>
      </div>
    </aside>
    @if (navOpen()) {
      <div class="scrim" (click)="navOpen.set(false)" aria-hidden="true"></div>
    }
    <main>
      <header class="top" [class.stuck]="stuck()">
        <span class="bar-title" aria-hidden="true">{{ x.t(title()) }}</span>
      </header>
      <h1 #largeTitle>{{ x.t(title()) }}</h1>
      <router-outlet />
    </main>
    <nav class="tabs" [class.sheet]="navOpen()" [attr.aria-label]="x.t('menu')">
      @for (n of tabs(); track n.path) {
        <a [routerLink]="n.path" routerLinkActive="on" [routerLinkActiveOptions]="{ exact: n.exact ?? false }">
          <svg [appIcon]="n.icon" aria-hidden="true"></svg>
          <span>{{ x.t(n.short ?? n.key) }}</span>
        </a>
      }
      <button type="button" [class.on]="moreOn()" [attr.aria-expanded]="navOpen()" (click)="navOpen.set(!navOpen())">
        <svg [appIcon]="Ellipsis" aria-hidden="true"></svg>
        <span>{{ x.t('tab_more') }}</span>
      </button>
    </nav>
    @if (toast.msg(); as m) {
      <div class="toast" [class.bad]="m.kind === 'err'" [attr.role]="m.kind === 'err' ? 'alert' : 'status'" (click)="toast.clear()">
        {{ m.text }}
      </div>
    }
  `,
  styles: `
    .crm {
      --ink: #00356b;
      --ink2: #0b4a8f;
      --bg: #f2f2f7;
      --card: #ffffff;
      --line: rgba(60, 60, 67, 0.18);
      --fill: rgba(118, 118, 128, 0.12);
      --row: rgba(120, 120, 128, 0.08);
      --tx: #1c1c1e;
      --tx2: #48484a;
      --mu: #6c6c70;
      --ac: #00356b;
      --ac-soft: rgba(0, 53, 107, 0.1);
      --rd: #d70015;
      --rd-soft: rgba(215, 0, 21, 0.1);
      --gn: #1a7431;
      --gn-soft: rgba(52, 199, 89, 0.16);
      --gift: #6d4bb8;
      --gift-soft: rgba(109, 75, 184, 0.12);
      --chev: #c4c4c7;
      --ease: cubic-bezier(0.32, 0.72, 0, 1);
      --pad: 28px;
      --bar: 49px;
      display: flex;
      min-height: 100vh;
      min-height: 100dvh;
      background: var(--bg);
      color: var(--tx);
      font: 15px/1.45 -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', system-ui, Roboto, 'Helvetica Neue', sans-serif;
      color-scheme: light;
      -webkit-font-smoothing: antialiased;
      -webkit-tap-highlight-color: transparent;
    }
    .crm *,
    .crm *::before,
    .crm *::after {
      box-sizing: border-box;
    }
    .crm button,
    .crm input,
    .crm select,
    .crm textarea {
      font: inherit;
      color: inherit;
      touch-action: manipulation;
    }
    .crm :focus-visible {
      outline: 2px solid #0a84ff;
      outline-offset: 2px;
    }

    /* Sidebar */
    .crm .side {
      width: 272px;
      flex-shrink: 0;
      background: #fbfbfd;
      border-right: 0.5px solid var(--line);
      padding: 20px 14px;
      display: flex;
      flex-direction: column;
      gap: 18px;
      position: sticky;
      top: 0;
      height: 100vh;
      height: 100dvh;
      overflow-y: auto;
    }
    .crm .grabber {
      display: none;
    }
    .crm .logo {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 0 8px;
      font-size: 17px;
      font-weight: 700;
      line-height: 1.2;
      letter-spacing: -0.01em;
    }
    .crm .logo small {
      color: var(--mu);
      font-weight: 500;
      font-size: 13px;
    }
    .crm .mark {
      width: 30px;
      height: 30px;
      border-radius: 8px;
      background: linear-gradient(135deg, #0b4a8f 0%, #00356b 55%, #001f3f 100%);
      color: #fff;
      display: grid;
      place-items: center;
      font-weight: 800;
      flex-shrink: 0;
    }
    .crm .side nav {
      display: flex;
      flex-direction: column;
      gap: 2px;
      flex: 1;
    }
    .crm .side nav a {
      display: flex;
      align-items: center;
      gap: 10px;
      min-height: 40px;
      padding: 6px 8px;
      border-radius: 10px;
      font-weight: 500;
      text-decoration: none;
      transition: background-color 150ms;
    }
    .crm .side nav a:hover {
      background: var(--row);
    }
    .crm .side nav a.on {
      background: var(--ink);
      color: #fff;
      font-weight: 600;
    }
    .crm .ic {
      width: 28px;
      height: 28px;
      border-radius: 7px;
      background: var(--t);
      color: #fff;
      display: grid;
      place-items: center;
      flex-shrink: 0;
    }
    .crm .ic svg {
      width: 17px;
      height: 17px;
    }
    .crm .side nav a.on .ic {
      background: rgba(255, 255, 255, 0.2);
    }
    .crm .lb {
      min-width: 0;
      overflow-wrap: anywhere;
    }
    .crm .user {
      display: flex;
      flex-direction: column;
      gap: 10px;
      font-size: 13px;
      color: var(--mu);
    }
    .crm .user .who {
      color: var(--tx);
      font-weight: 600;
      font-size: 14px;
      overflow-wrap: anywhere;
    }
    .crm .lang {
      position: relative;
      display: flex;
      background: var(--fill);
      border-radius: 9px;
      padding: 2px;
    }
    .crm .lang::before {
      content: '';
      position: absolute;
      top: 2px;
      bottom: 2px;
      left: 2px;
      width: calc((100% - 4px) / 2);
      background: #fff;
      border-radius: 7px;
      box-shadow: 0 3px 8px rgba(0, 0, 0, 0.12), 0 1px 1px rgba(0, 0, 0, 0.04);
      transform: translateX(calc(var(--i, 0) * 100%));
      transition: transform 300ms var(--ease);
    }
    .crm .lang button {
      position: relative;
      flex: 1;
      min-height: 32px;
      background: none;
      border: 0;
      color: var(--tx);
      font-size: 13px;
      font-weight: 500;
      cursor: pointer;
    }
    .crm .lang button.on {
      font-weight: 600;
    }
    .crm .btn.signout {
      background: var(--fill);
      color: var(--rd);
    }
    .crm .tabs,
    .crm .scrim {
      display: none;
    }

    /* Page */
    .crm main {
      flex: 1;
      min-width: 0;
      padding: 0 var(--pad) 48px;
    }
    .crm .top {
      position: sticky;
      top: 0;
      z-index: 20;
      display: flex;
      align-items: center;
      justify-content: center;
      height: calc(44px + env(safe-area-inset-top));
      padding-top: env(safe-area-inset-top);
      margin: 0 calc(var(--pad) * -1);
      border-bottom: 0.5px solid transparent;
      transition: background-color 200ms, border-color 200ms;
    }
    .crm .top.stuck {
      background: rgba(242, 242, 247, 0.8);
      -webkit-backdrop-filter: saturate(180%) blur(20px);
      backdrop-filter: saturate(180%) blur(20px);
      border-bottom-color: var(--line);
    }
    .crm .bar-title {
      max-width: calc(100% - 32px);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-size: 17px;
      font-weight: 600;
      opacity: 0;
      transform: translateY(4px);
      transition: opacity 200ms, transform 200ms;
    }
    .crm .top.stuck .bar-title {
      opacity: 1;
      transform: none;
    }
    .crm h1 {
      margin: 0 0 14px;
      font-size: 34px;
      font-weight: 700;
      line-height: 1.15;
      letter-spacing: -0.02em;
      text-wrap: balance;
    }
    .crm h2 {
      margin: 0;
      font-size: 22px;
      font-weight: 700;
      letter-spacing: -0.01em;
    }
    .crm h3 {
      margin: 0 0 12px;
      font-size: 17px;
      font-weight: 600;
      letter-spacing: -0.01em;
    }
    .crm h4 {
      margin: 14px 0 6px;
      font-size: 14px;
      font-weight: 600;
    }
    .crm p {
      margin: 0 0 8px;
    }

    .crm .card,
    .crm .stat {
      background: var(--card);
      border-radius: 18px;
      padding: 16px;
      min-width: 0;
      box-shadow: 0 1px 2px rgba(0, 0, 0, 0.04), 0 4px 16px rgba(0, 0, 0, 0.04);
    }
    .crm .card {
      margin-bottom: 16px;
    }
    .crm .stat {
      display: block;
      border-radius: 16px;
    }
    .crm .stats {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(190px, 1fr));
      gap: 12px;
      margin-bottom: 16px;
    }
    .crm .stat .sl {
      color: var(--mu);
      font-size: 13px;
      font-weight: 500;
    }
    .crm .stat .sv {
      margin-top: 2px;
      font-size: clamp(16px, 5vw, 22px);
      font-weight: 700;
      line-height: 1.2;
      letter-spacing: -0.01em;
      overflow-wrap: anywhere;
      font-variant-numeric: tabular-nums;
    }
    .crm .stat .sv .n {
      white-space: nowrap;
    }
    .crm .stat .sv small {
      color: var(--mu);
      font-size: 0.62em;
      font-weight: 600;
    }
    .crm .stat .ss {
      margin-top: 2px;
      color: var(--mu);
      font-size: 12px;
    }

    /* The pupil's balance, set like a Wallet card. */
    .crm .stats.with-hero {
      grid-template-columns: repeat(3, minmax(0, 1fr));
    }
    .crm .stats.with-hero .hero {
      grid-column: 1 / -1;
    }
    .crm .stat.hero {
      position: relative;
      overflow: hidden;
      padding: 20px;
      border-radius: 22px;
      color: #fff;
      background: linear-gradient(135deg, #0b4a8f 0%, #00356b 55%, #001f3f 100%);
      box-shadow: 0 10px 24px rgba(0, 31, 63, 0.22), inset 0 0 0 1px rgba(255, 255, 255, 0.1);
    }
    .crm .stat.hero::before {
      content: '';
      position: absolute;
      top: -64px;
      right: -48px;
      width: 176px;
      height: 176px;
      border-radius: 50%;
      background: rgba(125, 211, 252, 0.2);
      filter: blur(48px);
      pointer-events: none;
    }
    .crm .stat.hero .sl {
      position: relative;
      color: rgba(255, 255, 255, 0.75);
    }
    .crm .stat.hero .sv {
      position: relative;
      margin-top: 6px;
      font-size: 34px;
      letter-spacing: -0.02em;
    }
    .crm .stat.hero .sv small {
      color: rgba(255, 255, 255, 0.8);
      font-size: 0.5em;
    }
    @media (min-width: 1200px) {
      .crm .stats.with-hero {
        grid-template-columns: minmax(0, 1.4fr) repeat(3, minmax(0, 1fr));
      }
      .crm .stats.with-hero .hero {
        grid-column: auto;
      }
    }

    .crm .two {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 16px;
      align-items: start;
      margin-bottom: 16px;
    }
    .crm .two .card {
      margin-bottom: 0;
    }
    .crm .two > div {
      display: flex;
      flex-direction: column;
      gap: 16px;
      min-width: 0;
    }
    .crm .head .filters {
      margin: 0;
    }

    /* Tables: each wrapper is a size container, so a table answers to the card it sits in, not the window. */
    .crm .tw {
      container-type: inline-size;
      overflow-x: auto;
      -webkit-overflow-scrolling: touch;
    }
    .crm table {
      width: 100%;
      border-collapse: collapse;
      font-size: 14px;
    }
    .crm th,
    .crm td {
      text-align: left;
      padding: 10px 8px;
      border-bottom: 0.5px solid var(--line);
      white-space: nowrap;
      vertical-align: top;
    }
    .crm th {
      color: var(--mu);
      font-weight: 600;
      font-size: 12px;
      white-space: normal;
      vertical-align: bottom;
    }
    .crm tbody tr:last-child td {
      border-bottom: 0;
    }
    .crm .r {
      text-align: right;
    }
    .crm .nw {
      white-space: normal;
      min-width: 160px;
    }
    .crm .num {
      font-variant-numeric: tabular-nums;
    }
    .crm td.plus {
      color: var(--gn);
      font-weight: 600;
    }
    .crm .strike {
      text-decoration: line-through;
    }
    .crm tr.click {
      cursor: pointer;
    }
    .crm tr.click:hover,
    .crm tr.on {
      background: var(--row);
    }
    .crm .cell-link,
    .crm .link {
      color: var(--ac);
      font-weight: 600;
      text-decoration: none;
      background: none;
      border: 0;
      padding: 0;
      cursor: pointer;
    }
    .crm .cell-link:hover,
    .crm .link:hover {
      text-decoration: underline;
    }
    .crm .link.back {
      display: inline-flex;
      align-items: center;
      min-height: 44px;
      margin: -8px 0 4px;
    }

    /* A table short of room wraps its words before it pans. */
    @container (max-width: 1100px) {
      .crm td {
        white-space: normal;
      }
      .crm td.num {
        white-space: nowrap;
      }
      .crm .nw {
        min-width: 0;
      }
    }

    /* Rows: in a narrow card each record is two columns of short facts instead of a table to pan across. */
    @container (max-width: 760px) {
      .crm table.rows:not(.mgrs),
      .crm table.rows:not(.mgrs) tbody {
        display: block;
      }
      .crm table.rows:not(.mgrs) thead {
        display: none;
      }
      .crm table.rows:not(.mgrs) tr {
        position: relative;
        display: grid;
        grid-template-columns: minmax(0, 1fr) auto;
        gap: 3px 12px;
        padding: 12px 0;
        border-bottom: 0.5px solid var(--line);
      }
      .crm table.rows:not(.mgrs) tr:last-child {
        border-bottom: 0;
      }
      .crm table.rows:not(.mgrs) td {
        display: block;
        min-width: 0;
        padding: 0;
        border: 0;
        color: var(--mu);
        font-size: 13px;
        text-align: left;
      }

      .crm .rows.ledger tr {
        grid-template-areas: 'type amount' 'student status' 'date method' 'mgr del';
      }
      .crm .rows.ledger.no-student tr {
        grid-template-areas: 'type amount' 'date status' 'mgr method' '. del';
      }
      .crm .rows.ledger td.c-type {
        grid-area: type;
        color: var(--tx);
        font-size: 15px;
        font-weight: 500;
      }
      .crm .rows.ledger td.c-amount {
        grid-area: amount;
        color: var(--tx);
        font-size: 15px;
        font-weight: 600;
        text-align: right;
        white-space: nowrap;
      }
      .crm .rows.ledger td.c-amount.plus {
        color: var(--gn);
      }
      .crm .rows.ledger td.c-student {
        grid-area: student;
      }
      .crm .rows.ledger td.c-status {
        grid-area: status;
        text-align: right;
      }
      .crm .rows.ledger td.c-date {
        grid-area: date;
      }
      .crm .rows.ledger td.c-date div {
        display: inline;
        margin-left: 6px;
      }
      .crm .rows.ledger td.c-method {
        grid-area: method;
        text-align: right;
      }
      .crm .rows.ledger td.c-mgr {
        grid-area: mgr;
      }
      .crm .rows.ledger td.c-del {
        grid-area: del;
        justify-self: end;
        margin-top: 4px;
      }

      .crm .rows.pupils tr {
        grid-template-areas: 'name bal' 'phone access' 'mgr paid';
      }
      .crm .rows.pupils tr.click {
        padding-right: 22px;
      }
      .crm .rows.pupils tr.click::after {
        content: '';
        position: absolute;
        top: 50%;
        right: 4px;
        width: 8px;
        height: 8px;
        margin-top: -4px;
        border-top: 1.8px solid var(--chev);
        border-right: 1.8px solid var(--chev);
        transform: rotate(45deg);
      }
      .crm .rows.pupils tr.click:active {
        background: var(--row);
      }
      .crm .rows.pupils td.c-name {
        grid-area: name;
        font-size: 15px;
      }
      .crm .rows.pupils td.c-name .cell-link {
        color: var(--tx);
      }
      .crm .rows.pupils td.c-bal {
        grid-area: bal;
        color: var(--tx);
        font-size: 15px;
        font-weight: 600;
        text-align: right;
        white-space: nowrap;
      }
      .crm .rows.pupils td.c-phone {
        grid-area: phone;
      }
      .crm .rows.pupils td.c-access {
        grid-area: access;
        text-align: right;
      }
      .crm .rows.pupils td.c-mgr {
        grid-area: mgr;
      }
      .crm .rows.pupils td.c-paid {
        grid-area: paid;
        text-align: right;
      }

      .crm .rows.trial-list tr {
        grid-template-areas: 'student status' 'subject subject' 'when teacher' 'mgr mgr' 'set set';
      }
      .crm .rows.trial-list td.c-student {
        grid-area: student;
        font-size: 15px;
      }
      .crm .rows.trial-list td.c-status {
        grid-area: status;
        text-align: right;
      }
      .crm .rows.trial-list td.c-subject {
        grid-area: subject;
        color: var(--tx);
        font-size: 14px;
      }
      .crm .rows.trial-list td.c-when {
        grid-area: when;
      }
      .crm .rows.trial-list td.c-teacher {
        grid-area: teacher;
        text-align: right;
      }
      .crm .rows.trial-list td.c-mgr {
        grid-area: mgr;
      }
      .crm .rows.trial-list td.c-set {
        grid-area: set;
        margin-top: 6px;
      }
      .crm .rows.trial-list td.c-set select {
        width: 100%;
      }
    }

    /* The managers' table has fewer columns, so it keeps its shape down to a narrower card. */
    @container (max-width: 460px) {
      .crm table.rows.mgrs,
      .crm table.rows.mgrs tbody {
        display: block;
      }
      .crm table.rows.mgrs thead {
        display: none;
      }
      .crm table.rows.mgrs tr {
        position: relative;
        display: grid;
        grid-template-columns: minmax(0, 1fr) auto;
        grid-template-areas: 'name count' 'inc inc' 'sales sales';
        gap: 3px 12px;
        padding: 12px 0;
        border-bottom: 0.5px solid var(--line);
      }
      .crm table.rows.mgrs tr:last-child {
        border-bottom: 0;
      }
      .crm table.rows.mgrs td {
        display: block;
        min-width: 0;
        padding: 0;
        border: 0;
        color: var(--mu);
        font-size: 13px;
        text-align: left;
      }
      .crm table.rows.mgrs.ranked tr {
        grid-template-columns: auto minmax(0, 1fr) auto;
        grid-template-areas: 'rank name count' 'inc inc inc' 'sales sales sales';
      }
      .crm .rows.mgrs td.c-rank {
        grid-area: rank;
      }
      .crm .rows.mgrs td.c-name {
        grid-area: name;
        color: var(--tx);
        font-size: 15px;
        font-weight: 500;
      }
      .crm .rows.mgrs td.c-count {
        grid-area: count;
      }
      .crm .rows.mgrs td.c-inc {
        grid-area: inc;
      }
      .crm .rows.mgrs td.c-sales {
        grid-area: sales;
      }
      .crm .rows.mgrs td[data-l] {
        display: flex;
        justify-content: space-between;
        gap: 8px;
        text-align: right;
      }
      .crm .rows.mgrs td.c-inc,
      .crm .rows.mgrs td.c-sales {
        color: var(--tx);
        font-size: 14px;
        font-weight: 500;
      }
      .crm .rows.mgrs td[data-l]::before {
        content: attr(data-l);
        color: var(--mu);
        font-size: 13px;
        font-weight: 400;
      }
    }

    /* Controls */
    .crm .btn {
      position: relative;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-height: 44px;
      padding: 0 16px;
      background: var(--ink);
      color: #fff;
      border: 0;
      border-radius: 12px;
      font-weight: 600;
      white-space: nowrap;
      text-decoration: none;
      cursor: pointer;
      transition: opacity 150ms, transform 150ms;
    }
    @media (hover: hover) {
      .crm .btn:hover {
        filter: brightness(1.12);
      }
    }
    .crm .btn:active:not(:disabled) {
      opacity: 0.7;
      transform: scale(0.98);
    }
    .crm .btn:disabled {
      opacity: 0.4;
      cursor: not-allowed;
      filter: none;
    }
    .crm .btn.alt {
      background: var(--ac-soft);
      color: var(--ink);
    }
    .crm .btn.ghost {
      background: var(--fill);
      color: var(--ink);
    }
    .crm .btn.danger {
      background: var(--rd);
      color: #fff;
    }
    .crm .btn.danger-text {
      color: var(--rd);
    }
    .crm .btn.sm {
      min-height: 32px;
      padding: 0 12px;
      border-radius: 9px;
      font-size: 13px;
    }
    .crm input,
    .crm select,
    .crm textarea {
      min-height: 40px;
      padding: 0 12px;
      border: 0;
      border-radius: 10px;
      background-color: var(--fill);
      max-width: 100%;
      min-width: 0;
    }
    .crm textarea {
      padding: 10px 12px;
      resize: vertical;
    }
    .crm select {
      -webkit-appearance: none;
      appearance: none;
      padding-right: 30px;
      background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 12' fill='none' stroke='%236c6c70' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M3 4.5 6 7.5 9 4.5'/%3E%3C/svg%3E");
      background-repeat: no-repeat;
      background-position: right 10px center;
      background-size: 12px;
      cursor: pointer;
    }
    .crm .search {
      flex: 1;
      min-width: 200px;
      padding-left: 34px;
      background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='%236c6c70' stroke-width='1.6' stroke-linecap='round'%3E%3Ccircle cx='7' cy='7' r='4.5'/%3E%3Cpath d='m10.5 10.5 3 3'/%3E%3C/svg%3E");
      background-repeat: no-repeat;
      background-position: 10px center;
      background-size: 16px;
    }
    /* Every checkbox in the CRM is a setting, so every one is a switch. */
    .crm input[type='checkbox'] {
      -webkit-appearance: none;
      appearance: none;
      position: relative;
      flex-shrink: 0;
      width: 51px;
      height: 31px;
      min-height: 0;
      padding: 0;
      border-radius: 31px;
      background-color: rgba(120, 120, 128, 0.16);
      cursor: pointer;
      transition: background-color 200ms;
    }
    .crm input[type='checkbox']::before {
      content: '';
      position: absolute;
      top: 2px;
      left: 2px;
      width: 27px;
      height: 27px;
      border-radius: 50%;
      background: #fff;
      box-shadow: 0 3px 8px rgba(0, 0, 0, 0.15), 0 1px 1px rgba(0, 0, 0, 0.16);
      transition: transform 200ms var(--ease);
    }
    .crm input[type='checkbox']:checked {
      background-color: #34c759;
    }
    .crm input[type='checkbox']:checked::before {
      transform: translateX(20px);
    }
    .crm input[type='checkbox']:disabled {
      opacity: 0.5;
      cursor: not-allowed;
    }
    .crm .bar2 {
      display: flex;
      gap: 10px;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      margin-bottom: 12px;
    }
    .crm .filters {
      display: flex;
      gap: 10px;
      align-items: flex-end;
      flex-wrap: wrap;
      margin-bottom: 12px;
    }
    .crm .filters label:not(.chk) {
      display: flex;
      flex-direction: column;
      gap: 4px;
      font-size: 13px;
      color: var(--mu);
    }
    .crm .filters label:not(.chk) b {
      color: var(--tx);
      font-size: 15px;
      font-weight: 600;
    }
    .crm .chk {
      display: flex;
      flex-direction: row-reverse;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      min-height: 44px;
      font-size: 14px;
      cursor: pointer;
    }
    .crm .modal .chk {
      margin-bottom: 10px;
    }
    .crm .row {
      display: flex;
      gap: 8px;
      justify-content: flex-end;
      flex-wrap: wrap;
      margin-top: 12px;
    }
    .crm .row.start {
      justify-content: flex-start;
    }
    .crm .acts {
      display: flex;
      gap: 8px;
      flex-wrap: wrap;
      align-items: center;
      margin-bottom: 16px;
    }
    .crm .head {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      flex-wrap: wrap;
    }
    .crm .muted {
      color: var(--mu);
      font-size: 13px;
    }
    .crm .xs {
      font-size: 12px;
    }
    .crm .empty {
      color: var(--mu);
      padding: 6px 0;
      margin: 0;
    }
    .crm .err {
      color: var(--rd);
      font-size: 13px;
      margin: 6px 0;
    }
    .crm .note {
      background: var(--fill);
      border-radius: 12px;
      padding: 10px 12px;
      font-size: 13px;
      color: var(--tx2);
    }
    .crm .note.block {
      margin-bottom: 16px;
    }
    .crm .note.warn {
      background: #fff4e5;
      color: #8a5300;
    }
    .crm .tag {
      display: inline-block;
      background: var(--fill);
      color: var(--tx2);
      border-radius: 999px;
      padding: 2px 9px;
      font-size: 12px;
      font-weight: 600;
      white-space: nowrap;
    }
    .crm .tag.ok {
      background: var(--gn-soft);
      color: var(--gn);
    }
    .crm .tag.gift {
      background: var(--gift-soft);
      color: var(--gift);
    }
    .crm .tag.bad {
      background: var(--rd-soft);
      color: var(--rd);
    }
    .crm .tag.ac {
      background: var(--ac-soft);
      color: var(--ac);
    }
    .crm .kv {
      display: grid;
      grid-template-columns: minmax(0, auto) minmax(0, 1fr);
      margin-bottom: 10px;
    }
    .crm .kv > span,
    .crm .kv > b {
      padding: 10px 0;
      border-bottom: 0.5px solid var(--line);
    }
    .crm .kv > span {
      color: var(--mu);
      padding-right: 12px;
    }
    .crm .kv > b {
      text-align: right;
      font-weight: 500;
      font-variant-numeric: tabular-nums;
      overflow-wrap: anywhere;
    }
    .crm .kv > :nth-last-child(-n + 2) {
      border-bottom: 0;
    }
    .crm .pager {
      display: flex;
      gap: 8px;
      align-items: center;
      justify-content: flex-end;
      flex-wrap: wrap;
      margin-top: 12px;
    }
    .crm .sr {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip: rect(0 0 0 0);
      white-space: nowrap;
    }
    .crm .secret {
      font-family: ui-monospace, 'SF Mono', 'SFMono-Regular', Menlo, Consolas, monospace;
      background: var(--fill);
      border-radius: 6px;
      padding: 2px 8px;
      user-select: all;
    }
    .crm .kv > b.secret {
      background: none;
      border-radius: 0;
      padding: 10px 0;
      font-size: 14px;
    }

    /* Bars */
    .crm .bars {
      display: flex;
      align-items: flex-end;
      gap: 3px;
      height: 180px;
      padding-top: 8px;
      border-bottom: 0.5px solid var(--line);
      margin-bottom: 20px;
    }
    .crm .bars.is-empty {
      height: 60px;
      opacity: 0.6;
    }
    .crm .bcol {
      position: relative;
      flex: 1;
      display: flex;
      flex-direction: column;
      justify-content: flex-end;
      align-items: center;
      height: 100%;
      min-width: 0;
    }
    .crm .bar {
      width: 100%;
      max-width: 28px;
      background: var(--ink2);
      border-radius: 4px 4px 0 0;
    }
    .crm .bcol:hover .bar {
      background: var(--ink);
    }
    .crm .bl {
      position: absolute;
      bottom: -17px;
      margin-top: 3px;
      color: var(--mu);
      font-size: 10px;
    }
    .crm .tip {
      display: none;
      position: absolute;
      bottom: calc(100% + 4px);
      left: 50%;
      transform: translateX(-50%);
      background: rgba(28, 28, 30, 0.92);
      color: #fff;
      font-size: 12px;
      font-weight: 500;
      padding: 4px 10px;
      border-radius: 999px;
      white-space: nowrap;
      z-index: 2;
      pointer-events: none;
    }
    /* The outer columns' captions lean inward, or they'd poke out of a phone's screen. */
    .crm .bcol:nth-child(-n + 5) .tip {
      left: 0;
      transform: none;
    }
    .crm .bcol:nth-last-child(-n + 5) .tip {
      left: auto;
      right: 0;
      transform: none;
    }
    .crm .bcol:hover .tip {
      display: block;
    }

    /* Modal + toast */
    .crm .ov {
      position: fixed;
      inset: 0;
      background: rgba(0, 0, 0, 0.4);
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 14px;
      z-index: 50;
      animation: crm-fade 200ms ease-out;
    }
    .crm .modal {
      background: var(--card);
      border-radius: 22px;
      padding: 20px 22px 22px;
      width: 100%;
      max-width: 480px;
      max-height: 92vh;
      max-height: 92dvh;
      overflow: auto;
      overscroll-behavior: contain;
      box-shadow: 0 24px 60px rgba(0, 0, 0, 0.25);
      animation: crm-pop 240ms var(--ease);
    }
    .crm .modal.wide {
      max-width: 640px;
    }
    .crm .modal-head {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 12px;
    }
    .crm .modal-head h3 {
      margin-top: 3px;
    }
    .crm .modal-head .x {
      position: relative;
      flex-shrink: 0;
      display: grid;
      place-items: center;
      width: 30px;
      height: 30px;
      padding: 0;
      border: 0;
      border-radius: 50%;
      background: var(--fill);
      color: var(--mu);
      font-size: 20px;
      line-height: 1;
      cursor: pointer;
    }
    .crm .modal-head .x::after {
      content: '';
      position: absolute;
      inset: -7px;
    }
    .crm .modal label.f,
    .crm .card label.f {
      display: flex;
      flex-direction: column;
      gap: 4px;
      margin-bottom: 10px;
      font-size: 13px;
      color: var(--mu);
    }
    .crm .grid2 {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 0 12px;
    }
    .crm .toast {
      position: fixed;
      bottom: 24px;
      left: 50%;
      transform: translateX(-50%);
      width: max-content;
      max-width: min(560px, calc(100vw - 32px));
      padding: 10px 18px;
      border-radius: 18px;
      background: rgba(28, 28, 30, 0.92);
      -webkit-backdrop-filter: blur(20px);
      backdrop-filter: blur(20px);
      color: #fff;
      font-size: 14px;
      font-weight: 500;
      z-index: 60;
      box-shadow: 0 8px 28px rgba(0, 0, 0, 0.22);
      cursor: pointer;
      animation: crm-toast 300ms var(--ease);
    }
    .crm .toast.bad {
      background: rgba(215, 0, 21, 0.95);
    }

    /* Managers + products */
    .crm .cards {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(min(280px, 100%), 1fr));
      gap: 16px;
      margin-bottom: 16px;
    }
    .crm .cards > .card {
      margin-bottom: 0;
      display: flex;
      flex-direction: column;
    }
    .crm .cards > .card .row {
      margin-top: auto;
      padding-top: 10px;
    }
    .crm .price {
      font-size: 26px;
      font-weight: 700;
      letter-spacing: -0.01em;
      font-variant-numeric: tabular-nums;
      margin: 4px 0 6px;
    }
    .crm .card.off {
      opacity: 0.6;
    }

    @keyframes crm-fade {
      from {
        opacity: 0;
      }
    }
    @keyframes crm-pop {
      from {
        opacity: 0;
        transform: scale(0.96);
      }
    }
    @keyframes crm-sheet {
      from {
        transform: translateY(100%);
      }
    }
    @keyframes crm-toast {
      from {
        opacity: 0;
        transform: translate(-50%, 12px);
      }
      to {
        opacity: 1;
        transform: translate(-50%, 0);
      }
    }

    /* A phone or small tablet: tab bar at the bottom, the sidebar becomes the "More" sheet. */
    @media (max-width: 900px) {
      .crm {
        --pad: 16px;
      }
      .crm .two {
        grid-template-columns: minmax(0, 1fr);
      }
      .crm .side {
        position: fixed;
        top: auto;
        right: 0;
        bottom: 0;
        left: 0;
        z-index: 40;
        width: auto;
        height: auto;
        max-height: 88vh;
        max-height: 88dvh;
        padding: 8px 16px calc(16px + env(safe-area-inset-bottom));
        gap: 14px;
        background: var(--bg);
        border-right: 0;
        border-radius: 22px 22px 0 0;
        box-shadow: 0 -8px 40px rgba(0, 0, 0, 0.18);
        overscroll-behavior: contain;
        transform: translateY(100%);
        visibility: hidden;
        transition: transform 380ms var(--ease), visibility 0s linear 380ms;
      }
      .crm .side.open {
        transform: none;
        visibility: visible;
        transition-delay: 0s;
      }
      .crm .grabber {
        display: block;
        flex-shrink: 0;
        width: 36px;
        height: 5px;
        margin: 0 auto;
        border-radius: 3px;
        background: rgba(60, 60, 67, 0.3);
      }
      .crm .logo {
        display: none;
      }
      .crm .side nav {
        flex: none;
        gap: 0;
        background: var(--card);
        border-radius: 14px;
        overflow: hidden;
      }
      .crm .side nav a {
        position: relative;
        min-height: 48px;
        padding: 8px 14px 8px 12px;
        border-radius: 0;
        font-weight: 400;
      }
      .crm .side nav a + a::before {
        content: '';
        position: absolute;
        top: 0;
        right: 0;
        left: 50px;
        height: 0.5px;
        background: var(--line);
      }
      .crm .side nav a::after {
        content: '';
        flex-shrink: 0;
        width: 8px;
        height: 8px;
        margin-left: auto;
        border-top: 1.8px solid var(--chev);
        border-right: 1.8px solid var(--chev);
        transform: rotate(45deg);
      }
      .crm .side nav a:active {
        background: var(--row);
      }
      .crm .side nav a.on {
        background: var(--ac-soft);
        color: var(--ink);
        font-weight: 600;
      }
      .crm .side nav a.on .ic {
        background: var(--t);
      }
      .crm .lang button {
        min-height: 40px;
      }
      .crm .scrim {
        display: block;
        position: fixed;
        inset: 0;
        z-index: 39;
        background: rgba(0, 0, 0, 0.4);
        animation: crm-fade 200ms ease-out;
      }
      .crm .tabs {
        position: fixed;
        right: 0;
        bottom: 0;
        left: 0;
        z-index: 30;
        display: grid;
        grid-template-columns: repeat(5, minmax(0, 1fr));
        padding-bottom: env(safe-area-inset-bottom);
        background: rgba(249, 249, 249, 0.85);
        -webkit-backdrop-filter: saturate(180%) blur(20px);
        backdrop-filter: saturate(180%) blur(20px);
        border-top: 0.5px solid var(--line);
      }
      .crm .tabs a,
      .crm .tabs button {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 1px;
        min-width: 0;
        height: var(--bar);
        padding: 0;
        background: none;
        border: 0;
        color: var(--mu);
        font-size: 10px;
        font-weight: 500;
        text-decoration: none;
        cursor: pointer;
      }
      .crm .tabs svg {
        width: 24px;
        height: 24px;
      }
      .crm .tabs span {
        max-width: 100%;
        padding: 0 2px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .crm .tabs .on {
        color: var(--ink);
      }
      .crm .tabs.sheet a.on {
        color: var(--mu);
      }
      .crm main {
        padding-bottom: calc(var(--bar) + 24px + env(safe-area-inset-bottom));
      }
      .crm h1 {
        font-size: clamp(28px, 8.5vw, 34px);
      }
      .crm .toast {
        bottom: calc(var(--bar) + 12px + env(safe-area-inset-bottom));
      }
      .crm input:not([type='checkbox']),
      .crm select,
      .crm textarea {
        min-height: 44px;
        font-size: 16px;
      }
      .crm .btn.sm {
        min-height: 36px;
      }
      .crm .btn.sm::after {
        content: '';
        position: absolute;
        inset: -4px 0;
      }
    }

    /* A phone: tiles in pairs, wide tables become rows, dialogs rise as sheets. */
    @media (max-width: 640px) {
      .crm .card {
        padding: 14px 16px;
      }
      .crm .stat {
        padding: 14px;
      }
      .crm .stats {
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 10px;
      }
      .crm .stats > .stat:last-child:nth-child(odd) {
        grid-column: 1 / -1;
      }
      .crm .stats.with-hero {
        grid-template-columns: minmax(0, 1fr);
        gap: 0;
      }
      .crm .stat.hero {
        margin-bottom: 12px;
        padding: 20px;
      }
      .crm .stat.hero .sv {
        font-size: clamp(30px, 9vw, 40px);
      }
      .crm .stats.with-hero .stat:not(.hero) {
        position: relative;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        min-height: 48px;
        padding: 10px 16px;
        border-radius: 0;
        box-shadow: none;
      }
      .crm .stats.with-hero .stat:nth-child(2) {
        border-radius: 14px 14px 0 0;
      }
      .crm .stats.with-hero .stat:last-child {
        border-radius: 0 0 14px 14px;
      }
      .crm .stats.with-hero .stat:not(.hero) + .stat:not(.hero)::before {
        content: '';
        position: absolute;
        top: 0;
        right: 0;
        left: 16px;
        height: 0.5px;
        background: var(--line);
      }
      .crm .stats.with-hero .stat:not(.hero) .sl {
        color: var(--tx);
        font-size: 15px;
        font-weight: 400;
      }
      .crm .stats.with-hero .stat:not(.hero) .sv {
        margin: 0;
        min-width: 0;
        color: var(--mu);
        font-size: 15px;
        font-weight: 500;
        letter-spacing: 0;
        text-align: right;
      }
      .crm .stats.with-hero .stat:not(.hero) .sv small {
        color: inherit;
        font-size: inherit;
        font-weight: inherit;
      }

      .crm .grid2 {
        grid-template-columns: minmax(0, 1fr);
      }
      .crm .bar2 > .search,
      .crm .bar2 > .search + .btn {
        flex: 1 1 100%;
        min-width: 0;
      }
      .crm .filters {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        align-items: end;
      }
      .crm .head .filters {
        width: 100%;
        grid-template-columns: minmax(0, 1fr);
      }
      .crm .filters input:not([type='checkbox']),
      .crm .filters select {
        width: 100%;
      }
      .crm .filters input[type='date'] {
        padding: 0 8px;
      }
      .crm .filters > label:only-child,
      .crm .filters > .chk,
      .crm .filters > .search,
      .crm .filters > .btn {
        grid-column: 1 / -1;
      }
      .crm .filters > .search {
        min-width: 0;
      }
      .crm .acts {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
      .crm .acts .btn {
        width: 100%;
        padding: 0 8px;
        white-space: normal;
        text-align: center;
        line-height: 1.2;
      }
      .crm .acts .btn:nth-child(odd):last-child {
        grid-column: 1 / -1;
      }

      .crm th,
      .crm td {
        padding: 10px 6px;
        white-space: normal;
      }
      .crm .nw {
        min-width: 0;
      }
      .crm .cell-link {
        display: inline-block;
        margin: -6px 0;
        padding: 6px 0;
      }

      .crm .ov {
        align-items: flex-end;
        padding: 0;
      }
      .crm .modal,
      .crm .modal.wide {
        max-width: none;
        padding: 8px 16px calc(16px + env(safe-area-inset-bottom));
        border-radius: 22px 22px 0 0;
        animation: crm-sheet 380ms var(--ease);
      }
      .crm .modal::before {
        content: '';
        display: block;
        width: 36px;
        height: 5px;
        margin: 0 auto 10px;
        border-radius: 3px;
        background: rgba(60, 60, 67, 0.3);
      }
      .crm .modal .row .btn {
        flex: 1 1 0;
      }
    }

    /* The narrowest phones can't fit two date fields side by side. */
    @media (max-width: 359px) {
      .crm .filters {
        grid-template-columns: minmax(0, 1fr);
      }
    }

    @media (prefers-reduced-motion: reduce) {
      .crm *,
      .crm *::before,
      .crm *::after {
        transition-duration: 0.01ms !important;
        transition-delay: 0s !important;
        animation-duration: 0.01ms !important;
      }
    }
  `,
})
export class CrmShell {
  protected readonly x = inject(CrmText);
  protected readonly toast = inject(CrmToast);
  private readonly roles = inject(CrmRoles);
  private readonly auth = inject(AuthStore);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  protected readonly Ellipsis = Ellipsis;

  protected readonly navOpen = signal(false);
  protected readonly title = signal<CrmKey>('nav_dashboard');
  /** The large title has scrolled away, so the bar above it carries the name instead. */
  protected readonly stuck = signal(false);
  private readonly url = signal('');
  private readonly largeTitle = viewChild.required<ElementRef<HTMLElement>>('largeTitle');

  private readonly items: NavItem[] = [
    { path: '/kassa/orders', key: 'nav_orders', icon: ReceiptText, tone: '#0284c7', show: () => true },
    { path: '/kassa/paid-accounts', key: 'nav_paid', icon: Banknote, tone: '#16a34a', show: () => true },
    { path: '/kassa/unpaid', key: 'nav_unpaid', icon: BadgeX, tone: '#d70015', show: () => true },
    { path: '/kassa', key: 'nav_dashboard', short: 'tab_home', icon: LayoutDashboard, tone: '#007aff', exact: true, show: () => true },
    { path: '/kassa/students', key: 'nav_students', short: 'tab_students', icon: Users, tone: '#5856d6', show: () => true },
    { path: '/kassa/mine', key: 'nav_mine', short: 'tab_mine', icon: UserCheck, tone: '#30b0c7', show: () => this.roles.isSeller() },
    { path: '/kassa/trials', key: 'nav_trials', short: 'tab_trials', icon: CalendarClock, tone: '#ff9500', show: () => true },
    { path: '/kassa/today', key: 'nav_today', short: 'tab_today', icon: Banknote, tone: '#34c759', show: () => true },
    { path: '/kassa/month', key: 'nav_month', icon: CalendarDays, tone: '#00a6a6', show: () => true },
    { path: '/kassa/ledger', key: 'nav_ledger', icon: ReceiptText, tone: '#8e8e93', show: () => true },
    { path: '/kassa/managers', key: 'nav_managers', icon: UserCog, tone: '#af52de', show: () => true },
    { path: '/kassa/products', key: 'nav_products', icon: Tag, tone: '#ff2d55', show: () => true },
  ];
  protected readonly nav = computed(() => this.items.filter((i) => i.show()));

  /** Five slots with "More": a seller's own pupils take the fourth, anyone else's trials do. */
  protected readonly tabs = computed(() => {
    const third = this.roles.isSeller() ? '/kassa/mine' : '/kassa/trials';
    return ['/kassa', '/kassa/students', third, '/kassa/today'].flatMap((p) => this.items.filter((i) => i.path === p));
  });

  /** "More" is lit while its sheet is open, and for any page the four tabs don't cover. */
  protected readonly moreOn = computed(() => {
    if (this.navOpen()) return true;
    const url = this.url();
    return !this.tabs().some((t) => url === t.path || (!t.exact && url.startsWith(t.path + '/')));
  });

  protected readonly name = computed(() => {
    const u = this.auth.user();
    return u?.full_name || u?.email || '';
  });
  protected readonly roleLabel = computed(() => {
    const r = this.roles.role();
    return r === 'manager' || r === 'head_manager' || r === 'cashier' || r === 'admin'
      ? this.x.t(('role_' + r) as CrmKey)
      : '';
  });

  constructor() {
    this.title.set(this.readTitle());
    this.url.set(this.readUrl());
    this.router.events
      .pipe(
        filter((e) => e instanceof NavigationEnd),
        takeUntilDestroyed(),
      )
      .subscribe(() => {
        this.title.set(this.readTitle());
        this.url.set(this.readUrl());
        this.navOpen.set(false);
      });

    const destroyRef = inject(DestroyRef);
    afterNextRender(() => {
      const observer = new IntersectionObserver(
        (entries) => {
          const newest = entries[entries.length - 1];
          if (newest) this.stuck.set(!newest.isIntersecting);
        },
        { rootMargin: '-52px 0px 0px 0px' },
      );
      observer.observe(this.largeTitle().nativeElement);
      destroyRef.onDestroy(() => observer.disconnect());
    });
  }

  protected setLang(l: CrmLang): void {
    this.x.setLang(l);
  }

  protected logout(): void {
    this.auth.logout();
    void this.router.navigate(['/login']);
  }

  private readUrl(): string {
    return this.router.url.split(/[?#]/)[0] ?? '';
  }

  private readTitle(): CrmKey {
    let r = this.route.snapshot;
    let key: CrmKey = 'nav_dashboard';
    while (r.firstChild) {
      r = r.firstChild;
      const t = r.data['title'] as CrmKey | undefined;
      if (t) key = t;
    }
    return key;
  }
}
